// Virada de ano 2026→2027 (decisão da Vitoria, 31/12/2026):
// 31/12 loja aberta, entrega no mesmo dia vale. Fechado de 01/01 até
// segunda; volta terça-feira, 05/01. O texto troca sozinho por data
// (America/Sao_Paulo) pra promessa de entrega nunca mentir no feriado.
export const RETORNO = 'terça-feira, 05/01';

function hojeSP() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

// 'hoje' = 31/12 aberto · 'feriado' = 01/01–04/01 fechado · 'normal' = resto
export function estadoFeriado() {
  const d = hojeSP();
  if (d === '2026-12-31') return 'hoje';
  if (d >= '2027-01-01' && d <= '2027-01-04') return 'feriado';
  return 'normal';
}

export function entregaLabel(cidade = 'Uberaba') {
  return estadoFeriado() === 'feriado'
    ? `Entrega volta ${RETORNO}`
    : `Entrega no mesmo dia em ${cidade}`;
}

export function entregaHojeLabel(cidade = 'Uberaba') {
  return estadoFeriado() === 'feriado'
    ? `Entrega volta ${RETORNO}`
    : `Entrega Hoje ${cidade}`;
}
