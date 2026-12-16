import React from 'react';

// Hero de vídeo da marca — no lugar do BannerCarousel (dono, 2026-07-11).
// Asset: public/hero-brand.mp4 (Veo 720p, 10s, 1,8 MB, sem áudio; marca d'água
// removida via delogo). Autoplay mudo em loop; quem pede motion reduzido vê só
// o poster. Pra voltar ao carrossel: restaurar <BannerCarousel/> no App.jsx.
const HeroVideo = () => {
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  // Autoplay no mobile E desktop (dona, 2026-12-16: o vídeo da hero é o que
  // deixa o site top; poster com play no celular removido).
  const [videoReady, setVideoReady] = React.useState(false);

  React.useEffect(() => {
    if (reduce) return;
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
  }, [reduce]);

  return (
    <section className="flux-hero-stage">
      <div className="flux-hero relative w-full overflow-hidden bg-[var(--flux-void)] select-none">
        {reduce ? (
          <img src="/hero-poster.jpg" alt="Fluxo Outlet" className="flux-hero__media w-full aspect-video lg:aspect-auto lg:h-[580px] object-cover" draggable={false} />
        ) : (
          <video
            src={videoReady ? '/hero-brand.mp4' : undefined}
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
