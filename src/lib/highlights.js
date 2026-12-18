// Exclusões de destaque automático (ordem da Vitoria, 2026-12-17).
// Camisa Brasil (0086 amarela / 0087 azul) vendeu na Copa em junho e virou
// estoque parado: continua no catálogo e na busca, mas nunca entra em
// trilho automático (Peças em alta, Novidades, Destaques, sugestões da
// sacola vazia, relacionadas/parecidas). O trilho ordena por vendas
// históricas — sem esta trava, a venda da Copa a traz de volta sozinha.
const HIGHLIGHT_EXCLUDED_SKUS = new Set(['0086', '0087']);

export const isHighlightExcluded = (p) => {
  if (!p) return true;
  if (HIGHLIGHT_EXCLUDED_SKUS.has(String(p.sku || '').trim())) return true;
  const name = String(p.name || '');
  const sub = String(p.subcategory || '');
  return /camisa brasil/i.test(name) || /sele[cç][aã]o brasileira/i.test(sub);
};
