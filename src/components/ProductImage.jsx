import React from 'react';
import { optimizeImage, buildSrcSet, buildMobileSrcSet, markWsrvFailed } from '../lib/images';

const ProductImage = ({ src, alt, isOutOfStock, priority = false, order = 1000, sizes: sizesProp, fixedWidth, fullRes = false }) => {
  const [loaded, setLoaded] = React.useState(false);
  const [inView, setInView] = React.useState(priority);
  const wrapperRef = React.useRef(null);

  // Carrega pouco antes de a imagem entrar no viewport, para preparar a rolagem
  // sem disparar downloads de várias telas de distância na primeira visita.
  // A prioridade alta fica reservada aos poucos itens marcados como priority.
  // Reset do fade SÓ quando a FOTO troca. Resetar também no flip de `priority`
  // (produto entra/sai do top-2 a cada busca/filtro/reordenação da grade)
  // apagava imagem JÁ carregada: o <img> persiste no DOM, 'load' não dispara de
  // novo e os 2 primeiros cards ficavam no blur de carregando pra sempre.
  React.useEffect(() => { setLoaded(false); }, [src]);

  React.useEffect(() => {
    if (!src) return;
    if (priority) { setInView(true); return; }
    setInView(false);
    const el = wrapperRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setInView(true); return; }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((entry) => {
        if (entry.isIntersecting) { setInView(true); io.disconnect(); }
      }),
      { rootMargin: '900px 0px', threshold: 0.01 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [src, priority]);

  // fullRes: serve a imagem ORIGINAL (sem wsrv/WebP) — teste de nitidez máxima no desktop.
  // fixedWidth: 1 imagem em alta via wsrv (sem srcset). Sem nenhum: modo responsivo.
  // srcset da grade: até 900w, q80 — a grade nunca exibe acima de ~640px CSS, então
  // 900w já cobre 2x DPR; 1200/1600 só existiam no srcset e nunca eram usados aqui
  // (a página do produto usa fullRes/zoom próprio). Menos variantes = menos
  // requests distintos pro wsrv e melhor aproveitamento do cache dele.
  const srcSet = (fullRes || fixedWidth) ? undefined : buildSrcSet(src, [320, 480, 640, 900], 80);
  // MOBILE (<=1023px): foto leve via transform do Supabase (480px/q70 ≈ 18–50 KB
  // medidos, contra ~90–230 KB do candidato que o celular pegava). Desktop segue
  // EXATAMENTE como antes (fixedWidth wsrv em alta / srcset wsrv) — regra da dona
  // 2026-12-16: qualidade do computador não se mexe.
  const mobileSrcSet = (fullRes || fixedWidth) ? undefined : buildMobileSrcSet(src, [320, 480, 640, 900], 70);
  const imgSizes = (fullRes || fixedWidth) ? undefined : (sizesProp || "(min-width: 1280px) 22vw, (min-width: 1024px) 30vw, 50vw");

  return (
    <div ref={wrapperRef} className="absolute inset-0">
      {/* Placeholder SEM rede: antes era um preview de 32px via wsrv.nl (LQIP blur-up).
          Medido em 10/dez/2026: o preview de 32px (~300 bytes) custava os mesmos ~1,5s
          de latência do wsrv que a foto inteira — o wsrv busca o original de ~2MB no
          Supabase (sem cache) a cada request. Ou seja, cada card fazia DOIS requests
          lentos ao wsrv (preview + foto). O gradiente abaixo cumpre o mesmo papel
          visual (nunca encara quadrado vazio esperando) com ZERO request — a foto
          nítida entra por cima e o placeholder some. */}
      {(priority || inView) && !loaded && src && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute', inset: 0, zIndex: 1,
            background: 'radial-gradient(120% 100% at 50% 40%, #27272a 0%, #18181b 70%)',
          }}
        />
      )}
      {(priority || inView) && (
        <picture>
          {mobileSrcSet && <source media="(max-width: 1023px)" srcSet={mobileSrcSet} sizes={imgSizes} />}
        <img
          // Rede de segurança do fade: se o 'load' já tiver acontecido quando o
          // elemento (re)entra no DOM (cache de memória, remontagem), destrava
          // sem depender do evento — imagem pronta nunca fica invisível.
          ref={(el) => { if (el && el.complete && el.naturalWidth > 0) setLoaded(true); }}
          src={fullRes ? src : optimizeImage(src, fixedWidth || 800, fixedWidth ? 85 : 80)}
          srcSet={srcSet}
          sizes={imgSizes}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          onLoad={() => setLoaded(true)}
          onError={(e) => {
            if (!e.target.dataset.fallback) {
              e.target.dataset.fallback = '1';
              markWsrvFailed();
              e.target.src = src; // URL original do Supabase sem proxy
              e.target.srcset = '';
              const picSource = e.target.closest('picture')?.querySelector('source');
              if (picSource) picSource.remove();
            }
          }}
          draggable={false}
          style={{ pointerEvents: 'none' }}
          // Sem transição no reveal (dono, 2026-07-19): foto pronta APARECE, não
          // "surge" — o fade dava mais 300ms de cara de carregando à toa.
          className={`w-full h-full object-contain ${loaded ? 'opacity-100' : 'opacity-0'} ${isOutOfStock ? 'grayscale opacity-40' : ''}`}
        />
        </picture>
      )}
    </div>
  );
};

export default ProductImage;
