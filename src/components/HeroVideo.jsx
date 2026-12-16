import React from 'react';

// Hero de vídeo da marca — no lugar do BannerCarousel (dono, 2026-07-11).
// Asset: public/hero-brand.mp4 (Veo 720p, 10s, 1,8 MB, sem áudio; marca d'água
// removida via delogo). Autoplay mudo em loop; quem pede motion reduzido vê só
// o poster. Pra voltar ao carrossel: restaurar <BannerCarousel/> no App.jsx.
const HeroVideo = () => {
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  // MOBILE (auditoria 2026-12-16): o vídeo de 1,85 MB competia com o catálogo no
  // 4G. No celular o hero nasce no poster (65 KB) e o vídeo só baixa se a pessoa
  // tocar pra tocar. Desktop segue EXATAMENTE como antes (autoplay no idle).
  const isMobile = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023px)')?.matches;
  const saveData = typeof navigator !== 'undefined' && (navigator.connection?.saveData || /2g/.test(navigator.connection?.effectiveType || ''));
  const [videoReady, setVideoReady] = React.useState(false);
  const [mobilePlay, setMobilePlay] = React.useState(false);

  React.useEffect(() => {
    if (reduce || isMobile || saveData) return;
    let idleId = 0;
    let timerId = 0;
    const startWhenIdle = () => {
      if ('requestIdleCallback' in window) {
        idleId = window.requestIdleCallback(() => setVideoReady(true), { timeout: 2500 });
      } else {
        timerId = window.setTimeout(() => setVideoReady(true), 1500);
      }
    };
    if (document.readyState === 'complete') startWhenIdle();
    else window.addEventListener('load', startWhenIdle, { once: true });
    return () => {
      window.removeEventListener('load', startWhenIdle);
      if ('cancelIdleCallback' in window && idleId) window.cancelIdleCallback(idleId);
      if (timerId) window.clearTimeout(timerId);
    };
  }, [reduce, isMobile, saveData]);

  return (
    <section className="flux-hero-stage">
      <div className="flux-hero relative w-full overflow-hidden bg-[var(--flux-void)] select-none">
        {reduce || ((isMobile || saveData) && !mobilePlay) ? (
          <button type="button" onClick={() => setMobilePlay(true)} aria-label="Tocar vídeo da Fluxo Outlet" className="relative block w-full cursor-pointer">
            <img src="/hero-poster.jpg" alt="Fluxo Outlet" className="flux-hero__media w-full aspect-video lg:aspect-auto lg:h-[580px] object-cover" draggable={false} />
            {!reduce && (
              <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm border border-white/25">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
                </span>
              </span>
            )}
          </button>
        ) : (
          <video
            src={(videoReady || mobilePlay) ? '/hero-brand.mp4' : undefined}
            poster="/hero-poster.jpg"
            autoPlay
            muted
            loop
            playsInline
            preload="none"
            aria-label="Fluxo Outlet"
            className="flux-hero__media w-full aspect-video lg:aspect-auto lg:h-[580px] object-cover"
          />
        )}
      </div>
    </section>
  );
};

export default HeroVideo;
