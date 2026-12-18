// =====================================================================
// FLUXO OUTLET — Pós-pagamento: notificações de pedido (2026-12-18)
//
// A fila mora no banco (order_notifications, migration
// 20261218_pos_pagamento_kanban.sql): trigger do pagamento enfileira
// loja+cliente, RPC do kanban enfileira o cliente por etapa, sempre
// com dedupe_key único (order:<id>:<kind>[:<etapa>]).
//
// Este dispatcher é quem ENVIA, e só texto livre dentro da janela de
// 24h da Meta (última mensagem recebida daquele número no CRM).
// Fora da janela: marca skipped_window e NÃO envia nada — sem
// template novo, sem config Meta, dentro da regra. O cliente sempre
// vê o estado em Meus Pedidos; a loja vê no painel/kanban.
//
// Idempotência em camadas (webhook + polling de status + admin podem
// chamar ao mesmo tempo):
//   1. dedupe_key único na fila (uma linha por pedido+kind+etapa);
//   2. idempotency_key do CRM = dedupe_key (loja: dedupe_key:telefone,
//      porque pode haver mais de um destinatário da loja);
//   3. registro pendente no CRM ANTES de chamar a Meta — corrida cai
//      no índice único e o perdedor não envia.
// Falha/recusa da Meta e janela fechada são terminais (failed /
// skipped_window): não há reenvio automático, pra nunca duplicar.
// Quem precisar fala manual pelo CRM, vendo o histórico.
//
// Destinatário da loja: env PAYMENT_ALERT_WHATSAPP (lista separada por
// vírgula, com ou sem 55). Sem env, cai no número que já era o de
// teste do template de autenticação (AUTH_TEMPLATE_TEST_PHONE, que
// morava em api/meta/whatsapp/send.js e agora mora aqui).
// ATENÇÃO: o alerta pra loja também é texto livre — só sai se aquele
// número falou com o WhatsApp da loja nas últimas 24h.
//
// E-mail: NÃO há provedor configurado e nada é inventado aqui. O
// gancho futuro é enfileirar channel='email' na mesma tabela (o check
// já aceita) e tratar esse canal neste dispatcher quando existir
// provedor + env própria; até lá o canal entregue é WhatsApp.
// =====================================================================
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  crmStoreRequest,
  ensureContact,
  getContactByPhone,
  getCrmStoreConfig,
  linkMetaMessageId,
  updateMessage,
} from './whatsappCrmStore.js';
import {
  WhatsAppCloudError,
  loadConnectedWhatsApp,
  sendWhatsAppText,
} from './whatsappCloudApi.js';
import { canonicalPhoneBR, isWhatsAppWindowOpen } from './phoneVerification.js';

export const FULFILLMENT_STAGES = [
  'recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue',
];

export function isFulfillmentStage(value) {
  return FULFILLMENT_STAGES.includes(String(value || ''));
}

// Espelho puro da regra da RPC fluxo_set_fulfillment (a RPC é a
// autoridade; isto existe pra teste e pré-validação sem banco).
export function decideFulfillmentTransition({ paidAt, current, stage }) {
  if (!isFulfillmentStage(stage)) return { ok: false, error: 'invalid_fulfillment_stage' };
  if (stage !== 'recebido' && !paidAt) return { ok: false, error: 'order_not_paid' };
  if ((current || null) === stage) return { ok: true, noop: true };
  return { ok: true, noop: false };
}

// Número da loja que já existia no código como AUTH_TEMPLATE_TEST_PHONE.
export const DEFAULT_PAYMENT_ALERT_WHATSAPP = '5534998827471';

// Lista de destinatários da loja em forma 55+DDD+número, sem duplicar
// e descartando lixo. Env vazia/ausente = número padrão acima.
export function storeAlertPhones(env = process.env) {
  const raw = String(env?.PAYMENT_ALERT_WHATSAPP || '').trim();
  const source = raw ? raw.split(',') : [DEFAULT_PAYMENT_ALERT_WHATSAPP];
  const out = [];
  for (const part of source) {
    const canon = canonicalPhoneBR(part);
    if (canon.length < 10 || canon.length > 11) continue;
    const phone55 = `55${canon}`;
    if (!out.includes(phone55)) out.push(phone55);
  }
  return out.length ? out : [`55${canonicalPhoneBR(DEFAULT_PAYMENT_ALERT_WHATSAPP)}`];
}

// ---------------------------------------------------------------------
// Textos (pt-BR, profissionais, sem emoji — voz da equipe)
// ---------------------------------------------------------------------
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function formatBRL(value) {
  const n = Number(value);
  return BRL.format(Number.isFinite(n) ? n : 0);
}

export function paymentMethodLabel(method) {
  if (method === 'pix') return 'Pix';
  if (method === 'card') return 'cartão de crédito';
  return 'pagamento online';
}

export function formatPhoneBR(value) {
  const canon = canonicalPhoneBR(value);
  if (canon.length === 11) return `(${canon.slice(0, 2)}) ${canon.slice(2, 7)}-${canon.slice(7)}`;
  if (canon.length === 10) return `(${canon.slice(0, 2)}) ${canon.slice(2, 6)}-${canon.slice(6)}`;
  return String(value || '').trim();
}

function parseItems(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function orderItemsLines(items, { max = 20, withPrice = false } = {}) {
  const list = parseItems(items);
  const lines = list.slice(0, max).map((item) => {
    const qty = Math.max(1, Number(item?.qty ?? item?.quantity ?? 1) || 1);
    const name = String(item?.name || 'Produto').trim().slice(0, 120) || 'Produto';
    const size = String(item?.size || '').trim();
    const price = withPrice && Number(item?.price) > 0
      ? ` — ${formatBRL(Number(item.price) * qty)}`
      : '';
    return `• ${qty}x ${name}${size && size !== 'U' ? ` (${size})` : ''}${price}`;
  });
  if (list.length > max) lines.push(`• …e mais ${list.length - max} item(ns)`);
  return lines;
}

function orderLabel(order) {
  return `#${String(order?.order_number || order?.id || '').trim()}`;
}

function paidAmount(order) {
  const amount = Number(order?.payment_amount);
  return Number.isFinite(amount) && amount > 0 ? amount : Number(order?.value) || 0;
}

function firstName(order) {
  const name = String(order?.name || '').trim().split(/\s+/)[0];
  return name || 'cliente';
}

// Alerta interno: a equipe precisa saber o que separar e de quem é.
export function buildStorePaymentText(order) {
  const lines = [
    `Pagamento aprovado — pedido ${orderLabel(order)}`,
    `Cliente: ${String(order?.name || 'Cliente').trim()} — ${formatPhoneBR(order?.phone)}`,
    'Itens:',
    ...orderItemsLines(order?.items, { withPrice: true }),
    `Valor pago: ${formatBRL(paidAmount(order))} no ${paymentMethodLabel(order?.payment_method)}`,
    'Ação: separar as peças e mover o pedido no painel (Recebido → Separado).',
  ];
  return lines.join('\n');
}

export function buildCustomerPaymentText(order) {
  const lines = [
    `Pagamento aprovado, ${firstName(order)}! Seu pedido ${orderLabel(order)} está confirmado: ${formatBRL(paidAmount(order))} no ${paymentMethodLabel(order?.payment_method)}.`,
    'Itens:',
    ...orderItemsLines(order?.items),
    'A loja já recebeu e vai separar suas peças pra retirada. Você acompanha cada etapa em Meus Pedidos no site: www.fluxooutlet.com.br',
    'Qualquer dúvida, chama a gente por aqui.',
  ];
  return lines.join('\n');
}

const CUSTOMER_STAGE_TEXTS = {
  recebido: (order) =>
    `Recebemos seu pedido ${orderLabel(order)}, ${firstName(order)}. A loja vai conferir e separar suas peças — você acompanha em Meus Pedidos no site: www.fluxooutlet.com.br`,
  separado: (order) =>
    `Suas peças do pedido ${orderLabel(order)} já foram separadas, ${firstName(order)}. Avisamos por aqui quando estiver tudo pronto. Acompanhe em Meus Pedidos no site: www.fluxooutlet.com.br`,
  pronto_retirada: (order) =>
    `Pedido ${orderLabel(order)} pronto pra retirada, ${firstName(order)}! É só passar na loja: Orlando Rodrigues da Cunha, 2396 - Abadia, Uberaba. Mostra o número do pedido na chegada.`,
  enviado: (order) =>
    `Seu pedido ${orderLabel(order)} foi enviado, ${firstName(order)}. Qualquer dúvida sobre a entrega, chama a gente por aqui. Acompanhe em Meus Pedidos no site: www.fluxooutlet.com.br`,
  entregue: (order) =>
    `Pedido ${orderLabel(order)} entregue, ${firstName(order)}. Obrigado pela compra! Se precisar de qualquer coisa com as peças, chama a gente por aqui.`,
};

export function buildCustomerStageText(order, stage) {
  const build = CUSTOMER_STAGE_TEXTS[stage];
  return build ? build(order) : null;
}

export function buildNotificationText(order, notification) {
  if (notification?.kind === 'store_payment') return buildStorePaymentText(order);
  if (notification?.kind === 'customer_payment') return buildCustomerPaymentText(order);
  if (notification?.kind === 'customer_fulfillment') {
    return buildCustomerStageText(order, notification.stage);
  }
  return null;
}

// ---------------------------------------------------------------------
// Assinatura interna Edge Function -> api/meta/whatsapp/send.js
// (modo order-notification). Mesmo desenho do verification-code:
// HMAC com chave derivada da base compartilhada, cobre timestamp +
// order_id, vale 5 min. O corpo NÃO carrega texto nem telefone —
// quem monta a mensagem é este módulo, a partir da fila no banco.
// Espelho em supabase/functions/mercado-pago/index.ts — mudou aqui,
// muda lá.
// ---------------------------------------------------------------------
const SIGNATURE_LABEL = 'order-notification-send-v1';

export function orderNotificationSignature({ base, timestamp, orderId }) {
  const key = createHash('sha256').update(`${base}::${SIGNATURE_LABEL}`).digest();
  return createHmac('sha256', key).update(`${timestamp}.${orderId}`).digest('hex');
}

export function verifyOrderNotificationSignature({
  base, timestamp, orderId, signature, now = Date.now(),
}) {
  const ts = Number(timestamp);
  if (!base || !Number.isFinite(ts)) return false;
  if (Math.abs(now - ts) > 5 * 60_000) return false;
  const expected = orderNotificationSignature({ base, timestamp: ts, orderId });
  const a = Buffer.from(String(signature || ''), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------
const ORDER_SELECT =
  'id,order_number,name,phone,items,value,payment_status,payment_method,' +
  'payment_amount,paid_at,fulfillment_status';

function defaultStore() {
  const { baseUrl, serviceRoleKey } = getCrmStoreConfig();
  const req = (table, options) => crmStoreRequest(baseUrl, serviceRoleKey, table, options);
  return {
    async getOrder(orderId) {
      const { data } = await req('orders', {
        params: { select: ORDER_SELECT, id: `eq.${orderId}`, limit: 1 },
      });
      return data?.[0] || null;
    },
    async listQueued(orderId) {
      const { data } = await req('order_notifications', {
        params: {
          select: 'id,order_id,kind,stage,channel,dedupe_key,status,attempts,created_at',
          order_id: `eq.${orderId}`,
          status: 'eq.queued',
          order: 'created_at.asc,id.asc',
          limit: 50,
        },
      });
      return data || [];
    },
    async markNotification(id, changes) {
      // Só sai de queued uma vez: se outro dispatcher já resolveu,
      // este PATCH não casa linha nenhuma e devolve null.
      const { data } = await req('order_notifications', {
        method: 'PATCH',
        params: { id: `eq.${id}`, status: 'eq.queued', select: 'id,status' },
        body: changes,
        prefer: 'return=representation',
      });
      return data?.[0] || null;
    },
    findContact: (phone55) => getContactByPhone(baseUrl, serviceRoleKey, phone55),
    ensureContact: (phone55, name) => ensureContact(baseUrl, serviceRoleKey, phone55, name),
    async lastInboundAt(contactId) {
      const { data } = await req('whatsapp_crm_messages', {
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
    async findExistingSend(idempotencyKey) {
      const { data } = await req('whatsapp_crm_messages', {
        params: {
          select: 'id,delivery_status',
          idempotency_key: `eq.${idempotencyKey}`,
          limit: 1,
        },
      });
      return data?.[0] || null;
    },
    async recordPending({ contactId, idempotencyKey, phoneNumberId, text }) {
      const { data } = await req('whatsapp_crm_messages', {
        method: 'POST',
        params: { select: 'id,delivery_status,idempotency_key' },
        body: {
          contact_id: contactId,
          idempotency_key: idempotencyKey,
          direction: 'outbound',
          message_type: 'text',
          content: text,
          message_at: new Date().toISOString(),
          phone_number_id: phoneNumberId,
          delivery_status: 'pending',
        },
        prefer: 'return=representation',
      });
      return data?.[0] || null;
    },
    async markCrmSent(idempotencyKey, wamid) {
      await linkMetaMessageId(baseUrl, serviceRoleKey, idempotencyKey, wamid);
      await updateMessage(baseUrl, serviceRoleKey, idempotencyKey, {
        delivery_status: 'sent',
        delivery_status_at: new Date().toISOString(),
      });
    },
    markCrmFailed: (idempotencyKey, error, uncertain) => updateMessage(
      baseUrl, serviceRoleKey, idempotencyKey, {
        delivery_status: uncertain ? 'unknown' : 'failed',
        delivery_status_at: new Date().toISOString(),
        error_code: error?.code ? String(error.code).slice(0, 80) : null,
        error_detail: uncertain
          ? 'Resultado do envio da notificação do pedido é incerto; confira antes de repetir.'
          : 'Envio da notificação do pedido recusado pela Meta.',
      },
    ),
  };
}

function defaultSender() {
  let connectionPromise = null;
  const getConnection = () => {
    if (!connectionPromise) connectionPromise = loadConnectedWhatsApp();
    return connectionPromise;
  };
  return {
    getPhoneNumberId: async () => (await getConnection()).phoneNumberId,
    sendText: async (phone55, text) => {
      const payload = await sendWhatsAppText(await getConnection(), { to: phone55, text });
      const id = payload?.messages?.[0]?.id;
      return typeof id === 'string' && id.length <= 255 ? id : '';
    },
  };
}

// Um destinatário. Retorna { outcome, detail?, duplicate? } com
// outcome ∈ sent | skipped_window | failed | in_progress.
async function notifyRecipient({
  store, sendText, getPhoneNumberId, phone55, displayName, text, idempotencyKey, now,
}) {
  const existing = await store.findExistingSend(idempotencyKey);
  if (existing) {
    if (['sent', 'delivered', 'read'].includes(existing.delivery_status)) {
      return { outcome: 'sent', duplicate: true };
    }
    if (existing.delivery_status === 'pending') return { outcome: 'in_progress' };
    // failed/unknown de tentativa anterior: terminal, nunca reenvia
    // (o resultado pode ter chegado; duplicar é pior que faltar).
    return { outcome: 'failed', detail: `previous_${existing.delivery_status || 'failed'}` };
  }

  let contact = await store.findContact(phone55);
  const lastInboundAt = contact ? await store.lastInboundAt(contact.id) : null;
  if (!isWhatsAppWindowOpen({ lastInboundAt, now })) {
    // Regra da Meta: texto livre só dentro de 24h. Sem conversa
    // recente (ou nunca conversou) não sai nada.
    return { outcome: 'skipped_window', detail: 'window_closed' };
  }
  if (!contact) contact = await store.ensureContact(phone55, displayName);
  if (!contact?.id) return { outcome: 'failed', detail: 'contact_unavailable' };

  let pending;
  try {
    pending = await store.recordPending({
      contactId: contact.id,
      idempotencyKey,
      phoneNumberId: await getPhoneNumberId(),
      text,
    });
  } catch (error) {
    if (String(error?.code || '').includes('23505')) {
      // Corrida: ou outro dispatcher registrou ESTE envio (idempotency
      // único), ou há outro texto pendente pro contato (índice de um
      // pendente por contato). Nos dois casos, não enviar agora; a
      // linha continua queued e o próximo dispatch reconcilia.
      return { outcome: 'in_progress', detail: 'send_pending' };
    }
    throw error;
  }
  if (!pending?.id) return { outcome: 'failed', detail: 'crm_record_failed' };

  try {
    const wamid = await sendText(phone55, text);
    if (!wamid) throw new Error('meta_no_message_id');
    // Meta aceitou: falha ao carimbar o CRM não desfaz o envio.
    await store.markCrmSent(idempotencyKey, wamid).catch(() => null);
    return { outcome: 'sent' };
  } catch (error) {
    const refused = error instanceof WhatsAppCloudError;
    await store.markCrmFailed(idempotencyKey, error, !refused).catch(() => null);
    return {
      outcome: 'failed',
      detail: refused ? 'meta_refused' : 'uncertain',
      error: String(error?.message || error || '').slice(0, 300),
    };
  }
}

async function processNotification({
  store, sendText, getPhoneNumberId, order, notification, alertPhones, now,
}) {
  const text = buildNotificationText(order, notification);
  const base = {
    id: notification.id,
    kind: notification.kind,
    stage: notification.stage || null,
  };
  if (!text) {
    await store.markNotification(notification.id, {
      status: 'failed',
      attempts: Number(notification.attempts || 0) + 1,
      last_error: 'kind/etapa sem texto conhecido',
      updated_at: new Date(now).toISOString(),
    }).catch(() => null);
    return { ...base, status: 'failed', detail: 'unknown_kind' };
  }

  const isStore = notification.kind === 'store_payment';
  let recipients;
  if (isStore) {
    recipients = alertPhones.map((phone55) => ({
      phone55,
      displayName: 'Fluxo Outlet (alerta)',
      // Um registro no CRM por destinatário da loja.
      idempotencyKey: `${notification.dedupe_key}:${phone55}`,
    }));
  } else {
    const canon = canonicalPhoneBR(order.phone);
    if (canon.length < 10 || canon.length > 11) {
      await store.markNotification(notification.id, {
        status: 'failed',
        attempts: Number(notification.attempts || 0) + 1,
        last_error: 'telefone do cliente inválido no pedido',
        updated_at: new Date(now).toISOString(),
      }).catch(() => null);
      return { ...base, status: 'failed', detail: 'invalid_phone' };
    }
    recipients = [{
      phone55: `55${canon}`,
      displayName: String(order.name || '').trim(),
      idempotencyKey: notification.dedupe_key,
    }];
  }
  if (!recipients.length) {
    await store.markNotification(notification.id, {
      status: 'failed',
      attempts: Number(notification.attempts || 0) + 1,
      last_error: 'sem destinatário configurado',
      updated_at: new Date(now).toISOString(),
    }).catch(() => null);
    return { ...base, status: 'failed', detail: 'no_recipient' };
  }

  const outcomes = [];
  for (const recipient of recipients) {
    outcomes.push(await notifyRecipient({
      store, sendText, getPhoneNumberId, text, now, ...recipient,
    }));
  }

  // Agrega os destinatários numa linha só da fila: sent se alguém
  // recebeu; in_progress mantém queued pro próximo dispatch; senão
  // skipped_window só quando TODOS estavam fora da janela.
  let status;
  if (outcomes.some((o) => o.outcome === 'sent')) status = 'sent';
  else if (outcomes.some((o) => o.outcome === 'in_progress')) status = 'queued';
  else if (outcomes.every((o) => o.outcome === 'skipped_window')) status = 'skipped_window';
  else status = 'failed';

  const detail = outcomes.map((o) => o.detail).filter(Boolean).join(',') || null;
  if (status !== 'queued') {
    const errors = outcomes.map((o) => o.error).filter(Boolean);
    await store.markNotification(notification.id, {
      status,
      attempts: Number(notification.attempts || 0) + 1,
      last_error: status === 'sent'
        ? (detail ? `parcial: ${detail}`.slice(0, 500) : null)
        : [detail, ...errors].filter(Boolean).join(' — ').slice(0, 500) || null,
      ...(status === 'sent' ? { sent_at: new Date(now).toISOString() } : {}),
      updated_at: new Date(now).toISOString(),
    }).catch(() => null);
  }

  return {
    ...base,
    status,
    ...(outcomes.some((o) => o.duplicate) ? { duplicate: true } : {}),
    ...(detail ? { detail } : {}),
  };
}

// Despacha tudo que está queued pra UM pedido, em ordem. Chamadores:
// webhook/reconciliação do Mercado Pago (via send.js assinado) e
// PATCH do kanban no admin. Idempotente: chamar de novo sem fila nova
// devolve results vazio e não envia nada.
export async function dispatchOrderNotifications(orderId, deps = {}) {
  const id = String(orderId || '').trim();
  if (!/^[1-9]\d{0,18}$/.test(id)) return { ok: false, error: 'invalid_order_id', results: [] };

  const store = deps.store || defaultStore();
  const sender = deps.sendText ? null : defaultSender();
  const sendText = deps.sendText || sender.sendText;
  const getPhoneNumberId = deps.getPhoneNumberId || sender?.getPhoneNumberId || (async () => null);
  const now = deps.now ?? Date.now();
  const alertPhones = deps.alertPhones || storeAlertPhones(deps.env || process.env);

  const queued = await store.listQueued(id);
  if (!queued.length) return { ok: true, order_id: Number(id), results: [] };

  const order = await store.getOrder(id);
  if (!order) return { ok: false, error: 'order_not_found', results: [] };

  const results = [];
  for (const notification of queued) {
    if (notification.channel && notification.channel !== 'whatsapp') {
      // Gancho de e-mail futuro: sem provedor, não finge que enviou.
      results.push({
        id: notification.id, kind: notification.kind,
        stage: notification.stage || null, status: 'queued', detail: 'channel_not_configured',
      });
      continue;
    }
    results.push(await processNotification({
      store, sendText, getPhoneNumberId, order, notification, alertPhones, now,
    }));
  }
  return { ok: true, order_id: Number(id), results };
}
