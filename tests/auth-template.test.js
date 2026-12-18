// Template de autenticação fluxo_codigo_acesso (2026-12-18, sim da
// Vitoria): payload de criação no formato da Meta, payload de envio
// (código no corpo + botão url), submissão idempotente, trava de
// aprovado e o núcleo de envio preferindo template (fora da janela
// inclusive), com fallback texto só dentro da janela.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AUTH_TEMPLATE_NAME,
  buildAuthTemplateMessage,
  buildAuthTemplatePayload,
  ensureAuthTemplate,
  loadApprovedAuthTemplate,
  sendWhatsAppAuthTemplate,
} from '../server/whatsappCloudApi.js';
import { sendVerificationCode } from '../server/phoneVerification.js';

const CONEXAO = { wabaId: 'waba-1', phoneNumberId: 'phone-1', accessToken: 'token-de-teste' };
const CODIGO = '123456';
const AGORA = Date.parse('2026-12-18T12:00:00Z');

function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method || 'GET',
      body: options.body ? JSON.parse(options.body) : null,
    };
    calls.push(call);
    const { status = 200, payload } = handler(call);
    return { ok: status < 300, status, json: async () => payload };
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const templateMeta = (overrides = {}) => ({
  id: 'tpl-1',
  name: AUTH_TEMPLATE_NAME,
  language: 'pt_BR',
  status: 'APPROVED',
  category: 'AUTHENTICATION',
  components: [
    { type: 'BODY', text: '{{1}} é o seu código de verificação. Por segurança, não compartilhe este código.' },
    { type: 'FOOTER', text: 'Este código expira em 10 minutos.' },
    { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Copiar código' }] },
  ],
  ...overrides,
});

test('payload de criação: authentication, pt_BR, expira 10 min, botão OTP copy_code', () => {
  const payload = buildAuthTemplatePayload();
  assert.equal(payload.name, 'fluxo_codigo_acesso');
  assert.equal(payload.language, 'pt_BR');
  assert.equal(payload.category, 'AUTHENTICATION');
  assert.equal(payload.message_send_ttl_seconds, 600);
  const [body, footer, buttons] = payload.components;
  assert.deepEqual(body, { type: 'BODY', add_security_recommendation: true });
  assert.deepEqual(footer, { type: 'FOOTER', code_expiration_minutes: 10 });
  assert.equal(buttons.buttons[0].type, 'OTP');
  assert.equal(buttons.buttons[0].otp_type, 'COPY_CODE');
  assert.ok(buttons.buttons[0].text.length <= 25);
});

test('payload de envio: código no corpo e no botão sub_type url', () => {
  const message = buildAuthTemplateMessage({ to: '5534999998888', code: CODIGO });
  assert.equal(message.type, 'template');
  assert.equal(message.template.name, 'fluxo_codigo_acesso');
  assert.deepEqual(message.template.language, { code: 'pt_BR' });
  const [body, button] = message.template.components;
  assert.deepEqual(body.parameters, [{ type: 'text', text: CODIGO }]);
  assert.equal(button.sub_type, 'url');
  assert.equal(button.index, '0');
  assert.deepEqual(button.parameters, [{ type: 'text', text: CODIGO }]);
});

test('ensure: template já existe -> não submete de novo', async () => {
  const { calls, restore } = stubFetch(() => ({ payload: { data: [templateMeta({ status: 'PENDING' })] } }));
  try {
    const result = await ensureAuthTemplate(CONEXAO);
    assert.equal(result.created, false);
    assert.equal(result.template.status, 'PENDING');
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  } finally { restore(); }
});

test('ensure: não existe -> POST message_templates com o payload certo', async () => {
  let created = false;
  const { calls, restore } = stubFetch((call) => {
    if (call.method === 'POST') { created = true; return { payload: { id: 'tpl-1', status: 'PENDING', category: 'AUTHENTICATION' } }; }
    return { payload: { data: created ? [templateMeta({ status: 'PENDING' })] : [] } };
  });
  try {
    const result = await ensureAuthTemplate(CONEXAO);
    assert.equal(result.created, true);
    assert.equal(result.template.id, 'tpl-1');
    assert.equal(result.template.status, 'PENDING');
    const post = calls.find((c) => c.method === 'POST');
    assert.ok(post.url.includes('/waba-1/message_templates'));
    assert.deepEqual(post.body, buildAuthTemplatePayload());
  } finally { restore(); }
});

test('aprovado: status/categoria/botão conferidos antes de enviar', async () => {
  const casos = [
    [{ data: [] }, 'auth_template_missing'],
    [{ data: [templateMeta({ status: 'PENDING' })] }, 'auth_template_not_approved'],
    [{ data: [templateMeta({ category: 'UTILITY' })] }, 'auth_template_not_approved'],
    [{ data: [templateMeta({ components: [{ type: 'BODY', text: 'x' }] })] }, 'auth_template_button_missing'],
  ];
  for (const [payload, code] of casos) {
    const { restore } = stubFetch(() => ({ payload }));
    try {
      await assert.rejects(loadApprovedAuthTemplate(CONEXAO), (e) => e.code === code);
    } finally { restore(); }
  }
  const { restore } = stubFetch(() => ({ payload: { data: [templateMeta()] } }));
  try {
    const approved = await loadApprovedAuthTemplate(CONEXAO);
    assert.equal(approved.status, 'APPROVED');
  } finally { restore(); }
});

test('envio do template recusa código fora do formato de 6 dígitos', async () => {
  await assert.rejects(
    sendWhatsAppAuthTemplate(CONEXAO, { to: '5534999998888', code: 'abc' }),
    (e) => e.code === 'auth_template_code_invalid',
  );
});

function fakeStore({ contato = { id: 'contato-1' }, lastInboundAt = null } = {}) {
  const calls = { recorded: [], sent: [], failed: [], ensured: 0 };
  return {
    calls,
    async findContact() { return contato; },
    async ensureContact() { calls.ensured += 1; return { id: 'contato-novo' }; },
    async lastInboundAt() { return lastInboundAt; },
    async findExistingSend() { return null; },
    async recordPending(args) { calls.recorded.push(args); return { id: 'msg-1' }; },
    async markSent(key, wamid) { calls.sent.push([key, wamid]); },
    async markFailed(key) { calls.failed.push(key); },
  };
}

const senderTemplate = (registro) => async () => async (to, code) => {
  registro.push([to, code]);
  return 'wamid.template';
};

test('núcleo: template aprovado envia FORA da janela (cliente novo, sem contato)', async () => {
  const store = fakeStore({ contato: null });
  const enviados = [];
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 't1', store, now: AGORA,
    prepareTemplate: senderTemplate(enviados),
    sendText: async () => { throw new Error('texto livre fora da janela é proibido'); },
  });
  assert.deepEqual([r.ok, r.via], [true, 'template']);
  assert.deepEqual(enviados, [['5534999998888', CODIGO]]);
  assert.equal(store.calls.ensured, 1);
  assert.equal(store.calls.recorded[0].messageType, 'template');
  assert.equal(store.calls.recorded[0].templateName, 'fluxo_codigo_acesso');
  assert.ok(!JSON.stringify(r).includes(CODIGO));
});

test('núcleo: template aprovado é preferido mesmo com janela aberta', async () => {
  const store = fakeStore({ lastInboundAt: new Date(AGORA - 3600_000).toISOString() });
  const enviados = [];
  let texto = false;
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'recover', code: CODIGO,
    idempotencyKey: 't2', store, now: AGORA,
    prepareTemplate: senderTemplate(enviados),
    sendText: async () => { texto = true; return 'wamid.texto'; },
  });
  assert.equal(r.via, 'template');
  assert.equal(texto, false);
});

test('núcleo: template não aprovado + janela aberta -> fallback texto', async () => {
  const store = fakeStore({ lastInboundAt: new Date(AGORA - 3600_000).toISOString() });
  const textos = [];
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 't3', store, now: AGORA,
    prepareTemplate: async () => null,
    sendText: async (to, text) => { textos.push(text); return 'wamid.texto'; },
  });
  assert.deepEqual([r.ok, r.via], [true, 'text']);
  assert.ok(textos[0].includes(CODIGO));
  assert.equal(store.calls.recorded[0].messageType, 'text');
});

test('núcleo: template não aprovado + janela fechada -> window_closed, nada enviado', async () => {
  const store = fakeStore({ contato: null });
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 't4', store, now: AGORA,
    prepareTemplate: async () => null,
    sendText: async () => { throw new Error('não devia enviar'); },
  });
  assert.deepEqual([r.ok, r.error, r.code], [false, 'window_closed', 'template_required']);
  assert.equal(store.calls.recorded.length, 0);
  assert.equal(store.calls.ensured, 0);
});

test('núcleo: consulta do template falha + janela fechada -> erro honesto, sem texto livre', async () => {
  const store = fakeStore({ contato: null });
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 't5', store, now: AGORA,
    prepareTemplate: async () => { throw new Error('meta fora'); },
    sendText: async () => { throw new Error('não devia enviar'); },
  });
  assert.deepEqual([r.ok, r.status, r.code], [false, 502, 'auth_template_check_failed']);
  assert.equal(store.calls.recorded.length, 0);
});

test('núcleo: Meta recusa o template -> failed, sem fallback pra texto', async () => {
  const store = fakeStore({ lastInboundAt: new Date(AGORA - 3600_000).toISOString() });
  let texto = false;
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 't6', store, now: AGORA,
    prepareTemplate: async () => async () => {
      throw Object.assign(new Error('recusado'), { code: '132001' });
    },
    sendText: async () => { texto = true; return 'wamid.texto'; },
  });
  assert.deepEqual([r.ok, r.code], [false, '132001']);
  assert.equal(texto, false);
  assert.equal(store.calls.failed.length, 1);
});
