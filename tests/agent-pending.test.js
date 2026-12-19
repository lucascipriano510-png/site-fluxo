import test from 'node:test';
import assert from 'node:assert/strict';
import { isGreetingOnly, isSalesIntent, pendingDue } from '../api/meta/whatsapp/agent-send.js';

const min = (n) => n * 60 * 1000;

test('saudação levinha: lead de anúncio genérico saúda na hora, sem esperar 6 min', () => {
  assert.equal(pendingDue({ ageMs: 0, isReferral: true, content: 'Olá! Posso ter mais informações sobre isso?' }), true);
  assert.equal(pendingDue({ ageMs: min(1), isReferral: true, content: 'Olá! Posso ter mais informações sobre isso?' }), true);
});

test('saudação levinha: só oi/bom dia saúda na hora, sem esperar 15 min', () => {
  assert.equal(isGreetingOnly('oi'), true);
  assert.equal(isGreetingOnly('Boa tarde!'), true);
  assert.equal(pendingDue({ ageMs: 0, content: 'oi' }), true);
  assert.equal(pendingDue({ ageMs: min(1), content: 'boa tarde' }), true);
});

test('pedido específico não vira saudação: relógio de venda 6 min', () => {
  assert.equal(pendingDue({ ageMs: min(1), isReferral: true, content: 'tem camisa GG?' }), false);
  assert.equal(pendingDue({ ageMs: min(6), isReferral: true, content: 'tem camisa GG?' }), true);
  assert.equal(pendingDue({ ageMs: min(1), content: 'oi, quanto custa o kit?' }), false);
  assert.equal(isSalesIntent('tem camisa GG?'), true);
  assert.equal(isSalesIntent('quanto custa o kit'), true);
  assert.equal(pendingDue({ ageMs: min(6), content: 'manda foto das bermudas 42' }), true);
  assert.equal(pendingDue({ ageMs: min(3), content: 'manda foto das bermudas 42' }), false);
});

test('equipe já respondeu/conduzindo: não saúda por cima', () => {
  assert.equal(pendingDue({ ageMs: min(1), content: 'oi', hasOutbound: true, teamConducting: true }), false);
  assert.equal(pendingDue({ ageMs: min(20), content: 'tem no G?', teamConducting: true, hasOutbound: true }), false);
  assert.equal(pendingDue({ ageMs: min(61), content: 'tem no G?', teamConducting: true, hasOutbound: true }), true);
  assert.equal(pendingDue({ ageMs: min(1), content: 'oi', hasOutbound: true }), false);
});

test('encerramento/reação não acorda, nem de madrugada', () => {
  assert.equal(pendingDue({ ageMs: min(30), content: 'blz' }), false);
  assert.equal(pendingDue({ ageMs: min(30), content: 'obrigado' }), false);
  assert.equal(pendingDue({ ageMs: min(1), overnight: true, content: 'valeu' }), false);
  assert.equal(pendingDue({ ageMs: 0, isReferral: true, content: 'ok' }), false);
});

test('informação geral continua esperando 15 min', () => {
  assert.equal(isSalesIntent('onde fica a loja?'), false);
  assert.equal(pendingDue({ ageMs: min(10), content: 'onde fica a loja?' }), false);
  assert.equal(pendingDue({ ageMs: min(15), content: 'onde fica a loja?' }), true);
});

test('madrugada, teste e agentOwned continuam imediatos', () => {
  assert.equal(pendingDue({ ageMs: min(1), overnight: true, content: 'boa noite' }), true);
  assert.equal(pendingDue({ ageMs: min(1), isTest: true, content: 'boa noite' }), true);
  assert.equal(pendingDue({ ageMs: min(1), agentOwned: true, content: 'e a calça?' }), true);
});
