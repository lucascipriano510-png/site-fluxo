// Parcelas no cartão (2026-12-18): "não oferece parcelas" era o valor
// mínimo por parcela do MP (~R$5) no produto teste de R$1 — só 1x.
// Contrato: preferência com teto 2x + default 1x, sem débito/boleto na
// opção cartão, diagnóstico ?installments=1 pra provar o "sem juros"
// da conta, e checkout sem prometer 2x abaixo do mínimo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const edge = await readFile(
  new URL('../supabase/functions/mercado-pago/index.ts', import.meta.url),
  'utf8',
);
const leadModal = await readFile(
  new URL('../src/components/LeadModalOverlay.jsx', import.meta.url),
  'utf8',
);
const docs = await readFile(
  new URL('../docs/PAGAMENTO_MERCADO_PAGO.md', import.meta.url),
  'utf8',
);

test('teto de parcelas online é 2x, com default 1x na preferência', () => {
  assert.match(edge, /const MAX_INSTALLMENTS = 2;/);
  assert.match(
    edge,
    /installments: MAX_INSTALLMENTS, default_installments: 1/,
  );
});

test('opção cartão exclui Pix/débito/boleto/pré-pago, nunca crédito', () => {
  assert.match(
    edge,
    /: \['bank_transfer', 'debit_card', 'ticket', 'prepaid_card'\];/,
  );
});

test('diagnóstico de parcelas prova o sem-juros da conta sem expor segredo', () => {
  assert.match(edge, /searchParams\.get\('installments'\) === '1'/);
  assert.match(edge, /interest_free_2x/);
  assert.match(edge, /\/v1\/payment_methods\/installments/);
  // valor fixo de referência, sem entrada do chamador
  assert.match(edge, /const amount = 119\.9;/);
});

test('checkout não promete 2x abaixo do mínimo por parcela', () => {
  assert.match(leadModal, /const podeParcelar2x = Number\(totalCheio\) >= 10;/);
  assert.match(leadModal, /podeParcelar2x \? 'Cartão em até 2x sem juros' : 'Cartão de crédito'/);
});

test('docs registram causa (R$1) e o passo do painel sem-juros', () => {
  assert.match(docs, /valor mínimo\s*\n?por parcela/);
  assert.match(docs, /Venda com parcelamento sem juros/);
  assert.match(docs, /interest_free_2x/);
});
