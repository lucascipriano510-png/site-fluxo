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

function cleanTemplateContent(content, customerName) {
  const substituted = content.replace(/\{\{\s*[^{}]*?\s*\}\}|\{\s*\}/g, customerName);
  const output = [];
  let previousText = '';
  for (const line of substituted.split(/\r?\n/)) {
    const normalized = line.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normalized && normalized === previousText) continue;
    output.push(line);
    if (normalized) previousText = normalized;
  }
  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function rewardsTemplateDisplayContent(content, name) {
  const storedContent = typeof content === 'string' ? content.trim() : '';
  const customerName = typeof name === 'string' && name.trim() ? name.trim() : 'Cliente';
  if (storedContent && !LEGACY_REWARDS_SUMMARY.test(storedContent)) {
    return cleanTemplateContent(storedContent, customerName);
  }
  return FALLBACK_REWARDS_TEMPLATE.replace('{{name}}', customerName);
}
