// Pós-pagamento (2026-12-18): kanban recebido/separado/pronto_retirada/
// enviado/entregue + notificações WhatsApp loja/cliente só dentro da
// janela de 24h. Cenários: textos profissionais, regra de transição
// (só pago avança além de recebido), assinatura interna, dispatcher
// idempotente (janela fechada não envia, duplicado não reenvia, recusa
// da Meta é terminal) e contrato da migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  FULFILLMENT_STAGES,
  buildCustomerPaymentText,
  buildCustomerStageText,
  buildStorePaymentText,
  decideFulfillmentTransition,
  dispatchOrderNotifications,
  formatBRL,
  isFulfillmentStage,
  orderNotificationSignature,
  storeAlertPhones,
  verifyOrderNotificationSignature,
} from '../server/orderNotifications.js';

const AGORA = Date.parse('2026-12-18T15:00:00Z');
const PEDIDO = {
  id: 42,
  order_number: '98846',
  name: 'Maria Silva',
  phone: '34999998888',
  items: [
    { id: 1, name: 'Camiseta Gucci', size: 'M', qty: 1, price: 119.9 },
    { id: 2, name: 'Calça jogador', size: '42', qty: 2, price: 169.9 },
  ],
  value: 459.7,
  payment_status: 'approved',
  payment_method: 'pix',
  payment_amount: 436.72,
  paid_at: '2026-12-18T14:55:00Z',
  fulfillment_status: 'recebido',
};

// ---------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------
test('alerta da loja: pedido, cliente, itens, valor pago no método e ação', () => {
  const texto = buildStorePaymentText(PEDIDO);
  assert.match(texto, /Pagamento aprovado — pedido #98846/);
  assert.match(texto, /Cliente: Maria Silva — \(34\) 99999-8888/);
  assert.match(texto, /1x Camiseta Gucci \(M\)/);
  assert.match(texto, /2x Calça jogador \(42\)/);
  assert.match(texto, /Valor pago: R\$\s?436,72 no Pix/);
  assert.match(texto, /separar as peças/);
  assert.match(texto, /Recebido → Separado/);
});

test('cliente: pagamento aprovado com itens e acompanhamento em Meus Pedidos', () => {
  const texto = buildCustomerPaymentText(PEDIDO);
  assert.match(texto, /Pagamento aprovado, Maria!/);
  assert.match(texto, /pedido #98846 está confirmado: R\$\s?436,72 no Pix/);
  assert.match(texto, /Meus Pedidos/);
  assert.match(texto, /retirada/);
});

test('cliente: texto próprio pra cada etapa do kanban, sem emoji', () => {
  for (const stage of FULFILLMENT_STAGES) {
    const texto = buildCustomerStageText(PEDIDO, stage);
    assert.ok(texto && texto.includes('#98846'), stage);
    assert.ok(!/\p{Extended_Pictographic}/u.test(texto), `emoji em ${stage}`);
  }
  assert.match(buildCustomerStageText(PEDIDO, 'separado'), /já foram separadas/);
  assert.match(buildCustomerStageText(PEDIDO, 'pronto_retirada'), /pronto pra retirada/);
  assert.match(buildCustomerStageText(PEDIDO, 'pronto_retirada'), /Orlando Rodrigues da Cunha, 2396/);
  assert.match(buildCustomerStageText(PEDIDO, 'enviado'), /foi enviado/);
  assert.match(buildCustomerStageText(PEDIDO, 'entregue'), /entregue/);
  assert.equal(buildCustomerStageText(PEDIDO, 'desconhecida'), null);
});

test('cartão vira "cartão de crédito" e valor cai pro value sem payment_amount', () => {
  const texto = buildCustomerPaymentText({
    ...PEDIDO, payment_method: 'card', payment_amount: null,
  });
  assert.match(texto, /R\$\s?459,70 no cartão de crédito/);
  assert.equal(formatBRL(1.9), 'R$\u00a01,90');
});

// ---------------------------------------------------------------------
// Transições / destinatários / assinatura
// ---------------------------------------------------------------------
test('só pedido pago avança além de recebido; mesma etapa é no-op', () => {
  assert.deepEqual(
    decideFulfillmentTransition({ paidAt: null, current: null, stage: 'recebido' }),
    { ok: true, noop: false },
  );
  assert.equal(
    decideFulfillmentTransition({ paidAt: null, current: 'recebido', stage: 'separado' }).error,
    'order_not_paid',
  );
  assert.deepEqual(
    decideFulfillmentTransition({ paidAt: PEDIDO.paid_at, current: 'recebido', stage: 'separado' }),
    { ok: true, noop: false },
  );
  assert.deepEqual(
    decideFulfillmentTransition({ paidAt: PEDIDO.paid_at, current: 'separado', stage: 'separado' }),
    { ok: true, noop: true },
  );
  assert.equal(
    decideFulfillmentTransition({ paidAt: PEDIDO.paid_at, current: null, stage: 'voando' }).error,
    'invalid_fulfillment_stage',
  );
  assert.ok(isFulfillmentStage('pronto_retirada'));
  assert.ok(!isFulfillmentStage(''));
});

test('PAYMENT_ALERT_WHATSAPP: lista com/sem 55, dedupe, lixo fora, default sem env', () => {
  assert.deepEqual(
    storeAlertPhones({ PAYMENT_ALERT_WHATSAPP: '34999998888, 5534988887777, lixo, 34999998888' }),
    ['5534999998888', '5534988887777'],
  );
  const padrao = storeAlertPhones({});
  assert.equal(padrao.length, 1);
  assert.match(padrao[0], /^55\d{11}$/);
  assert.deepEqual(storeAlertPhones({ PAYMENT_ALERT_WHATSAPP: 'lixo' }), padrao);
});

test('assinatura interna: válida, outro pedido/base/expirada recusam', () => {
  const base = 'segredo-de-teste';
  const signature = orderNotificationSignature({ base, timestamp: AGORA, orderId: '42' });
  const ok = (overrides = {}) => verifyOrderNotificationSignature({
    base, timestamp: AGORA, orderId: '42', signature, now: AGORA, ...overrides,
  });
  assert.ok(ok());
  assert.ok(!ok({ orderId: '43' }));
  assert.ok(!ok({ base: 'outra-base' }));
  assert.ok(!ok({ now: AGORA + 6 * 60_000 }));
  assert.ok(!ok({ signature: 'abcd' }));
});

// ---------------------------------------------------------------------
// Dispatcher com fakes (sem rede, sem Meta, sem banco)
// ---------------------------------------------------------------------
function fakeStore({ queued, order = PEDIDO, inboundAt, existing = {} }) {
  const state = {
    marked: [],
    pending: [],
    crmSent: [],
    crmFailed: [],
    existing: new Map(Object.entries(existing)),
  };
  return {
    state,
    getOrder: async () => order,
    listQueued: async () => queued,
    markNotification: async (id, changes) => {
      state.marked.push({ id, ...changes });
      return { id, status: changes.status };
    },
    findContact: async (phone55) => ({ id: `contato-${phone55}`, phone_digits: phone55 }),
    ensureContact: async (phone55) => ({ id: `contato-${phone55}`, phone_digits: phone55 }),
    lastInboundAt: async () => inboundAt,
    findExistingSend: async (key) => state.existing.get(key) || null,
    recordPending: async (values) => {
      state.pending.push(values);
      return { id: `msg-${state.pending.length}` };
    },
    markCrmSent: async (key, wamid) => state.crmSent.push({ key, wamid }),
    markCrmFailed: async (key, error, uncertain) => state.crmFailed.push({ key, uncertain }),
  };
}

const filaPagamento = () => ([
  { id: 1, order_id: 42, kind: 'store_payment', stage: null, channel: 'whatsapp', dedupe_key: 'order:42:store_payment', status: 'queued', attempts: 0 },
  { id: 2, order_id: 42, kind: 'customer_payment', stage: null, channel: 'whatsapp', dedupe_key: 'order:42:customer_payment', status: 'queued', attempts: 0 },
]);

test('janela aberta: loja e cliente recebem, fila vira sent, CRM idempotente', async () => {
  const store = fakeStore({
    queued: filaPagamento(),
    inboundAt: new Date(AGORA - 60_000).toISOString(),
  });
  const enviados = [];
  const result = await dispatchOrderNotifications(42, {
    store,
    now: AGORA,
    alertPhones: ['5534988887777'],
    getPhoneNumberId: async () => 'phone-number-id',
    sendText: async (to, text) => { enviados.push({ to, text }); return `wamid.${enviados.length}`; },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.results.map((r) => r.status), ['sent', 'sent']);
  assert.equal(enviados.length, 2);
  assert.match(enviados[0].text, /Pagamento aprovado — pedido #98846/);
  assert.match(enviados[1].text, /Pagamento aprovado, Maria!/);
  // idempotency_key do CRM = dedupe_key (loja ganha sufixo do número).
  assert.deepEqual(
    store.state.pending.map((p) => p.idempotencyKey),
    ['order:42:store_payment:5534988887777', 'order:42:customer_payment'],
  );
  assert.deepEqual(store.state.marked.map((m) => m.status), ['sent', 'sent']);
  assert.ok(store.state.marked.every((m) => m.sent_at));
});

test('janela fechada: nada é enviado e a fila vira skipped_window', async () => {
  const store = fakeStore({
    queued: filaPagamento(),
    inboundAt: new Date(AGORA - 25 * 3600_000).toISOString(),
  });
  let chamadas = 0;
  const result = await dispatchOrderNotifications(42, {
    store,
    now: AGORA,
    alertPhones: ['5534988887777'],
    sendText: async () => { chamadas += 1; return 'wamid.x'; },
  });
  assert.equal(chamadas, 0);
  assert.deepEqual(result.results.map((r) => r.status), ['skipped_window', 'skipped_window']);
  assert.equal(store.state.pending.length, 0);
});

test('sem fila: dispatch repetido (polling) não envia nada', async () => {
  const store = fakeStore({ queued: [], inboundAt: new Date(AGORA).toISOString() });
  const result = await dispatchOrderNotifications(42, {
    store, now: AGORA, sendText: async () => 'wamid.x',
  });
  assert.deepEqual(result, { ok: true, order_id: 42, results: [] });
});

test('envio já registrado no CRM: duplicado não reenvia, fila fecha sent', async () => {
  const store = fakeStore({
    queued: [filaPagamento()[1]],
    inboundAt: new Date(AGORA - 60_000).toISOString(),
    existing: { 'order:42:customer_payment': { id: 'msg-1', delivery_status: 'sent' } },
  });
  let chamadas = 0;
  const result = await dispatchOrderNotifications(42, {
    store, now: AGORA, sendText: async () => { chamadas += 1; return 'wamid.x'; },
  });
  assert.equal(chamadas, 0);
  assert.equal(result.results[0].status, 'sent');
  assert.equal(result.results[0].duplicate, true);
});

test('recusa anterior no CRM é terminal: não tenta de novo', async () => {
  const store = fakeStore({
    queued: [filaPagamento()[1]],
    inboundAt: new Date(AGORA - 60_000).toISOString(),
    existing: { 'order:42:customer_payment': { id: 'msg-1', delivery_status: 'failed' } },
  });
  const result = await dispatchOrderNotifications(42, {
    store, now: AGORA, sendText: async () => 'wamid.x',
  });
  assert.equal(result.results[0].status, 'failed');
  assert.equal(store.state.pending.length, 0);
});

test('etapa do kanban notifica o cliente uma vez por etapa (dedupe na chave)', async () => {
  const store = fakeStore({
    queued: [{
      id: 3, order_id: 42, kind: 'customer_fulfillment', stage: 'pronto_retirada',
      channel: 'whatsapp', dedupe_key: 'order:42:customer_fulfillment:pronto_retirada',
      status: 'queued', attempts: 0,
    }],
    inboundAt: new Date(AGORA - 60_000).toISOString(),
  });
  const enviados = [];
  const result = await dispatchOrderNotifications(42, {
    store,
    now: AGORA,
    getPhoneNumberId: async () => 'phone-number-id',
    sendText: async (to, text) => { enviados.push(text); return 'wamid.1'; },
  });
  assert.equal(result.results[0].status, 'sent');
  assert.match(enviados[0], /pronto pra retirada/);
  assert.equal(
    store.state.pending[0].idempotencyKey,
    'order:42:customer_fulfillment:pronto_retirada',
  );
});

test('loja com dois números: um fora da janela não bloqueia o outro', async () => {
  const store = fakeStore({
    queued: [filaPagamento()[0]],
    inboundAt: new Date(AGORA - 60_000).toISOString(),
  });
  // Primeiro destinatário nunca conversou (sem inbound), segundo sim.
  let chamadasInbound = 0;
  store.lastInboundAt = async () => {
    chamadasInbound += 1;
    return chamadasInbound === 1 ? null : new Date(AGORA - 60_000).toISOString();
  };
  const enviados = [];
  const result = await dispatchOrderNotifications(42, {
    store,
    now: AGORA,
    alertPhones: ['5534977776666', '5534988887777'],
    getPhoneNumberId: async () => 'phone-number-id',
    sendText: async (to) => { enviados.push(to); return 'wamid.1'; },
  });
  assert.deepEqual(enviados, ['5534988887777']);
  assert.equal(result.results[0].status, 'sent');
  assert.match(store.state.marked[0].last_error, /parcial/);
});

test('telefone do cliente inválido: failed sem chamar a Meta', async () => {
  const store = fakeStore({
    queued: [filaPagamento()[1]],
    order: { ...PEDIDO, phone: '123' },
    inboundAt: new Date(AGORA - 60_000).toISOString(),
  });
  let chamadas = 0;
  const result = await dispatchOrderNotifications(42, {
    store, now: AGORA, sendText: async () => { chamadas += 1; return 'wamid.x'; },
  });
  assert.equal(chamadas, 0);
  assert.equal(result.results[0].status, 'failed');
  assert.equal(result.results[0].detail, 'invalid_phone');
});

// ---------------------------------------------------------------------
// Contrato da migration (estático: sem banco neste ambiente)
// ---------------------------------------------------------------------
test('migration: colunas, fila idempotente, trigger, RPC e permissões', async () => {
  const sql = await readFile(
    new URL('../supabase/migrations/20261218_pos_pagamento_kanban.sql', import.meta.url),
    'utf8',
  );
  for (const coluna of [
    'fulfillment_status', 'separated_at', 'ready_at', 'shipped_at',
    'delivered_at', 'fulfillment_updated_at',
  ]) {
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${coluna}`), coluna);
  }
  assert.match(sql, /'recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue'/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.order_status_events/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.order_notifications/);
  assert.match(sql, /UNIQUE INDEX IF NOT EXISTS order_notifications_dedupe_uidx/);
  assert.match(sql, /'queued', 'sent', 'skipped_window', 'failed'/);
  assert.match(sql, /WHEN \(OLD\.paid_at IS NULL AND NEW\.paid_at IS NOT NULL\)/);
  assert.match(sql, /fluxo_enqueue_order_notification\(NEW\.id, 'store_payment'\)/);
  assert.match(sql, /fluxo_enqueue_order_notification\(NEW\.id, 'customer_payment'\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.fluxo_set_fulfillment/);
  assert.match(sql, /order_not_paid/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.fluxo_set_fulfillment\(bigint, text\) TO service_role/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.order_notifications FROM PUBLIC, anon, authenticated/);
  // Backfill não enfileira notificação retroativa.
  const backfill = sql.slice(sql.indexOf('6. Backfill'), sql.indexOf('7. RPC'));
  assert.ok(!backfill.includes('order_notifications'));
  assert.match(backfill, /paid_at IS NOT NULL/);
});
