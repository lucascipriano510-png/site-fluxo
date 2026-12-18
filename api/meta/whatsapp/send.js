import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { requireMetaAdmin, getServerSupabaseConfig, sendJson } from '../../../server/whatsappAdmin.js';
import {
  AUTH_TEMPLATE_NAME,
  WhatsAppCloudError,
  describeRewardsTemplatePayload,
  ensureAuthTemplate,
  getAuthTemplateStatus,
  loadApprovedAuthTemplate,
  loadApprovedRewardsTemplate,
  loadConnectedWhatsApp,
  renderApprovedRewardsTemplate,
  renderRewardsTemplatePreview,
  sendWhatsAppAuthTemplate,
  sendWhatsAppRewardsTemplate,
  sendWhatsAppText,
} from '../../../server/whatsappCloudApi.js';
import {
  crmStoreRequest,
  digits,
  ensureContact,
  getContactByPhone,
  getCrmStoreConfig,
  linkMetaMessageId,
  normalizedPhone,
  safeText,
  updateMessage,
} from '../../../server/whatsappCrmStore.js';
import {
  VERIFICATION_CRM_CONTENT,
  canonicalPhoneBR,
  normalizeVerificationCode,
  sendVerificationCode,
  verificationSendIdempotencyKey,
  verifyVerificationSendSignature,
} from '../../../server/phoneVerification.js';
import {
  DEFAULT_PAYMENT_ALERT_WHATSAPP,
  dispatchOrderNotifications,
  verifyOrderNotificationSignature,
} from '../../../server/orderNotifications.js';

const COMPLETED_ORDER_STATUSES = '(CONCLUÍDO,CONCLUIDO,CONFIRMED)';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WINDOW_MS = 24 * 60 * 60 * 1000;

function getBearer(req) {
  const value = String(req.headers.authorization || '');
  return value.startsWith('Bearer ') ? value : '';
}

async function callRewardsAdminRpc(functionName, args) {
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) throw new Error('A emissão administrativa de Rewards não está configurada.');
  const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/${functionName}`, {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(args),
    cache: 'no-store',
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    const error = new Error(payload?.message || 'Não foi possível emitir o benefício.');
    error.code = payload?.message || payload?.code || null;
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function findExistingRequest(baseUrl, serviceRoleKey, requestId) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    params: {
      select: 'id,meta_message_id,delivery_status,delivery_status_at,content,reward_id',
      idempotency_key: `eq.${requestId}`,
      limit: 1,
    },
  });
  return data?.[0] || null;
}

async function findUnresolvedRewardSend(baseUrl, serviceRoleKey, rewardId) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    params: {
      select: 'id,meta_message_id,delivery_status,delivery_status_at,content,reward_id',
      reward_id: `eq.${rewardId}`,
      direction: 'eq.outbound',
      delivery_status: 'in.(pending,unknown)',
      order: 'message_at.desc',
      limit: 1,
    },
  });
  return data?.[0] || null;
}

async function findRecentUncertainText(baseUrl, serviceRoleKey, contactId, since) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    params: {
      select: 'id,delivery_status,message_at',
      contact_id: `eq.${contactId}`,
      direction: 'eq.outbound',
      message_type: 'eq.text',
      delivery_status: 'in.(pending,unknown)',
      message_at: `gte.${since}`,
      order: 'message_at.desc',
      limit: 1,
    },
  });
  return data?.[0] || null;
}

async function getLatestCompletedOrder(baseUrl, serviceRoleKey, phone) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'orders', {
    params: {
      select: 'id,phone,phone_digits,name,created_at,order_number',
      phone_digits: `eq.${phone}`,
      status: `in.${COMPLETED_ORDER_STATUSES}`,
      order: 'created_at.desc,id.desc',
      limit: 1,
    },
  });
  return data?.[0] || null;
}

async function getActiveReward(baseUrl, serviceRoleKey, phone) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'loyalty_rewards', {
    params: {
      select: 'id,code,customer_phone,customer_name,origin_order_id,cycle_number,discount_percent,max_discount,issued_at,expires_at,status',
      customer_phone: `eq.${phone}`,
      status: 'eq.ACTIVE',
      expires_at: `gt.${new Date().toISOString()}`,
      order: 'issued_at.desc',
      limit: 1,
    },
  });
  return data?.[0] || null;
}

async function getRewardById(baseUrl, serviceRoleKey, rewardId, phone) {
  if (!UUID_RE.test(String(rewardId || ''))) return null;
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'loyalty_rewards', {
    params: {
      select: 'id,code,customer_phone,customer_name,origin_order_id,cycle_number,discount_percent,max_discount,issued_at,expires_at,status',
      id: `eq.${rewardId}`,
      limit: 1,
    },
  });
  const reward = data?.[0] || null;
  return reward && normalizedPhone(reward.customer_phone) === normalizedPhone(phone)
    && reward.status === 'ACTIVE' && Date.parse(reward.expires_at) > Date.now() ? reward : null;
}

async function getCompletedPurchaseCountThroughOrigin(baseUrl, serviceRoleKey, phoneDigits, originAt) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'orders', {
    params: {
      select: 'id,created_at',
      phone_digits: `eq.${phoneDigits}`,
      status: `in.${COMPLETED_ORDER_STATUSES}`,
      created_at: `lte.${originAt}`,
      order: 'created_at.asc,id.asc',
      limit: 2,
    },
  });
  return Array.isArray(data) ? data.length : 0;
}

async function rewardPreflight({ baseUrl, serviceRoleKey, connection, phone }) {
  const contact = await getContactByPhone(baseUrl, serviceRoleKey, phone);
  const latestOrder = await getLatestCompletedOrder(baseUrl, serviceRoleKey, phone);
  const reward = await getActiveReward(baseUrl, serviceRoleKey, phone);
  let purchaseCount = 0;
  let unresolvedSend = null;

  if (latestOrder?.created_at) {
    purchaseCount = await getCompletedPurchaseCountThroughOrigin(
      baseUrl, serviceRoleKey, digits(latestOrder.phone) || phone, latestOrder.created_at,
    );
  }
  if (reward?.id) unresolvedSend = await findUnresolvedRewardSend(baseUrl, serviceRoleKey, reward.id);

  let templateReady = false;
  let templateError = '';
  let templateDiagnostics = null;
  try {
    const template = await loadApprovedRewardsTemplate(connection);
    templateReady = true;
    templateDiagnostics = {
      build_commit: String(process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 12) || null,
      ...template.templateDiagnostics,
      outgoing_components: describeRewardsTemplatePayload(template),
    };
  } catch (error) {
    templateError = error instanceof WhatsAppCloudError
      ? `${error.code || 'meta_template'}: ${error.message}`
      : error?.message || 'Não foi possível validar o template aprovado.';
  }

  const blockers = [];
  if (!contact) blockers.push('Contato não encontrado no CRM.');
  else if (!contact.marketing_opt_in || contact.marketing_opt_out_at) blockers.push('Falta opt-in promocional ativo registrado no CRM.');
  if (reward?.code && [...reward.code].length > 20) blockers.push('O cupom ativo excede o limite de 20 caracteres do botão COPY_CODE; cancele-o e gere outro antes de enviar.');
  if (unresolvedSend) blockers.push('Este benefício tem um envio pendente ou sem confirmação; confira o histórico antes de tentar novamente.');
  if (!templateReady) blockers.push(templateError || 'Template FLUXO Rewards não validado como aprovado.');

  return {
    ok: true,
    mode: 'reward-preflight',
    can_send: blockers.length === 0,
    checks: {
      contact: Boolean(contact),
      marketing_opt_in: Boolean(contact?.marketing_opt_in && !contact?.marketing_opt_out_at),
      completed_order: Boolean(latestOrder),
      completed_purchases: purchaseCount,
      active_reward: Boolean(reward),
      previous_send: Boolean(unresolvedSend),
      approved_template: templateReady,
    },
    blockers,
    template_diagnostics: templateDiagnostics,
  };
}

function requestIdFrom(body) {
  const requestId = String(body?.request_id || '').trim();
  return UUID_RE.test(requestId) ? requestId : '';
}

function metaMessageId(payload) {
  const id = payload?.messages?.[0]?.id;
  return typeof id === 'string' && id.length <= 255 ? id : '';
}

function publicError(error) {
  if (error instanceof WhatsAppCloudError) return { status: error.status, code: error.code, message: error.message };
  const code = String(error?.code || error?.message || '');
  if (code.includes('23505') || code.includes('whatsapp_crm_one_pending_text_send_idx')) {
    return { status: 409, code: 'duplicate_pending_message', message: 'Já existe um envio pendente para este contato; confira o histórico antes de tentar novamente.' };
  }
  if (code.includes('reward_requires_first_repurchase')) {
    return { status: 409, code: 'reward_requires_first_repurchase', message: 'O primeiro benefício só pode ser emitido depois de duas compras concluídas (primeira recompra).' };
  }
  if (code.includes('active_reward_already_exists')) {
    return { status: 409, code: 'active_reward_already_exists', message: 'Este cliente já possui um benefício ativo; não foi criado outro cupom.' };
  }
  if (code.includes('order_customer_phone_mismatch')) {
    return { status: 409, code: 'order_customer_phone_mismatch', message: 'O telefone da compra não corresponde ao cliente selecionado.' };
  }
  return { status: error?.status || 500, code: null, message: error?.message || 'Não foi possível concluir o envio.' };
}

async function sendTextMessage({ req, baseUrl, serviceRoleKey, connection, phone, contact, text, requestId, rewardId = null }) {
  const { data: inboundRows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    params: {
      select: 'message_at',
      contact_id: `eq.${contact.id}`,
      direction: 'eq.inbound',
      order: 'message_at.desc',
      limit: 1,
    },
  });
  const lastInbound = inboundRows?.[0]?.message_at ? Date.parse(inboundRows[0].message_at) : NaN;
  if (!Number.isFinite(lastInbound) || lastInbound > Date.now() || Date.now() - lastInbound > WINDOW_MS) {
    return sendJson(req.res, 409, { error: 'A janela de atendimento de 24 horas está fechada. Use um template aprovado pela Meta.' });
  }
  if (rewardId) {
    const reward = await getRewardById(baseUrl, serviceRoleKey, rewardId, phone);
    if (!reward) return sendJson(req.res, 409, { error: 'O benefício selecionado não está ativo, expirou ou não pertence a este cliente.' });
    if (!text.toUpperCase().includes(reward.code.toUpperCase())) text = `${text.trim()}\n\nCódigo do benefício: ${reward.code}`;
    if (text.length > 4096) return sendJson(req.res, 400, { error: 'O texto revisado com o código do cupom excede o limite de 4.096 caracteres.' });
  }

  const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    method: 'PATCH',
    params: {
      contact_id: `eq.${contact.id}`,
      direction: 'eq.outbound',
      message_type: 'eq.text',
      delivery_status: 'eq.pending',
      message_at: `lt.${cutoff}`,
    },
    body: {
      delivery_status: 'unknown',
      delivery_status_at: new Date().toISOString(),
      error_detail: 'A resposta da Meta não foi confirmada; verifique antes de repetir o envio.',
    },
  });
  const recentUncertain = await findRecentUncertainText(baseUrl, serviceRoleKey, contact.id, cutoff);
  if (recentUncertain) {
    return sendJson(req.res, 409, { error: 'Há um envio recente sem confirmação para este contato. Aguarde alguns minutos e confira o histórico antes de tentar novamente.', delivery_status: recentUncertain.delivery_status });
  }

  const pending = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    method: 'POST',
    params: { select: 'id,delivery_status,idempotency_key' },
    body: {
      contact_id: contact.id,
      idempotency_key: requestId,
      direction: 'outbound',
      message_type: 'text',
      content: text,
      ...(rewardId ? { reward_id: rewardId } : {}),
      message_at: new Date().toISOString(),
      phone_number_id: connection.phoneNumberId,
      delivery_status: 'pending',
    },
    prefer: 'return=representation',
  });
  const message = pending.data?.[0];
  if (!message?.id) throw new Error('Não foi possível registrar a mensagem antes do envio.');

  try {
    const result = await sendWhatsAppText(connection, { to: phone, text });
    const wamid = metaMessageId(result);
    if (!wamid) {
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'unknown',
        delivery_status_at: new Date().toISOString(),
        error_detail: 'A Meta não retornou o identificador de mensagem; o resultado do envio é incerto.',
      });
      return sendJson(req.res, 502, { error: 'A Meta não confirmou o identificador da mensagem; confira o histórico antes de tentar de novo.', delivery_status: 'unknown' });
    }
    const linked = await linkMetaMessageId(baseUrl, serviceRoleKey, requestId, wamid);
    if (!linked) throw new Error('A Meta aceitou a mensagem, mas não foi possível associar o identificador ao CRM.');
    const saved = await updateMessage(baseUrl, serviceRoleKey, requestId, {
      delivery_status: 'sent',
      delivery_status_at: new Date().toISOString(),
    });
    if (!saved) throw new Error('A Meta aceitou, mas não foi possível confirmar o registro do envio no CRM.');
    return sendJson(req.res, 200, { ok: true, message: saved });
  } catch (error) {
    if (error instanceof WhatsAppCloudError) {
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'failed',
        delivery_status_at: new Date().toISOString(),
        error_code: error.code,
        error_detail: error.message,
      }).catch(() => null);
      return sendJson(req.res, error.status, { error: `A mensagem não foi confirmada pela Meta: ${error.message}`, delivery_status: 'failed' });
    }
    await updateMessage(baseUrl, serviceRoleKey, requestId, {
      delivery_status: 'unknown',
      delivery_status_at: new Date().toISOString(),
      error_detail: 'Não foi possível confirmar o resultado do envio; confira o histórico antes de repetir.',
    }).catch(() => null);
    return sendJson(req.res, 502, { error: 'Não foi possível confirmar o resultado com a Meta. Confira o histórico antes de tentar novamente.', delivery_status: 'unknown' });
  }
}

async function sendRewardsMessage({ req, baseUrl, serviceRoleKey, connection, phone, contact, name, requestId, template, rewardId = null }) {
  if (!contact.marketing_opt_in || contact.marketing_opt_out_at) {
    return sendJson(req.res, 409, { error: 'Este contato ainda não tem opt-in promocional registrado no CRM.' });
  }
  const latestOrder = await getLatestCompletedOrder(baseUrl, serviceRoleKey, phone);
  const rawOrderPhone = latestOrder ? (digits(latestOrder.phone) || phone) : phone;
  const activeReward = rewardId
    ? await getRewardById(baseUrl, serviceRoleKey, rewardId, rawOrderPhone)
    : await getActiveReward(baseUrl, serviceRoleKey, rawOrderPhone);
  if (rewardId && !activeReward) return sendJson(req.res, 409, { error: 'O benefício selecionado não está ativo, expirou ou não pertence a este cliente.' });
  let reward = activeReward;
  if (!reward) {
    try {
      const issued = await callRewardsAdminRpc('loyalty_issue_reward', {
        p_phone: rawOrderPhone,
        p_name: safeText(name || latestOrder?.name || contact.display_name, 120),
        p_origin_order_id: latestOrder?.id ?? null,
        p_allow_without_purchase: true,
      });
      reward = issued?.reward || issued;
    } catch (error) {
      const mapped = publicError(error);
      return sendJson(req.res, mapped.status, { error: mapped.message, code: mapped.code });
    }
  }

  if (!reward || reward.status !== 'ACTIVE' || Date.parse(reward.expires_at) <= Date.now()) {
    return sendJson(req.res, 409, { error: 'Não há um benefício ativo e dentro da validade para enviar.' });
  }

  const existing = await findExistingRequest(baseUrl, serviceRoleKey, requestId);
  if (existing) return sendJson(req.res, 200, { ok: true, duplicate: true, message: existing, reward });
  const unresolvedSend = await findUnresolvedRewardSend(baseUrl, serviceRoleKey, reward.id);
  if (unresolvedSend) return sendJson(req.res, 409, { error: 'Este benefício tem um envio pendente ou sem confirmação; confira o histórico antes de tentar novamente.', message: unresolvedSend, reward });
  const customerName = safeText(name || reward.customer_name || contact.display_name || latestOrder?.name, 120) || 'Cliente';

  const pending = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    method: 'POST',
    params: { select: 'id,delivery_status,idempotency_key,reward_id' },
    body: {
      contact_id: contact.id,
      idempotency_key: requestId,
      direction: 'outbound',
      message_type: 'template',
      template_name: template.name,
      reward_id: reward.id,
      content: renderApprovedRewardsTemplate(template, customerName),
      message_at: new Date().toISOString(),
      phone_number_id: connection.phoneNumberId,
      delivery_status: 'pending',
    },
    prefer: 'return=representation',
  });
  if (!pending.data?.[0]?.id) throw new Error('Não foi possível registrar o envio antes de chamar a Meta.');

  try {
    const result = await sendWhatsAppRewardsTemplate(connection, template, {
      to: phone,
      name: customerName,
      code: reward.code,
    });
    const wamid = metaMessageId(result);
    if (!wamid) {
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'unknown',
        delivery_status_at: new Date().toISOString(),
        error_detail: 'A Meta não retornou o identificador de mensagem; o resultado do envio é incerto.',
      });
      return sendJson(req.res, 502, { error: 'O cupom foi registrado, mas a Meta não confirmou o identificador do envio; confira o histórico antes de tentar novamente.', delivery_status: 'unknown', reward });
    }
    const linked = await linkMetaMessageId(baseUrl, serviceRoleKey, requestId, wamid);
    if (!linked) throw new Error('A Meta aceitou o template, mas não foi possível associar o identificador ao CRM.');
    const saved = await updateMessage(baseUrl, serviceRoleKey, requestId, {
      delivery_status: 'sent',
      delivery_status_at: new Date().toISOString(),
    });
    if (!saved) throw new Error('A Meta aceitou o template, mas não foi possível confirmar o registro no CRM.');
    return sendJson(req.res, 200, { ok: true, message: saved, reward });
  } catch (error) {
    if (error instanceof WhatsAppCloudError) {
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'failed',
        delivery_status_at: new Date().toISOString(),
        error_code: error.code,
        error_detail: error.message,
      }).catch(() => null);
      return sendJson(req.res, error.status, {
        error: `O cupom foi registrado, mas a Meta recusou o envio: ${error.message}`,
        delivery_status: 'failed',
        reward,
      });
    }
    throw error;
  }
}

// ---------------------------------------------------------------------
// Modo interno: código de confirmação que a LOJA envia pro WhatsApp do
// cliente (ele digita no site). Quem chama é a Edge Function
// site-account, com assinatura HMAC derivada da service key (headers
// x-fluxo-verify-timestamp / x-fluxo-verify-signature) — navegador não
// tem a chave e não alcança este modo; admin do CRM não é o chamador.
// O corpo NÃO aceita texto livre: só {phone, purpose, code} e o texto é
// montado no servidor. Envia pelo template de autenticação aprovado
// (fluxo_codigo_acesso, fora da janela também); sem template aprovado,
// texto só dentro da janela de 24h e fora dela responde
// window_closed/template_required sem enviar nada (regra da Meta).
// O código nunca é logado, gravado no CRM (registro redigido) nem
// devolvido na resposta.
// ---------------------------------------------------------------------
async function handleVerificationCodeSend(req, res) {
  const phone = canonicalPhoneBR(req.body?.phone);
  const purpose = String(req.body?.purpose || '');
  const code = normalizeVerificationCode(req.body?.code);
  if (phone.length < 10 || phone.length > 11 || !['verify', 'recover'].includes(purpose) || !code) {
    return sendJson(res, 400, { ok: false, error: 'invalid_request' });
  }
  const { serviceRoleKey } = getServerSupabaseConfig();
  if (!serviceRoleKey) {
    return sendJson(res, 503, { ok: false, error: 'verification_send_not_configured' });
  }
  const signature = String(req.headers['x-fluxo-verify-signature'] || '');
  // A Edge Function assina com VERIFY_SEND_SECRET (segredo compartilhado
  // dedicado); a service key injetada no Supabase pode ser a chave nova
  // (sb_secret) enquanto a env da Vercel guarda a legada — strings
  // diferentes, HMAC não bate (401 em 2026-12-18). Aceita as duas bases.
  const bases = [process.env.META_WEBHOOK_SECRET, serviceRoleKey].filter(Boolean);
  const autorizado = bases.some((base) => verifyVerificationSendSignature({
    serviceRoleKey: base,
    timestamp: req.headers['x-fluxo-verify-timestamp'],
    phone,
    purpose,
    code,
    signature,
  }));
  if (!autorizado) return sendJson(res, 401, { ok: false, error: 'unauthorized' });

  try {
    const { baseUrl, serviceRoleKey: crmKey } = getCrmStoreConfig();
    const phone55 = `55${phone}`;
    const store = {
      findContact: (p) => getContactByPhone(baseUrl, crmKey, p),
      ensureContact: (p) => ensureContact(baseUrl, crmKey, p),
      lastInboundAt: async (contactId) => {
        const { data } = await crmStoreRequest(baseUrl, crmKey, 'whatsapp_crm_messages', {
          params: {
            select: 'message_at',
            contact_id: `eq.${contactId}`,
            direction: 'eq.inbound',
            order: 'message_at.desc',
            limit: 1,
          },
        });
        return data?.[0]?.message_at || null;
      },
      findExistingSend: (key) => findExistingRequest(baseUrl, crmKey, key),
      recordPending: async ({ contactId, idempotencyKey, phoneNumberId, messageType, templateName }) => {
        const { data } = await crmStoreRequest(baseUrl, crmKey, 'whatsapp_crm_messages', {
          method: 'POST',
          params: { select: 'id,delivery_status,idempotency_key' },
          body: {
            contact_id: contactId,
            idempotency_key: idempotencyKey,
            direction: 'outbound',
            message_type: messageType || 'text',
            ...(templateName ? { template_name: templateName } : {}),
            content: VERIFICATION_CRM_CONTENT,
            message_at: new Date().toISOString(),
            phone_number_id: phoneNumberId,
            delivery_status: 'pending',
          },
          prefer: 'return=representation',
        });
        return data?.[0] || null;
      },
      markSent: async (key, wamid) => {
        await linkMetaMessageId(baseUrl, crmKey, key, wamid);
        await updateMessage(baseUrl, crmKey, key, {
          delivery_status: 'sent',
          delivery_status_at: new Date().toISOString(),
        });
      },
      markFailed: (key, error) => updateMessage(baseUrl, crmKey, key, {
        delivery_status: 'failed',
        delivery_status_at: new Date().toISOString(),
        error_code: error?.code ? String(error.code).slice(0, 80) : null,
        // Sem o texto da mensagem: erro da Meta não pode carregar código.
        error_detail: 'Envio do código de confirmação recusado pela Meta.',
      }),
    };
    // Conexão abre uma vez e é reaproveitada (template ou texto).
    let connectionPromise = null;
    const getConnection = () => {
      if (!connectionPromise) connectionPromise = loadConnectedWhatsApp();
      return connectionPromise;
    };
    const result = await sendVerificationCode({
      phone: phone55,
      purpose,
      code,
      idempotencyKey: verificationSendIdempotencyKey(signature),
      store,
      // Template de autenticação aprovado é o caminho principal
      // (dentro e fora da janela). Não aprovado/inexistente -> null e
      // o núcleo cai pro texto só dentro da janela; erro transitório
      // de consulta também vira null lá dentro.
      prepareTemplate: async () => {
        const connection = await getConnection();
        try {
          await loadApprovedAuthTemplate(connection);
        } catch (error) {
          if (error instanceof WhatsAppCloudError
            && ['auth_template_missing', 'auth_template_not_approved'].includes(error.code)) {
            return null;
          }
          throw error;
        }
        return async (to, templateCode) =>
          metaMessageId(await sendWhatsAppAuthTemplate(connection, { to, code: templateCode }));
      },
      sendText: async (to, text) =>
        metaMessageId(await sendWhatsAppText(await getConnection(), { to, text })),
    });
    if (!result.ok) {
      return sendJson(res, result.status, { ok: false, error: result.error, code: result.code });
    }
    return sendJson(res, 200, {
      ok: true, sent: true,
      ...(result.duplicate ? { duplicate: true } : {}),
      ...(result.via ? { via: result.via } : {}),
    });
  } catch (error) {
    // Nunca logar corpo/headers daqui: o código mora neles.
    console.error('[whatsapp-send] verification-code failed', {
      status: error?.status || null,
      code: error?.code || null,
    });
    if (error instanceof WhatsAppCloudError && error.status === 503) {
      return sendJson(res, 503, { ok: false, error: 'verification_send_not_configured' });
    }
    return sendJson(res, 502, { ok: false, error: 'whatsapp_send_failed' });
  }
}

// ---------------------------------------------------------------------
// Modo interno: notificações pós-pagamento/kanban de UM pedido.
// Quem chama é a Edge Function mercado-pago (webhook/reconciliação),
// com assinatura HMAC como a do verification-code (headers
// x-fluxo-order-timestamp / x-fluxo-order-signature; bases
// META_WEBHOOK_SECRET / VERIFY_SEND_SECRET / service key — a Edge
// assina com VERIFY_SEND_SECRET ou a service key injetada).
// O corpo só aceita { order_id }: texto e destinatário NUNCA vêm do
// chamador — saem da fila order_notifications + pedido, montados em
// server/orderNotifications.js, texto livre só na janela de 24h.
// Idempotente: chamar de novo sem fila nova não envia nada (polling
// de status não spamma).
// ---------------------------------------------------------------------
async function handleOrderNotification(req, res) {
  const orderId = String(req.body?.order_id || '').trim();
  if (!/^[1-9]\d{0,18}$/.test(orderId)) {
    return sendJson(res, 400, { ok: false, error: 'invalid_request' });
  }
  const { serviceRoleKey } = getServerSupabaseConfig();
  const bases = [
    process.env.META_WEBHOOK_SECRET,
    process.env.VERIFY_SEND_SECRET,
    serviceRoleKey,
  ].filter(Boolean);
  if (!bases.length) {
    return sendJson(res, 503, { ok: false, error: 'order_notification_not_configured' });
  }
  const signature = String(req.headers['x-fluxo-order-signature'] || '');
  const autorizado = bases.some((base) => verifyOrderNotificationSignature({
    base,
    timestamp: req.headers['x-fluxo-order-timestamp'],
    orderId,
    signature,
  }));
  if (!autorizado) return sendJson(res, 401, { ok: false, error: 'unauthorized' });

  try {
    const result = await dispatchOrderNotifications(orderId);
    if (!result.ok) {
      const status = result.error === 'order_not_found' ? 404 : 400;
      return sendJson(res, status, { ok: false, error: result.error });
    }
    return sendJson(res, 200, result);
  } catch (error) {
    console.error('[whatsapp-send] order-notification failed', {
      status: error?.status || null,
      code: error?.code || null,
    });
    return sendJson(res, 502, { ok: false, error: 'order_notification_failed' });
  }
}

// ---------------------------------------------------------------------
// Modo interno: template de autenticação fluxo_codigo_acesso
// (submeter/consultar/testar). Protegido pelo segredo do agente
// (x-webhook-secret, o mesmo do agent-send/webhook-meta) — token da
// Meta nunca sai do servidor e navegador não alcança este modo.
//   action=status     -> template existe? id/status/categoria
//   action=ensure     -> submete se não existe (idempotente)
//   action=test-send  -> UM código de teste, só pro número da Vitoria
//                        (trava no servidor), só com template aprovado;
//                        código gerado aqui e nunca devolvido/logado
//   action=test-status-> delivery_status do teste no CRM
// ---------------------------------------------------------------------
// Mesmo número, agora definido em server/orderNotifications.js (é
// também o destinatário padrão do alerta de pagamento pra loja).
const AUTH_TEMPLATE_TEST_PHONE = DEFAULT_PAYMENT_ALERT_WHATSAPP;

function agentSecret() {
  return process.env.META_WEBHOOK_SECRET || 'METODOFLUXO';
}

function secretMatches(provided) {
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(agentSecret());
  return a.length === b.length && timingSafeEqual(a, b);
}

async function handleAuthTemplateAdmin(req, res) {
  if (!secretMatches(req.headers['x-webhook-secret'])) {
    return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  }
  const action = String(req.body?.action || '');
  if (!['status', 'ensure', 'test-send', 'test-status'].includes(action)) {
    return sendJson(res, 400, { ok: false, error: 'invalid_action' });
  }
  try {
    if (action === 'test-status') {
      const requestId = String(req.body?.request_id || '');
      if (!requestId) return sendJson(res, 400, { ok: false, error: 'invalid_request' });
      const { baseUrl, serviceRoleKey } = getCrmStoreConfig();
      const row = await findExistingRequest(baseUrl, serviceRoleKey, requestId);
      if (!row) return sendJson(res, 404, { ok: false, error: 'not_found' });
      return sendJson(res, 200, {
        ok: true,
        delivery_status: row.delivery_status,
        delivery_status_at: row.delivery_status_at,
      });
    }

    const connection = await loadConnectedWhatsApp();

    if (action === 'status') {
      const template = await getAuthTemplateStatus(connection);
      return sendJson(res, 200, { ok: true, exists: Boolean(template), template });
    }
    if (action === 'ensure') {
      const { created, template } = await ensureAuthTemplate(connection);
      return sendJson(res, 200, { ok: true, created, template });
    }

    // test-send: número travado no servidor, sem parâmetro de destino.
    await loadApprovedAuthTemplate(connection);
    const { baseUrl, serviceRoleKey } = getCrmStoreConfig();
    const contact = await ensureContact(baseUrl, serviceRoleKey, AUTH_TEMPLATE_TEST_PHONE);
    if (!contact?.id) throw new Error('Não foi possível carregar o contato de teste no CRM.');
    const requestId = `auth-template-test:${randomUUID()}`;
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      method: 'POST',
      params: { select: 'id,delivery_status,idempotency_key' },
      body: {
        contact_id: contact.id,
        idempotency_key: requestId,
        direction: 'outbound',
        message_type: 'template',
        template_name: AUTH_TEMPLATE_NAME,
        content: VERIFICATION_CRM_CONTENT,
        message_at: new Date().toISOString(),
        phone_number_id: connection.phoneNumberId,
        delivery_status: 'pending',
      },
      prefer: 'return=representation',
    });
    if (!data?.[0]?.id) throw new Error('Não foi possível registrar o envio de teste.');
    try {
      const wamid = metaMessageId(
        await sendWhatsAppAuthTemplate(connection, { to: AUTH_TEMPLATE_TEST_PHONE, code }),
      );
      if (!wamid) throw new Error('A Meta não confirmou o identificador da mensagem.');
      await linkMetaMessageId(baseUrl, serviceRoleKey, requestId, wamid);
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'sent',
        delivery_status_at: new Date().toISOString(),
      });
      return sendJson(res, 200, { ok: true, sent: true, request_id: requestId, delivery_status: 'sent' });
    } catch (error) {
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'failed',
        delivery_status_at: new Date().toISOString(),
        error_code: error?.code ? String(error.code).slice(0, 80) : null,
        error_detail: 'Envio de teste do template de autenticação recusado pela Meta.',
      }).catch(() => null);
      throw error;
    }
  } catch (error) {
    console.error('[whatsapp-send] auth-template failed', {
      action,
      status: error?.status || null,
      code: error?.code || null,
    });
    if (error instanceof WhatsAppCloudError) {
      return sendJson(res, error.status, { ok: false, error: error.message, code: error.code });
    }
    return sendJson(res, 502, { ok: false, error: 'auth_template_failed' });
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (!['GET', 'POST'].includes(req.method)) return sendJson(res, 405, { error: 'Method not allowed.' });
  if (req.method === 'POST' && req.body?.type === 'verification-code') {
    return handleVerificationCodeSend(req, res);
  }
  if (req.method === 'POST' && req.body?.type === 'auth-template') {
    return handleAuthTemplateAdmin(req, res);
  }
  if (req.method === 'POST' && req.body?.type === 'order-notification') {
    return handleOrderNotification(req, res);
  }
  const admin = await requireMetaAdmin(req);
  if (!admin.ok) return sendJson(res, admin.status, { error: admin.error });

  if (req.method === 'GET') {
    const query = req.query || Object.fromEntries(new URL(req.url || '/', 'https://localhost').searchParams.entries());
    if (query.mode !== 'reward-preflight') return sendJson(res, 400, { error: 'Modo de consulta inválido.' });
    const phone = normalizedPhone(digits(query.phone));
    if (phone.length < 10 || phone.length > 15) return sendJson(res, 400, { error: 'Telefone inválido.' });
    try {
      const { baseUrl, serviceRoleKey } = getCrmStoreConfig();
      const connection = await loadConnectedWhatsApp();
      const result = await rewardPreflight({ baseUrl, serviceRoleKey, connection, phone });
      return sendJson(res, 200, result);
    } catch (error) {
      const mapped = publicError(error);
      return sendJson(res, mapped.status, { error: mapped.message, code: mapped.code });
    }
  }

  const phone = digits(req.body?.phone);
  const type = String(req.body?.type || '');
  const name = safeText(req.body?.name, 120);
  const requestId = requestIdFrom(req.body);
  if (phone.length < 10 || phone.length > 15) return sendJson(res, 400, { error: 'Telefone inválido.' });
  if (!requestId) return sendJson(res, 400, { error: 'Identificador de solicitação inválido; atualize o CRM e tente novamente.' });
  if (!['text', 'reward', 'reward-draft'].includes(type)) return sendJson(res, 400, { error: 'Tipo de mensagem inválido.' });

  let text = '';
  if (type === 'text') {
    text = safeText(req.body?.text, 4096);
    if (!text) return sendJson(res, 400, { error: 'Escreva uma mensagem antes de enviar.' });
  }

  try {
    const { baseUrl, serviceRoleKey } = getCrmStoreConfig();
    const { anonKey } = getServerSupabaseConfig();
    if (type === 'reward' && !anonKey) return sendJson(res, 503, { error: 'A chave pública Supabase do servidor não está configurada.' });
    const connection = await loadConnectedWhatsApp();
    const phoneDigits = phone.length === 10 || phone.length === 11 ? `55${phone}` : phone;
    const contact = await ensureContact(baseUrl, serviceRoleKey, phoneDigits, name);
    if (!contact) return sendJson(res, 503, { error: 'Não foi possível carregar o contato do CRM.' });

    if (type === 'reward-draft') {
      const template = await loadApprovedRewardsTemplate(connection);
      const latestOrder = await getLatestCompletedOrder(baseUrl, serviceRoleKey, phoneDigits);
      const rewardPhone = latestOrder ? (digits(latestOrder.phone) || phoneDigits) : phoneDigits;
      let reward = await getActiveReward(baseUrl, serviceRoleKey, rewardPhone);
      if (!reward) {
        const issued = await callRewardsAdminRpc('loyalty_issue_reward', {
          p_phone: rewardPhone,
          p_name: safeText(name || latestOrder?.name || contact.display_name, 120),
          p_origin_order_id: latestOrder?.id ?? null,
          p_allow_without_purchase: true,
        });
        reward = issued?.reward || issued;
      }
      if (!reward || reward.status !== 'ACTIVE' || Date.parse(reward.expires_at) <= Date.now()) {
        return sendJson(res, 409, { error: 'Não há um benefício ativo e dentro da validade para preparar.' });
      }
      const customerName = safeText(name || reward.customer_name || contact.display_name, 120) || 'Cliente';
      const rawTemplateText = renderApprovedRewardsTemplate(template, customerName);
      const templateText = renderRewardsTemplatePreview(template, customerName);
      return sendJson(res, 200, {
        ok: true,
        draft: true,
        reward,
        template_text: templateText,
        preview_template_text: renderRewardsTemplatePreview(template, '__CRM_CUSTOMER_NAME__'),
        requires_custom_send: templateText !== rawTemplateText,
        template_name: template.name,
        template_diagnostics: template.templateDiagnostics,
        approved_template: true,
      });
    }

    const existingRequest = await findExistingRequest(baseUrl, serviceRoleKey, requestId);
    if (existingRequest) {
      if (existingRequest.delivery_status === 'failed') {
        return sendJson(res, 409, { error: 'Esta solicitação já foi recusada pela Meta. Corrija a causa e gere uma nova tentativa.', duplicate: true, message: existingRequest });
      }
      if (existingRequest.delivery_status === 'unknown') {
        return sendJson(res, 409, { error: 'O resultado desta solicitação é incerto. Confira o histórico antes de tentar novamente.', duplicate: true, message: existingRequest });
      }
      return sendJson(res, 200, { ok: true, duplicate: true, message: existingRequest });
    }

    if (type === 'text') {
      const rewardId = String(req.body?.reward_id || '');
      if (rewardId && (!contact.marketing_opt_in || contact.marketing_opt_out_at)) {
        return sendJson(res, 409, { error: 'Este contato não tem opt-in promocional ativo registrado no CRM.' });
      }
      return await sendTextMessage({ req: { ...req, res }, baseUrl, serviceRoleKey, connection, phone: phoneDigits, contact, text, requestId, rewardId: rewardId || null });
    }

    const template = await loadApprovedRewardsTemplate(connection);
    return await sendRewardsMessage({ req: { ...req, res }, baseUrl, serviceRoleKey, connection, phone: phoneDigits, contact, name, requestId, template, rewardId: String(req.body?.reward_id || '') || null });
  } catch (error) {
    console.error('[whatsapp-send] request failed', {
      status: error?.status || null,
      code: error?.code || null,
      message: error?.message || 'unknown',
    });
    const mapped = publicError(error);
    return sendJson(res, mapped.status, { error: mapped.message, code: mapped.code });
  }
}
