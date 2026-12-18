// FLUXO OUTLET — /sitemap.xml + catálogo legível por agente (Vercel Function)
// Sem função nova (teto Hobby): esta função serve três rotas via rewrite:
//   /sitemap.xml            -> sitemap (home + /p/:sku de cada produto ativo)
//   /catalogo-agente.json   -> feed peça x tamanho x estoque real x preço
//   /catalogo-agente.jsonld -> mesmo conteúdo em schema.org (ProductGroup)
// Feed lê o Supabase vivo (colunas enxutas) com cache de CDN de 15 min:
// preço/estoque nunca são inventados; kits vão "sob_consulta" com estoque
// null e fora do JSON-LD (kit é montado das peças, não tem estoque próprio).
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://tapgnlrjhrhewqlpahvg.supabase.co';
// Mesmo fallback do supabaseClient.js — chave PUBLICÁVEL (pública por design).
const ANON = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_XaGrDdX2df8qolf2WocwuQ_FsVP1-kW';
const SITE = 'https://www.fluxooutlet.com.br';
const WHATSAPP = '5534984148067';

const LOJA = {
  nome: 'Fluxo Outlet',
  segmento: 'grife masculina / streetwear importado',
  cidade: 'Uberaba-MG',
  endereco: 'Orlando Rodrigues da Cunha, 2396 - Abadia, Uberaba-MG',
  site: SITE,
  instagram: '@fluxooutlet034',
  whatsapp: WHATSAPP,
  whatsapp_link: `https://wa.me/${WHATSAPP}`,
};

// subcategoria -> marca (só quando a subcategoria É marca; modelo/tecido fora)
const MARCAS = {
  LV: 'Louis Vuitton', GUCCI: 'Gucci', ARMANI: 'Armani', LACOSTE: 'Lacoste',
  BOSS: 'Boss', NIKE: 'Nike', BALMAIN: 'Balmain', DIESEL: 'Diesel',
  ZARA: 'Zara', BALENCIAGA: 'Balenciaga', 'CALVIN KLEIN': 'Calvin Klein',
  'PATEK PHILIPPE': 'Patek Philippe', DG: 'Dolce & Gabbana',
  'DOLCE E GABBANA': 'Dolce & Gabbana', DIOR: 'Dior', ADIDAS: 'Adidas',
  'CASA BLANCA': 'Casa Blanca', PUMA: 'Puma', PRADA: 'Prada', OAKLEY: 'Oakley',
};
const marcaDe = (p) => MARCAS[String(p.subcategory || '').trim().toUpperCase()] || null;

async function fetchRows(fields) {
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/products?select=${fields}&order=id`,
    { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } },
  );
  return r.ok ? r.json() : [];
}

function itemDe(p) {
  const sku = String(p.sku || p.id);
  const tamanhos = (Array.isArray(p.sizes) ? p.sizes : [])
    .map((s) => ({ tamanho: String(s.size), estoque: Number(s.stock || 0) }))
    .filter((s) => s.estoque > 0);
  const promo = Number(p.promotional_price || 0);
  const preco = Number(p.price || 0);
  return {
    sku,
    id: String(p.id),
    nome: p.name,
    marca: marcaDe(p),
    categoria: p.category ? String(p.category).toLowerCase() : null,
    subcategoria: p.subcategory ? String(p.subcategory).toLowerCase() : null,
    cor: p.color ? String(p.color).toLowerCase() : null,
    preco,
    preco_promo: promo > 0 && promo < preco ? promo : null,
    moeda: 'BRL',
    descricao: p.description || p.bot_description || null,
    foto: p.image || null,
    tamanhos,
    estoque_total: tamanhos.reduce((a, t) => a + t.estoque, 0),
    url: `${SITE}/p/${encodeURIComponent(sku)}`,
    url_compra_whatsapp: `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(`Olá! Vi no catálogo a peça ${p.name} (ref ${sku}). Ainda tem no meu tamanho?`)}`,
    tags: Array.isArray(p.search_tags) && p.search_tags.length ? p.search_tags.join(' ') : null,
  };
}

async function catalogo() {
  const rows = await fetchRows(
    'id,sku,name,price,promotional_price,category,subcategory,color,sizes,is_active,is_kit,image,description,bot_description,search_tags',
  );
  const produtos = [];
  const kits = [];
  for (const p of rows) {
    if (p.is_active === false) continue;
    const item = itemDe(p);
    if (p.is_kit === true) {
      // kit não tem estoque próprio: não afirmar disponibilidade
      item.tamanhos = [];
      item.estoque_total = null;
      item.disponibilidade = 'sob_consulta';
      item.nota = 'Kit montado a partir das peças da loja; tamanho e disponibilidade confirmados no WhatsApp.';
      kits.push(item);
    } else if (item.estoque_total > 0) {
      item.disponibilidade = 'em_estoque';
      produtos.push(item);
    }
  }
  produtos.sort((a, b) => (a.categoria || '').localeCompare(b.categoria || '') || a.sku.localeCompare(b.sku));
  kits.sort((a, b) => a.sku.localeCompare(b.sku));
  return { produtos, kits };
}

function feedJson({ produtos, kits }) {
  return {
    loja: LOJA,
    gerado_em: new Date().toISOString(),
    fonte: 'Supabase products (fonte viva do site) — preço e estoque só daqui; cache de CDN de 15 min',
    moeda: 'BRL',
    como_comprar: 'Chamar no WhatsApp da loja ou ir à loja física em Uberaba-MG. Estoque é por tamanho e gira rápido: confirmar no ato.',
    totais: {
      pecas_com_estoque: produtos.length,
      tamanhos_com_estoque: produtos.reduce((a, p) => a + p.tamanhos.length, 0),
      unidades: produtos.reduce((a, p) => a + p.estoque_total, 0),
      kits_ativos_sob_consulta: kits.length,
    },
    produtos,
    kits,
  };
}

function feedJsonLd({ produtos }) {
  const seller = {
    '@type': 'Store',
    name: LOJA.nome,
    url: SITE,
    telephone: `+${WHATSAPP}`,
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Orlando Rodrigues da Cunha, 2396 - Abadia',
      addressLocality: 'Uberaba',
      addressRegion: 'MG',
      addressCountry: 'BR',
    },
  };
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Catálogo Fluxo Outlet — grife masculina em Uberaba-MG',
    numberOfItems: produtos.length,
    itemListElement: produtos.map((p, i) => {
      const grupo = {
        '@type': 'ProductGroup',
        productGroupID: p.id,
        name: p.nome,
        sku: p.sku,
        category: p.categoria,
        url: p.url,
        image: p.foto,
        description: p.descricao,
        variesBy: ['https://schema.org/size'],
        hasVariant: p.tamanhos.map((t) => ({
          '@type': 'Product',
          name: `${p.nome} - tamanho ${t.tamanho}`,
          sku: p.sku,
          size: t.tamanho,
          offers: {
            '@type': 'Offer',
            price: p.preco_promo || p.preco,
            priceCurrency: 'BRL',
            availability: 'https://schema.org/InStock',
            itemCondition: 'https://schema.org/NewCondition',
            inventoryLevel: { '@type': 'QuantitativeValue', value: t.estoque },
            seller,
            url: p.url,
          },
        })),
      };
      if (p.marca) grupo.brand = { '@type': 'Brand', name: p.marca };
      if (p.cor) grupo.color = p.cor;
      return { '@type': 'ListItem', position: i + 1, item: grupo };
    }),
  };
}

export default async function handler(req, res) {
  const formato = String(req.query.formato || '');

  if (formato === 'json' || formato === 'jsonld') {
    let dados = { produtos: [], kits: [] };
    try { dados = await catalogo(); } catch { /* feed vazio, nunca inventado */ }
    res.statusCode = 200;
    res.setHeader('Content-Type', formato === 'jsonld'
      ? 'application/ld+json; charset=utf-8'
      : 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
    res.end(JSON.stringify(formato === 'jsonld' ? feedJsonLd(dados) : feedJson(dados), null, 2));
    return;
  }

  let rows = [];
  try { rows = await fetchRows('id,sku,updated_at,is_active,is_kit,image'); } catch { /* sitemap mínimo */ }

  const urls = [
    `<url><loc>${SITE}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
    `<url><loc>${SITE}/?kits=1</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>`,
  ];
  for (const p of rows) {
    // Kits entram também: /p/:sku resolve kit (OG + abre o KitModal no site).
    if (p.is_active === false || !p.image) continue;
    const id = encodeURIComponent(String(p.sku || p.id));
    const mod = p.updated_at ? `<lastmod>${String(p.updated_at).slice(0, 10)}</lastmod>` : '';
    urls.push(`<url><loc>${SITE}/p/${id}</loc>${mod}<changefreq>weekly</changefreq><priority>${p.is_kit === true ? '0.7' : '0.8'}</priority></url>`);
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
  res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
}
