import test from 'node:test';
import assert from 'node:assert/strict';
import { isSalesIntent, pendingDue } from '../api/meta/whatsapp/agent-send.js';

const min = (n) => n * 60 * 1000;

test('lead de anúncio (referral) acorda em 6 min, não 15', () => {
  assert.equal(pendingDue({ ageMs: min(5), isReferral: true, content: 'Olá! Posso ter mais informações sobre isso?' }), false);
  assert.equal(pendingDue({ ageMs: min(6), isReferral: true, content: 'Olá! Posso ter mais informações sobre isso?' }), true);
});

test('assunto de venda acorda em 6 min', () => {
  assert.equal(isSalesIntent('tem camisa GG?'), true);
  assert.equal(isSalesIntent('quanto custa o kit'), true);
  assert.equal(pendingDue({ ageMs: min(6), content: 'manda foto das bermudas 42' }), true);
  assert.equal(pendingDue({ ageMs: min(3), content: 'manda foto das bermudas 42' }), false);
});

test('saudação/informação geral espera 15 min', () => {
  assert.equal(isSalesIntent('boa noite'), false);
  assert.equal(isSalesIntent('onde fica a loja?'), false);
  assert.equal(pendingDue({ ageMs: min(10), content: 'onde fica a loja?' }), false);
  assert.equal(pendingDue({ ageMs: min(15), content: 'onde fica a loja?' }), true);
});

test('equipe conduzindo: agente fora; sumiu há 1h, resgata', () => {
  assert.equal(pendingDue({ ageMs: min(20), content: 'tem no G?', teamConducting: true }), false);
  assert.equal(pendingDue({ ageMs: min(61), content: 'tem no G?', teamConducting: true }), true);
});

test('madrugada, teste e agentOwned continuam imediatos', () => {
  assert.equal(pendingDue({ ageMs: min(1), overnight: true, content: 'boa noite' }), true);
  assert.equal(pendingDue({ ageMs: min(1), isTest: true, content: 'boa noite' }), true);
  assert.equal(pendingDue({ ageMs: min(1), agentOwned: true, content: 'e a calça?' }), true);
});
