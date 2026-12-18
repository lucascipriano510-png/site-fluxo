// ===== BUSCA INTELIGENTE =====
// Pensada pra realidade de outlet de roupa: o cliente digita do jeito que fala,
// com acento ou sem, no singular ou plural, com erro de digitação, e às vezes
// busca por intenção ("calça até 150", "promo", "tênis preto 42").
//
// Recursos:
//  - normaliza acentos/caixa ("tênis" == "tenis", "calça" == "calca")
//  - procura em vários campos (nome, sku, categoria, sub, cor, material, tipo,
//    tags, coleção, descrição do bot)
//  - sinônimos da nossa loja (sapato→tênis, blusa→camisa, casaco→moletom...)
//  - singular/plural automático
//  - tolera 1 erro de digitação (fuzzy) em palavras de 4+ letras
//  - entende intenção: faixa de preço, tamanho, "promo/oferta", "novidade"
//  - ranqueia por relevância (nome exato > começa com > contém > outro campo)
//  - termo de TIPO ("tênis", "calça", "camisa") só casa com identidade do
//    produto (nome/categoria/subcategoria/tipo) — nunca com descrição ou tags,
//    senão "tênis" traz calça cuja descrição diz "joga um tênis..."

import { isOfferLive, offerPrice } from './offers.js';
import { brandOf, pluralCat } from './catalogUi.js';

export function normalize(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // remove acentos (faixa de diacríticos combinantes)
    .replace(/[^a-z0-9\s]/g, ' ')    // pontuação vira espaço
    .replace(/\s+/g, ' ')
    .trim();
}

// Grupos de sinônimos (já sem acento). Buscar por qualquer um acha os outros.
const SYNONYM_GROUPS = [
  ['camisa', 'camiseta', 'camisas', 'blusa', 'tshirt', 'tee', 'gola'],
  ['calca', 'calcas', 'jeans', 'sarja', 'pantalona', 'jogger'],
  ['bermuda', 'bermudas', 'short', 'shorts'],
  ['tenis', 'sapato', 'sapatos', 'calcado', 'calcados', 'sneaker', 'sneakers'],
  ['bone', 'bones', 'cap', 'chapeu', 'touca'],
  ['moletom', 'casaco', 'jaqueta', 'blusao', 'agasalho', 'corta vento'],
  ['vestido', 'vestidos'],
  ['conjunto', 'conjuntos', 'kit', 'kits', 'combo', 'combos'],
  ['oculos', 'oculos de sol'],
  ['relogio', 'relogios'],
  ['masculino', 'homem', 'masculina'],
  ['feminino', 'mulher', 'feminina'],
  ['infantil', 'crianca', 'kids'],
];

const synonymIndex = (() => {
  const map = new Map();
  SYNONYM_GROUPS.forEach(group => group.forEach(word => {
    const existing = map.get(word) || new Set();
    group.forEach(g => existing.add(g));
    map.set(word, existing);
  }));
  return map;
})();

const singular = (w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);

function expandTerm(term) {
  const out = new Set([term]);
  out.add(singular(term));
  out.add(term.endsWith('s') ? term : term + 's');
  (synonymIndex.get(term) || []).forEach(s => out.add(s));
  (synonymIndex.get(singular(term)) || []).forEach(s => out.add(s));
  return Array.from(out).filter(t => t && t.length >= 2);
}

// Distância de edição (Damerau: troca de letras vizinhas conta 1 — "padra"
// acha "prada"). Palavras curtas, DP simples sem dependência nova.
export function editDistance(a, b) {
  const la = a.length, lb = b.length;
  if (!la) return lb;
  if (!lb) return la;
  let prev2 = null;
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    const cur = [i];
    for (let j = 1; j <= lb; j++) {
      let best = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, prev2[j - 2] + 1);
      }
      cur[j] = best;
    }
    prev2 = prev; prev = cur;
  }
  return prev[lb];
}

// Quantos erros o termo digitado pode ter: 1 a partir de 4 letras,
// 2 em palavra longa (8+ — "balenciga" ainda acha Balenciaga).
const maxTypos = (term) => (term.length >= 8 ? 2 : term.length >= 4 ? 1 : 0);

export function productHaystack(p) {
  const parts = [
    p.name, p.sku, p.category, p.subcategory, p.collection_name,
    p.color, p.product_type, p.material, p.bot_description,
    ...(Array.isArray(p.secondary_colors) ? p.secondary_colors : []),
    ...(Array.isArray(p.search_tags) ? p.search_tags : []),
  ];
  return normalize(parts.filter(Boolean).join(' '));
}

// Campos de IDENTIDADE do produto: o que ele É (nome/categoria/sub/tipo).
// A descrição do bot e as tags são associativas ("combina com tênis",
// "fecha com uma básica") — úteis pra cor/estilo, mas nunca pra decidir o tipo.
export function productIdentityHaystack(p) {
  const parts = [p.name, p.sku, p.category, p.subcategory, p.product_type];
  return normalize(parts.filter(Boolean).join(' '));
}

// Palavras que nomeiam um TIPO de peça (já sem acento). Se o termo buscado
// (ou um sinônimo dele) está aqui, o cliente quer produtos DESSE tipo.
// Gênero/idade ("masculino", "feminino", "infantil") ficam FORA de propósito:
// nenhum produto tem isso no nome/categoria e a restrição zeraria a busca.
const TYPE_WORDS = new Set([
  'tenis', 'sapato', 'sapatos', 'calcado', 'calcados', 'sneaker', 'sneakers',
  'calca', 'calcas', 'jeans', 'sarja', 'jogger', 'pantalona',
  'camisa', 'camiseta', 'camisas', 'blusa', 'blusas', 'tshirt', 'tee',
  'bermuda', 'bermudas', 'short', 'shorts',
  'bone', 'bones', 'cap', 'chapeu', 'touca',
  'moletom', 'moletons', 'casaco', 'casacos', 'jaqueta', 'jaquetas', 'blusao', 'agasalho',
  'conjunto', 'conjuntos', 'kit', 'kits', 'combo', 'combos',
  'oculos', 'relogio', 'relogios', 'vestido', 'vestidos',
  'chinelo', 'chinelos', 'cinto', 'cintos', 'bolsa', 'bolsas', 'bag', 'bags',
  'regata', 'regatas', 'polo', 'polos', 'bota', 'botas', 'sandalia', 'sandalias',
  'cueca', 'cuecas', 'meia', 'meias',
]);

function isTypeTerm(term) {
  for (const v of expandTerm(term)) if (TYPE_WORDS.has(v)) return true;
  return false;
}

const OFFER_WORDS = /\b(promo|promocao|promocoes|oferta|ofertas|desconto|descontos|off|barato|baratos|baratinho|liquida|liquidacao|sale|queima)\b/g;
const NEW_WORDS = /\b(novidade|novidades|novo|nova|novos|novas|lancamento|lancamentos)\b/g;
const CURRENCY_WORDS = /\b(reais|real|conto|contos|pila|pilas|pratas)\b/g;

// Extrai intenção da query e devolve { terms, priceMin, priceMax, sizes, onlyOffer, onlyNew }
export function parseQueryIntent(raw) {
  const intent = { terms: [], priceMin: null, priceMax: null, sizes: [], onlyOffer: false, onlyNew: false };
  let q = ` ${normalize(raw)} `;
  if (!q.trim()) return intent;

  if (OFFER_WORDS.test(q)) { intent.onlyOffer = true; q = q.replace(OFFER_WORDS, ' '); }
  if (NEW_WORDS.test(q)) { intent.onlyNew = true; q = q.replace(NEW_WORDS, ' '); }

  // Faixa de preço
  let m;
  if ((m = q.match(/(?:de|entre)?\s*(\d+)\s*(?:a|ate|e|-)\s*(\d+)/))) {
    const a = Number(m[1]), b = Number(m[2]);
    intent.priceMin = Math.min(a, b); intent.priceMax = Math.max(a, b);
    q = q.replace(m[0], ' ');
  } else if ((m = q.match(/(?:ate|abaixo de|menos de|no maximo|maximo|max)\s*(\d+)/))) {
    intent.priceMax = Number(m[1]); q = q.replace(m[0], ' ');
  } else if ((m = q.match(/(?:acima de|mais de|a partir de|no minimo|minimo|min)\s*(\d+)/))) {
    intent.priceMin = Number(m[1]); q = q.replace(m[0], ' ');
  } else if ((m = q.match(/(\d+)\s*(?:reais|real|conto|contos|pila|pilas)/))) {
    intent.priceMax = Number(m[1]); q = q.replace(m[0], ' ');
  }
  q = q.replace(CURRENCY_WORDS, ' ');

  // Tamanho explícito: "tam M", "tamanho gg", "numero 40", "n 42"
  const sizeRe = /\b(?:tam|tamanho|numero|num|n)\s*([a-z0-9]{1,4})\b/g;
  let sm;
  while ((sm = sizeRe.exec(q)) !== null) intent.sizes.push(sm[1].toUpperCase());
  q = q.replace(sizeRe, ' ');

  // Número de roupa solto (34–50) também vira tamanho
  const tokens = q.split(/\s+/).filter(Boolean);
  const remaining = [];
  tokens.forEach(t => {
    if (/^\d{2}$/.test(t) && Number(t) >= 34 && Number(t) <= 50) intent.sizes.push(t.toUpperCase());
    else remaining.push(t);
  });

  intent.terms = remaining.filter(t => t.length >= 1);
  return intent;
}

const effectivePrice = (p) => {
  if (isOfferLive(p)) return offerPrice(p);
  const promo = Number(p.promotional_price);
  if (promo > 0 && promo < Number(p.price || 0)) return promo;
  return Number(p.price) || 0;
};

function termMatches(term, haystack, words) {
  // Letra única (recém-digitada após espaço: "calça j…") casa como PREFIXO de
  // palavra — sem isso o expandTerm (mín. 2 letras) descartava o termo e a
  // grade ZERAVA no meio da digitação de "calça jogador".
  if (term.length === 1) return words.some(w => w.startsWith(term));
  for (const v of expandTerm(term)) {
    if (haystack.includes(v)) return true;
  }
  const typos = maxTypos(term);
  if (typos > 0) {
    for (const w of words) {
      if (w.length >= 3 && Math.abs(w.length - term.length) <= typos && editDistance(w, term) <= typos) return true;
    }
  }
  return false;
}

// true/false: o produto satisfaz a intenção (termos + preço + tamanho + promo + novo)
export function productMatchesIntent(p, intent, opts = {}) {
  const hay = opts.haystack || productHaystack(p);
  const words = hay.split(' ');
  // Termo de tipo só vale na identidade: "tênis" não pode casar com a
  // bot_description de uma calça ("joga um tênis..."). Demais termos usam o
  // palheiro completo (cor, material, tags e descrição continuam valendo).
  const idHay = productIdentityHaystack(p);
  const idWords = idHay.split(' ');

  for (const t of intent.terms) {
    if (isTypeTerm(t)) {
      if (!termMatches(t, idHay, idWords)) return false;
    } else if (!termMatches(t, hay, words)) return false; // AND: todo termo precisa bater
  }
  if (intent.onlyOffer && !isOfferLive(p)) {
    const promo = Number(p.promotional_price);
    if (!(promo > 0 && promo < Number(p.price || 0))) return false;
  }
  if (intent.onlyNew) {
    const created = p.created_at ? new Date(p.created_at).getTime() : 0;
    if (!created || Date.now() - created > 30 * 24 * 60 * 60 * 1000) return false;
  }
  if (intent.priceMin != null && effectivePrice(p) < intent.priceMin) return false;
  if (intent.priceMax != null && effectivePrice(p) > intent.priceMax) return false;
  if (intent.sizes.length > 0) {
    const has = Array.isArray(p.sizes) && p.sizes.some(s => {
      const name = String((typeof s === 'string' ? s : s.size) || '').trim().toUpperCase();
      const stock = typeof s === 'string' ? (p.stock || 0) : Number(s.stock || 0);
      return stock > 0 && intent.sizes.includes(name);
    });
    if (!has) return false;
  }
  return true;
}

// Pontuação de relevância (maior = mais relevante).
export function scoreProductForSearch(p, intent) {
  let score = 0;
  const name = normalize(p.name);
  for (const t of intent.terms) {
    if (name === t) score += 120;
    else if (name.startsWith(t)) score += 50;
    else if (name.includes(` ${t}`)) score += 35; // início de palavra no nome
    else if (name.includes(t)) score += 20;
    else if (normalize(p.category).includes(t) || normalize(p.subcategory).includes(t)) score += 25;
    else score += 5; // bateu via sinônimo/fuzzy/outro campo
  }
  score += Math.min(p.sales || 0, 60) * 0.1; // leve empurrão pros mais vendidos
  if (isOfferLive(p)) score += 4;
  if ((p.stock || 0) > 0) score += 1;
  return score;
}

export function hasActiveQuery(intent) {
  return !!(intent && (intent.terms.length > 0 || intent.onlyOffer || intent.onlyNew || intent.priceMin != null || intent.priceMax != null || intent.sizes.length > 0));
}

// ===== SUGESTÕES PREDITIVAS (enquanto digita) =====
// Agrupadas em Marcas e Peças, derivadas SÓ do catálogo já carregado
// (peça ativa com estoque) — nenhuma dependência nova, nenhuma chamada.
// Tolera erro do mesmo jeito da grade (prefixo + Damerau) e também erro
// no meio da digitação: "lacosti" e "pradda" sugerem Lacoste/Prada.
// Cada sugestão carrega `apply`: a query certa que o toque coloca na barra
// (marca troca só a última palavra digitada; peça aplica o rótulo inteiro).
const titleCase = (s) => String(s || '').trim().toLowerCase()
  .replace(/(^|[\s-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase())
  .replace(/\b(lv|dg)\b/gi, (m) => m.toUpperCase());

// Quanto a palavra digitada casa com uma palavra do rótulo (0 = não casa).
function wordScore(token, word) {
  if (!token || !word) return 0;
  if (word === token) return 100;
  if (word.startsWith(token)) return 84 - Math.min(word.length - token.length, 10);
  if (token.length >= 3 && word.includes(token)) return 52;
  const typos = maxTypos(token);
  if (typos > 0) {
    if (Math.abs(word.length - token.length) <= typos) {
      const d = editDistance(token, word);
      if (d <= typos) return 72 - d * 12;
    }
    // Erro já no pedaço digitado de palavra maior ("lacosti" -> lacoste
    // ainda incompleto, "balenc" com troca): compara com o prefixo do alvo.
    if (word.length > token.length) {
      const d = editDistance(token, word.slice(0, token.length));
      if (d <= typos) return 64 - d * 12;
    }
  }
  return 0;
}

const bestWordScore = (token, label) =>
  Math.max(0, ...normalize(label).split(' ').map(w => wordScore(token, w)));

export function buildSearchSuggestions(products, rawQuery) {
  const q = normalize(rawQuery);
  const empty = { brands: [], pieces: [] };
  if (q.length < 2) return empty;
  const tokens = q.split(' ');
  const last = tokens[tokens.length - 1];
  if (last.length < 2) return empty;
  const prefixo = tokens.slice(0, -1).join(' ');

  const brandMap = new Map(); // label -> { label, count, applyTerm, applyTerms:Map }
  const pieceMap = new Map(); // label -> { label, count, apply, kind }
  const addPiece = (label, apply, kind = 'peca') => {
    const cur = pieceMap.get(label) || { label, count: 0, apply, kind };
    cur.count++; pieceMap.set(label, cur);
  };

  (products || []).forEach(p => {
    if (!p || p.is_active === false) return;
    if (p.is_kit) { addPiece('Kits', '', 'kit'); return; }
    if ((p.stock || 0) <= 0) return;
    const brand = brandOf(p);
    if (brand) {
      const cur = brandMap.get(brand) || { label: brand, count: 0, applyTerms: new Map() };
      cur.count++;
      // O termo aplicado é a subcategoria REAL (LV/DG), não o rótulo bonito
      // ("Louis Vuitton" não existe no palheiro e zeraria a grade).
      const sub = String(p.subcategory || '').trim();
      if (sub) cur.applyTerms.set(sub, (cur.applyTerms.get(sub) || 0) + 1);
      brandMap.set(brand, cur);
    }
    const cat = String(p.category || '').trim();
    if (cat) {
      addPiece(titleCase(pluralCat(cat)), titleCase(pluralCat(cat)));
      const sub = String(p.subcategory || '').trim();
      if (sub) {
        const label = `${titleCase(cat)} ${titleCase(sub)}`;
        addPiece(label, label);
      }
    }
  });

  const brands = Array.from(brandMap.values())
    .map(b => {
      const applyTerm = Array.from(b.applyTerms.entries()).sort((x, y) => y[1] - x[1])[0]?.[0] || b.label;
      return {
        // Marca aplica o FILTRO de marca (exato: a contagem da sugestão é a
        // grade que abre), não a query — "Prada" na busca também casa óculos
        // cuja tag menciona Prada. `apply` guarda só o que veio antes da
        // marca digitada ("camisa pradda" -> filtro Prada + busca "camisa").
        kind: 'marca', label: b.label, count: b.count, apply: prefixo,
        score: Math.max(bestWordScore(last, b.label), bestWordScore(last, applyTerm)),
        exact: normalize(applyTerm) === last || normalize(b.label) === last,
      };
    })
    // Marca já digitada certinha não se sugere de volta (redundância zero).
    .filter(b => b.score > 0 && !b.exact)
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, 3);

  const brandLabels = new Set(brands.map(b => normalize(b.label)));
  const pieces = Array.from(pieceMap.values())
    .map(pc => {
      // Peça casa a query INTEIRA: cada palavra digitada precisa bater
      // em alguma palavra do rótulo ("camisa pradda" -> Camisa Prada).
      const scores = tokens.map(t => bestWordScore(t, pc.label));
      return { ...pc, score: scores.every(s => s > 0) ? scores.reduce((a, s) => a + s, 0) / scores.length : 0 };
    })
    .filter(pc => pc.score > 0 && normalize(pc.apply || pc.label) !== q && !brandLabels.has(normalize(pc.label)))
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, 4);

  const strip = ({ score, exact, ...rest }) => rest;
  return { brands: brands.map(strip), pieces: pieces.map(strip) };
}
