// Registro do service worker seguro (passo 8 atrito, 2026-12-18).
// Só produção, depois do load + idle: registrar nunca compete com hero/LCP.
// O SW (public/sw.js) é network-first pra HTML e NEM intercepta dado
// (Supabase//api) — preço/estoque sempre da rede. Aqui também mora o aviso
// honesto de offline: shell/grade salvos abrem, mas o cliente sabe que
// preço e estoque só conferem quando a internet voltar.

let banner = null;

function showOfflineBanner() {
  if (banner || !document.body) return;
  banner = document.createElement('div');
  banner.id = 'fluxo-offline-banner';
  banner.setAttribute('role', 'status');
  banner.textContent = 'Sem conexão — você está vendo a loja salva neste aparelho. Preço e estoque conferem quando a internet voltar.';
  banner.style.cssText = [
    'position:fixed', 'left:16px', 'right:16px',
    'bottom:calc(16px + env(safe-area-inset-bottom))', 'z-index:9998',
    'padding:12px 16px', 'border-radius:16px',
    'background:rgba(24,24,27,.96)', 'color:#fafafa',
    'border:1px solid rgba(255,255,255,.16)',
    'font:600 13px/1.45 Archivo,Arial,sans-serif', 'text-align:center',
    'box-shadow:0 18px 40px -18px rgba(0,0,0,.8)',
  ].join(';');
  document.body.appendChild(banner);
}

function hideOfflineBanner() {
  if (banner) { banner.remove(); banner = null; }
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;

  window.addEventListener('offline', showOfflineBanner);
  window.addEventListener('online', hideOfflineBanner);
  if (!navigator.onLine) showOfflineBanner();

  const register = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((registration) => {
        // Guarda no SW os assets que esta visita já carregou (eles nascem
        // antes do SW controlar): a 2ª visita abre do cache mesmo se o
        // webview do Instagram tiver limpado o HTTP cache.
        const precache = () => {
          const worker = registration.active || navigator.serviceWorker.controller;
          if (!worker) return;
          const urls = performance.getEntriesByType('resource')
            .map((e) => e.name)
            .filter((u) => u.startsWith(window.location.origin + '/assets/'));
          if (urls.length) worker.postMessage({ type: 'PRECACHE_ASSETS', urls });
        };
        if (registration.active) precache();
        else navigator.serviceWorker.ready.then(precache).catch(() => {});
        // Volta do Instagram (aba visível de novo) = checar versão nova,
        // no máximo 1x/hora. Sem reload forçado: a página aberta segue
        // intacta; a próxima navegação já pega o HTML novo da rede.
        let lastCheck = Date.now();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          if (Date.now() - lastCheck < 3600000) return;
          lastCheck = Date.now();
          registration.update().catch(() => {});
        });
      })
      .catch(() => { /* sem SW a loja funciona igual — ganho progressivo */ });
  };

  const idle = () => {
    if ('requestIdleCallback' in window) window.requestIdleCallback(register, { timeout: 3000 });
    else window.setTimeout(register, 800);
  };
  if (document.readyState === 'complete') idle();
  else window.addEventListener('load', idle, { once: true });
}
