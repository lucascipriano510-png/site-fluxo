const LEGACY_REWARDS_SUMMARY = /^FLUXO Rewards\s+·/i;

const FALLBACK_REWARDS_TEMPLATE = [
  'FLUXO REWARDS',
  'Olá, {{name}}!',
  'Obrigado por confiar no trabalho da Fluxo.',
  'O FLUXO REWARDS foi criado para valorizar nossa relação e retribuir sua confiança.',
  'Sua próxima compra conta com 15% OFF.',
  'Benefício válido por 30 dias.',
  'Uso único, pessoal e intransferível. Não cumulativo.',
].join('\n\n');

export function rewardsTemplateDisplayContent(content, name) {
  const storedContent = typeof content === 'string' ? content.trim() : '';
  if (storedContent && !LEGACY_REWARDS_SUMMARY.test(storedContent)) return storedContent;

  const customerName = typeof name === 'string' && name.trim() ? name.trim() : 'Cliente';
  return FALLBACK_REWARDS_TEMPLATE.replace('{{name}}', customerName);
}
