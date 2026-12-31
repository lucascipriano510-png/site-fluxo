import ComoVeste, { hasComoVeste } from './ComoVeste';
import OfferCountdown from './OfferCountdown';
import ProductReviewsList from './ProductReviewsList';
import useEmblaCarousel from 'embla-carousel-react';
import ProductVideoPip from './ProductVideoPip';
import LiquidMetalCheckoutButton from './LiquidMetalCheckoutButton';
import React from 'react';
import SizeRowSelector, { SIZE_STRIKE_STYLE } from './SizeRowSelector';
import { buildSizeGrid } from '../lib/sizeGrid';
import { getMySize } from '../lib/mySize';
import StarRatingInline from './StarRatingInline';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Flame, MessageCircle, Ruler, Share2, ShieldCheck, ShoppingBag, Truck, X, Zap, ZoomIn } from 'lucide-react';
import { colorDot, pluralCat } from '../lib/catalogUi';
import { formatBRL } from '../lib/format';
import { hasSizeGuide } from './SizeGuideModal';
import { isOfferLive, offerEndsAt, offerPercent, offerPrice } from '../lib/offers';
import { buildMobileSrcSet, buildSrcSet, optimizeImage, supabaseTransform, warmImages } from '../lib/images';
import PixIcon from './PixIcon';
import { entregaHojeLabel } from '../lib/feriado';
import { useDialogLayer } from '../hooks/useDialogLayer';
import { emitSignal } from '../lib/leadSignals';
import { trackEvent } from '../lib/metaPixel';
import { isHighlightExcluded } from '../lib/highlights';

// Exclusividade implicita (Vitoria 2026-12-17): sem selo de peca unica;
// escassez uma vez, no tamanho escolhido (SizeRowSelector). Redundancia zero.

// Preço efetivo da peça (oferta > promo > normal) — mesma regra do card.
const effectivePrice = (p) => isOfferLive(p)
  ? offerPrice(p)
  : ((p?.promotional_price > 0 && p.promotional_price < p.price) ? p.promotional_price : (p?.price || 0));

// Linha Pix + parcelamento sob o preço. Oferta do Dia não acumula os 5% do
// Pix (regra da sacola). Cartão: até 2x só em compra a partir de R$50,
// sem prometer juros zero enquanto a conta do Mercado Pago não ativar.
const PriceExtras = ({ product }) => {
  const eff = effectivePrice(product);
  if (!(eff > 0)) return null;
  const live = isOfferLive(product);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="product-price-extras">
      {!live && (
        <span className="flex items-center gap-1.5 text-[12px] font-black" style={{ color: '#32BCAD' }}>
          <PixIcon size={13} /> {formatBRL(eff * 0.95)} no Pix <span className="text-zinc-500 font-bold">(5% OFF)</span>
        </span>
      )}
      <span className="text-[12px] font-bold text-zinc-400">
        {eff >= 50 ? 'ou até 2x no cartão em compras a partir de R$50' : 'ou 1x no cartão'}
      </span>
    </div>
  );
};

// Botão WhatsApp direto da página da peça — mesmo padrão/mensagem do card
// do catálogo (nome, SKU, categoria, preço e link /p/sku), com o tamanho
// escolhido quando já houver um.
const WhatsAppProductButton = ({ product, config, selectedSizes, variant = 'full', onNoSize = null }) => {
  const sizes = Object.keys(selectedSizes || {}).filter(k => selectedSizes[k] > 0)
    .map(k => selectedSizes[k] > 1 ? `${k} (${selectedSizes[k]}x)` : k);
  const eff = effectivePrice(product);
  const priceLine = isOfferLive(product)
    ? `🔥 OFERTA DO DIA (-${offerPercent(product)}%): R$ ${eff.toFixed(2).replace('.', ',')} (de R$ ${(product.price || 0).toFixed(2).replace('.', ',')})`
    : `Preço: R$ ${eff.toFixed(2).replace('.', ',')}`;
  const text = `Olá! Tenho interesse em um produto da Fluxo Outlet 👇\n\n*${product.name}*\nSKU: ${product.sku || 'N/A'}\nCategoria: ${product.category || ''}${product.subcategory ? ' > ' + product.subcategory : ''}${sizes.length ? `\nTamanho: ${sizes.join(', ')}` : ''}\n${priceLine}\nLink: https://www.fluxooutlet.com.br/p/${product.sku}\n\nPodem me ajudar?`;
  const iconOnly = variant === 'icon';
  return (
    <a
      href={`https://wa.me/${String(config?.whatsapp || '5534984148067').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={iconOnly ? 'sticky-whatsapp' : 'product-whatsapp'}
      aria-label={iconOnly ? 'Chamar no WhatsApp com o tamanho escolhido' : undefined}
      onClick={(e) => {
        // Na sticky-bar, sem tamanho a acao nao sai morta: destaca os
        // tamanhos da propria barra em vez de abrir conversa sem numero.
        if (onNoSize && sizes.length === 0) { e.preventDefault(); onNoSize(); return; }
        try { emitSignal('whatsapp_produto', { product, meta: { via: iconOnly ? 'sticky_produto' : 'pagina_produto' } }); trackEvent('Lead', { value: eff, content_name: product.name, content_ids: product.sku ? [String(product.sku)] : undefined, content_type: 'product' }); } catch {}
      }}
      className={`flex items-center justify-center gap-2 touch-manipulation transition-colors active:scale-[0.98] ${iconOnly ? 'shrink-0' : 'w-full'}`}
      style={iconOnly ? {
        width: '52px', height: '52px', borderRadius: '999px',
        border: '1px solid #25D366', color: '#25D366',
        background: 'rgba(37,211,102,0.08)', textDecoration: 'none',
      } : {
        minHeight: '48px', borderRadius: '12px',
        border: '1px solid #25D366', color: '#25D366',
        fontSize: '11px', fontWeight: 800,
        letterSpacing: '0.08em', textTransform: 'uppercase',
        background: 'transparent', textDecoration: 'none',
      }}
      onMouseEnter={e => e.currentTarget.style.background = 'rgba(37,211,102,0.08)'}
      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
    >
      <svg width={iconOnly ? 22 : 16} height={iconOnly ? 22 : 16} viewBox="0 0 24 24" fill="#25D366" style={{ flexShrink: 0 }} aria-hidden="true">
        <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
      </svg>
      {!iconOnly && 'Chamar no WhatsApp'}
    </a>
  );
};

// Larguras do HERO da página de produto — mesmas do srcset do card (q88), que
// o warm-image-cache já mantém quentes. O navegador escolhe pelo DPR real:
// celular baixa ~900-1200px em vez do 1600 fixo de antes (≈metade dos pixels
// = abre e troca de foto bem mais rápido, mesma nitidez por pixel exibido).
const HERO_WIDTHS = [640, 900, 1200, 1600];
const HERO_Q = 88;

// Pré-carrega a galeria assim que o produto abre: thumbs (300px) na hora e as
// versões grandes 300ms depois (só o fôlego do hero começar a baixar).
// Resolve o "quadrado escuro" nas miniaturas e deixa o swipe instantâneo.
const GalleryPreload = ({ gallery }) => {
  const key = (gallery || []).join('|');
  React.useEffect(() => {
    const urls = key ? key.split('|') : [];
    if (urls.length <= 1) return;
    warmImages(urls.map((g) => optimizeImage(g, 300, 80)));
    const t = setTimeout(() => {
      // MOBILE: aquece só o candidato leve que o <picture> vai pedir (transform
      // 640/900 q75) — antes baixava 900+1200 q88 de TODA a galeria no 4G.
      // Desktop: comportamento original (900 e 1200 cobrem os DPRs do srcset).
      const isMobile = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023px)')?.matches;
      if (isMobile) {
        warmImages(urls.flatMap((g) => [supabaseTransform(g, 640, 75), supabaseTransform(g, 900, 75)].filter(Boolean)));
      } else {
        warmImages(urls.flatMap((g) => [optimizeImage(g, 900, HERO_Q), optimizeImage(g, 1200, HERO_Q)]));
      }
    }, 300);
    return () => clearTimeout(t);
  }, [key]);
  return null;
};

// Botão "Escolha um Tamanho" LIGADO (ideia da Vitoria, 2026-12-16): em vez de
// ficar apagado/desabilitado — e o cliente fugir pro WhatsApp — o clique rola
// suavemente até a área de tamanhos e acende um feixe luminoso sobre ela,
// deixando óbvio o próximo passo. Sem modal, sem travar.
const guideToSizes = (sectionId) => {
  const el = document.getElementById(sectionId);
  if (!el) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
  el.classList.remove('size-beam-highlight');
  void el.offsetWidth; // reinicia a animação se clicar de novo
  el.classList.add('size-beam-highlight');
  window.setTimeout(() => el.classList.remove('size-beam-highlight'), 2400);
  window.setTimeout(() => {
    const sizeBtn = [...el.querySelectorAll('button:not(:disabled)')]
      .find(b => /^(PP|P|M|G|GG|G1|G2|\d{2}|PADRÃO)$/i.test(b.textContent.trim().split(/\s+/)[0]));
    (sizeBtn || el.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
  }, reduced ? 60 : 650);
};


// ── STICKY-BAR DO PRODUTO (passo 4 da fila de atrito, 2026-12-18) ──
// UMA barra fixa so (redundancia zero): antes de passar pelo seletor de
// tamanho ela e o CTA simples de sempre; quando a fileira de tamanhos sai
// da tela por cima (scroll alem dela), a MESMA barra expande com tamanhos
// tocaveis + preco/Pix + WhatsApp + sacola — decisao sem rolar de volta.
// Rolou de volta e o seletor reapareceu: colapsa. Tamanho escolhido reflete
// nos dois lugares (mesmo selectedSizes). Sem tamanho, tocar sacola ou
// WhatsApp acende os tamanhos na propria barra — nunca erro morto.
const MobileStickyBar = ({ product, config, selectedSizes, setSelectedSizes, handleSizeSelect, handleCommitToCart, setStockAlertTarget }) => {
  const [passed, setPassed] = React.useState(false);
  const [highlight, setHighlight] = React.useState(false);
  const highlightTimer = React.useRef(null);
  const entries = buildSizeGrid(product);
  const meu = getMySize(product);
  const picked = Object.keys(selectedSizes || {}).filter(k => selectedSizes[k] > 0);
  const total = picked.reduce((a, k) => a + selectedSizes[k], 0);
  const expanded = passed && entries.length > 0;
  const eff = effectivePrice(product);
  const live = isOfferLive(product);

  React.useEffect(() => {
    setPassed(false); setHighlight(false);
    let raf = 0;
    const check = () => {
      raf = 0;
      if (window.innerWidth >= 1024) { setPassed(false); return; }
      const row = document.querySelector('#product-sizes-mobile [data-testid="size-row"]');
      if (!row) return;
      // Header mobile sticky tem 80px: fileira atras dele = ja passou.
      setPassed(row.getBoundingClientRect().bottom <= 80);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check); };
    check();
    const t = setTimeout(check, 350); // galeria/fontes assentam e a fileira desce
    // Quem rola nao e a janela: o #root e o scroller (overflow scroll) e o
    // evento nao borbulha — captura no document pega qualquer contenedor.
    document.addEventListener('scroll', onScroll, { passive: true, capture: true });
    window.addEventListener('resize', onScroll);
    return () => { clearTimeout(t); if (raf) cancelAnimationFrame(raf); document.removeEventListener('scroll', onScroll, { capture: true }); window.removeEventListener('resize', onScroll); };
  }, [product.id]);

  const highlightSizes = () => {
    setHighlight(true);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlight(false), 2400);
    window.setTimeout(() => {
      document.querySelector('[data-testid="sticky-sizes"] button[data-sticky-size]:not([data-soldout])')?.focus({ preventScroll: true });
    }, 60);
  };
  const pick = (size, stock) => {
    setHighlight(false);
    if ((selectedSizes[size] || 0) > 0) {
      setSelectedSizes(prev => { const n = { ...prev }; delete n[size]; return n; });
    } else {
      handleSizeSelect(size, stock);
    }
  };
  const parts = picked.map(k => selectedSizes[k] > 1 ? `${k} (${selectedSizes[k]}x)` : k);
  const addLabel = !picked.length
    ? 'Adicionar'
    : (parts.join(', ').length <= 12 ? `Adicionar · ${parts.join(', ')}` : `Adicionar (${total})`);

  return (
    <div
      data-testid="product-sticky-bar"
      data-state={expanded ? 'expanded' : 'collapsed'}
      className={`fixed bottom-0 left-0 right-0 liquid-glass z-[60] lg:hidden ${expanded ? 'px-4 pt-3 pb-3' : 'px-7 py-4'}`}
      style={{ paddingBottom: `calc(${expanded ? '0.75rem' : '1rem'} + env(safe-area-inset-bottom))` }}
    >
      {expanded ? (
        <div className="sticky-bar-expand flex flex-col gap-2.5">
          <div
            data-testid="sticky-sizes"
            className={`flex items-center gap-1.5 rounded-xl ${highlight ? 'sticky-sizes-highlight' : ''}`}
            aria-label="Escolha o tamanho"
          >
            <span
              className="shrink-0 w-[50px] text-[8px] font-black uppercase leading-tight transition-colors"
              style={{ color: highlight ? '#7dd3fc' : 'var(--text-secondary)', letterSpacing: '0.02em' }}
              aria-live="polite"
            >{highlight ? 'Escolha' : 'Tam.'}</span>
            {entries.map(({ size, stock }) => {
              const qty = selectedSizes[size] || 0;
              if (stock <= 0) return (
                <button
                  key={size}
                  data-testid={`sticky-size-${size}`}
                  data-sticky-size={size}
                  data-soldout="1"
                  onClick={() => setStockAlertTarget({ product, size })}
                  style={SIZE_STRIKE_STYLE}
                  aria-label={`Tamanho ${size} esgotado — pedir aviso`}
                  className="relative h-10 flex-1 min-w-[38px] max-w-[72px] rounded-lg border border-zinc-800 bg-gunmetal/40 font-black text-[12px] text-zinc-400 transition-all active:scale-95 touch-manipulation"
                >{size}</button>
              );
              const ehMeu = size === meu;
              return (
                <button
                  key={size}
                  data-testid={`sticky-size-${size}`}
                  data-sticky-size={size}
                  onClick={() => pick(size, stock)}
                  aria-pressed={qty > 0}
                  aria-label={ehMeu ? `Tamanho ${size} — seu número` : `Tamanho ${size}`}
                  className={`relative h-10 flex-1 min-w-[38px] max-w-[72px] rounded-lg border font-black text-[13px] transition-all active:scale-95 touch-manipulation ${qty > 0 ? 'bg-flux border-flux text-flux-ink' : ehMeu ? 'bg-gunmetal border-flux/60 text-white' : 'bg-gunmetal border-zinc-700 text-zinc-200'}`}
                >
                  {ehMeu && qty === 0 ? (
                    <span className="flex flex-col items-center justify-center gap-[2px] leading-none">
                      <span className="text-[12px]">{size}</span>
                      <span className="text-[6.5px] text-flux-deep uppercase tracking-wide">seu nº</span>
                    </span>
                  ) : size}
                  {qty > 0 && <span className="absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-0.5 rounded-full bg-flux text-flux-ink text-[10px] font-black grid place-items-center tabular-nums border border-black/30">{qty}</span>}
                  {qty === 0 && stock <= 3 && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-red-500" aria-hidden="true"/>}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-3">
            <div className="shrink-0 min-w-[84px]" data-testid="sticky-price">
              <p className="text-[17px] font-black leading-none tabular-nums" style={{ color: live ? 'var(--flux-offer)' : 'var(--text-primary)' }}>{formatBRL(eff)}</p>
              <p className="text-[10.5px] font-black mt-1 leading-none tabular-nums" style={{ color: live ? '#fbbf24' : '#32BCAD' }}>
                {live ? `Oferta do dia · -${offerPercent(product)}%` : `${formatBRL(eff * 0.95)} no Pix`}
              </p>
            </div>
            <WhatsAppProductButton product={product} config={config} selectedSizes={selectedSizes} variant="icon" onNoSize={highlightSizes} />
            <div className="flex-1 min-w-0" data-testid="sticky-add">
              <LiquidMetalCheckoutButton
                onClick={picked.length === 0 ? highlightSizes : handleCommitToCart}
                icon="bag"
                label={addLabel}
                size="cart"
              />
            </div>
          </div>
        </div>
      ) : (
        <LiquidMetalCheckoutButton
          onClick={Object.keys(selectedSizes).length === 0 ? () => guideToSizes('product-sizes-mobile') : handleCommitToCart}
          icon="bag"
          label={Object.keys(selectedSizes).length === 0 ? 'Escolha um Tamanho' : `Adicionar à Sacola (${Object.values(selectedSizes).reduce((a,b)=>a+b,0)})`}
          size="cart"
        />
      )}
    </div>
  );
};

// ── GALERIA DA PEÇA (passo 5 da fila de atrito, 2026-12-18) ──
// Mobile de app: swipe que segue o dedo com snap (Embla, ja era dependencia)
// + zoom na propria foto (pinch, double-tap e pan) sem sair da pagina.
// Antes era threshold no touchend com fade, double-tap/pinch nao faziam nada
// (pinch fechando ainda trocava a foto) e o chip Ampliar ficava atras da
// pilha de fotos, invisivel e intocavel. Regras que nao quebram:
//  - sem zoom, arrastar na vertical rola a pagina (touch-action pan-y) e na
//    horizontal troca a foto; com zoom, 1 dedo move a foto e a pagina para.
//  - zoom nao prende o dedo: double-tap, pinch fechando, chip Fechar e o
//    Voltar (fora da galeria) saem dele; trocar de foto reseta o zoom.
//  - peca de 1 foto nao ganha gesto falso: sem swipe, sem pontos/miniaturas;
//    o zoom continua valendo porque e gesto de verdade.
//  - zoom baixa a versao grande (1600 q88) so quando o cliente pede zoom —
//    a foto leve do mobile (640/900 q75) nao vira borrao ampliada.
// Desktop: setas + teclado + hover zoom (candidato maior so no hover, a
// qualidade que a dona calibrou nao degrada) e clique continua no lightbox.
const ZOOM_MAX = 4;
const ZOOM_TAP = 2.5;

const MobileGallery = ({ gallery, heroImg, onSelect, productName }) => {
  const [activeIndex, setActiveIndex] = React.useState(() => Math.max(0, gallery.indexOf(heroImg)));
  const [zoomed, setZoomed] = React.useState(false);
  const [hiResFor, setHiResFor] = React.useState(-1);
  const [hiResLoaded, setHiResLoaded] = React.useState(false);
  const zoomRef = React.useRef({ scale: 1, tx: 0, ty: 0 });
  const zoomedRef = React.useRef(false);
  const galleryLenRef = React.useRef(gallery.length);
  galleryLenRef.current = gallery.length;
  const layerRef = React.useRef(null);
  const viewportRef = React.useRef(null);
  const pointersRef = React.useRef(new Map());
  const gestureRef = React.useRef(null);
  const lastTapRef = React.useRef({ t: 0, x: 0, y: 0 });
  const initialIndexRef = React.useRef(Math.max(0, gallery.indexOf(heroImg)));

  const options = React.useMemo(() => ({
    align: 'start',
    containScroll: 'trimSnaps',
    loop: false,
    duration: 24,
    startIndex: initialIndexRef.current,
    watchDrag: () => !zoomedRef.current && galleryLenRef.current > 1,
  }), []);
  const [emblaRef, emblaApi] = useEmblaCarousel(options);

  const applyZoom = React.useCallback((scale, tx, ty, animate = false) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    const w = rect?.width || 0;
    const h = rect?.height || 0;
    const s = Math.min(ZOOM_MAX, Math.max(1, scale));
    const cx = Math.min(0, Math.max(w - w * s, tx));
    const cy = Math.min(0, Math.max(h - h * s, ty));
    zoomRef.current = { scale: s, tx: cx, ty: cy };
    const layer = layerRef.current;
    if (layer) {
      layer.classList.toggle('gallery-zoom-animate', animate);
      layer.style.transform = s > 1 ? `translate(${cx}px, ${cy}px) scale(${s})` : '';
      layer.style.willChange = s > 1 ? 'transform' : '';
    }
    const isZoomed = s > 1.01;
    zoomedRef.current = isZoomed;
    setZoomed(isZoomed);
    return zoomRef.current;
  }, []);

  const resetZoom = React.useCallback((animate = true) => {
    applyZoom(1, 0, 0, animate);
  }, [applyZoom]);

  const zoomAt = React.useCallback((px, py) => {
    setHiResFor(activeIndex);
    applyZoom(ZOOM_TAP, px - px * ZOOM_TAP, py - py * ZOOM_TAP, true);
  }, [activeIndex, applyZoom]);

  // Embla -> estado da pagina (miniaturas/desktop leem o mesmo heroImg).
  React.useEffect(() => {
    if (!emblaApi) return undefined;
    const onSelectSlide = () => {
      const idx = emblaApi.selectedScrollSnap();
      setActiveIndex(idx);
      if (gallery[idx] && gallery[idx] !== heroImg) onSelect(gallery[idx]);
    };
    emblaApi.on('select', onSelectSlide);
    emblaApi.on('reInit', onSelectSlide);
    return () => { emblaApi.off('select', onSelectSlide); emblaApi.off('reInit', onSelectSlide); };
  }, [emblaApi, gallery, heroImg, onSelect]);

  // Pagina -> Embla (miniatura tocada, foto vinda da sacola etc.).
  React.useEffect(() => {
    if (!emblaApi) return;
    const idx = gallery.indexOf(heroImg);
    if (idx >= 0 && emblaApi.selectedScrollSnap() !== idx) {
      resetZoom(false);
      emblaApi.scrollTo(idx);
    }
  }, [emblaApi, gallery, heroImg, resetZoom]);

  // Girar o aparelho com zoom aberto: volta pra foto inteira.
  React.useEffect(() => {
    const onResize = () => { if (zoomedRef.current) resetZoom(false); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [resetZoom]);

  const goTo = (idx) => {
    if (zoomedRef.current) resetZoom(false);
    emblaApi?.scrollTo(idx);
  };

  const relPoint = (e) => {
    const rect = viewportRef.current.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (e) => {
    const p = relPoint(e);
    pointersRef.current.set(e.pointerId, p);
    if (pointersRef.current.size === 2) {
      // Pinch comeca: o Embla solta o drag sozinho ao ver 2 toques.
      const [a, b] = [...pointersRef.current.values()];
      gestureRef.current = {
        mode: 'pinch',
        startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        start: { ...zoomRef.current },
      };
      setHiResFor(activeIndex);
      lastTapRef.current = { t: 0, x: 0, y: 0 };
    } else if (pointersRef.current.size === 1) {
      gestureRef.current = {
        mode: zoomedRef.current ? 'pan' : 'maybeTap',
        downAt: performance.now(),
        down: p,
        last: p,
        start: { ...zoomRef.current },
        moved: 0,
      };
      if (zoomedRef.current) {
        try { viewportRef.current.setPointerCapture(e.pointerId); } catch {}
      }
    }
  };

  const onPointerMove = (e) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const p = relPoint(e);
    pointersRef.current.set(e.pointerId, p);
    const g = gestureRef.current;
    if (!g) return;
    if (g.mode === 'pinch' && pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const s = Math.min(ZOOM_MAX, Math.max(1, g.start.scale * (dist / g.startDist)));
      // O ponto da foto sob o meio dos dedos continua sob o meio dos dedos.
      const ix = (g.startMid.x - g.start.tx) / g.start.scale;
      const iy = (g.startMid.y - g.start.ty) / g.start.scale;
      applyZoom(s, mid.x - ix * s, mid.y - iy * s, false);
    } else if (g.mode === 'pan' && pointersRef.current.size === 1) {
      g.moved = Math.max(g.moved, Math.hypot(p.x - g.down.x, p.y - g.down.y));
      applyZoom(g.start.scale, g.start.tx + (p.x - g.down.x), g.start.ty + (p.y - g.down.y), false);
    } else if (g.mode === 'maybeTap') {
      g.moved = Math.max(g.moved, Math.hypot(p.x - g.down.x, p.y - g.down.y));
      g.last = p;
    }
  };

  const endPointer = (e, cancelled = false) => {
    const wasPinch = gestureRef.current?.mode === 'pinch';
    const g = gestureRef.current;
    pointersRef.current.delete(e.pointerId);
    if (wasPinch && pointersRef.current.size === 1) {
      // Sobrou 1 dedo: ele vira pan a partir daqui, sem salto.
      const [rest] = [...pointersRef.current.values()];
      gestureRef.current = {
        mode: zoomRef.current.scale > 1.01 ? 'pan' : 'maybeTap',
        downAt: performance.now(),
        down: rest,
        last: rest,
        start: { ...zoomRef.current },
        moved: 99, // nao e toque: nao conta pra double-tap
      };
      if (zoomRef.current.scale <= 1.08) resetZoom(true);
      return;
    }
    if (pointersRef.current.size > 0) return;
    gestureRef.current = null;
    if (cancelled) {
      // A pagina assumiu o gesto (scroll vertical): nada a fazer.
      if (zoomRef.current.scale <= 1.08 && zoomRef.current.scale > 1) resetZoom(true);
      return;
    }
    if (wasPinch) {
      if (zoomRef.current.scale <= 1.08) resetZoom(true);
      return;
    }
    if (!g) return;
    // Toque curto e parado (com ou sem zoom): candidato a double-tap.
    // Arrastar com zoom e pan, nao toque — o moved separa os dois.
    const dt = performance.now() - g.downAt;
    if (dt < 280 && g.moved < 12) {
      const now = performance.now();
      const last = lastTapRef.current;
      if (now - last.t < 340 && Math.hypot(g.down.x - last.x, g.down.y - last.y) < 56) {
        lastTapRef.current = { t: 0, x: 0, y: 0 };
        if (zoomedRef.current) resetZoom(true);
        else zoomAt(g.down.x, g.down.y);
      } else {
        lastTapRef.current = { t: now, x: g.down.x, y: g.down.y };
      }
    }
  };

  return (
    <div className="relative w-full">
      <div
        ref={(node) => { viewportRef.current = node; emblaRef(node); }}
        data-testid="product-gallery-mobile"
        data-active-index={activeIndex}
        data-zoomed={zoomed ? '1' : '0'}
        role="region"
        aria-roledescription="carrossel"
        aria-label={`Fotos de ${productName}`}
        className="fluxo-gallery-viewport relative w-full aspect-[10/11] overflow-hidden bg-zinc-900"
        style={{ touchAction: zoomed ? 'none' : 'pan-y' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endPointer(e)}
        onPointerCancel={(e) => endPointer(e, true)}
        onContextMenu={(e) => { if (zoomedRef.current) e.preventDefault(); }}
      >
        <div data-testid="gallery-track" className="flex h-full">
          {gallery.map((g, i) => (
            <div
              key={g}
              data-testid={`gallery-slide-${i}`}
              role="group"
              aria-roledescription="foto"
              aria-label={`${i + 1} de ${gallery.length}`}
              className="relative flex-[0_0_100%] min-w-0 h-full overflow-hidden"
            >
              {/* LQIP blur-up atras da foto: nunca quadrado vazio ao abrir. */}
              <div aria-hidden="true" style={{ position: 'absolute', inset: 0, zIndex: 0, backgroundImage: `url("${optimizeImage(g, 40, 35)}")`, backgroundSize: 'cover', backgroundPosition: 'center', filter: 'blur(12px)', transform: 'scale(1.06)' }} />
              <div
                ref={i === activeIndex ? layerRef : undefined}
                data-testid={i === activeIndex ? 'gallery-zoom-layer' : undefined}
                className="gallery-zoom-layer absolute inset-0 z-[1]"
              >
                <picture>
                  {/* MOBILE: hero leve via transform do Supabase (640/900 q75);
                      desktop continua no wsrv q88 como antes. */}
                  {buildMobileSrcSet(g, [640, 900], 75) && (
                    <source media="(max-width: 1023px)" srcSet={buildMobileSrcSet(g, [640, 900], 75)} sizes="100vw" />
                  )}
                  <img
                    src={optimizeImage(g, 1200, HERO_Q)}
                    srcSet={buildSrcSet(g, HERO_WIDTHS, HERO_Q)}
                    sizes="100vw"
                    className="absolute inset-0 w-full h-full object-cover"
                    style={i === activeIndex ? { viewTransitionName: 'produto-hero' } : undefined}
                    alt={i === activeIndex ? productName : ''}
                    fetchPriority={i === activeIndex ? 'high' : 'auto'}
                    decoding="async"
                    draggable={false}
                  />
                </picture>
                {/* Versao grande so no zoom: amplia sem virar borrao. */}
                {hiResFor === i && (
                  <img
                    src={optimizeImage(g, 1600, HERO_Q)}
                    alt=""
                    aria-hidden="true"
                    decoding="async"
                    draggable={false}
                    onLoad={() => setHiResLoaded(true)}
                    className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-200 ${hiResLoaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
      {/* Indicador: ponto ativo alongado, toque vai direto pra foto. */}
      {gallery.length > 1 && (
        <div data-testid="gallery-dots" className="absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-0.5 z-10">
          {gallery.map((g, i) => (
            <button key={i} type="button" onClick={() => goTo(i)} aria-label={`Foto ${i + 1}`} aria-current={i === activeIndex ? 'true' : undefined} className="p-2 -m-1 touch-manipulation">
              <span className={`block rounded-full transition-all duration-300 ${i === activeIndex ? 'w-5 h-1.5 bg-white' : 'w-1.5 h-1.5 bg-white/40'}`} />
            </button>
          ))}
        </div>
      )}
      {/* Ampliar/Fechar: mesmo chip de sempre, agora tocavel (z-20, fora da
          pilha de fotos) e alternando o zoom na propria foto. */}
      <button
        type="button"
        data-testid="gallery-zoom-toggle"
        aria-pressed={zoomed}
        onClick={() => {
          if (zoomedRef.current) { resetZoom(true); return; }
          const rect = viewportRef.current?.getBoundingClientRect();
          if (rect) zoomAt(rect.width / 2, rect.height / 2);
        }}
        className="absolute bottom-3 right-3 z-20 text-[9px] font-black text-white bg-black/60 backdrop-blur-md rounded-full px-3 py-1.5 uppercase tracking-widest border border-white/10 flex items-center gap-1.5 touch-manipulation active:scale-95"
      >
        {zoomed ? <X size={10}/> : <ZoomIn size={10}/>} {zoomed ? 'Fechar' : 'Ampliar'}
      </button>
    </div>
  );
};

const DesktopGallery = ({ gallery, heroImg, onSelect, onZoom, productName }) => {
  const idx = Math.max(0, gallery.indexOf(heroImg));
  const [hover, setHover] = React.useState(null);
  const [hiResReady, setHiResReady] = React.useState(null);
  const multi = gallery.length > 1;
  const go = (next) => {
    const clamped = Math.min(gallery.length - 1, Math.max(0, next));
    if (clamped !== idx) onSelect(gallery[clamped]);
  };
  return (
    <div>
      <div
        data-testid="product-gallery-desktop"
        data-active-index={idx}
        role="region"
        aria-roledescription="carrossel"
        aria-label={`Fotos de ${productName}. Use as setas do teclado para trocar de foto e clique para ampliar.`}
        tabIndex={0}
        onClick={() => onZoom(heroImg)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); }
          else if (e.key === 'Enter') { e.preventDefault(); onZoom(heroImg); }
        }}
        onMouseEnter={() => {
          if (hiResReady === heroImg) return;
          // So o candidato que este DPR vai pedir no hover (slot 1280):
          // 1200 ja vem quente do GalleryPreload; retina espera o 1600 uma
          // vez, com o zoom mole no meio-tempo em vez de foto em branco.
          const needed = (window.devicePixelRatio || 1) > 1.5 ? 1600 : 1200;
          const im = new Image();
          im.onload = im.onerror = () => setHiResReady(heroImg);
          im.src = optimizeImage(heroImg, needed, HERO_Q);
        }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setHover({
            x: Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100)),
            y: Math.min(100, Math.max(0, ((e.clientY - rect.top) / rect.height) * 100)),
          });
        }}
        onMouseLeave={() => setHover(null)}
        className="relative w-full bg-zinc-900 rounded-2xl overflow-hidden group cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-white/50"
        style={{ maxHeight: '640px' }}
      >
        {/* LQIP blur-up atras do hero pesado (1600px): preview instantaneo */}
        <div aria-hidden="true" style={{ position: 'absolute', inset: 0, zIndex: 0, backgroundImage: `url("${optimizeImage(heroImg, 40, 35)}")`, backgroundSize: 'contain', backgroundPosition: 'center', backgroundRepeat: 'no-repeat', filter: 'blur(12px)', transform: 'scale(1.04)' }} />
        <img
          key={heroImg}
          src={optimizeImage(heroImg, 1200, HERO_Q)}
          srcSet={buildSrcSet(heroImg, HERO_WIDTHS, HERO_Q)}
          sizes={hover && hiResReady === heroImg ? '(min-width: 1024px) 1280px, 100vw' : '(min-width: 1024px) 640px, 100vw'}
          className="gallery-desktop-img relative z-[1] w-full object-contain"
          style={{
            maxHeight: '640px',
            viewTransitionName: 'produto-hero',
            transform: hover ? 'scale(2)' : 'scale(1)',
            transformOrigin: hover ? `${hover.x}% ${hover.y}%` : '50% 50%',
          }}
          alt={productName}
          fetchPriority="high"
          draggable={false}
        />
        {multi && (
          <>
            <button
              type="button"
              data-testid="gallery-prev"
              aria-label="Foto anterior"
              disabled={idx === 0}
              onClick={(e) => { e.stopPropagation(); go(idx - 1); }}
              className="absolute left-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 flex items-center justify-center rounded-full text-white bg-black/50 backdrop-blur-md border border-white/10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200 disabled:opacity-0 disabled:pointer-events-none hover:bg-black/70"
            >
              <ChevronLeft size={18}/>
            </button>
            <button
              type="button"
              data-testid="gallery-next"
              aria-label="Próxima foto"
              disabled={idx === gallery.length - 1}
              onClick={(e) => { e.stopPropagation(); go(idx + 1); }}
              className="absolute right-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 flex items-center justify-center rounded-full text-white bg-black/50 backdrop-blur-md border border-white/10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200 disabled:opacity-0 disabled:pointer-events-none hover:bg-black/70"
            >
              <ChevronRight size={18}/>
            </button>
            <span className="absolute bottom-4 left-4 z-10 text-[10px] font-black text-white bg-black/60 backdrop-blur-md rounded-full px-2.5 py-1 tabular-nums border border-white/10 pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-200">
              {idx + 1} / {gallery.length}
            </span>
          </>
        )}
        <div className="absolute bottom-4 right-4 z-10 text-[9px] font-black text-white bg-black/60 backdrop-blur-md rounded-full px-3 py-1.5 uppercase tracking-widest border border-white/10 flex items-center gap-1.5 pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-300">
          <ZoomIn size={10}/> Ampliar
        </div>
      </div>
      {/* Thumbs */}
      {multi && (
        <div className="mt-4 flex gap-3 overflow-x-auto no-scrollbar" style={{ touchAction: 'pan-x pan-y' }}>
          {gallery.map((g, i) => (
            <button key={i} onClick={() => onSelect(g)} aria-label={`Foto ${i + 1}`} aria-current={i === idx ? 'true' : undefined} className={`shrink-0 w-20 h-20 rounded-xl overflow-hidden bg-zinc-800 border-2 transition-all ${i === idx ? 'border-flux shadow-[0_0_14px_rgba(232,234,236,0.22)] scale-105' : 'border-white/10 opacity-50 hover:opacity-100'}`}>
              <img src={optimizeImage(g, 300, 80)} className="w-full h-full object-cover" alt={`${productName} — foto ${i + 1}`} decoding="async" draggable={false} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// Extraído do App.jsx (verbatim) — recebe estado/handlers do App por props.
const ProductPageOverlay = ({
  activeProductImage,
  bumpOffers,
  config,
  handleCommitToCart,
  handleShareProduct,
  handleSizeSelect,
  kitItemsByKit,
  products,
  ratingsMap,
  selectedProduct,
  selectedSizes,
  setActiveCollectionFilter,
  setActiveProductImage,
  setDrawerTab,
  setRatingsMap,
  setSelectedCategory,
  setSelectedProduct,
  setSelectedSizes,
  setSelectedSubcategory,
  setShowSizeGuide,
  setShowUserDrawer,
  setStockAlertTarget,
  setZoomImage,
  showToast,
  userProfile,
}) => {
  // Camada de app: foco entra no Voltar/Fechar, preso dentro e devolvido
  // ao card que abriu (Esc/voltar fecham pelo App, na ordem das camadas —
  // guia de tamanho/zoom acima fecham antes). Sem backdrop/arrastar: é
  // página, não folha (galeria já usa o gesto horizontal).
  useDialogLayer('produto', !!(selectedProduct && !selectedProduct.is_kit),
    selectedProduct ? `[data-testid="product-card-${selectedProduct.id}"]` : null);
  return (
<AnimatePresence>
      {selectedProduct && !selectedProduct.is_kit && (() => {
        const productGallery = [selectedProduct.image, ...((Array.isArray(selectedProduct.gallery) ? selectedProduct.gallery : []) || [])].filter(Boolean);
        const heroImg = activeProductImage || selectedProduct.image;
        // Selo local: "entrega no mesmo dia em Uberaba" é política real (InfoModal
        // 'sobre'); a cidade vem do config pra nunca desatualizar.
        const cityShort = String(config?.location || 'Uberaba, MG').split(',')[0].trim();
        // Kits que CONTÊM a peça atual (via kit_items) aparecem PRIMEIRO na sugestão.
        // Kit tem stock 0 por design (disponibilidade vem dos componentes), então NÃO
        // aplicamos o filtro de stock aqui — só is_active.
        const linkedKits = (products || []).filter(p =>
          p.is_kit && p.is_active !== false &&
          (kitItemsByKit[p.id] || []).includes(selectedProduct.id)
        );
        const relatedProducts = [
          ...linkedKits,
          ...(products || []).filter(p =>
            p.id !== selectedProduct.id && !p.is_kit && p.stock > 0 && !isHighlightExcluded(p) &&
            (p.category === selectedProduct.category || p.featured)
          ),
        ].slice(0, 4);
        // Caminho até o produto: início.categoria.subcategoria.produto (clicável p/ navegar).
        const goHome = () => { setSelectedProduct(null); setSelectedSizes({}); };
        const goCategory = (cat, sub) => {
          setSelectedProduct(null); setSelectedSizes({});
          setActiveCollectionFilter(null);
          setSelectedCategory((cat || 'TODOS').toUpperCase());
          setSelectedSubcategory(sub ? sub.toUpperCase() : 'TODOS');
          setTimeout(() => document.getElementById('catalog-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
        };
        const crumbs = [
          { label: 'início', onClick: goHome },
          selectedProduct.category && selectedProduct.category !== 'TODOS'
            ? { label: pluralCat(selectedProduct.category), onClick: () => goCategory(selectedProduct.category) } : null,
          selectedProduct.subcategory
            ? { label: selectedProduct.subcategory, onClick: () => goCategory(selectedProduct.category, selectedProduct.subcategory) } : null,
          // Sem o nome da peça no caminho: repete o H1 logo abaixo, truncava
          // no mobile ("CAL…") e no desktop era espremido a 0px pelo flex,
          // sobrando um ponto solto no fim.
        ].filter(Boolean);
        const renderBreadcrumb = (className) => (
          <nav
            aria-label="Caminho do produto"
            className={`flex flex-nowrap items-center gap-x-2 overflow-hidden ${className || ''}`}
            style={{ fontFamily: "'Archivo', sans-serif" }}
          >
            {crumbs.map((c, i) => (
              <React.Fragment key={i}>
                {i > 0 && (
                  <span className="text-[13px] font-black select-none leading-none" style={{ color: 'var(--text-muted)' }}>.</span>
                )}
                {<button
                      onClick={c.onClick}
                      className="text-[13px] font-black uppercase tracking-[0.18em] leading-none transition-colors hover:text-white active:text-white touch-manipulation shrink-0 whitespace-nowrap"
                      style={{ color: 'var(--text-secondary)' }}
                    >{c.label}</button>}
              </React.Fragment>
            ))}
          </nav>
        );
        return (
        <React.Fragment key={`product-modal-${selectedProduct.id}`}>
          {/* Pop-up flutuante de vídeo (opcional, só se o produto tiver video_url) */}
          <ProductVideoPip key={`pip-${selectedProduct.id}`} src={selectedProduct.video_url} poster={selectedProduct.image} />
          <GalleryPreload gallery={productGallery} />
          {/* ── MOBILE: página de produto em fluxo no documento (oculto no desktop) ── */}
          {/* A barra real (hambúrguer/logo/perfil/sacola) fica sticky logo acima — barra compartilhada com o home. */}
          <motion.div
            className="lg:hidden min-h-dvh"
            role="dialog" aria-modal="true" aria-label={selectedProduct.name} data-dialog-layer="produto" data-testid="product-page-mobile"
            style={{ background: 'var(--flux-surface)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
              {/* Gallery — full-bleed, colada na barra (sem puxador) */}
              <div className="relative w-full bg-zinc-900">
                {/* Voltar — flutua sobre a imagem, logo abaixo da barra Fluxo */}
                <button onClick={() => { setSelectedProduct(null); setSelectedSizes({}); }} data-dialog-autofocus data-testid="btn-product-back" className="absolute top-3 left-3 z-20 flex items-center gap-1 text-white bg-black/50 backdrop-blur-md rounded-full pl-2 pr-3 py-2 touch-manipulation border border-white/10 active:scale-90 transition-transform text-[10px] font-black uppercase tracking-widest"><ChevronLeft size={16}/> Voltar</button>
                <button onClick={() => handleShareProduct(selectedProduct)} aria-label="Compartilhar" className="absolute top-3 right-3 z-20 flex items-center justify-center text-white bg-black/50 backdrop-blur-md rounded-full w-9 h-9 touch-manipulation border border-white/10 active:scale-90 transition-transform"><Share2 size={15}/></button>
                <MobileGallery
                  gallery={productGallery}
                  heroImg={heroImg}
                  onSelect={setActiveProductImage}
                  productName={selectedProduct.name}
                />
                {productGallery.length > 1 && (
                  <div className="shrink-0 px-4 py-3 flex gap-2 overflow-x-auto no-scrollbar bg-zinc-950 border-b border-white/5" style={{ touchAction: 'pan-x', overscrollBehaviorX: 'contain' }}>
                    {productGallery.map((g, i) => (
                      <button key={i} onClick={() => setActiveProductImage(g)} className={`shrink-0 w-16 h-16 rounded-xl overflow-hidden bg-zinc-800 border-2 transition-all touch-manipulation ${heroImg === g ? 'border-flux shadow-[0_0_12px_rgba(232,234,236,0.24)] scale-105' : 'border-white/10 opacity-60'}`}>
                        <img src={optimizeImage(g, 300, 80)} className="w-full h-full object-cover" alt={`${selectedProduct.name} — foto ${i + 1}`} draggable={false} decoding="async" />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Body — scroll único, com ritmo de seções generoso (cara de site grande) */}
              <div className="px-6 pt-5 pb-44 flex flex-col gap-8">

                {/* ── CABEÇALHO ── nome é o herói; ref/rating subordinados; preço com respiro */}
                <div className="flex flex-col gap-4">
                  {renderBreadcrumb()}
                  <div className="flex flex-col gap-3">
                    <h2 className="text-[30px] font-black text-white leading-[1.04] uppercase tracking-tight">{selectedProduct.name}</h2>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <StarRatingInline
                        product={selectedProduct}
                        ratingsMap={ratingsMap}
                        userProfile={userProfile}
                        setRatingsMap={setRatingsMap}
                        setShowUserDrawer={setShowUserDrawer}
                        setDrawerTab={setDrawerTab}
                        showToast={showToast}
                      />
                      <span className="text-[10px] font-bold uppercase tracking-[0.18em]" style={{ color: 'var(--text-secondary)' }}>Ref. {selectedProduct.sku}</span>
                    </div>
                  </div>

                  {/* Preço */}
                  {isOfferLive(selectedProduct) ? (
                    <div className="rounded-3xl border border-offer/35 bg-[var(--flux-surface)]">
                      <div className="rounded-[22px] bg-transparent p-5 space-y-3">
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-1.5 text-[9px] font-black uppercase tracking-[0.25em]" style={{ color: '#fbbf24' }}>
                            <Flame size={11} className="fill-amber-400 text-amber-400"/> Oferta do Dia
                          </span>
                          <span className="text-[10px] font-black text-flux-ink px-2 py-0.5 rounded-md bg-offer">-{offerPercent(selectedProduct)}%</span>
                        </div>
                        <div className="flex items-baseline gap-3">
                          <span className="text-[34px] font-black tracking-tighter tabular-nums" style={{ color: 'var(--flux-offer)' }}>{formatBRL(offerPrice(selectedProduct))}</span>
                          <span className="text-base font-bold text-zinc-500 line-through tabular-nums">{formatBRL(selectedProduct.price || 0)}</span>
                        </div>
                        <OfferCountdown target={offerEndsAt(selectedProduct)} variant="full" onExpire={bumpOffers} />
                        <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-wide">Acaba à meia-noite · não acumula 5% Pix</p>
                      </div>
                    </div>
                  ) : selectedProduct.promotional_price ? (
                    <div className="flex items-baseline gap-3">
                      <span className="text-[34px] font-black tracking-tighter tabular-nums" style={{ color: 'var(--text-primary)' }}>{formatBRL(selectedProduct.promotional_price)}</span>
                      <span className="text-base font-bold text-zinc-500 line-through tabular-nums">{formatBRL(selectedProduct.price || 0)}</span>
                    </div>
                  ) : (
                    <p className="text-[34px] font-black tracking-tighter tabular-nums" style={{ color: 'var(--text-primary)' }}>{formatBRL(selectedProduct.price || 0)}</p>
                  )}
                </div>

                <div className="-mt-6"><PriceExtras product={selectedProduct} /></div>

                {/* ── COMO ELA VESTE ── unidade explorável de caimento (só calça jogador);
                    vem ANTES do tamanho de propósito: desarma a dúvida, aí o cliente escolhe */}
                <ComoVeste product={selectedProduct} whatsapp={config?.whatsapp} onOpenSizeGuide={() => setShowSizeGuide(true)} />

                {/* ── TAMANHO ── seção própria, separada por divisor */}
                <div id="product-sizes-mobile" className="size-section flex flex-col gap-4 border-t border-white/5 pt-8">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[11px] font-black text-white uppercase tracking-[0.22em]">Selecione o Tamanho</p>
                    {hasSizeGuide(selectedProduct) && (
                      <button onClick={() => setShowSizeGuide(true)} className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-flux touch-manipulation active:opacity-70 transition-opacity">
                        <Ruler size={12}/> Guia de medidas
                      </button>
                    )}
                  </div>
                  <SizeRowSelector
                    product={selectedProduct}
                    selectedSizes={selectedSizes}
                    setSelectedSizes={setSelectedSizes}
                    onPick={handleSizeSelect}
                    onAlert={(size) => setStockAlertTarget({ product: selectedProduct, size })}
                  />
                  <WhatsAppProductButton product={selectedProduct} config={config} selectedSizes={selectedSizes} />
                </div>

                {/* ── SOBRE A PEÇA ── descrição da vitrine + material/cor (só se existir) */}
                {(selectedProduct.description || selectedProduct.material || selectedProduct.color) && (
                  <div className="flex flex-col gap-3 border-t border-white/5 pt-8">
                    <p className="text-[11px] font-black text-white uppercase tracking-[0.22em]">Sobre a peça</p>
                    {selectedProduct.description && (
                      <p className="text-[14px] leading-relaxed whitespace-pre-line" style={{ color: 'var(--text-secondary)' }}>{selectedProduct.description}</p>
                    )}
                    {(selectedProduct.material || selectedProduct.color) && (
                      <div className="flex flex-wrap gap-2">
                        {selectedProduct.material && (
                          <span className="text-[10px] font-black uppercase tracking-wide text-zinc-300 bg-zinc-900 border border-white/10 rounded-full px-3 py-1.5">{selectedProduct.material}</span>
                        )}
                        {selectedProduct.color && (
                          <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wide text-zinc-300 bg-zinc-900 border border-white/10 rounded-full px-3 py-1.5">
                            {colorDot(selectedProduct.color) && <span className="w-2.5 h-2.5 rounded-full border border-white/20" style={{ background: colorDot(selectedProduct.color) }} />}
                            {selectedProduct.color}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Trust signals */}
                <div className="grid grid-cols-3 gap-3 pt-8 border-t border-white/5">
                  <div className="flex flex-col items-center gap-2 text-center">
                    <div className="w-11 h-11 rounded-full bg-zinc-900 border border-white/10 flex items-center justify-center"><ShieldCheck size={16} className="text-flux-deep"/></div>
                    <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wide leading-tight">Compra Segura</span>
                  </div>
                  <div className="flex flex-col items-center gap-2 text-center">
                    <div className="w-11 h-11 rounded-full bg-zinc-900 border border-white/10 flex items-center justify-center"><Truck size={16} className="text-flux-deep"/></div>
                    <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wide leading-tight">{entregaHojeLabel(cityShort)}</span>
                  </div>
                  <div className="flex flex-col items-center gap-2 text-center">
                    <div className="w-11 h-11 rounded-full bg-zinc-900 border border-white/10 flex items-center justify-center"><MessageCircle size={16} className="text-whatsapp"/></div>
                    <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wide leading-tight">Suporte WA</span>
                  </div>
                </div>

                {/* Avaliações */}
                <ProductReviewsList productId={selectedProduct.id} />

                {/* Produtos relacionados */}
                {relatedProducts.length > 0 && (
                  <div>
                    <p className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-4">Você também pode gostar</p>
                    <div className="grid grid-cols-2 gap-3">
                      {relatedProducts.map(p => (
                        <motion.button
                          key={p.id}
                          whileTap={{ scale: 0.96 }}
                          onClick={() => { setSelectedProduct(p); setSelectedSizes({}); setActiveProductImage(p.image); }}
                          className="text-left group"
                        >
                          <div className="aspect-[3/4] rounded-xl overflow-hidden bg-zinc-900 border border-white/5 relative mb-2">
                            <img src={optimizeImage(p.image, 400, 80)} className="w-full h-full object-cover group-active:scale-105 transition-transform duration-300" alt={p.name} loading="lazy" />
                            {p.is_kit && <span className="absolute top-1.5 left-1.5 z-10 flex items-center gap-1 bg-offer text-flux-ink text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-md"><Zap size={8} className="fill-flux-ink"/> Kit</span>}
                          </div>
                          <p className="text-[10px] font-black text-zinc-300 uppercase truncate">{p.name}</p>
                          <p className="text-[11px] font-black text-flux">{formatBRL(p.promotional_price || p.price || 0)}</p>
                        </motion.button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Barra fixa do produto (mobile): CTA simples que vira
                  sticky-bar com tamanhos apos o seletor sair da tela. */}
              <MobileStickyBar
                product={selectedProduct}
                config={config}
                selectedSizes={selectedSizes}
                setSelectedSizes={setSelectedSizes}
                handleSizeSelect={handleSizeSelect}
                handleCommitToCart={handleCommitToCart}
                setStockAlertTarget={setStockAlertTarget}
              />
          </motion.div>

          {/* ── DESKTOP: página de produto real (oculto no mobile) ── */}
          <motion.div
            className="hidden lg:block fixed inset-0 z-30 overflow-y-auto"
            role="dialog" aria-modal="true" aria-label={selectedProduct.name} data-dialog-layer="produto" data-testid="product-page-desktop"
            style={{ background: 'var(--flux-surface)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
          >
            {/* Espaçador do header */}
            <div className="h-20 lg:h-[68px]" />

            {/* CONTEÚDO — container centralizado e limitado */}
            <div className="max-w-[1280px] mx-auto px-8 py-12 flex gap-14 items-start">

              {/* COLUNA ESQUERDA — galeria controlada */}
              <div className="flex-1 min-w-0">
                <DesktopGallery
                  gallery={productGallery}
                  heroImg={heroImg}
                  onSelect={setActiveProductImage}
                  onZoom={setZoomImage}
                  productName={selectedProduct.name}
                />
              </div>

              {/* COLUNA DIREITA — painel de compra sticky, em superfície (cara de site grande) */}
              <div className="w-[440px] shrink-0">
                <div className="sticky top-[92px] rounded-3xl border border-white/10 bg-zinc-900/30 p-9">

                  {/* Topo: caminho + fechar na mesma linha */}
                  <div className="flex items-start justify-between gap-4 mb-8">
                    {renderBreadcrumb()}
                    <div className="flex items-center gap-2 shrink-0 -mt-1.5 -mr-1.5">
                      <button
                        onClick={() => handleShareProduct(selectedProduct)}
                        aria-label="Compartilhar"
                        className="w-9 h-9 flex items-center justify-center rounded-full text-zinc-400 hover:text-white bg-zinc-900 border border-white/10 transition-colors hover:bg-zinc-800"
                      >
                        <Share2 size={15}/>
                      </button>
                      <button
                        onClick={() => { setSelectedProduct(null); setSelectedSizes({}); }}
                        aria-label="Fechar" data-dialog-autofocus data-testid="btn-product-close"
                        className="w-9 h-9 flex items-center justify-center rounded-full text-zinc-400 hover:text-white bg-zinc-900 border border-white/10 transition-colors hover:bg-zinc-800"
                      >
                        <X size={16}/>
                      </button>
                    </div>
                  </div>

                  {/* Cabeçalho do produto — nome herói, rating/ref subordinados */}
                  <h1 className="text-[40px] font-black text-white leading-[1.03] uppercase tracking-tight mb-4">{selectedProduct.name}</h1>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-8">
                    <StarRatingInline
                      product={selectedProduct}
                      ratingsMap={ratingsMap}
                      userProfile={userProfile}
                      setRatingsMap={setRatingsMap}
                      setShowUserDrawer={setShowUserDrawer}
                      setDrawerTab={setDrawerTab}
                      showToast={showToast}
                    />
                    <span className="text-[10px] font-bold uppercase tracking-[0.18em]" style={{ color: 'var(--text-secondary)' }}>Ref. {selectedProduct.sku}</span>
                  </div>

                  {/* Preço */}
                  {isOfferLive(selectedProduct) ? (
                    <div className="mb-8 rounded-3xl border border-offer/35 bg-[var(--flux-surface)]">
                      <div className="rounded-[22px] bg-transparent p-5 space-y-4">
                        <div className="flex items-center gap-2.5">
                          <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-[0.3em]" style={{ color: '#fbbf24' }}>
                            <Flame size={13} className="fill-amber-400 text-amber-400"/> Oferta do Dia
                          </span>
                          <span className="text-[11px] font-black text-flux-ink px-2.5 py-1 rounded-lg bg-offer shadow-[0_3px_8px_rgba(0,0,0,0.3)]">-{offerPercent(selectedProduct)}% OFF</span>
                        </div>
                        <div className="flex items-baseline gap-4">
                          <span className="text-5xl font-black tracking-tighter tabular-nums" style={{ color: 'var(--flux-offer)' }}>{formatBRL(offerPrice(selectedProduct))}</span>
                          <span className="text-xl font-bold text-zinc-500 line-through tabular-nums">{formatBRL(selectedProduct.price || 0)}</span>
                        </div>
                        <OfferCountdown target={offerEndsAt(selectedProduct)} variant="full" onExpire={bumpOffers} />
                        <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-wide">Acaba à meia-noite · itens em oferta não acumulam os 5% do Pix</p>
                      </div>
                    </div>
                  ) : selectedProduct.promotional_price ? (
                    <div className="flex items-baseline gap-4 mb-8">
                      <span className="text-5xl font-black tracking-tighter tabular-nums" style={{ color: 'var(--text-primary)' }}>{formatBRL(selectedProduct.promotional_price)}</span>
                      <span className="text-xl font-bold text-zinc-500 line-through tabular-nums">{formatBRL(selectedProduct.price || 0)}</span>
                    </div>
                  ) : (
                    <p className="text-5xl font-black tracking-tighter tabular-nums" style={{ color: 'var(--text-primary)' }}>{formatBRL(selectedProduct.price || 0)}</p>
                  )}
                  <div className="mt-3 mb-8">
                    <PriceExtras product={selectedProduct} />
                  </div>

                  {/* Como ela veste — unidade explorável de caimento (só calça jogador), antes do tamanho */}
                  {hasComoVeste(selectedProduct) && (
                    <div className="mb-8 [&>div]:border-white/10">
                      <ComoVeste product={selectedProduct} whatsapp={config?.whatsapp} onOpenSizeGuide={() => setShowSizeGuide(true)} />
                    </div>
                  )}

                  {/* Tamanho — seção com divisor */}
                  <div id="product-sizes-desktop" className="size-section border-t border-white/10 pt-8 mb-8">
                    <div className="flex items-center justify-between gap-3 mb-4">
                      <p className="text-[11px] font-black text-white uppercase tracking-[0.22em]">Selecione o Tamanho</p>
                      {hasSizeGuide(selectedProduct) && (
                        <button onClick={() => setShowSizeGuide(true)} className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-flux hover:text-flux-bright transition-colors">
                          <Ruler size={12}/> Guia de medidas
                        </button>
                      )}
                    </div>
                    <SizeRowSelector
                      product={selectedProduct}
                      selectedSizes={selectedSizes}
                      setSelectedSizes={setSelectedSizes}
                      onPick={handleSizeSelect}
                      onAlert={(size) => setStockAlertTarget({ product: selectedProduct, size })}
                    />
                  </div>

                  {/* CTA */}
                  <LiquidMetalCheckoutButton
                    onClick={Object.keys(selectedSizes).length === 0 ? () => guideToSizes('product-sizes-desktop') : handleCommitToCart}
                    icon="bag"
                    label={Object.keys(selectedSizes).length === 0 ? 'Escolha um Tamanho' : `Adicionar à Sacola — ${Object.values(selectedSizes).reduce((a,b)=>a+b,0)} ${Object.values(selectedSizes).reduce((a,b)=>a+b,0) === 1 ? 'peça' : 'peças'}`}
                    size="cart"
                  />

                  <div className="mt-3">
                    <WhatsAppProductButton product={selectedProduct} config={config} selectedSizes={selectedSizes} />
                  </div>

                  {/* Sobre a peça — descrição da vitrine + material/cor (só se existir) */}
                  {(selectedProduct.description || selectedProduct.material || selectedProduct.color) && (
                    <div className="mt-8 pt-8 border-t border-white/10">
                      <p className="text-[11px] font-black text-white uppercase tracking-[0.22em] mb-3">Sobre a peça</p>
                      {selectedProduct.description && (
                        <p className="text-[14px] leading-relaxed whitespace-pre-line mb-3" style={{ color: 'var(--text-secondary)' }}>{selectedProduct.description}</p>
                      )}
                      {(selectedProduct.material || selectedProduct.color) && (
                        <div className="flex flex-wrap gap-2">
                          {selectedProduct.material && (
                            <span className="text-[10px] font-black uppercase tracking-wide text-zinc-300 bg-zinc-900 border border-white/10 rounded-full px-3 py-1.5">{selectedProduct.material}</span>
                          )}
                          {selectedProduct.color && (
                            <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wide text-zinc-300 bg-zinc-900 border border-white/10 rounded-full px-3 py-1.5">
                              {colorDot(selectedProduct.color) && <span className="w-2.5 h-2.5 rounded-full border border-white/20" style={{ background: colorDot(selectedProduct.color) }} />}
                              {selectedProduct.color}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Trust signals */}
                  <div className="mt-8 pt-8 border-t border-white/10 grid grid-cols-3 gap-4">
                    <div className="flex flex-col items-center gap-2 text-center">
                      <div className="w-11 h-11 rounded-full bg-zinc-900 border border-white/10 flex items-center justify-center"><ShieldCheck size={17} className="text-flux-deep"/></div>
                      <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Compra Segura</span>
                    </div>
                    <div className="flex flex-col items-center gap-2 text-center">
                      <div className="w-11 h-11 rounded-full bg-zinc-900 border border-white/10 flex items-center justify-center"><Truck size={17} className="text-flux-deep"/></div>
                      <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">{entregaHojeLabel(cityShort)}</span>
                    </div>
                    <div className="flex flex-col items-center gap-2 text-center">
                      <div className="w-11 h-11 rounded-full bg-zinc-900 border border-white/10 flex items-center justify-center"><MessageCircle size={17} className="text-whatsapp"/></div>
                      <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Suporte WhatsApp</span>
                    </div>
                  </div>

                </div>{/* fim painel sticky */}
              </div>{/* fim coluna direita */}
          </div>{/* fim container max-w */}

          {/* Related products — desktop */}
          {relatedProducts.length > 0 && (
            <div className="max-w-[1320px] mx-auto px-10 pb-16">
              <div className="border-t border-white/10 pt-10">
                <p className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-6">Você também pode gostar</p>
                <div className="grid grid-cols-4 gap-4">
                  {relatedProducts.map(p => (
                    <motion.button
                      key={p.id}
                      whileTap={{ scale: 0.97 }}
                      onClick={() => { setSelectedProduct(p); setSelectedSizes({}); setActiveProductImage(p.image); }}
                      className="text-left group"
                    >
                      <div className="aspect-[3/4] rounded-2xl overflow-hidden bg-zinc-900 border border-white/5 relative mb-3">
                        <img src={optimizeImage(p.image, 400, 80)} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" alt={p.name} loading="lazy" />
                        {p.is_kit && <span className="absolute top-2 left-2 z-10 flex items-center gap-1 bg-offer text-flux-ink text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md"><Zap size={9} className="fill-flux-ink"/> Kit</span>}
                      </div>
                      <p className="text-[11px] font-black text-zinc-300 uppercase truncate">{p.name}</p>
                      <p className="text-sm font-black text-flux">{formatBRL(p.promotional_price || p.price || 0)}</p>
                    </motion.button>
                  ))}
                </div>
              </div>
            </div>
          )}
          </motion.div>{/* fim desktop */}
        </React.Fragment>
        );
      })()}
      </AnimatePresence>
  );
};

export default ProductPageOverlay;
