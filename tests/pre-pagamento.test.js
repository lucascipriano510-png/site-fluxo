// Terreno pré-pagamento (2026-12-18): verificação reversa WhatsApp +
// gate Pix/cartão. Cenários obrigatórios: código errado, expirado,
// remetente divergente, reuso, gate sem token, telefone divergente.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canonicalPhoneBR,
  phoneVariantsBR,
  phonesMatchBR,
  extractVerificationCode,
  verificationLookupHash,
  verificationCodeHash,
  decideVerification,
  processVerificationMessage,
  decideServerPaymentGate,
} from '../server/phoneVerification.js';
import { decidePaymentGate } from '../src/lib/paymentGate.js';

const CONTA = { id: 'conta-1', phone: '34999998888', phone_verified_at: '2026-12-18T12:00:00Z' };
const AGORA = Date.parse('2026-12-18T12:00:00Z');

function linhaCodigo(overrides = {}) {
  const code = 'ABC234';
  return {
    id: 'verif-1',
    account_id: CONTA.id,
    phone: CONTA.phone,
    purpose: 'verify',
    code_lookup: verificationLookupHash(code),
    code_hash: verificationCodeHash(code, CONTA.id, 'verify'),
    attempts: 0,
    expires_at: new Date(AGORA + 10 * 60_000).toISOString(),
    consumed_at: null,
    invalidated_at: null,
    ...overrides,
  };
}

function fakeStore(row) {
  const calls = { bump: [], consumed: [], verified: [] };
  return {
    calls,
    async findByLookup(hash) {
      return row && hash === row.code_lookup ? row : null;
    },
    async consumeRow(id, sender, nowIso) {
      if (!row || row.consumed_at) return false;
      row.consumed_at = nowIso;
      calls.consumed.push([id, sender]);
      return true;
    },
    async bumpAttempts(id, attempts, invalidate) {
      calls.bump.push([id, attempts, invalidate]);
      if (row) {
        row.attempts = attempts;
        if (invalidate) row.invalidated_at = new Date(AGORA).toISOString();
      }
    },
    async markAccountVerified(accountId, nowIso) {
      calls.verified.push([accountId, nowIso]);
    },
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

test('extrai só o código no formato FLUXO-XXXXXX', () => {
  assert.equal(extractVerificationCode('Confirmar meu número: FLUXO-ABC234'), 'ABC234');
  assert.equal(extractVerificationCode('confirmar meu número: fluxo-abc234'), 'ABC234');
  assert.equal(extractVerificationCode('oi, tem fluxo de caixa aí?'), null);
  assert.equal(extractVerificationCode('FLUXO-ABC23'), null);
  assert.equal(extractVerificationCode(''), null);
});

test('código certo + remetente certo: consome e verifica, agente não vê', async () => {
  const store = fakeStore(linhaCodigo());
  const r = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '553499998888', // wa_id sem o 9, como a Meta entrega
    store,
    now: AGORA,
  });
  assert.equal(r.intercepted, true);
  assert.equal(r.verified, true);
  assert.equal(store.calls.verified.length, 1);
  assert.equal(store.calls.verified[0][0], CONTA.id);
});

test('código errado (desconhecido): não intercepta, conversa segue normal', async () => {
  const store = fakeStore(linhaCodigo());
  const r = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ZZZ999',
    senderPhone: '5534999998888',
    store,
    now: AGORA,
  });
  assert.equal(r.intercepted, false);
  assert.equal(r.verified, false);
  assert.equal(store.calls.verified.length, 0);
});

test('código expirado: intercepta, não verifica', async () => {
  const store = fakeStore(linhaCodigo({ expires_at: new Date(AGORA - 1000).toISOString() }));
  const r = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '5534999998888',
    store,
    now: AGORA,
  });
  assert.deepEqual([r.intercepted, r.verified, r.reason], [true, false, 'expired']);
  assert.equal(store.calls.verified.length, 0);
});

test('remetente divergente: intercepta, conta tentativa, não verifica', async () => {
  const row = linhaCodigo();
  const store = fakeStore(row);
  const r = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '5534988887777', // outro número tentando usar o código
    store,
    now: AGORA,
  });
  assert.deepEqual([r.intercepted, r.verified, r.reason], [true, false, 'sender_mismatch']);
  assert.equal(row.attempts, 1);
  assert.equal(store.calls.verified.length, 0);
});

test('reuso: código já consumido não verifica de novo', async () => {
  const store = fakeStore(linhaCodigo({ consumed_at: new Date(AGORA - 60_000).toISOString() }));
  const r = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '5534999998888',
    store,
    now: AGORA,
  });
  assert.deepEqual([r.intercepted, r.verified, r.reason], [true, false, 'already_used']);
});

test('tentativas estouradas invalidam o código', async () => {
  const row = linhaCodigo({ attempts: 4 });
  const store = fakeStore(row);
  const r1 = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '5534988887777',
    store,
    now: AGORA,
  });
  assert.equal(r1.reason, 'sender_mismatch');
  assert.ok(row.invalidated_at, '5ª tentativa invalida');
  const r2 = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '5534999998888',
    store,
    now: AGORA,
  });
  assert.equal(r2.verified, false);
});

test('banco sem migration: verificação não quebra o WhatsApp', async () => {
  const store = {
    async findByLookup() { throw new Error('relation does not exist'); },
  };
  const r = await processVerificationMessage({
    content: 'Confirmar meu número: FLUXO-ABC234',
    senderPhone: '5534999998888',
    store,
    now: AGORA,
  });
  assert.equal(r.intercepted, false);
});

test('decideVerification: hash ligado à conta/propósito', () => {
  const row = linhaCodigo();
  row.code_hash = verificationCodeHash('ABC234', 'outra-conta', 'verify');
  const d = decideVerification({ row, code: 'ABC234', senderPhone: '34999998888', now: AGORA });
  assert.equal(d.action, 'reject');
  assert.equal(d.reason, 'wrong_code');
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
