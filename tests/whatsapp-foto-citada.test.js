import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';

// Caso Freitas 19/12: cliente citou fotos ("Quanto fica essa blusa" /
// "E essa bermuda") e o CRM guardou só o texto, sem qual foto foi
// citada -> venda R$169,80 sem SKU, sem baixa. Fixtures sintéticas.
process.env.SUPABASE_URL ||= 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'service-role-test-only';
const { default: webhookHandler, extractInboundMessages, extractOutboundEchoes, extractMessageContext } =
  await import('../api/meta/whatsapp/webhook.js');
const { buildOutboundContent } = await import('../api/meta/whatsapp/agent-send.js');
const { resolveQuoted } = await import('../api/meta/whatsapp/crm.js');

const APP_SECRET = 'local-test-only';
const signature = (raw) => `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;

function inboundPayload(message) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '1234567890' },
      contacts: [{ wa_id: '5534999990000', profile: { name: 'Cliente sintético' } }],
      messages: [message],
    } }] }],
  };
}

test('citação de foto: context.id vira quoted_message_id + marcador no conteúdo', () => {
  const [msg] = extractInboundMessages(inboundPayload({
    from: '5534999990000', id: 'wamid.in.cita.1', timestamp: '1795636800', type: 'text',
    text: { body: 'Quanto fica essa blusa' },
    context: { from: '5534000000000', id: 'wamid.out.foto.blusa' },
  }));
  assert.equal(msg.quoted_message_id, 'wamid.out.foto.blusa');
  assert.equal(msg.content, '[citou mensagem id=wamid.out.foto.blusa]\nQuanto fica essa blusa');
});

test('pergunta de catálogo: referred_product vira marcador com retailer_id', () => {
  const [msg] = extractInboundMessages(inboundPayload({
    from: '5534999990000', id: 'wamid.in.catalogo.1', timestamp: '1795636800', type: 'text',
    text: { body: 'Tem essa no G?' },
    context: {
      from: '5534000000000', id: 'wamid.out.catalogo',
      referred_product: { catalog_id: 'cat-1', product_retailer_id: '0123' },
    },
  }));
  assert.equal(msg.quoted_message_id, 'wamid.out.catalogo');
  assert.match(msg.content, /\[produto do catálogo catalog_id=cat-1 retailer_id=0123\]/);
  assert.match(msg.content, /Tem essa no G\?/);
});

test('sem context: nada muda (quoted null, conteúdo intacto)', () => {
  const [msg] = extractInboundMessages(inboundPayload({
    from: '5534999990000', id: 'wamid.in.sem.1', timestamp: '1795636800', type: 'text',
    text: { body: 'Oi' },
  }));
  assert.equal(msg.quoted_message_id, null);
  assert.equal(msg.content, 'Oi');
  assert.deepEqual(extractMessageContext({}), { quoted_message_id: null, referred_product: null });
  assert.deepEqual(extractMessageContext({ context: { forwarded: true } }),
    { quoted_message_id: null, referred_product: null });
});

test('echo de foto da equipe COM id de mídia: marcador baixável + legenda', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      metadata: { phone_number_id: '1234567890' },
      contacts: [{ wa_id: '5534999990000', profile: { name: 'Cliente sintético' } }],
      message_echoes: [{
        from: '5534000000000', to: '5534999990000', id: 'wamid.echo.foto.1',
        timestamp: '1795636800', type: 'image',
        image: { id: '987654321', mime_type: 'image/jpeg', caption: 'Essa aqui' },
      }],
    } }] }],
  };
  const [echo] = extractOutboundEchoes(payload);
  assert.equal(echo.content, '[mídia image id=987654321 mime=image/jpeg]\nEssa aqui');
});

test('echo de foto da equipe SEM id nem legenda: rótulo honesto, sem inventar', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      contacts: [{ wa_id: '5534999990000' }],
      message_echoes: [{
        from: '5534000000000', to: '5534999990000', id: 'wamid.echo.foto.2',
        timestamp: '1795636800', type: 'image', image: {},
      }],
    } }] }],
  };
  const [echo] = extractOutboundEchoes(payload);
  assert.equal(echo.content, '[Imagem enviada pelo WhatsApp Business App]');
  assert.equal(echo.quoted_message_id, null);
});

test('foto do agente guarda URL + legenda no CRM (cliente só vê a legenda)', () => {
  assert.equal(
    buildOutboundContent({ imageUrl: 'https://exemplo.test/foto-0123.jpg', caption: 'Camisa X preta G — R$ 119,90' }),
    '[foto url=https://exemplo.test/foto-0123.jpg]\nCamisa X preta G — R$ 119,90',
  );
  assert.equal(buildOutboundContent({ imageUrl: 'https://exemplo.test/a.jpg' }), '[foto url=https://exemplo.test/a.jpg]');
  assert.equal(buildOutboundContent({ text: 'Oi' }), 'Oi');
});

test('resolveQuoted: citação resolve pra foto do agente; fora da janela = unresolved', () => {
  const messages = resolveQuoted([
    { meta_message_id: 'wamid.out.foto.blusa', direction: 'outbound', message_type: 'image',
      content: '[foto url=https://exemplo.test/blusa.jpg]\nBlusa Y G — R$ 89,90' },
    { meta_message_id: 'wamid.in.1', direction: 'inbound', message_type: 'text',
      content: '[citou mensagem id=wamid.out.foto.blusa]\nQuanto fica essa blusa' },
    { meta_message_id: 'wamid.in.2', direction: 'inbound', message_type: 'text',
      content: '[citou mensagem id=wamid.que.nao.esta.aqui]\nE essa bermuda' },
    { meta_message_id: 'wamid.in.3', direction: 'inbound', message_type: 'text', content: 'Oi' },
  ]);
  assert.equal(messages[1].quoted.message_type, 'image');
  assert.match(messages[1].quoted.content, /foto url=https:\/\/exemplo\.test\/blusa\.jpg/);
  assert.deepEqual(messages[2].quoted, { meta_message_id: 'wamid.que.nao.esta.aqui', unresolved: true });
  assert.equal(messages[3].quoted, undefined);
});

async function postWebhook(payload, fetchImpl) {
  const raw = Buffer.from(JSON.stringify(payload));
  const oldFetch = globalThis.fetch;
  process.env.META_APP_SECRET = APP_SECRET;
  globalThis.fetch = fetchImpl;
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
    return result;
  } finally {
    globalThis.fetch = oldFetch;
  }
}

test('persistência grava quoted_message_id quando a coluna existe', async () => {
  const calls = [];
  const result = await postWebhook(inboundPayload({
    from: '5534999990000', id: 'wamid.in.cita.persist', timestamp: '1795636800', type: 'text',
    text: { body: 'E essa bermuda' },
    context: { from: '5534000000000', id: 'wamid.out.foto.bermuda' },
  }), async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    const isLookup = String(url).includes('whatsapp_crm_contacts?select=id');
    return { ok: true, status: 200, json: async () => isLookup
      ? [{ id: '00000000-0000-4000-8000-000000000001', phone_digits: '5534999990000' }] : [] };
  });
  assert.equal(result.statusCode, 200);
  const insert = calls.find((c) => c.method === 'POST' && c.url.includes('whatsapp_crm_messages?'));
  assert.equal(insert.body[0].quoted_message_id, 'wamid.out.foto.bermuda');
  assert.match(insert.body[0].content, /^\[citou mensagem id=wamid\.out\.foto\.bermuda\]/);
});

test('deploy antes da migration: insert sem a coluna repete e não perde a mensagem', async () => {
  const inserts = [];
  const result = await postWebhook(inboundPayload({
    from: '5534999990000', id: 'wamid.in.cita.semcoluna', timestamp: '1795636800', type: 'text',
    text: { body: 'Quanto fica essa blusa' },
    context: { from: '5534000000000', id: 'wamid.out.foto.blusa' },
  }), async (url, options = {}) => {
    const isLookup = String(url).includes('whatsapp_crm_contacts?select=id');
    if (String(url).includes('whatsapp_crm_messages?')) {
      inserts.push(JSON.parse(options.body));
      // Primeira tentativa (com quoted_message_id) falha como falharia
      // sem a coluna; a repetição sem a coluna passa.
      if (inserts.length === 1) return { ok: false, status: 400, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => isLookup
      ? [{ id: '00000000-0000-4000-8000-000000000001', phone_digits: '5534999990000' }] : [] };
  });
  assert.equal(result.statusCode, 200);
  assert.equal(inserts.length, 2);
  assert.equal(inserts[0][0].quoted_message_id, 'wamid.out.foto.blusa');
  assert.equal('quoted_message_id' in inserts[1][0], false);
  assert.match(inserts[1][0].content, /\[citou mensagem id=wamid\.out\.foto\.blusa\]/);
});
