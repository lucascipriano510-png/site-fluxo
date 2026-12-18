import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';

process.env.SUPABASE_URL ||= 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'service-role-test-only';
const { default: webhookHandler, extractInboundMessages, extractMessageStatuses, extractOutboundEchoes, verifyChallenge, verifyMetaSignature } = await import('../api/meta/whatsapp/webhook.js');

const APP_SECRET = 'local-test-only';

function signature(raw) {
  return `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
}

test('verifica HMAC-SHA256 sobre os bytes originais e rejeita assinatura inválida', () => {
  const raw = Buffer.from('{"object":"whatsapp_business_account"}');
  assert.equal(verifyMetaSignature(raw, signature(raw), APP_SECRET), true);
  assert.equal(verifyMetaSignature(raw, signature(raw), 'wrong-secret'), false);
  assert.equal(verifyMetaSignature(raw, 'sha256=not-a-digest', APP_SECRET), false);
  assert.equal(verifyMetaSignature(Buffer.from('{}'), signature(raw), APP_SECRET), false);
});

test('responde challenge apenas com mode e verify token corretos', () => {
  const query = { 'hub.mode': 'subscribe', 'hub.verify_token': 'token-local', 'hub.challenge': '98765' };
  assert.equal(verifyChallenge(query, 'token-local'), '98765');
  assert.equal(verifyChallenge(query, 'wrong-token'), null);
  assert.equal(verifyChallenge({ ...query, 'hub.mode': 'unsubscribe' }, 'token-local'), null);
});

test('extrai mensagem recebida, telefone e referral, ignorando status e IDs duplicados depois', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '1234567890' },
      contacts: [{ wa_id: '5534999990000', profile: { name: 'Cliente de teste' } }],
      messages: [{
        from: '5534999990000', id: 'wamid.local.1', timestamp: '1795636800', type: 'text',
        text: { body: 'Olá, gostaria de saber o preço.' },
        referral: { source_type: 'ad', source_id: 'ad-test', ctwa_clid: 'click-test' },
      }],
      statuses: [{ id: 'wamid.outgoing', status: 'delivered' }],
    } }] }],
  };

  const messages = extractInboundMessages(payload);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].phone_digits, '5534999990000');
  assert.equal(messages[0].profile_name, 'Cliente de teste');
  assert.equal(messages[0].meta_message_id, 'wamid.local.1');
  assert.equal(messages[0].content, 'Olá, gostaria de saber o preço.');
  assert.equal(messages[0].referral.source_type, 'ad');
  assert.equal(messages[0].phone_number_id, '1234567890');
  const statuses = extractMessageStatuses(payload);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].meta_message_id, 'wamid.outgoing');
  assert.equal(statuses[0].delivery_status, 'delivered');
});

test('não interpreta status de entrega nem mensagem sem número como venda', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      statuses: [{ id: 'wamid.outgoing', status: 'delivered' }],
      messages: [{ id: 'wamid.no-phone', type: 'text', text: { body: 'Oi' } }],
    } }] }],
  };
  assert.deepEqual(extractInboundMessages(payload), []);
});

test('extrai echo de saída do WhatsApp Business App pelo telefone do destinatário', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      metadata: { phone_number_id: '1234567890' },
      contacts: [{ wa_id: '5534999990000', profile: { username: 'cliente_teste' } }],
      message_echoes: [{
        from: '5534000000000', to: '5534999990000', id: 'wamid.echo.local.1',
        timestamp: '1795636800', type: 'text', text: { body: 'Mensagem enviada no aplicativo.' },
      }],
    } }] }],
  };

  const echoes = extractOutboundEchoes(payload);
  assert.equal(echoes.length, 1);
  assert.equal(echoes[0].phone_digits, '5534999990000');
  assert.equal(echoes[0].profile_name, 'cliente_teste');
  assert.equal(echoes[0].meta_message_id, 'wamid.echo.local.1');
  assert.equal(echoes[0].message_type, 'text');
  assert.equal(echoes[0].content, 'Mensagem enviada no aplicativo.');
  assert.equal(echoes[0].phone_number_id, '1234567890');
  assert.deepEqual(extractInboundMessages(payload), []);
});

test('persiste mensagem inbound e envia callbacks de status ao RPC sem tratá-los como conversa', async () => {
  const raw = Buffer.from(JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      contacts: [{ wa_id: '5534999990000', profile: { name: 'Cliente sintético' } }],
      messages: [{ from: '5534999990000', id: 'wamid.persist.test', timestamp: '1795636800', type: 'text', text: { body: 'Teste local; não é uma venda.' } }],
      statuses: [
        { id: 'wamid.status.test', status: 'delivered' },
        {
          id: 'wamid.failure.test', status: 'failed', timestamp: '1795636810',
          errors: [{ code: 131049, title: 'Message not delivered', error_data: { details: 'Synthetic Meta delivery failure.' } }],
        },
      ],
    } }] }],
  }));
  const oldFetch = globalThis.fetch;
  const calls = [];
  process.env.META_APP_SECRET = APP_SECRET;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    const isContactLookup = String(url).includes('whatsapp_crm_contacts?select=id');
    return {
      ok: true,
      status: 200,
      json: async () => isContactLookup ? [{ id: '00000000-0000-4000-8000-000000000001', phone_digits: '5534999990000' }] : [],
    };
  };

  try {
    const req = Readable.from([raw]);
    req.method = 'POST';
    req.headers = { 'x-hub-signature-256': signature(raw) };
    req.url = '/api/meta/whatsapp/webhook';
    const result = { statusCode: null, payload: null };
    const res = {
      setHeader() { return this; },
      status(code) { result.statusCode = code; return this; },
      json(body) { result.payload = body; return this; },
      send(body) { result.payload = body; return this; },
    };

    await webhookHandler(req, res);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.payload, { ok: true, received: 1, stored: 1, statuses: 2 });
    const contactUpserts = calls.filter((call) => call.method === 'POST' && call.url.includes('whatsapp_crm_contacts?'));
    assert.equal(contactUpserts.length, 2);
    assert.equal(contactUpserts[0].body[0].phone_digits, '5534999990000');
    assert.equal(contactUpserts[1].body[0].display_name, 'Cliente sintético');
    const messageInsert = calls.find((call) => call.method === 'POST' && call.url.includes('whatsapp_crm_messages?'));
    assert.equal(messageInsert.body[0].meta_message_id, 'wamid.persist.test');
    assert.equal(messageInsert.body[0].direction, 'inbound');
    assert.equal(messageInsert.body[0].content, 'Teste local; não é uma venda.');
    const statusRpc = calls.find((call) => call.url.includes('/rpc/whatsapp_crm_record_message_status') && call.body?.p_status === 'delivered');
    assert.equal(statusRpc.method, 'POST');
    assert.equal(statusRpc.body.p_meta_message_id, 'wamid.status.test');
    assert.equal(statusRpc.body.p_status, 'delivered');
    const failedStatusRpc = calls.find((call) => call.url.includes('/rpc/whatsapp_crm_record_message_status') && call.body?.p_status === 'failed');
    assert.equal(failedStatusRpc.body.p_meta_message_id, 'wamid.failure.test');
    assert.equal(failedStatusRpc.body.p_error_code, '131049');
    assert.equal(failedStatusRpc.body.p_error_detail, 'Synthetic Meta delivery failure.');
    assert.equal(calls.some((call) => call.url.includes('orders')), false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('persiste echo como outbound sent e deduplica pelo WAMID usando apenas fixture local', async () => {
  const raw = Buffer.from(JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      metadata: { phone_number_id: '1234567890' },
      contacts: [{ wa_id: '5534999990000', profile: { name: 'Cliente eco sintético' } }],
      message_echoes: [{
        from: '5534000000000', to: '5534999990000', id: 'wamid.echo.persist.test',
        timestamp: '1795636800', type: 'text', text: { body: 'Enviado pelo Business App; fixture de teste.' },
      }],
    } }] }],
  }));
  const oldFetch = globalThis.fetch;
  const calls = [];
  process.env.META_APP_SECRET = APP_SECRET;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null, prefer: options.headers?.Prefer });
    const isContactLookup = String(url).includes('whatsapp_crm_contacts?select=id');
    return {
      ok: true,
      status: 200,
      json: async () => isContactLookup ? [{ id: '00000000-0000-4000-8000-000000000001', phone_digits: '5534999990000' }] : [],
    };
  };

  try {
    const req = Readable.from([raw]);
    req.method = 'POST';
    req.headers = { 'x-hub-signature-256': signature(raw) };
    req.url = '/api/meta/whatsapp/webhook';
    const result = { statusCode: null, payload: null };
    const res = {
      setHeader() { return this; },
      status(code) { result.statusCode = code; return this; },
      json(body) { result.payload = body; return this; },
      send(body) { result.payload = body; return this; },
    };

    await webhookHandler(req, res);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.payload, { ok: true, received: 1, stored: 1, statuses: 0 });
    const messageInsert = calls.find((call) => call.method === 'POST' && call.url.includes('whatsapp_crm_messages?'));
    assert.equal(messageInsert.body[0].meta_message_id, 'wamid.echo.persist.test');
    assert.equal(messageInsert.body[0].direction, 'outbound');
    assert.equal(messageInsert.body[0].delivery_status, 'sent');
    assert.equal(messageInsert.body[0].content, 'Enviado pelo Business App; fixture de teste.');
    assert.equal(messageInsert.prefer, 'resolution=ignore-duplicates,return=minimal');
    assert.equal(calls.some((call) => call.url.includes('/rpc/whatsapp_crm_record_message_status')), false);
    assert.equal(calls.some((call) => call.url.includes('/orders')), false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('código de confirmação NÃO é interceptado: cliente não manda código pra loja', async () => {
  // Correção 2026-12-18: a loja envia o código e o cliente digita no
  // site. Se ele responder o código no WhatsApp, é conversa normal —
  // persiste no CRM e a equipe/agente vê (nada é engolido).
  const raw = Buffer.from(JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      contacts: [{ wa_id: '5534999990000', profile: { name: 'Cliente sintético' } }],
      messages: [{ from: '5534999990000', id: 'wamid.codigo.test', timestamp: '1795636800', type: 'text', text: { body: '123456' } }],
    } }] }],
  }));
  const oldFetch = globalThis.fetch;
  const calls = [];
  process.env.META_APP_SECRET = APP_SECRET;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    const isContactLookup = String(url).includes('whatsapp_crm_contacts?select=id');
    return {
      ok: true,
      status: 200,
      json: async () => isContactLookup ? [{ id: '00000000-0000-4000-8000-000000000001', phone_digits: '5534999990000' }] : [],
    };
  };
  try {
    const req = Readable.from([raw]);
    req.method = 'POST';
    req.headers = { 'x-hub-signature-256': signature(raw) };
    req.url = '/api/meta/whatsapp/webhook';
    const result = { statusCode: null, payload: null };
    const res = {
      setHeader() { return this; },
      status(code) { result.statusCode = code; return this; },
      json(body) { result.payload = body; return this; },
      send(body) { result.payload = body; return this; },
    };
    await webhookHandler(req, res);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.payload, { ok: true, received: 1, stored: 1, statuses: 0 });
    const messageInsert = calls.find((call) => call.method === 'POST' && call.url.includes('whatsapp_crm_messages?'));
    assert.equal(messageInsert.body[0].content, '123456');
    assert.equal(messageInsert.body[0].direction, 'inbound');
    assert.equal(calls.some((call) => call.url.includes('site_phone_verifications')), false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});
