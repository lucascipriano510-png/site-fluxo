// Parcelas no cartão (2026-12-18): a Vitoria esclareceu que o mínimo
// de R$50 é da COMPRA pra parcelar, não por parcela.
// Contrato: compra >= R$50 com teto 2x + default 1x; abaixo de R$50,
// teto 1x e checkout sem promessa de parcela. Sem débito/boleto na
// opção cartão e diagnóstico ?installments=1 pra provar o "sem juros".
// Enquanto a conta não ativar sem-juros, nenhum texto público do site
// pode prometer "sem juros" ou parcelamento acima de 2x.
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
const publicSurfaces = await Promise.all([
  '../index.html',
  '../src/App.jsx',
  '../src/components/CatalogMain.jsx',
  '../src/components/CartOverlay.jsx',
  '../src/components/ProductPageOverlay.jsx',
  '../src/components/LeadModalOverlay.jsx',
].map((path) => readFile(new URL(path, import.meta.url), 'utf8')));

test('2x só em compra a partir de R$50; abaixo disso, teto 1x', () => {
  assert.match(edge, /const MAX_INSTALLMENTS = 2;/);
  assert.match(edge, /const MIN_PURCHASE_FOR_INSTALLMENTS = 50;/);
  assert.match(
    edge,
    /amount >= MIN_PURCHASE_FOR_INSTALLMENTS \? MAX_INSTALLMENTS : 1/,
  );
  assert.match(
    edge,
    /installments: maxInstallments, default_installments: 1/,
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

test('checkout promete 2x só a partir de R$50 e mostra 1x abaixo', () => {
  assert.match(leadModal, /const podeParcelar2x = Number\(totalCheio\) >= 50;/);
  assert.match(leadModal, /podeParcelar2x \? 'Cartão em até 2x' : 'Cartão de crédito'/);
  assert.match(leadModal, /'Retirada na loja · 1x no cartão'/);
  assert.doesNotMatch(leadModal, /totalCheio\) >= 10/);
});

test('docs registram mínimo da compra e o passo do painel sem-juros', () => {
  assert.match(docs, /mínimo de R\$50 é da compra/);
  assert.match(docs, /Venda com parcelamento sem juros/);
  assert.match(docs, /interest_free_2x/);
});


test('site inteiro não promete sem juros nem 4x', () => {
  for (const surface of publicSurfaces) {
    assert.doesNotMatch(surface, /4x|sem juros/i);
  }
  assert.match(publicSurfaces.join('\n'), /Até 2x no cartão a partir de R\$50/);
});
