/* Fluxo Outlet — service worker SEGURO (passo 8 atrito, 2026-12-18).
 *
 * Regra de ouro: cache NUNCA é fonte de verdade de preço/estoque.
 *  - Dados (Supabase REST/auth/functions, /api/*, qualquer POST): o SW nem
 *    intercepta — rede direta, sempre. Esgotado não volta por cache.
 *  - HTML (navegação): network-first com teto de 2,5s; só cai pro shell
 *    salvo se a rede falhar/demorar — versão nova entra na visita seguinte,
 *    ninguém fica preso em versão velha.
 *  - /assets/* (nome com hash, imutável): cache-first. O cache de assets
 *    NÃO é versionado nem apagado na troca de SW: página antiga aberta
 *    continua achando os chunks dela; nome novo = entrada nova.
 *  - Imagens de produto (wsrv/Supabase storage) e fontes: serve do cache
 *    na hora e revalida atrás (SWR) — grade instantânea na volta do
 *    Instagram, foto trocada aparece na visita seguinte.
 *  - Vídeo/áudio e Range: fora do SW (HTTP cache + streaming do browser).
 * Sem push notification. Pra matar o SW numa emergência: publicar este
 * arquivo só com self.registration.unregister() + limpeza de caches.
 */
const VERSION = 'v1';
const SHELL_CACHE = `fluxo-shell-${VERSION}`;
const ASSETS_CACHE = 'fluxo-assets-v1'; // sem versão de propósito (hash)
const IMAGES_CACHE = 'fluxo-images-v1';
const FONTS_CACHE = 'fluxo-fonts-v1';
const KEEP = [SHELL_CACHE, ASSETS_CACHE, IMAGES_CACHE, FONTS_CACHE];
const NAV_TIMEOUT_MS = 2500;
const SHELL_URLS = ['/', '/manifest.webmanifest', '/favicon.svg', '/hero-poster.jpg', '/brand-logo-fallback.webp'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // Individual e tolerante: um asset faltando não derruba a instalação.
    await Promise.allSettled(SHELL_URLS.map(async (u) => {
      const res = await fetch(u, { cache: 'no-cache' });
      if (res.ok) await cache.put(u, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !KEEP.includes(n)).map((n) => caches.delete(n)));
    await Promise.all([trim(ASSETS_CACHE, 160), trim(IMAGES_CACHE, 260), trim(FONTS_CACHE, 40)]);
    await self.clients.claim();
  })());
});

// A 1ª visita carrega os assets ANTES do SW controlar a página; sem isto
// eles só entrariam no cache na 2ª visita (e a instantânea seria a 3ª).
// A página manda os /assets/* que ela já carregou e o SW guarda os que
// faltam (HTTP cache imutável torna isso quase grátis na rede).
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'PRECACHE_ASSETS' || !Array.isArray(data.urls)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(ASSETS_CACHE);
    await Promise.allSettled(data.urls.slice(0, 60).map(async (u) => {
      const url = new URL(u, self.location.origin);
      if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) return;
      if (await cache.match(url.href)) return;
      const res = await fetch(url.href);
      if (res.ok) await cache.put(url.href, res);
    }));
  })());
});

async function trim(name, max) {
  try {
    const cache = await caches.open(name);
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
  } catch { /* poda é ganho, nunca erro */ }
}

function cacheFirst(cacheName, request, event) {
  return caches.open(cacheName).then(async (cache) => {
    const hit = await cache.match(request, { ignoreVary: true });
    if (hit) return hit;
    const res = await fetch(request);
    if (res.ok || res.type === 'opaque') event.waitUntil(cache.put(request, res.clone()));
    return res;
  });
}

function staleWhileRevalidate(cacheName, request, event) {
  return caches.open(cacheName).then(async (cache) => {
    const hit = await cache.match(request, { ignoreVary: true });
    const network = fetch(request).then((res) => {
      if (res.ok || res.type === 'opaque') event.waitUntil(cache.put(request, res.clone()));
      return res;
    }).catch(() => null);
    if (hit) { event.waitUntil(network); return hit; }
    const res = await network;
    if (res) return res;
    throw new Error('offline sem cache');
  });
}

async function navigationFirst(request, event) {
  const cache = await caches.open(SHELL_CACHE);
  const network = fetch(request).then(async (res) => {
    const type = res.headers.get('content-type') || '';
    if (res.ok && type.includes('text/html')) {
      // Shell salvo é sempre o HTML mais novo que a rede já entregou.
      event.waitUntil(cache.put('/', res.clone()));
    }
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
    const shell = await cache.match('/', { ignoreSearch: true });
    if (shell) { event.waitUntil(network.catch(() => null)); return shell; }
    return await network;
  } catch {
    const shell = await cache.match('/', { ignoreSearch: true });
    if (shell) return shell;
    throw new Error('offline sem shell');
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return; // POST/PUT/DELETE: rede direta
  if (request.headers.has('range')) return; // vídeo/streaming: browser
  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (request.mode === 'navigate' && sameOrigin) {
    event.respondWith(navigationFirst(request, event));
    return;
  }
  if (sameOrigin) {
    if (url.pathname.startsWith('/api/')) return; // dado dinâmico: rede direta
    if (url.pathname.startsWith('/assets/')) {
      event.respondWith(cacheFirst(ASSETS_CACHE, request, event));
      return;
    }
    if (/\.(?:mp4|webm|mov|mp3|wav)$/i.test(url.pathname)) return; // mídia: browser
    if (url.pathname === '/sw.js') return;
    // Estáticos de nome fixo (poster, logo, favicon, manifest...): SWR.
    event.respondWith(staleWhileRevalidate(SHELL_CACHE, request, event));
    return;
  }
  // Cross-origin: só imagem e fonte entram no cache. Supabase REST/auth/
  // functions (preço, estoque, conta) e qualquer outro dado: rede direta.
  const isSupabaseImage = /\.supabase\.co$/.test(url.hostname)
    && (url.pathname.startsWith('/storage/v1/object/public/')
      || url.pathname.startsWith('/storage/v1/render/image/public/'))
    && request.destination === 'image';
  if (url.hostname === 'wsrv.nl' || isSupabaseImage) {
    event.respondWith(staleWhileRevalidate(IMAGES_CACHE, request, event));
    return;
  }
  if (url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirst(FONTS_CACHE, request, event));
    return;
  }
  if (url.hostname === 'fonts.googleapis.com') {
    event.respondWith(staleWhileRevalidate(FONTS_CACHE, request, event));
    return;
  }
  // Resto (Meta, Supabase dados, WhatsApp...): não intercepta.
});
