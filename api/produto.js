// =====================================================================
// FLUXO OUTLET — /p/:sku (Vercel Function)
// SEO/OG por produto: bots (WhatsApp, Meta, Google) recebem HTML com meta
// tags + JSON-LD do produto; humanos são redirecionados na hora pra SPA
// (/?produto=SKU). Rewrite em vercel.json: /p/:sku -> /api/produto?sku=:sku
// =====================================================================

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://tapgnlrjhrhewqlpahvg.supabase.co';
// Mesmo fallback do supabaseClient.js — chave PUBLICÁVEL (pública por design).
const ANON = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_XaGrDdX2df8qolf2WocwuQ_FsVP1-kW';
const SITE = 'https://www.fluxooutlet.com.br';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function fetchProduct(sku) {
  const fields = 'id,sku,name,description,bot_description,price,promotional_price,image,gallery,stock,sizes,is_kit,category,subcategory,color';
  const headers = { apikey: ANON, Authorization: `Bearer ${ANON}` };
  let r = await fetch(`${SUPABASE_URL}/rest/v1/products?select=${fields}&sku=eq.${encodeURIComponent(sku)}&limit=1`, { headers });
  let rows = r.ok ? await r.json() : [];
  if (!rows.length && /^\d+$/.test(sku)) {
    r = await fetch(`${SUPABASE_URL}/rest/v1/products?select=${fields}&id=eq.${sku}&limit=1`, { headers });
    rows = r.ok ? await r.json() : [];
  }
  return rows[0] || null;
}

export default async function handler(req, res) {
  const sku = String(req.query.sku || '').slice(0, 64);
  const target = `${SITE}/?produto=${encodeURIComponent(sku)}`;

  let p = null;
  try { if (ANON && sku) p = await fetchProduct(sku); } catch { /* segue sem OG */ }

  if (!p) { res.statusCode = 302; res.setHeader('Location', sku ? target : SITE); res.end(); return; }

  const contentId = String(p.sku || p.id);
  const promo = Number(p.promotional_price || 0);
  const price = promo > 0 && promo < p.price ? promo : Number(p.price || 0);
  const desc = String(p.description || p.bot_description || `${p.name} — peça premium selecionada, Fluxo Outlet.`).replace(/\s+/g, ' ').trim();
  // og:image em JPG (WhatsApp não curte webp em preview) e ~1200px
  const ogImg = p.image ? `https://wsrv.nl/?url=${encodeURIComponent(String(p.image).split('?')[0])}&w=1200&q=85&output=jpg` : `${SITE}/og-image.jpg`;
  const canonical = `${SITE}/p/${encodeURIComponent(contentId)}`;
  const isKit = p.is_kit === true;
  const inStock = Number(p.stock || 0) > 0;
  const images = [p.image, ...(Array.isArray(p.gallery) ? p.gallery : [])].filter(Boolean);
  // Marca real quando a subcategoria é marca; senão a loja (não inventar grife).
  const MARCAS = { LV: 'Louis Vuitton', GUCCI: 'Gucci', ARMANI: 'Armani', LACOSTE: 'Lacoste', BOSS: 'Boss', NIKE: 'Nike', BALMAIN: 'Balmain', DIESEL: 'Diesel', ZARA: 'Zara', BALENCIAGA: 'Balenciaga', 'CALVIN KLEIN': 'Calvin Klein', 'PATEK PHILIPPE': 'Patek Philippe', DG: 'Dolce & Gabbana', 'DOLCE E GABBANA': 'Dolce & Gabbana', DIOR: 'Dior', ADIDAS: 'Adidas', 'CASA BLANCA': 'Casa Blanca', PUMA: 'Puma', PRADA: 'Prada', OAKLEY: 'Oakley' };
  const brand = MARCAS[String(p.subcategory || '').trim().toUpperCase()] || 'Fluxo Outlet';
  const seller = {
    '@type': 'Store', name: 'Fluxo Outlet', url: SITE,
    telephone: '+5534984148067',
    address: { '@type': 'PostalAddress', streetAddress: 'Orlando Rodrigues da Cunha, 2396 - Abadia', addressLocality: 'Uberaba', addressRegion: 'MG', addressCountry: 'BR' },
  };
  const offer = (extra = {}) => ({
    '@type': 'Offer', priceCurrency: 'BRL', price: price.toFixed(2), url: canonical,
    itemCondition: 'https://schema.org/NewCondition', seller, ...extra,
  });
  // Peça com tamanhos: ProductGroup + variante por tamanho com estoque real.
  // Kit: sem availability afirmada (montado das peças, disponibilidade no WhatsApp).
  const variantes = (Array.isArray(p.sizes) ? p.sizes : [])
    .map((s) => ({ tamanho: String(s.size), estoque: Number(s.stock || 0) }))
    .filter((s) => s.estoque > 0);
  const ldObj = !isKit && variantes.length ? {
    '@context': 'https://schema.org', '@type': 'ProductGroup',
    name: p.name, sku: contentId, productGroupID: String(p.id),
    image: images, description: desc, url: canonical,
    brand: { '@type': 'Brand', name: brand },
    ...(p.color ? { color: String(p.color).toLowerCase() } : {}),
    variesBy: ['https://schema.org/size'],
    hasVariant: variantes.map((t) => ({
      '@type': 'Product', name: `${p.name} - tamanho ${t.tamanho}`,
      sku: contentId, size: t.tamanho,
      offers: offer({
        availability: 'https://schema.org/InStock',
        inventoryLevel: { '@type': 'QuantitativeValue', value: t.estoque },
      }),
    })),
  } : {
    '@context': 'https://schema.org', '@type': 'Product',
    name: p.name, sku: contentId, image: images, description: desc, url: canonical,
    brand: { '@type': 'Brand', name: brand },
    offers: offer(isKit ? {} : {
      availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
    }),
  };
  const ld = JSON.stringify(ldObj).replace(/</g, '\\u003c');

  // Marca + cor no título: nomes repetidos ("Camisa premium") viram distinguíveis
  // no preview do WhatsApp/Google, igual ao card do catálogo.
  const brandColor = [p.subcategory, p.color]
    .map((x) => String(x || '').trim())
    .filter((x) => x && !String(p.name || '').toLowerCase().includes(x.toLowerCase()))
    .join(' · ');
  const displayName = brandColor ? `${p.name} · ${brandColor}` : p.name;
  const title = `${displayName} | FLUXO OUTLET`;
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="Fluxo Outlet">
<meta property="og:title" content="${esc(displayName)} — R$ ${price.toFixed(2).replace('.', ',')}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(ogImg)}">
<meta property="og:url" content="${canonical}">
<meta property="product:price:amount" content="${price.toFixed(2)}">
<meta property="product:price:currency" content="BRL">
${isKit ? '' : `<meta property="product:availability" content="${inStock ? 'in stock' : 'out of stock'}">`}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(displayName)} — R$ ${price.toFixed(2).replace('.', ',')}">
<meta name="twitter:image" content="${esc(ogImg)}">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<script>location.replace(${JSON.stringify(target)});</script>
<script type="application/ld+json">${ld}</script>
</head><body><a href="${esc(target)}">${esc(p.name)} — ver na Fluxo Outlet</a></body></html>`;

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=3600');
  res.end(html);
}
