// =====================================================================
// FLUXO OUTLET — Edge Function: meta-catalog
// Feed CSV de produtos pro CATÁLOGO DO META (Gerenciador de Comércio).
// O Meta busca esta URL sozinho (agendado) e mantém o catálogo em sincronia
// com a tabela `products`: estoque zerou -> "out of stock"; produto novo
// entra; oferta viva vira sale_price.
//
// URL do feed (colar no Meta em "Usar um URL"):
//   https://<project>.supabase.co/functions/v1/meta-catalog?token=<FEED_TOKEN>
//
// Auth: token na query string (o fetcher do Meta não manda Authorization
// header, então a função é deployada com verify_jwt=false e valida o token
// aqui). Os dados são os mesmos públicos do site — o token só evita scraping
// preguiçoso do CSV pronto.
//
// Formato legado (padrão): `id` mantém SKU único ou ID próprio em colisões.
// Formato `?format=variants`: cada tamanho vira um item com `item_group_id` igual
// ao ID legado e `id` variante estável; eventos enviam ambos para correspondência.
//
// Título do item: nome base + tamanhos EM ESTOQUE do SKU ("Tênis Gucci 41",
// "Chinelo 41, 42") — o MESMO título para todas as variantes do SKU, porque o
// WhatsApp agrupa por item_group_id e a lista só mostra nome e preço. PADRÃO
// (cinto, boné, óculos...) não ganha sufixo.
// =====================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

const FEED_TOKEN = 'flx-feed-x7K2m9Qw4Zr8pT3v';
const SITE_URL = 'https://www.fluxooutlet.com.br';
const BRAND = 'Fluxo Outlet';

const FN_VERSION = '2026-12-10.1';

// Categoria padronizada para descoberta na Meta. Mantemos product_type abaixo
// com a hierarquia própria da Fluxo para conjuntos e filtros personalizados.
const GOOGLE_CATEGORY: Record<string, string> = {
  'BAG/BOLSA': 'Apparel & Accessories > Handbags, Wallets & Cases > Handbags',
  'BERMUDA': 'Apparel & Accessories > Clothing > Shorts',
  'BONÉ': 'Apparel & Accessories > Clothing Accessories > Hats',
  'CALÇA': 'Apparel & Accessories > Clothing > Pants',
  'CAMISA': 'Apparel & Accessories > Clothing > Shirts & Tops',
  'CHINELO': 'Apparel & Accessories > Shoes',
  'CINTO': 'Apparel & Accessories > Clothing Accessories > Belts',
  'CONJUNTO': 'Apparel & Accessories > Clothing > Outfit Sets',
  'TÊNIS': 'Apparel & Accessories > Shoes',
  'ÓCULOS': 'Apparel & Accessories > Clothing Accessories > Sunglasses',
};

function isVideoUrl(value: unknown): boolean {
  try {
    const pathname = new URL(String(value || ''), SITE_URL).pathname;
    return /\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(pathname);
  } catch {
    return false;
  }
}

function normaliseSizes(product: any): Array<{ size: string; stock: number }> {
  const bySize = new Map<string, { size: string; stock: number }>();
  for (const entry of Array.isArray(product?.sizes) ? product.sizes : []) {
    const size = String(typeof entry === 'string' ? entry : entry?.size ?? '').trim();
    if (!size) continue;
    const stock = Math.max(0, Number(typeof entry === 'string' ? product.stock : entry?.stock) || 0);
    const key = size.toLocaleLowerCase();
    const existing = bySize.get(key);
    if (existing) existing.stock += stock;
    else bySize.set(key, { size, stock });
  }
  return [...bySize.values()];
}

// Tamanho no nome: a lista do catálogo do WhatsApp só mostra nome e preço,
// então o tamanho precisa estar no título para o cliente saber se tem o dele.
function isPadraoSize(size: string): boolean {
  const s = size.trim().toLocaleLowerCase('pt-BR');
  return s === 'padrão' || s === 'padrao' || s === 'único' || s === 'unico' || s === 'one size';
}

const LETTER_SIZE_ORDER = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'EG', 'EXG'];

function sortSizes(sizes: string[]): string[] {
  return [...sizes].sort((a, b) => {
    const na = Number(a.trim().replace(',', '.'));
    const nb = Number(b.trim().replace(',', '.'));
    const aNum = a.trim() !== '' && !Number.isNaN(na);
    const bNum = b.trim() !== '' && !Number.isNaN(nb);
    if (aNum && bNum) return na - nb;
    if (aNum) return -1;
    if (bNum) return 1;
    const ia = LETTER_SIZE_ORDER.indexOf(a.trim().toLocaleUpperCase('pt-BR'));
    const ib = LETTER_SIZE_ORDER.indexOf(b.trim().toLocaleUpperCase('pt-BR'));
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b, 'pt-BR');
  });
}

// Nome de exibição do SKU: base + tamanhos em estoque (iguais para todas as
// variantes do SKU). Sem tamanho em estoque ou só PADRÃO: só o nome base.
function displayName(base: string, sizes: Array<{ size: string; stock: number }>): string {
  const inStock = sortSizes(
    sizes.filter((s) => s.stock > 0 && !isPadraoSize(s.size)).map((s) => s.size),
  );
  if (inStock.length === 0) return base;
  return `${base} ${inStock.join(', ')}`;
}

// Escapa um campo CSV (aspas, vírgulas, quebras de linha).
function csv(v: unknown): string {
  const s = String(v ?? '').replace(/\r?\n/g, ' ').trim();
  return `"${s.replace(/"/g, '""')}"`;
}

function moneyBRL(n: number): string {
  return `${(Math.round(n * 100) / 100).toFixed(2)} BRL`;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const variantFeed = url.searchParams.get('format') === 'variants';
  if (url.searchParams.get('token') !== FEED_TOKEN) {
    return new Response('Unauthorized', { status: 401 });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data, error } = await admin
    .from('products')
    .select('id, sku, name, description, bot_description, price, promotional_price, offer_active, offer_discount_percent, offer_ends_at, stock, sizes, image, gallery, category, subcategory, color, material, is_kit, is_active')
    .order('id', { ascending: true });

  if (error) {
    return new Response(`feed error: ${error.message}`, { status: 500 });
  }

  const now = Date.now();
  const feedProducts = (data || []).filter((p) =>
    p.is_kit !== true && p.is_active !== false && Boolean(p.image) && Number(p.price || 0) > 0
  );
  const skuCounts = new Map<string, number>();
  for (const p of feedProducts) {
    const sku = String(p.sku || '').trim();
    if (sku) skuCounts.set(sku, (skuCounts.get(sku) || 0) + 1);
  }
  const header = variantFeed ? [
    'id', 'title', 'description', 'availability', 'condition',
    'price', 'sale_price', 'link', 'image_link', 'additional_image_link',
    'brand', 'color', 'material', 'product_type', 'google_product_category', 'item_group_id', 'size',
  ].join(',') : [
    'id', 'title', 'description', 'availability', 'condition',
    'price', 'sale_price', 'link', 'image_link', 'additional_image_link',
    'brand', 'color', 'material', 'product_type', 'google_product_category',
  ].join(',');

  const lines: string[] = [header];

  for (const p of feedProducts) {
    if (p.is_kit === true) continue;            // kit não tem estoque próprio
    if (p.is_active === false) continue;
    if (!p.image) continue;                     // Meta exige image_link
    const price = Number(p.price || 0);
    if (price <= 0) continue;                   // Meta exige preço > 0

    // SKUs únicos mantêm os IDs atuais. Colisões usam o ID próprio do produto,
    // exatamente como o Pixel/CAPI e o deeplink do site.
    const sku = String(p.sku || '').trim();
    const duplicateSku = Boolean(sku && (skuCounts.get(sku) || 0) > 1);
    const contentId = sku && !duplicateSku ? sku : String(p.id);
    const productLink = duplicateSku
      ? `${SITE_URL}/?produto_id=${encodeURIComponent(String(p.id))}`
      : `${SITE_URL}/?produto=${encodeURIComponent(contentId)}`;

    // sale_price: Oferta do Dia viva tem prioridade; senão preço promocional.
    let sale: number | null = null;
    const pct = Number(p.offer_discount_percent || 0);
    const offerLive = p.offer_active === true && pct > 0 &&
      p.offer_ends_at && new Date(p.offer_ends_at).getTime() > now;
    if (offerLive) {
      sale = price * (1 - pct / 100);
    } else if (Number(p.promotional_price || 0) > 0 && Number(p.promotional_price) < price) {
      sale = Number(p.promotional_price);
    }

    const description = String(p.description || p.bot_description || '').trim()
      || `${p.name} — peça premium selecionada, Fluxo Outlet.`;

    const gallery = [...new Set((Array.isArray(p.gallery) ? p.gallery : [])
      .filter(Boolean)
      .filter((src) => !isVideoUrl(src) && String(src) !== String(p.image)))
    ].slice(0, 10);
    const productType = [p.category, p.subcategory].filter(Boolean).join(' > ');
    const categoryKey = String(p.category || '').trim().toLocaleUpperCase('pt-BR');
    const googleProductCategory = GOOGLE_CATEGORY[categoryKey] || '';

    if (variantFeed) {
      const sizes = normaliseSizes(p);
      if (sizes.length === 0) {
        console.warn(`[meta-catalog] produto sem tamanho omitido no feed de variantes: ${contentId}`);
        continue;
      }
      const title = displayName(p.name, sizes);
      for (const variant of sizes) {
        const variantId = `${contentId}__${encodeURIComponent(variant.size)}`;
        lines.push([
          csv(variantId), csv(title), csv(description),
          csv(variant.stock > 0 ? 'in stock' : 'out of stock'), csv('new'),
          csv(moneyBRL(price)), csv(sale != null ? moneyBRL(sale) : ''),
          csv(productLink), csv(p.image), csv(gallery.join(',')),
          csv(BRAND), csv(p.color || ''), csv(p.material || ''), csv(productType),
          csv(googleProductCategory),
          csv(contentId), csv(variant.size),
        ].join(','));
      }
      continue;
    }

    lines.push([
      csv(contentId), csv(displayName(p.name, normaliseSizes(p))), csv(description),
      csv(Number(p.stock || 0) > 0 ? 'in stock' : 'out of stock'), csv('new'),
      csv(moneyBRL(price)), csv(sale != null ? moneyBRL(sale) : ''),
      csv(productLink), csv(p.image), csv(gallery.join(',')),
      csv(BRAND), csv(p.color || ''), csv(p.material || ''), csv(productType),
      csv(googleProductCategory),
    ].join(','));
  }

  console.log(`[meta-catalog] v${FN_VERSION} feed ${variantFeed ? 'variants' : 'legacy'} servido: ${lines.length - 1} itens`);

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      ...(variantFeed ? { 'X-Meta-Feed-Format': 'variants' } : {}),
    },
  });
});
