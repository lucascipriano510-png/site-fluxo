// =====================================================================
// FLUXO OUTLET — Utilitários de imagem (otimização via CDN wsrv.nl)
// Uploads são salvos em ALTA RESOLUÇÃO (1–5 MB). O proxy wsrv.nl faz
// resize + WebP on-the-fly; sem ele um card de ~200px baixaria o original
// inteiro. O onError do <img> sempre cai pra URL original se o proxy falhar.
// =====================================================================

// Flag de sessão: se wsrv.nl falhou nessa sessão, pula o proxy em todas as imagens.
// Chave _v2: reseta qualquer trava antiga que tenha ficado presa no navegador
// (uma falha transitória do wsrv desligava o proxy e servia o original cru,
// ignorando largura/qualidade/sharpen — causa de "não muda nada faça o que fizer").
const WSRV_FAILED_KEY = 'wsrv_failed_v2';
let wsrvFailed = sessionStorage.getItem(WSRV_FAILED_KEY) === '1';

export const markWsrvFailed = () => {
  wsrvFailed = true;
  try { sessionStorage.setItem(WSRV_FAILED_KEY, '1'); } catch {}
};

// Otimização de imagens via CDN (WebP + resize on-the-fly).
// `sharp` = força do sharpen pós-redução (1 = suave/padrão). Subir ajuda
// detalhes finos de alto contraste (símbolos, detalhes brancos em tecido escuro)
// a voltar a "estalar" — é o que mais revela detalhe sem aumentar a resolução.
export const optimizeImage = (src, width = 600, quality = 90, sharp = 1) => {
  if (!src || typeof src !== 'string') return src;
  if (src.startsWith('data:') || src.startsWith('blob:')) return src;
  // Assets do próprio site (ex.: fallback da logo) já são servidos pelo Vercel;
  // não enviar caminhos relativos ao proxy de imagens externo.
  if (src.startsWith('/') && !src.startsWith('//')) return src;
  try {
    const clean = src.split('?')[0];

    // Unsplash: otimização via parâmetros nativos
    if (clean.includes('images.unsplash.com')) {
      const u = new URL(src);
      u.searchParams.set('w', String(width));
      u.searchParams.set('q', String(quality));
      u.searchParams.set('fm', 'webp');
      u.searchParams.set('fit', 'crop');
      return u.toString();
    }

    // Se wsrv.nl já falhou nessa sessão, usa URL direta para qualquer origem
    if (wsrvFailed) return src;

    // Supabase Storage + demais URLs externas: wsrv.nl faz resize + WebP on-the-fly.
    // &sharp = sharpen pós-redução (o pulo do gato): imagem reduzida fica mole;
    // o sharpen devolve o "estalo" de nitidez que as CDNs profissionais aplicam.
    return `https://wsrv.nl/?url=${encodeURIComponent(clean)}&w=${width}&q=${quality}&output=webp&we&sharp=${sharp}`;
  } catch {
    return src;
  }
};

export const buildSrcSet = (src, widths = [400, 600, 900, 1200, 1600], quality = 90) => {
  if (!src) return undefined;
  return widths.map((w) => `${optimizeImage(src, w, quality)} ${w}w`).join(', ');
};

// Pré-aquece imagens no cache do navegador (galeria da página de produto):
// trocar de foto ou olhar as miniaturas nunca mostra quadrado escuro carregando.
// Set dedupe: aquecer duas vezes a mesma URL não dispara request de novo.
const warmedUrls = new Set();
export const warmImages = (urls) => {
  (urls || []).forEach((u) => {
    if (!u || typeof u !== 'string' || warmedUrls.has(u)) return;
    warmedUrls.add(u);
    const img = new Image();
    img.decoding = 'async';
    img.src = u;
  });
};

// Normaliza o dado de imagem de categoria: aceita string (url) ou { url, pos }.
export const getCatImgData = (val) => {
  if (!val) return { url: null, pos: '50% 50%' };
  if (typeof val === 'string') return { url: val, pos: '50% 50%' };
  return { url: val.url || null, pos: val.pos || '50% 50%' };
};

// Transformação do Supabase Storage (render/image): versão leve SÓ pro mobile
// (auditoria 2026-12-16). Medido: foto da grade a 480px/q70 ≈ 18–50 KB contra
// ~90–230 KB do candidato 640/q80 que o celular escolhia no srcset do wsrv.
// Desktop NÃO usa isto — continua no wsrv em alta (qualidade que a dona
// calibrou no computador). Só vale pra URL pública do Storage; qualquer outra
// origem devolve null e o <picture> nem é montado (cai no comportamento atual).
export const supabaseTransform = (src, width = 480, quality = 70) => {
  if (!src || typeof src !== 'string') return null;
  const clean = src.split('?')[0];
  if (!clean.includes('/storage/v1/object/public/')) return null;
  return `${clean.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/')}?width=${width}&quality=${quality}`;
};

export const buildMobileSrcSet = (src, widths = [320, 480, 640], quality = 70) => {
  const parts = widths
    .map((w) => { const u = supabaseTransform(src, w, quality); return u ? `${u} ${w}w` : null; })
    .filter(Boolean);
  return parts.length ? parts.join(', ') : undefined;
};
