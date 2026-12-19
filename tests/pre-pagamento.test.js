// Terreno pré-pagamento (2026-12-18, correção da Vitoria): a LOJA
// envia código numérico de 6 dígitos pro WhatsApp do cliente e ele
// DIGITA no site. Cenários: código certo/errado/expirado/reuso,
// tentativas invalidando, cooldown, rate-limit, janela de 24h fechada
// NÃO envia, assinatura interna, gate Pix/cartão mantido.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canonicalPhoneBR,
  phoneVariantsBR,
  phonesMatchBR,
  normalizeVerificationCode,
  verificationCodeHash,
  decideCodeEmission,
  decideCodeConfirmation,
  isWhatsAppWindowOpen,
  verificationMessageText,
  VERIFICATION_CRM_CONTENT,
  verificationSendSignature,
  verifyVerificationSendSignature,
  verificationSendIdempotencyKey,
  sendVerificationCode,
  decideServerPaymentGate,
  decideWhatsappRecoveryStart,
  whatsappRecoveryGenericError,
} from '../server/phoneVerification.js';
import { decidePaymentGate } from '../src/lib/paymentGate.js';

const CONTA = { id: 'conta-1', phone: '34999998888', phone_verified_at: '2026-12-18T12:00:00Z' };
const AGORA = Date.parse('2026-12-18T12:00:00Z');
const SERVICE_KEY = 'service-key-de-teste';
const CODIGO = '123456';

const hash = (code = CODIGO, purpose = 'verify') =>
  verificationCodeHash(code, CONTA.id, purpose, SERVICE_KEY);

function linhaCodigo(overrides = {}) {
  return {
    id: 'verif-1',
    account_id: CONTA.id,
    phone: CONTA.phone,
    purpose: 'verify',
    code_hash: hash(),
    attempts: 0,
    expires_at: new Date(AGORA + 10 * 60_000).toISOString(),
    sent_at: new Date(AGORA).toISOString(),
    consumed_at: null,
    invalidated_at: null,
    ...overrides,
  };
}

test('telefone canônico: 55, sem-9 e formatado casam no mesmo número', () => {
  assert.equal(canonicalPhoneBR('5534999998888'), '34999998888');
  assert.equal(canonicalPhoneBR('553499998888'), '34999998888'); // Meta tira o 9
  assert.equal(canonicalPhoneBR('(34) 99999-8888'), '34999998888');
  assert.equal(canonicalPhoneBR('3432221111'), '3432221111'); // fixo não ganha 9
  assert.ok(phonesMatchBR('553499998888', '34999998888'));
  assert.ok(!phonesMatchBR('34999998888', '34999997777'));
  assert.deepEqual(
    new Set(phoneVariantsBR('34999998888')),
    new Set(['34999998888', '5534999998888', '3499998888', '553499998888']),
  );
});

test('código é 6 dígitos numéricos; digitação com espaço/hífen normaliza', () => {
  assert.equal(normalizeVerificationCode('123456'), '123456');
  assert.equal(normalizeVerificationCode('123 456'), '123456');
  assert.equal(normalizeVerificationCode('123-456'), '123456');
  assert.equal(normalizeVerificationCode('012345'), '012345'); // zero à esquerda vale
  assert.equal(normalizeVerificationCode('12345'), null);
  assert.equal(normalizeVerificationCode('1234567'), null);
  assert.equal(normalizeVerificationCode('ABC234'), null); // formato antigo morreu
  assert.equal(normalizeVerificationCode(''), null);
});

test('hash no banco não revela o código e é ligado a conta+propósito+chave', () => {
  assert.ok(!hash().includes(CODIGO));
  assert.notEqual(hash(), hash('654321'));
  assert.notEqual(hash(), hash(CODIGO, 'recover'));
  assert.notEqual(hash(), verificationCodeHash(CODIGO, 'outra-conta', 'verify', SERVICE_KEY));
  assert.notEqual(hash(), verificationCodeHash(CODIGO, CONTA.id, 'verify', 'outra-chave'));
});

test('confirmação: código certo digitado no site passa', () => {
  const d = decideCodeConfirmation({ row: linhaCodigo(), codeHash: hash(), now: AGORA });
  assert.deepEqual([d.ok, d.reason], [true, 'ok']);
});

test('confirmação: código errado conta tentativa e informa quantas restam', () => {
  const d = decideCodeConfirmation({ row: linhaCodigo(), codeHash: hash('999999'), now: AGORA });
  assert.deepEqual([d.ok, d.reason, d.bumpAttempts, d.attempts_left, d.invalidate],
    [false, 'wrong_code', 1, 4, false]);
});

test('confirmação: 5ª tentativa errada invalida o código', () => {
  const row = linhaCodigo({ attempts: 4 });
  const d = decideCodeConfirmation({ row, codeHash: hash('999999'), now: AGORA });
  assert.deepEqual([d.ok, d.reason, d.bumpAttempts, d.attempts_left, d.invalidate],
    [false, 'wrong_code', 5, 0, true]);
  // Depois de invalidado, nem o código certo entra.
  const morto = linhaCodigo({ attempts: 5, invalidated_at: new Date(AGORA).toISOString() });
  assert.equal(decideCodeConfirmation({ row: morto, codeHash: hash(), now: AGORA }).reason, 'invalidated');
});

test('confirmação: expirado não confirma (nem conta tentativa)', () => {
  const row = linhaCodigo({ expires_at: new Date(AGORA - 1000).toISOString() });
  const d = decideCodeConfirmation({ row, codeHash: hash(), now: AGORA });
  assert.deepEqual([d.ok, d.reason, d.bumpAttempts], [false, 'expired', undefined]);
});

test('confirmação: reuso de código consumido não confirma de novo', () => {
  const row = linhaCodigo({ consumed_at: new Date(AGORA - 60_000).toISOString() });
  const d = decideCodeConfirmation({ row, codeHash: hash(), now: AGORA });
  assert.deepEqual([d.ok, d.reason], [false, 'already_used']);
});

test('confirmação: sem código emitido / código novo invalida o anterior', () => {
  assert.equal(decideCodeConfirmation({ row: null, codeHash: hash(), now: AGORA }).reason, 'no_pending_code');
  // Emissão nova marca a anterior invalidated_at: o código velho morre
  // mesmo dentro da validade.
  const anterior = linhaCodigo({ invalidated_at: new Date(AGORA).toISOString() });
  assert.equal(decideCodeConfirmation({ row: anterior, codeHash: hash(), now: AGORA }).ok, false);
});

test('emissão: cooldown de 60s depois de código enviado', () => {
  const rows = [{ created_at: new Date(AGORA - 30_000).toISOString(), sent_at: new Date(AGORA - 30_000).toISOString() }];
  const d = decideCodeEmission({ rows, now: AGORA });
  assert.deepEqual([d.ok, d.reason, d.retry_after_seconds], [false, 'cooldown', 30]);
  const depois = decideCodeEmission({ rows, now: AGORA + 31_000 });
  assert.equal(depois.ok, true);
});

test('emissão: janela fechada/falha não gera cooldown (cliente abre a janela e retenta)', () => {
  const rows = [{ created_at: new Date(AGORA - 5_000).toISOString(), sent_at: null }];
  assert.equal(decideCodeEmission({ rows, now: AGORA }).ok, true);
});

test('emissão: máximo 5 por hora contando todas as tentativas', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    created_at: new Date(AGORA - (i + 1) * 10 * 60_000).toISOString(),
    sent_at: null,
  }));
  const d = decideCodeEmission({ rows, now: AGORA });
  assert.equal(d.ok, false);
  assert.equal(d.reason, 'rate_limited');
  assert.ok(d.retry_after_seconds > 0 && d.retry_after_seconds <= 600);
  assert.equal(decideCodeEmission({ rows: rows.slice(0, 4), now: AGORA }).ok, true);
});

test('janela de 24h: inbound recente abre; velho/ausente fecha', () => {
  assert.equal(isWhatsAppWindowOpen({ lastInboundAt: new Date(AGORA - 3600_000).toISOString(), now: AGORA }), true);
  assert.equal(isWhatsAppWindowOpen({ lastInboundAt: new Date(AGORA - 23 * 3600_000).toISOString(), now: AGORA }), true);
  assert.equal(isWhatsAppWindowOpen({ lastInboundAt: new Date(AGORA - 24 * 3600_000).toISOString(), now: AGORA }), false);
  assert.equal(isWhatsAppWindowOpen({ lastInboundAt: new Date(AGORA - 48 * 3600_000).toISOString(), now: AGORA }), false);
  assert.equal(isWhatsAppWindowOpen({ lastInboundAt: null, now: AGORA }), false);
  assert.equal(isWhatsAppWindowOpen({ lastInboundAt: undefined, now: AGORA }), false);
});

function fakeSendStore({ contato = { id: 'contato-1' }, lastInboundAt = null, existente = null } = {}) {
  const calls = { recorded: [], sent: [], failed: [] };
  return {
    calls,
    async findContact() { return contato; },
    async lastInboundAt() { return lastInboundAt; },
    async findExistingSend() { return existente; },
    async recordPending(args) { calls.recorded.push(args); return { id: 'msg-1' }; },
    async markSent(key, wamid) { calls.sent.push([key, wamid]); },
    async markFailed(key, error) { calls.failed.push([key, error?.message]); },
  };
}

test('envio: janela fechada NÃO envia texto livre e responde template_required', async () => {
  const store = fakeSendStore({ lastInboundAt: new Date(AGORA - 48 * 3600_000).toISOString() });
  let enviou = false;
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 'k1', store, now: AGORA,
    sendText: async () => { enviou = true; return 'wamid.x'; },
  });
  assert.equal(enviou, false);
  assert.equal(store.calls.recorded.length, 0);
  assert.deepEqual([r.ok, r.status, r.error, r.code], [false, 409, 'window_closed', 'template_required']);
});

test('envio: sem contato no CRM (nunca conversou) também é janela fechada', async () => {
  const store = fakeSendStore({ contato: null });
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'recover', code: CODIGO,
    idempotencyKey: 'k2', store, now: AGORA,
    sendText: async () => { throw new Error('não devia enviar'); },
  });
  assert.deepEqual([r.ok, r.error], [false, 'window_closed']);
});

test('envio: dentro da janela a loja envia o código e o CRM guarda só o registro redigido', async () => {
  const store = fakeSendStore({ lastInboundAt: new Date(AGORA - 3600_000).toISOString() });
  const textos = [];
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 'k3', store, now: AGORA,
    sendText: async (to, text) => { textos.push([to, text]); return 'wamid.123'; },
  });
  assert.deepEqual([r.ok, r.sent], [true, true]);
  assert.equal(textos.length, 1);
  assert.equal(textos[0][0], '5534999998888');
  assert.ok(textos[0][1].includes(CODIGO), 'cliente recebe o código no WhatsApp');
  assert.ok(textos[0][1].includes('Digita ele no site'));
  assert.ok(!VERIFICATION_CRM_CONTENT.includes(CODIGO), 'CRM nunca guarda o código');
  assert.deepEqual(store.calls.sent, [['k3', 'wamid.123']]);
  assert.ok(!JSON.stringify(r).includes(CODIGO), 'resposta nunca devolve o código');
});

test('envio: replay da mesma assinatura não reenvia (idempotência)', async () => {
  const store = fakeSendStore({ existente: { id: 'msg-1', delivery_status: 'sent' } });
  let enviou = false;
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 'k4', store, now: AGORA,
    sendText: async () => { enviou = true; return 'wamid.y'; },
  });
  assert.deepEqual([r.ok, r.duplicate, enviou], [true, true, false]);
});

test('envio: Meta recusa -> marca failed e responde erro sem código', async () => {
  const store = fakeSendStore({ lastInboundAt: new Date(AGORA - 60_000).toISOString() });
  const r = await sendVerificationCode({
    phone: '5534999998888', purpose: 'verify', code: CODIGO,
    idempotencyKey: 'k5', store, now: AGORA,
    sendText: async () => { throw Object.assign(new Error('recusado'), { code: '131047' }); },
  });
  assert.deepEqual([r.ok, r.status, r.error, r.code], [false, 502, 'whatsapp_send_failed', '131047']);
  assert.equal(store.calls.failed.length, 1);
  assert.ok(!JSON.stringify(r).includes(CODIGO));
});

test('texto da loja: código, validade e nunca pedir o código de volta', () => {
  const verify = verificationMessageText({ code: CODIGO, purpose: 'verify' });
  const recover = verificationMessageText({ code: CODIGO, purpose: 'recover' });
  assert.ok(verify.includes(CODIGO) && verify.includes('confirmar seu número'));
  assert.ok(recover.includes(CODIGO) && recover.includes('recuperar a senha'));
  assert.ok(verify.includes('nunca pede esse código'));
});

test('assinatura interna Edge->Vercel: válida passa, adulterada/expirada não', () => {
  const base = { serviceRoleKey: SERVICE_KEY, timestamp: AGORA, phone: CONTA.phone, purpose: 'verify', code: CODIGO };
  const signature = verificationSendSignature(base);
  assert.equal(verifyVerificationSendSignature({ ...base, signature, now: AGORA }), true);
  assert.equal(verifyVerificationSendSignature({ ...base, signature, now: AGORA + 4 * 60_000 }), true);
  assert.equal(verifyVerificationSendSignature({ ...base, signature, now: AGORA + 6 * 60_000 }), false);
  assert.equal(verifyVerificationSendSignature({ ...base, phone: '34988887777', signature, now: AGORA }), false);
  assert.equal(verifyVerificationSendSignature({ ...base, code: '999999', signature, now: AGORA }), false);
  assert.equal(verifyVerificationSendSignature({ ...base, purpose: 'recover', signature, now: AGORA }), false);
  assert.equal(verifyVerificationSendSignature({ ...base, serviceRoleKey: 'outra', signature, now: AGORA }), false);
  assert.equal(verifyVerificationSendSignature({ ...base, signature: 'zz', now: AGORA }), false);
  assert.ok(!verificationSendIdempotencyKey(signature).includes(CODIGO));
});

test('gate server-side: sem token não paga online', () => {
  const d = decideServerPaymentGate({ tokenPhone: null, account: CONTA, orderPhone: CONTA.phone });
  assert.deepEqual([d.ok, d.status, d.error], [false, 401, 'account_required']);
});

test('gate server-side: conta não verificada não paga online', () => {
  const d = decideServerPaymentGate({
    tokenPhone: CONTA.phone,
    account: { ...CONTA, phone_verified_at: null },
    orderPhone: CONTA.phone,
  });
  assert.deepEqual([d.ok, d.status, d.error], [false, 403, 'phone_not_verified']);
});

test('gate server-side: telefone do pedido divergente da conta', () => {
  const d = decideServerPaymentGate({
    tokenPhone: CONTA.phone,
    account: CONTA,
    orderPhone: '34988887777',
    bodyPhone: '34988887777',
  });
  assert.deepEqual([d.ok, d.status, d.error], [false, 403, 'phone_mismatch']);
});

test('gate server-side: verificado + mesmo telefone (qualquer formato) passa', () => {
  const d = decideServerPaymentGate({
    tokenPhone: '5534999998888',
    account: CONTA,
    orderPhone: '(34) 99999-8888',
    bodyPhone: '34999998888',
  });
  assert.equal(d.ok, true);
});

test('gate do site: sem login pede conta; verificado+igual é zero atrito', () => {
  assert.equal(decidePaymentGate({ token: null, profile: null, leadPhone: '34999998888' }).step, 'account');
  assert.equal(
    decidePaymentGate({ token: 't', profile: { phone: '34999998888', phone_verified_at: null }, leadPhone: '34999998888' }).step,
    'verify',
  );
  const mismatch = decidePaymentGate({
    token: 't',
    profile: { phone: '34999998888', phone_verified_at: 'x' },
    leadPhone: '34988887777',
  });
  assert.equal(mismatch.step, 'phone_mismatch');
  assert.equal(mismatch.accountPhone, '34999998888');
  assert.equal(
    decidePaymentGate({ token: 't', profile: { phone: '34999998888', phone_verified_at: 'x' }, leadPhone: '5534999998888' }).ok,
    true,
  );
});

test('gate do site: checkout só opções — sem telefone informado vale o da conta', () => {
  // Cadastro é depois de escolher o pagamento: primeira tela não coleta
  // nome/telefone, então leadPhone vazio/parcial não é mismatch.
  assert.equal(
    decidePaymentGate({ token: 't', profile: { phone: '34999998888', phone_verified_at: 'x' }, leadPhone: '' }).ok,
    true,
  );
  assert.equal(
    decidePaymentGate({ token: 't', profile: { phone: '34999998888', phone_verified_at: 'x' }, leadPhone: '34999' }).ok,
    true,
  );
  assert.equal(
    decidePaymentGate({ token: 't', profile: { phone: '34999998888', phone_verified_at: null }, leadPhone: '' }).step,
    'verify',
  );
});

test('esqueci minha senha: start genérico não revela se há conta', () => {
  const comConta = decideWhatsappRecoveryStart({ account: { id: 'a' }, phone: CONTA.phone, now: AGORA });
  const semConta = decideWhatsappRecoveryStart({ account: null, phone: CONTA.phone, now: AGORA });
  // Mesmo formato público; só o shouldSend interno difere.
  const pub = ({ shouldSend, ...rest }) => rest;
  assert.deepEqual(pub(comConta), pub(semConta));
  assert.equal(comConta.shouldSend, true);
  assert.equal(semConta.shouldSend, false);
});

test('esqueci minha senha: erro genérico não revela conta', () => {
  const e = whatsappRecoveryGenericError();
  assert.equal(e.code, 'wrong_code');
  assert.ok(!/conta|encontrada|verificado/i.test(e.error));
});
