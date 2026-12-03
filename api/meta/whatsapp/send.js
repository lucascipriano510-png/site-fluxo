import { requireMetaAdmin, getServerSupabaseConfig, sendJson } from '../../../server/whatsappAdmin.js';
import {
  WhatsAppCloudError,
  loadApprovedRewardsTemplate,
  loadConnectedWhatsApp,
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

const COMPLETED_ORDER_STATUSES = '(CONCLUÍDO,CONCLUIDO,CONFIRMED)';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WINDOW_MS = 24 * 60 * 60 * 1000;

function getBearer(req) {
  const value = String(req.headers.authorization || '');
  return value.startsWith('Bearer ') ? value : '';
}

async function callAuthenticatedRpc(req, functionName, args) {
  const { url, anonKey } = getServerSupabaseConfig();
  const bearer = getBearer(req);
  if (!url || !anonKey || !bearer) throw new Error('Não foi possível validar a sessão administrativa.');
  const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/${functionName}`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: bearer,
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

async function findExistingRewardSend(baseUrl, serviceRoleKey, rewardId) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    params: {
      select: 'id,meta_message_id,delivery_status,delivery_status_at,content,reward_id',
      reward_id: `eq.${rewardId}`,
      direction: 'eq.outbound',
      delivery_status: 'in.(pending,sent,delivered,read,unknown)',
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
  let reward = null;
  let purchaseCount = 0;
  let previousSend = null;

  if (latestOrder) {
    const orderPhone = digits(latestOrder.phone);
    reward = await getActiveReward(baseUrl, serviceRoleKey, orderPhone);
    let origin = latestOrder;
    if (reward?.origin_order_id) {
      const originOrder = await crmStoreRequest(baseUrl, serviceRoleKey, 'orders', {
        params: { select: 'id,phone_digits,created_at', id: `eq.${reward.origin_order_id}`, limit: 1 },
      });
      origin = originOrder.data?.[0] || null;
    }
    if (origin?.phone_digits && origin?.created_at) {
      purchaseCount = await getCompletedPurchaseCountThroughOrigin(baseUrl, serviceRoleKey, origin.phone_digits, origin.created_at);
    }
    if (reward?.id) previousSend = await findExistingRewardSend(baseUrl, serviceRoleKey, reward.id);
  }

  let templateReady = false;
  let templateError = '';
  try {
    await loadApprovedRewardsTemplate(connection);
    templateReady = true;
  } catch (error) {
    templateError = error instanceof WhatsAppCloudError
      ? `${error.code || 'meta_template'}: ${error.message}`
      : error?.message || 'Não foi possível validar o template aprovado.';
  }

  const blockers = [];
  if (!contact) blockers.push('Contato não encontrado no CRM.');
  else if (!contact.marketing_opt_in || contact.marketing_opt_out_at) blockers.push('Falta opt-in promocional ativo registrado no CRM.');
  if (!latestOrder) blockers.push('Não há compra concluída vinculada a este telefone.');
  else if (purchaseCount < 2) blockers.push('É necessária a primeira recompra: duas compras concluídas no histórico.');
  if (previousSend) blockers.push('Este benefício já tem uma tentativa/envio registrado; o CRM bloqueia duplicidade.');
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
      previous_send: Boolean(previousSend),
      approved_template: templateReady,
    },
    blockers,
  };
}

function discountSummary(reward) {
  const cap = reward.max_discount == null ? '' : ` (limite de R$ ${Number(reward.max_discount).toFixed(2).replace('.', ',')})`;
  return `FLUXO Rewards · ${Number(reward.discount_percent)}% OFF${cap} · código ${reward.code} · válido até ${new Date(reward.expires_at).toLocaleDateString('pt-BR')}`;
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

async function sendTextMessage({ req, baseUrl, serviceRoleKey, connection, phone, contact, text, requestId }) {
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

async function sendRewardsMessage({ req, baseUrl, serviceRoleKey, connection, phone, contact, name, requestId, template }) {
  if (!contact.marketing_opt_in || contact.marketing_opt_out_at) {
    return sendJson(req.res, 409, { error: 'Este contato ainda não tem opt-in promocional registrado no CRM.' });
  }
  const latestOrder = await getLatestCompletedOrder(baseUrl, serviceRoleKey, phone);
  if (!latestOrder) return sendJson(req.res, 409, { error: 'Não encontrei uma compra concluída associada a este telefone.' });

  const rawOrderPhone = digits(latestOrder.phone);
  const activeReward = await getActiveReward(baseUrl, serviceRoleKey, rawOrderPhone);
  let reward = activeReward;
  if (reward) {
    const originOrder = await crmStoreRequest(baseUrl, serviceRoleKey, 'orders', {
      params: { select: 'id,phone_digits,created_at', id: `eq.${reward.origin_order_id}`, limit: 1 },
    });
    const origin = originOrder.data?.[0];
    const count = origin
      ? await getCompletedPurchaseCountThroughOrigin(baseUrl, serviceRoleKey, origin.phone_digits, origin.created_at)
      : 0;
    if (count < 2) return sendJson(req.res, 409, { error: 'Há um benefício legado originado antes da primeira recompra. Ele não será enviado; revise-o no FLUXO Rewards.' });
  } else {
    try {
      const issued = await callAuthenticatedRpc(req, 'loyalty_issue_reward', {
        p_phone: rawOrderPhone,
        p_name: safeText(name || latestOrder.name || contact.display_name, 120),
        p_origin_order_id: latestOrder.id,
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
  const previousSend = await findExistingRewardSend(baseUrl, serviceRoleKey, reward.id);
  if (previousSend) return sendJson(req.res, 409, { error: 'Este benefício já tem um envio registrado; nenhum duplicado foi enviado.', message: previousSend, reward });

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
      content: discountSummary(reward),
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
      name: safeText(name || reward.customer_name || contact.display_name || latestOrder.name, 120) || 'Cliente',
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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (!['GET', 'POST'].includes(req.method)) return sendJson(res, 405, { error: 'Method not allowed.' });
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
  if (!['text', 'reward'].includes(type)) return sendJson(res, 400, { error: 'Tipo de mensagem inválido.' });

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
      return await sendTextMessage({ req: { ...req, res }, baseUrl, serviceRoleKey, connection, phone: phoneDigits, contact, text, requestId });
    }

    const template = await loadApprovedRewardsTemplate(connection);
    return await sendRewardsMessage({ req: { ...req, res }, baseUrl, serviceRoleKey, connection, phone: phoneDigits, contact, name, requestId, template });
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
