import test from 'node:test';
import assert from 'node:assert/strict';
import { rewardsTemplateDisplayContent } from '../../../src/lib/rewardsTemplateView.js';

test('mensagem Rewards antiga passa a exibir o corpo Meta, saudação e texto promocional aprovados', () => {
  const content = rewardsTemplateDisplayContent(
    'FLUXO Rewards · 15% OFF · código FLX-SYNTHETIC · válido até 30/12/2026',
    'Lucas',
  );
  assert.equal(content, [
    'FLUXO REWARDS',
    'Olá, Lucas!',
    'Obrigado por confiar no trabalho da Fluxo.',
    'O FLUXO REWARDS foi criado para valorizar nossa relação e retribuir sua confiança.',
    'Sua próxima compra conta com 15% OFF.',
    'Benefício válido por 30 dias.',
    'Uso único, pessoal e intransferível. Não cumulativo.',
  ].join('\n\n'));
  assert.doesNotMatch(content, /código|válido até 30\/12/);
});

test('conteúdo de template persistido pela Meta não é substituído pelo fallback', () => {
  const content = 'FLUXO REWARDS\n\nOlá, {}! Texto retornado pelo template aprovado.\n\nUso único, pessoal e intransferível. Não cumulativo.\n\nUso único, pessoal e intransferível. Não cumulativo.';
  assert.equal(
    rewardsTemplateDisplayContent(content, 'Lucas'),
    'FLUXO REWARDS\n\nOlá, Lucas! Texto retornado pelo template aprovado.\n\nUso único, pessoal e intransferível. Não cumulativo.',
  );
});
