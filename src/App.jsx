import React, { useState, useMemo, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Plus, Minus, Trash2, X, Search, LayoutDashboard, ShoppingBag, Package, Box, MessageCircle, Zap, Info, Star, ChevronRight, ChevronLeft, ChevronDown, ArrowRight, Layers, Settings, MapPin, User, CheckCircle2, LogOut, ClipboardList, Database, Image as ImageIcon, ZoomIn, Truck, Check, Flame, ShieldCheck, Award, CreditCard, Lock, Megaphone, Instagram, Menu, Share2, Bell, Ruler, Ticket } from 'lucide-react';
import { fetchProducts, upsertProduct, deleteProduct, uploadImage, uploadVideo, fetchAllKitItems } from './lib/supabase';
import { estadoFeriado, entregaLabel, RETORNO } from './lib/feriado';
import OfferCountdown from './components/OfferCountdown';
import ProductReviewsList from './components/ProductReviewsList';
import StarRatingInline from './components/StarRatingInline';
// eslint-disable-next-line no-unused-vars -- carrossel guardado; ver comentário no hero
import BannerCarousel from './components/BannerCarousel';
import HeroVideo from './components/HeroVideo';
import SubBanner from './components/SubBanner';
import WaterRippleFX from './components/WaterRippleFX';
import ThreeAtmosphere from './components/ThreeAtmosphere';
import TouchGlow from './components/TouchGlow';
import WelcomeCoupon from './components/WelcomeCoupon';
import { useBanners } from './hooks/useBanners';
import AdminHeader from './components/AdminHeader';
import { optimizeImage, buildSrcSet, markWsrvFailed, getCatImgData } from './lib/images';
import { formatBRL } from './lib/format';
import { isOfferLive, offerPrice, offerPercent, offerEndsAt, offerCampaign, OFFER_CAMPAIGNS, CAMPAIGN_LABELS } from './lib/offers';
import { parseQueryIntent, productMatchesIntent, scoreProductForSearch, hasActiveQuery } from './lib/search';
import { emitSignal, setKnownLead, cartSnapshot } from './lib/leadSignals';
import { iniciarAtencao, exposicaoElemento, interacaoElemento } from './lib/attention';
import { hapticTick } from './lib/haptics';
import { rememberMySize, tocouCardComMeuNumero } from './lib/mySize';
import { aplicarMotor, getProductRecencyTimestamp, limparRetorno, notarProdutoVisto, ordenarGradePadrao, tocouPecaImpulsionada } from './lib/intentEngine';
import { isLowEndDevice } from './lib/deviceTier';
import { isHighlightExcluded } from './lib/highlights';
import { fetchOrders } from './lib/orders';
import { requestStockAlert, fetchStockAlerts } from './lib/stockAlerts';
import { buildSizeGrid } from './lib/sizeGrid';
import { supabase } from './lib/supabaseClient';
import { getSessionToken, saveSession, clearSession, registerAccount, loginAccount, recoverAccount, fetchAccountOrders, fetchAccountProfile } from './lib/account';
import { canonicalPhoneBR } from './lib/phone';
import { decidePaymentGate } from './lib/paymentGate';
import { createPaymentPreference, fetchPaymentStatus } from './lib/payment';
import { fetchSiteConfig, upsertSiteConfig, DEFAULT_CONFIG as SITE_DEFAULT_CONFIG } from './lib/siteConfig';
import { createMetaEventId } from './lib/capi';
import { initMetaPixel, trackEvent, getMetaBrowserParams, getStoredUtm, markOwnerDevice } from './lib/metaPixel';
import { getMetaCatalogEventData, getMetaCatalogId, getMetaCatalogVariantId, hasDuplicateMetaSku } from './lib/metaCatalogId';
import { fetchRatingsBatch } from './lib/reviews';
// Admin + recharts: code-split. Só baixam quando o painel abre — fora do bundle do cliente.
const AdminInventory = React.lazy(() => import('./components/AdminInventory'));
const AdminLeads = React.lazy(() => import('./components/AdminLeads'));
const AdminConfig = React.lazy(() => import('./components/AdminConfig'));
const AdminBanners = React.lazy(() => import('./components/AdminBanners'));
const AdminDashboard = React.lazy(() => import('./components/AdminDashboard'));
const AdminRastreio = React.lazy(() => import('./components/AdminRastreio'));
const AdminCRM = React.lazy(() => import('./components/AdminCRM'));
const AdminGrowth = React.lazy(() => import('./components/AdminGrowth'));
const AdminStockAlerts = React.lazy(() => import('./components/AdminStockAlerts'));
const AdminRewards = React.lazy(() => import('./components/AdminRewards'));
const AdminStockTable = React.lazy(() => import('./components/AdminStockTable'));
const AdminSectionTabs = React.lazy(() => import('./components/AdminUI').then(m => ({ default: m.SectionTabs })));

// ==========================================
// 1. CONFIGURAÇÃO E DADOS INICIAIS
// ==========================================
// ESCALA DE Z-INDEX (respeitar ao criar camada nova):
//   z-10..z-40  → dentro do componente (badge, sticky header interno)
//   z-50        → barras fixas do app (bottom nav, barra da sacola)
//   z-[60]      → CTA fixo da página de produto
//   z-[90..130] → dropdowns/painéis acima das barras
//   z-[150]     → overlays de página inteira (sacola, menu)
//   z-[200..220]→ modais (220 = modal sobre modal)
//   z-[300]     → toast (sempre por cima de tudo)
const APP_ID = typeof __app_id !== 'undefined' ? __app_id : 'fluxo-dark-ultimate';
const LEAD_STORAGE_KEY = '@fluxo-outlet:lead-data-v3';
const BANNERS_STORAGE_KEY = `@${APP_ID}:banners`;

// (DEFAULT_PRODUCTS removido: os produtos demo de Unsplash apareciam de verdade
// pro cliente no 1º acesso sem cache até o Supabase responder — dava pra clicar
// em peça que não existe. Agora o catálogo mostra SKELETON enquanto carrega.)

const DEFAULT_CONFIG = {
  brandName: 'FLUXO OUTLET EXCLUSIVE',
  whatsapp: '5534984148067', 
  location: 'UBERABA, MG',
  minOrder: 0.00, 
  pixelId: 'PIXEL_FLUXO_001',
  logoUrl: '', 
  logoZoom: 1.5,
  // Marquee = identidade seca (copy-e-voz): categoria, processo, cidade.
  // Sem claim auditável — "alto padrão/autêntico/exclusivo" é a autovalidação
  // que a pesquisa do módulo 4 derruba (afirmar luxo ≠ dar evidência).
  marqueePhrases: [
    'STREETWEAR E GRIFE MASCULINA',
    'PEÇA ESCOLHIDA A DEDO',
    'DAQUI DE UBERABA'
  ]
};


// Componentes folha e helpers extraídos do App.jsx (sem mudança de lógica):
import { useVisualViewportFrame } from './hooks/useVisualViewportFrame';
import AdminTabErrorBoundary from './components/AdminTabErrorBoundary';
import { PRICE_RANGES, brandOf, colorDot, pluralCat } from './lib/catalogUi';
import ProductImage from './components/ProductImage';
import ProductVideoPip from './components/ProductVideoPip';
import StockAlertModal from './components/StockAlertModal';
import SizeRowSelector from './components/SizeRowSelector';
import SizeGuideModal, { hasSizeGuide } from './components/SizeGuideModal';
import InfoModal from './components/InfoModal';
import AutoScrollGallery from './components/AutoScrollGallery';
import PixIcon from './components/PixIcon';
import { trackPixel } from './lib/trackPixel';
import KitModal from './components/KitModal';
// Seções do return extraídas (verbatim, estado continua no App):
import HeaderBar from './components/HeaderBar';
import CatalogMain from './components/CatalogMain';
import storeWallBackground from './assets/storeWallBackground.js';
import TrustBadges from './components/TrustBadges';
import StoreFooter from './components/StoreFooter';
import ProductPageOverlay from './components/ProductPageOverlay';
import CartOverlay from './components/CartOverlay';
import LeadModalOverlay from './components/LeadModalOverlay';
import ConfirmLinkOverlay from './components/ConfirmLinkOverlay';
import MyOrdersOverlay from './components/MyOrdersOverlay';
import PaymentReceiptOverlay from './components/PaymentReceiptOverlay';
import UserDrawerOverlay from './components/UserDrawerOverlay';
import QuickMenuOverlay from './components/QuickMenuOverlay';
import GlobalStyles from './components/GlobalStyles';

// ==========================================
// 4. APLICATIVO PRINCIPAL (ROOT COMPONENT)
// ==========================================
// ── Neve de Natal (temporada) ────────────────────────────────────────────
// Flocos leves em canvas, densidade discreta, pointer-events none, some
// sozinha depois de 25/12 (mesma janela da faixa) e respeita
// prefers-reduced-motion. Pausa com a aba oculta; DPR limitado p/ mobile.
function NeveNatal() {
  const ref = React.useRef(null);
  React.useEffect(() => {
    const hoje = new Date();
    const temporada = (hoje.getMonth() === 10 && hoje.getDate() >= 20) || (hoje.getMonth() === 11 && hoje.getDate() <= 25);
    if (!temporada) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let w = 0, h = 0, raf = 0, rodando = true;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const resize = () => {
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const total = w < 768 ? 42 : 68;
    const flocos = Array.from({ length: total }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: 0.8 + Math.random() * 1.9,
      vy: 0.25 + Math.random() * 0.55,
      fase: Math.random() * Math.PI * 2,
      balanco: 0.25 + Math.random() * 0.6,
      alfa: 0.25 + Math.random() * 0.5,
    }));
    let t = 0;
    const passo = () => {
      if (!rodando) return;
      t += 0.008;
      ctx.clearRect(0, 0, w, h);
      for (const f of flocos) {
        f.y += f.vy;
        f.x += Math.sin(t * 2 + f.fase) * f.balanco * 0.35;
        if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w; }
        if (f.x > w + 4) f.x = -4; else if (f.x < -4) f.x = w + 4;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,' + f.alfa.toFixed(2) + ')';
        ctx.fill();
      }
      raf = requestAnimationFrame(passo);
    };
    raf = requestAnimationFrame(passo);
    const vis = () => {
      rodando = !document.hidden;
      cancelAnimationFrame(raf);
      if (rodando) raf = requestAnimationFrame(passo);
    };
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', vis);
    return () => {
      rodando = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);
  return <canvas ref={ref} className="flux-snow" aria-hidden="true" data-testid="neve-natal" />;
}

function App() {
  const prefersReducedMotion = useReducedMotion();
  // ======= PRODUTOS: agora vivem no Supabase =======
  const PRODUCTS_CACHE_KEY = '@fluxo:products-cache-v1';
  // SWR (stale-while-revalidate): o snapshot local hidrata a vitrine NA HORA
  // (visita repetida sem skeleton, 0 rede) e o fetch do Supabase, que roda já
  // no mount, substitui os dados em ~1s. A janela só descarta snapshot de dias
  // (preço/estoque velhos demais pra mostrar nem por 1 segundo).
  // Era 60s — na prática TODA visita repetida encarava skeleton de novo.
  const PRODUCTS_CACHE_TTL = 24 * 60 * 60_000; // 24h

  const [productsRaw, setProductsRaw] = useState(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(PRODUCTS_CACHE_KEY) || 'null');
      if (cached && Date.now() - cached.ts < PRODUCTS_CACHE_TTL && Array.isArray(cached.data) && cached.data.length > 0) return cached.data;
    } catch {}
    return []; // vazio até o Supabase responder — o catálogo mostra skeleton
  });
  const [productsLoaded, setProductsLoaded] = useState(false);
  const productsRef = useRef([]);
  useEffect(() => { productsRef.current = productsRaw; }, [productsRaw]);

  // Carrega produtos do Supabase + polling reduzido para 60s (era 5s)
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        // 1ª carga: consome o fetch ADIANTADO disparado no index.html (sai no
        // parse do HTML, antes do bundle — mesma query, mesmo shape PostgREST).
        // Consumido uma vez; falhou/vazio → fallback no client normal. Polling
        // e cargas seguintes caem direto no fetchProducts.
        let remote = null;
        const boot = typeof window !== 'undefined' ? window.__fluxoProducts : null;
        if (boot) {
          window.__fluxoProducts = null;
          try { remote = await boot; } catch { remote = null; }
        }
        if (!Array.isArray(remote) || remote.length === 0) remote = await fetchProducts();
        if (alive && Array.isArray(remote) && remote.length > 0) {
          setProductsRaw(remote);
          try { localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: remote })); } catch {}
        }
      } catch (e) { console.warn('[products] fetch falhou:', e?.message); }
      finally { if (alive) setProductsLoaded(true); }
    };
    load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // PRELOAD DAS PRIMEIRAS IMAGENS: guarda a URL exata (currentSrc — já no
  // tamanho que ESTE aparelho escolheu do srcset) das 2 primeiras imagens do
  // grid. O index.html injeta <link rel=preload> delas na PRÓXIMA visita,
  // antes do bundle — corta ~2s da cascata até o primeiro pixel de produto.
  useEffect(() => {
    if (!productsLoaded) return;
    const t = setTimeout(() => {
      try {
        const urls = [...document.querySelectorAll('[data-testid^="product-card-"] img')]
          .map(i => i.currentSrc).filter(Boolean).slice(0, 2);
        if (urls.length > 0) localStorage.setItem('@fluxo:preload-imgs-v1', JSON.stringify(urls));
      } catch { /* silencioso */ }
    }, 2500);
    return () => clearTimeout(t);
  }, [productsLoaded]);

  // ======= KITS: relação kit_id -> [product_id] =======
  const [kitItemsByKit, setKitItemsByKit] = useState({});
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const rows = await fetchAllKitItems();
        if (!alive) return;
        const map = {};
        rows.forEach(r => {
          if (!map[r.kit_id]) map[r.kit_id] = [];
          map[r.kit_id].push(r.product_id);
        });
        setKitItemsByKit(map);
      } catch (e) { /* tabela pode não existir ainda */ }
    };
    load();
    const t = setInterval(load, 120_000); // era 10s → 2 min
    return () => { alive = false; clearInterval(t); };
  }, []);

  // Wrapper: ao mudar produtos local, sincroniza com Supabase (diff: upsert/delete)
  const setProducts = (updater) => {
    setProductsRaw((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      try {
        const prevIds = new Set((prev || []).map(p => p.id));
        const nextIds = new Set((next || []).map(p => p.id));
        // upserts: produtos que mudaram ou são novos
        (next || []).forEach(p => {
          const old = (prev || []).find(o => o.id === p.id);
          if (!old || JSON.stringify(old) !== JSON.stringify(p)) {
            upsertProduct(p).catch(err => { console.warn('[products] upsert falhou:', err?.message); window.dispatchEvent(new CustomEvent('fluxo-sync-error', { detail: 'Não salvou no banco. Confere a conexão e tenta de novo.' })); });
          }
        });
        // deletes
        (prev || []).forEach(p => { if (!nextIds.has(p.id)) deleteProduct(p.id).catch(err => { console.warn('[products] delete falhou:', err?.message); window.dispatchEvent(new CustomEvent('fluxo-sync-error', { detail: 'Não excluiu no banco. Confere a conexão e tenta de novo.' })); }); });
      } catch (e) { console.warn('[products] sync falhou:', e?.message); }
      return next;
    });
  };
  // Categoria sem espacos nas pontas: no banco ha 'ÓCULOS ' (espaco no fim)
  // e 'ÓCULOS' — sem trim o Set de categorias criava DOIS tiles iguais e o
  // filtro de cada um escondia as pecas do outro. Normalizar aqui cobre
  // cache, boot (index.html) e fetch; preco/estoque/titulo intactos.
  const products = useMemo(() => (productsRaw || []).map(p => (
    p && typeof p.category === 'string' && p.category !== p.category.trim()
      ? { ...p, category: p.category.trim() }
      : p
  )), [productsRaw]);

  const CONFIG_CACHE_KEY = '@fluxo:config-cache-v1';
  // Janela de PINTURA (não de rede): config de até 24h atrás pinta na hora e o
  // fetch do mount corrige em ~0,5s. Era 5min — passou disso o cliente via os
  // DEFAULTS genéricos piscarem até a rede responder. Config velha ≫ default.
  const CONFIG_CACHE_TTL = 24 * 60 * 60_000;

  const [config, setConfigState] = useState(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(CONFIG_CACHE_KEY) || 'null');
      if (cached && Date.now() - cached.ts < CONFIG_CACHE_TTL && cached.data) {
        return {
          ...SITE_DEFAULT_CONFIG,
          ...cached.data,
          logoUrl: cached.data.logoUrl || SITE_DEFAULT_CONFIG.logoUrl,
        };
      }
    } catch {}
    return SITE_DEFAULT_CONFIG;
  });
  // Carrega config do Supabase + polling reduzido para 5 min (era 10s)
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const remote = await fetchSiteConfig();
        if (alive && remote) {
          setConfigState(remote);
          try { localStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: remote })); } catch {}
        }
      } catch (e) { console.warn('[config] fetch falhou:', e?.message); }
    };
    load();
    const t = setInterval(load, 300_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  // Wrapper: ao alterar config local, envia upsert pro Supabase (requer admin logado)
  const setConfig = (updater) => {
    setConfigState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      try {
        upsertSiteConfig(next).catch((e) => { console.warn('[config] upsert falhou:', e?.message); window.dispatchEvent(new CustomEvent('fluxo-sync-error', { detail: 'Configuração não salvou no banco.' })); });
      } catch (e) { /* silencioso */ }
      return next;
    });
  };

  // ======= PEDIDOS (LEADS): agora vivem no Supabase =======
  const [leads, setLeadsState] = useState([]);
  const [leadsLoaded, setLeadsLoaded] = useState(false);
  const [newOrdersCount, setNewOrdersCount] = useState(0);
  const seenOrderIdsRef = useRef(null); // Set dos IDs já vistos
  const isAdminRef = useRef(false);
  // Declarado AQUI (antes do efeito de pedidos, que depende dele); o efeito de
  // sessão que o alimenta segue mais abaixo na seção AUTH.
  const [isAdmin, setIsAdmin] = useState(false);
  // Mapeia row do Supabase -> shape interno usado pelo painel
  // Schema real: { id, order_number, name, phone, items (jsonb|string), value, status, created_at }
  const mapOrderRow = (row) => {
    let parsedItems = row.items;
    if (typeof parsedItems === 'string') {
      try { parsedItems = JSON.parse(parsedItems); } catch (e) { parsedItems = []; }
    }
    const items = Array.isArray(parsedItems) ? parsedItems.map(it => ({
      ...it,
      quantity: Number(it.qty ?? it.quantity ?? 1),
    })) : [];
    const statusRaw = String(row.status || 'NOVO').toUpperCase();
    const statusMap = {
      'NOVO': 'NOVO',
      'PENDING': 'NOVO',
      'EM ATENDIMENTO': 'EM ATENDIMENTO',
      'CONFIRMED': 'CONCLUÍDO',
      'CONCLUÍDO': 'CONCLUÍDO',
      'CONCLUIDO': 'CONCLUÍDO',
      'CANCELLED': 'CANCELADO',
      'CANCELADO': 'CANCELADO',
    };
    return {
      id: row.id,
      orderNumber: row.order_number || String(row.id).slice(0, 5),
      name: row.name || '',
      phone: row.phone || '',
      address: '',
      date: row.created_at ? new Date(row.created_at).toLocaleString('pt-BR') : '',
      value: Number(row.value || 0),
      items,
      status: statusMap[statusRaw] || 'NOVO',
      _raw: row,
    };
  };
  const setLeads = setLeadsState; // mantém compat

  // Toca som de notificação (beep sintetizado — sem asset externo)
  const playNotifySound = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [0, 0.18].forEach((delay) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now + delay);
        osc.frequency.exponentialRampToValueAtTime(1320, now + delay + 0.12);
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.35, now + delay + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + delay);
        osc.stop(now + delay + 0.18);
      });
      setTimeout(() => ctx.close().catch(() => {}), 1200);
    } catch (e) { /* silencioso */ }
  };

  // Pedidos são consumidos SÓ pelo painel (leads/dashboard/growth): o cliente
  // da loja não usa esse estado ("Meus pedidos" tem busca própria). Buscar isso
  // no boot de todo visitante = rede disputando com as fotos do grid à toa.
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    const load = async () => {
      try {
        const rows = await fetchOrders();
        if (!alive) return;
        const mapped = rows.map(mapOrderRow);
        setLeadsState(mapped);
        setLeadsLoaded(true);

        // Detecta pedidos novos (depois da 1a carga)
        const currentIds = new Set(mapped.map(o => o.id));
        if (seenOrderIdsRef.current === null) {
          seenOrderIdsRef.current = currentIds;
        } else {
          const newOnes = mapped.filter(o => !seenOrderIdsRef.current.has(o.id) && o.status === 'NOVO');
          if (newOnes.length > 0) {
            seenOrderIdsRef.current = currentIds;
            // Só notifica se for admin logado
            if (isAdminRef.current) {
              setNewOrdersCount((prev) => prev + newOnes.length);
              playNotifySound();
              try {
                if ('Notification' in window && Notification.permission === 'granted') {
                  const last = newOnes[0];
                  new Notification('🔔 Novo pedido', {
                    body: `${last.name} — R$ ${last.value.toFixed(2)}`,
                    tag: `order-${last.id}`,
                  });
                }
              } catch (e) {}
            }
          } else {
            seenOrderIdsRef.current = currentIds;
          }
        }
      } catch (e) { console.warn('[orders] fetch falhou:', e?.message); }
    };
    load();
    // Polling de 30s (era 5s) — só o admin precisa de atualização frequente
    const t = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, [isAdmin]);
  // Carrinho persistido no localStorage (sobrevive a recarregar/voltar a página).
  const CART_STORAGE_KEY = '@fluxo:cart-v1';
  const [cart, setCart] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(CART_STORAGE_KEY) || 'null');
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart || [])); } catch {}
  }, [cart]);

  const [cartBounce, setCartBounce] = useState(false);

  // --- AUTH Supabase --- (isAdmin declarado lá em cima, junto do efeito de pedidos)
  const [authReady, setAuthReady] = useState(false);
  const [showAdminLogin, setShowAdminLogin] = useState(false);
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  // Sincroniza sessão inicial + escuta mudanças
  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      const logged = !!data?.session?.user;
      setIsAdmin(logged);
      isAdminRef.current = logged;
      if (logged) markOwnerDevice(); // trava eventos Meta neste navegador
      setAuthReady(true);
    }).catch(() => setAuthReady(true));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      const logged = !!session?.user;
      setIsAdmin(logged);
      isAdminRef.current = logged;
      if (logged) markOwnerDevice();
    });
    return () => { alive = false; sub?.subscription?.unsubscribe?.(); };
  }, []);

  // Lê filtros iniciais da URL (?tamanho=GG&categoria=VESTUÁRIO&sub=CAMISETAS&busca=...)
  const _initialUrlFilters = (() => {
    if (typeof window === 'undefined') return {};
    const sp = new URLSearchParams(window.location.search);
    return {
      categoria: (sp.get('categoria') || 'TODOS').trim().toUpperCase(),
      sub: (sp.get('sub') || 'TODOS').toUpperCase(),
      tamanho: (sp.get('tamanho') || 'TODOS').toUpperCase(),
      busca: sp.get('busca') || '',
      kits: sp.get('kits') === '1',
      marca: sp.get('marca') || 'TODOS',
      colecao: sp.get('colecao') || null,
      selecao: sp.get('selecao') || null,
    };
  })();
  const [selectedCategory, setSelectedCategory] = useState(_initialUrlFilters.categoria || 'TODOS');
  const [selectedSubcategory, setSelectedSubcategory] = useState(_initialUrlFilters.sub || 'TODOS');
  const [searchQuery, setSearchQuery] = useState(_initialUrlFilters.busca || '');
  const [selectedSize, setSelectedSize] = useState(_initialUrlFilters.tamanho || 'TODOS');
  const [selectedColor, setSelectedColor] = useState('TODOS');
  // Filtro de MARCA (derivado da subcategoria via KNOWN_BRANDS — modelo tipo
  // Jogador/Destroyed não vira marca). 'TODOS' = sem filtro.
  const [selectedBrand, setSelectedBrand] = useState(_initialUrlFilters.marca || 'TODOS');
  const [priceRange, setPriceRange] = useState('TODOS');
  const [kitsOnly, setKitsOnly] = useState(!!_initialUrlFilters.kits);
  // Ordenação escolhida pelo cliente: relevancia (padrão) | preco_asc | preco_desc | novidades
  const [sortMode, setSortMode] = useState('relevancia');
  // Histórico "vistos recentemente" (ids), persistido no localStorage.
  const [recentlyViewed, setRecentlyViewed] = useState(() => {
    try { return JSON.parse(localStorage.getItem('fluxo_recently_viewed') || '[]'); } catch { return []; }
  });
  // Alvo do modal "Avise-me quando voltar": { product, size } ou null.
  const [stockAlertTarget, setStockAlertTarget] = useState(null);
  // Guia de medidas (página do produto) e páginas institucionais do rodapé.
  const [showSizeGuide, setShowSizeGuide] = useState(false);
  const [infoPage, setInfoPage] = useState(null); // 'sobre' | 'trocas' | 'privacidade'
  // Contador de avisos de estoque pendentes (badge na aba admin).
  const [stockAlertsPending, setStockAlertsPending] = useState(0);
   const [currentPage, setCurrentPage] = useState(() => {
    // Restaura a página a partir do path /paginaN (preferido) ou /pagina/N (fallback legado),
    // depois ?page=N (legado) ou sessionStorage.
    if (typeof window === 'undefined') return 1;
    const path = window.location.pathname;
    // 1) Formato preferido: /paginaN  (ex: /pagina2, /pagina3)
    let m = path.match(/\/pagina(\d+)(?:\/)?$/i);
    // 2) Fallback: /pagina/N  (ex: /pagina/2)
    if (!m) m = path.match(/\/pagina\/(\d+)(?:\/)?$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const sp = new URLSearchParams(window.location.search);
    const fromUrl = parseInt(sp.get('page') || '', 10);
    if (Number.isFinite(fromUrl) && fromUrl > 0) return fromUrl;
    try {
      const fromStore = parseInt(sessionStorage.getItem('catalog:page') || '', 10);
      if (Number.isFinite(fromStore) && fromStore > 0) return fromStore;
    } catch {}
    return 1;
  });
  const PRODUCTS_PER_PAGE = 20;
  const [showMyOrders, setShowMyOrders] = useState(false);
  const [myOrdersPhone, setMyOrdersPhone] = useState('');
  const [myOrdersResults, setMyOrdersResults] = useState(null);
  const [myOrdersLoading, setMyOrdersLoading] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState(null);
  // Deeplink de peca esgotada/inexistente: aviso + parecidas (nunca home muda)
  const [produtoIndisponivel, setProdutoIndisponivel] = useState(null);
  // Rota inexistente (soft-404): link errado caía na home sem aviso. Rotas reais da
  // loja: /, /p/<sku> e /paginaN — qualquer outra ganha aviso com saída, nunca silêncio.
  const [rotaInvalida, setRotaInvalida] = useState(() => {
    if (typeof window === 'undefined') return null;
    const path = window.location.pathname;
    return /^\/?$|^\/p\/|^\/pagina\d*\/?$|^\/pagina\/\d+\/?$/i.test(path) ? null : path;
  });
  useEffect(() => {
    if (!rotaInvalida) return;
    document.title = 'Página não encontrada | FLUXO OUTLET';
    const meta = document.createElement('meta');
    meta.name = 'robots'; meta.content = 'noindex';
    document.head.appendChild(meta);
    const t = setTimeout(() => document.querySelector('[data-testid="rota-invalida"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    return () => { clearTimeout(t); meta.remove(); };
  }, [rotaInvalida]);
  useEffect(() => {
    if (!produtoIndisponivel) return;
    const t = setTimeout(() => document.querySelector('[data-testid="produto-indisponivel"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    return () => clearTimeout(t);
  }, [produtoIndisponivel]);
  const [selectedSizes, setSelectedSizes] = useState({});
  // Captura ?produto= no mount para deeplink — lido antes de qualquer efeito de sync apagar o param
  const initialUrlProduto = useRef(
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('produto') : null
  );
  const initialUrlProdutoId = useRef(
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('produto_id') : null
  );
  // Captura ?sacola=SKU:TAM:QTD,SKU:TAM — link de sacola montada (vendedor monta o
  // pedido e manda um link; abre com tudo na sacola). QTD é opcional (padrão 1).
  const initialUrlSacola = useRef(
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('sacola') : null
  );
  const [activeProductImage, setActiveProductImage] = useState(null);
  useEffect(() => {
    if (selectedProduct && !selectedProduct.is_kit) {
      setActiveProductImage(selectedProduct.image);
    }
    setShowSizeGuide(false); // trocar/fechar produto nunca deixa o guia aberto
  }, [selectedProduct]);
  // SEO: título da aba + JSON-LD Product do produto aberto (Google executa JS).
  useEffect(() => {
    const BASE_TITLE = 'FLUXO OUTLET';
    const p = selectedProduct;
    if (!p) { document.title = BASE_TITLE; return; }
    document.title = `${p.name} | ${BASE_TITLE}`;
    if (p.is_kit) {
      const el = document.getElementById('ldjson-product');
      if (el) el.textContent = '';
      return () => { document.title = BASE_TITLE; };
    }
    try {
      let el = document.getElementById('ldjson-product');
      if (!el) {
        el = document.createElement('script');
        el.type = 'application/ld+json';
        el.id = 'ldjson-product';
        document.head.appendChild(el);
      }
      const promo = Number(p.promotional_price || 0);
      const price = promo > 0 && promo < p.price ? promo : Number(p.price || 0);
      el.textContent = JSON.stringify({
        '@context': 'https://schema.org', '@type': 'Product',
        name: p.name, sku: String(p.sku || p.id),
        image: [p.image, ...(Array.isArray(p.gallery) ? p.gallery : [])].filter(Boolean),
        description: p.description || p.bot_description || undefined,
        brand: { '@type': 'Brand', name: 'Fluxo Outlet' },
        offers: {
          '@type': 'Offer', priceCurrency: 'BRL', price: price.toFixed(2),
          availability: (p.is_kit || (p.stock || 0) > 0) ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          url: `https://www.fluxooutlet.com.br/p/${encodeURIComponent(String(p.sku || p.id))}`,
        },
      });
    } catch { /* SEO é bônus, nunca quebra a loja */ }
    return () => {
      document.title = BASE_TITLE;
      const el = document.getElementById('ldjson-product');
      if (el) el.textContent = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProduct?.id]);
  // 🟣 ViewContent (Pixel + CAPI com mesmo event_id) — dispara em QUALQUER abertura
  // de produto (catálogo, relacionados, deeplink). Meio do funil: sem ele a
  // Meta não tem sinal de "viu a peça" pra retargeting/otimização de catálogo.
  // KIT não dispara: kit fica FORA do feed meta-catalog (sem estoque próprio) e
  // content_id sem par no catálogo só gera aviso de "evento sem item" na Meta.
  useEffect(() => {
    if (!selectedProduct || selectedProduct.is_kit) return;
    try {
      const p = selectedProduct;
      const live = isOfferLive(p);
      const promo = Number(p.promotional_price || 0);
      const value = live ? offerPrice(p) : ((promo > 0 && promo < p.price) ? promo : Number(p.price || 0));
      trackPixel('ViewContent', {
        event_id: createMetaEventId(),
        value,
        currency: 'BRL',
        content_name: p.name,
        content_ids: [getMetaCatalogId(p, products)],
      });
    } catch (e) { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProduct?.id]);
  // 🟣 PageView por página de produto: a fonte Pixel da Meta exige um PageView
  // em cada produto. A SPA mantém uma única URL base; portanto, quando a peça
  // abre, enviamos o ID igual ao feed depois que URL e JSON-LD foram atualizados.
  // Links diretos adiam o PageView inicial até este ponto; kits recebem PageView
  // genérico, sem ID nem Product schema, pois não são itens próprios do catálogo.
  useEffect(() => {
    if (!selectedProduct) return;
    const p = selectedProduct;
    const timer = window.setTimeout(() => {
      const data = { event_id: createMetaEventId() };
      if (!p.is_kit) {
        data.content_name = p.name;
        data.content_ids = [getMetaCatalogId(p, products)];
      }
      trackEvent('PageView', data);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProduct?.id]);
  const [zoomImage, setZoomImage] = useState(null);
  const [showCart, setShowCart] = useState(false);
  const [showLeadModal, setShowLeadModal] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [productImageFile, setProductImageFile] = useState(null);
  const [bannerImageFile, setBannerImageFile] = useState(null);
  const [currentLead, setCurrentLead] = useState({ name: '', phone: '' });

  // ── Perfil do usuário (localStorage) ──
  const [userProfile, setUserProfileState] = useState(() => {
    try {
      const raw = localStorage.getItem('@fluxo-outlet:user-profile');
      if (!raw) return null;
      const profile = JSON.parse(raw);
      // Garante que perfis antigos (sem id) recebem um UUID persistente
      if (profile && !profile.id) {
        profile.id = crypto.randomUUID();
        try { localStorage.setItem('@fluxo-outlet:user-profile', JSON.stringify(profile)); } catch {}
      }
      return profile;
    } catch { return null; }
  });
  const saveUserProfile = (data) => {
    const profile = { ...data, id: data.id || crypto.randomUUID(), createdAt: data.createdAt || new Date().toISOString() };
    try { localStorage.setItem('@fluxo-outlet:user-profile', JSON.stringify(profile)); } catch {}
    setUserProfileState(profile);
  };
  const clearUserProfile = () => {
    try { localStorage.removeItem('@fluxo-outlet:user-profile'); } catch {}
    setUserProfileState(null);
  };

  // Pré-preenche checkout quando perfil existe
  useEffect(() => {
    if (userProfile?.name && userProfile?.phone) {
      setCurrentLead({ name: userProfile.name, phone: userProfile.phone });
      setKnownLead(userProfile.phone, userProfile.name); // cliente reconhecido → sinais já identificados
    }
  }, [userProfile]);

  // ── Drawer de usuário ──
  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const [noveltyMode, setNoveltyMode] = useState(false);
  const [showSizeFilter, setShowSizeFilter] = useState(false);
  const [expandedSizeCategory, setExpandedSizeCategory] = useState(null);
  const [showUserDrawer, setShowUserDrawer] = useState(false);
  const [drawerTab, setDrawerTab] = useState('profile');
  // ── Conta com senha (telefone + senha; recuperação por código/WhatsApp) ──
  const [accountToken, setAccountToken] = useState(() => getSessionToken());
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'signup' | 'recover'
  const [authForm, setAuthForm] = useState({ phone: '', name: '', password: '', recovery: '' });
  const [authLoading, setAuthLoading] = useState(false);
  // Código de recuperação recém-gerado: mostrado UMA vez, até o cliente confirmar
  const [recoveryToShow, setRecoveryToShow] = useState(null);

  // Perfil da conta logada (inclui phone_verified_at). null = ainda não
  // conferido no servidor; o gate do pagamento confere antes de decidir.
  const [accountProfile, setAccountProfile] = useState(null);

  const entrarNaConta = ({ token, profile }) => {
    saveSession(token);
    setAccountToken(token);
    setAccountProfile(profile || null);
    saveUserProfile({ ...(userProfile || {}), name: profile.name, phone: profile.phone });
    setAuthForm({ phone: '', name: '', password: '', recovery: '' });
  };

  const sairDaConta = () => {
    clearSession();
    setAccountToken(null);
    setAccountProfile(null);
    clearUserProfile();
  };

  // Sessão restaurada: confere perfil/verificação no servidor uma vez.
  // Backend antigo (sem phone_verified_at) devolve profile sem o campo:
  // trata como não verificado e o gate resolve inline, sem quebrar.
  useEffect(() => {
    const token = getSessionToken();
    if (!token) return;
    fetchAccountProfile(token)
      .then((data) => { if (data?.profile) setAccountProfile(data.profile); })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAuthSubmit = async () => {
    if (authLoading) return;
    const phone = authForm.phone.replace(/\D/g, '');
    setAuthLoading(true);
    try {
      if (authMode === 'signup') {
        const data = await registerAccount({ phone, name: authForm.name.trim(), password: authForm.password });
        entrarNaConta(data);
        setRecoveryToShow(data.recovery); // mostrado UMA vez; cliente confirma que anotou
        showToast('Conta criada!', 'success');
      } else if (authMode === 'login') {
        const data = await loginAccount({ phone, password: authForm.password });
        entrarNaConta(data);
        showToast(`Bem-vindo de volta, ${data.profile.name.split(' ')[0]}!`, 'success');
        setDrawerTab('orders');
        setTimeout(() => handleSearchMyOrders(), 150);
      } else {
        const data = await recoverAccount({ phone, recovery: authForm.recovery, newPassword: authForm.password });
        entrarNaConta(data);
        setRecoveryToShow(data.recovery); // código NOVO (o antigo morreu no uso)
        showToast('Senha redefinida!', 'success');
      }
    } catch (e) {
      showToast(e?.message || 'Erro. Tenta de novo.', 'error');
    } finally {
      setAuthLoading(false);
    }
  };

  // ── Avaliações ──
  const [ratingsMap, setRatingsMap] = useState({});
  const [viewCountsMap, setViewCountsMap] = useState({});

  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  // Espelho do carrinho p/ o Desfazer do toast decidir sem closure velha.
  const cartRef = useRef(cart);
  useEffect(() => { cartRef.current = cart; }, [cart]);
  const [checkoutSuccess, setCheckoutSuccess] = useState(false);
  const [whatsappLink, setWhatsappLink] = useState('');
  const [checkoutOrderNumber, setCheckoutOrderNumber] = useState('');
  // Fundação Mercado Pago: qual caminho está processando ('whatsapp'|'pix'|'card')
  // e o aviso honesto quando o pagamento online não libera (pedido já registrado).
  const [finalizeMode, setFinalizeMode] = useState(null);
  const [checkoutPaymentNotice, setCheckoutPaymentNotice] = useState(null);
  // Gate do pagamento online: passo inline no LeadModal quando falta
  // conta/verificação/telefone igual. null = sem gate (WhatsApp nunca
  // entra aqui; verificado+logado também não).
  const [paymentGate, setPaymentGate] = useState(null);
  const [gatePassword, setGatePassword] = useState('');
  const [gateAuthMode, setGateAuthMode] = useState('signup');
  // Checkout opções-primeiro: passo de contato (nome+WhatsApp, sem
  // senha) só depois de escolher fechar pelo WhatsApp e só se faltar
  // nome/telefone. Lead conhecido/perfil pula direto.
  const [checkoutContactStep, setCheckoutContactStep] = useState(false);
  const [checkoutContactError, setCheckoutContactError] = useState(null);
  // Link de confirmação manual (?confirmar=TOKEN): capturado na
  // abertura, antes de qualquer efeito de sync mexer na URL.
  const [confirmLinkToken, setConfirmLinkToken] = useState(() =>
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('confirmar') : null
  );
  const closeConfirmLink = () => {
    setConfirmLinkToken(null);
    try {
      const sp = new URLSearchParams(window.location.search);
      sp.delete('confirmar');
      const qs = sp.toString();
      window.history.replaceState(window.history.state, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    } catch { /* URL suja não quebra a loja */ }
  };
  // Idempotência do checkout: mesmo carrinho+telefone reutiliza
  // request_id e número do pedido em retry (não duplica pedido).
  const checkoutRequestRef = useRef(null);
  const featuredRailRef = useRef(null);
  const featuredPeekedRef = useRef(false);
  // Início do toque na galeria do produto aberto (swipe lateral troca a foto).
  const productSwipeRef = useRef({ x: 0, y: 0 });
  // Posição do scroll do catálogo no momento que um produto foi aberto -> restaurada
  // ao fechar (o home é desmontado e volta ao topo; isso devolve onde o cliente estava).
  const catalogScrollRef = useRef(0);
  const [activeCollectionFilter, setActiveCollectionFilter] = useState(_initialUrlFilters.colecao || null);
  // Seleção curada via link (?selecao=SKU,SKU,...) — vitrine só com essas peças.
  // Diferente de coleção (nomeada no admin): é avulsa, montada na hora pelo vendedor.
  const [selectionSkus, setSelectionSkus] = useState(() =>
    _initialUrlFilters.selecao
      ? _initialUrlFilters.selecao.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
      : null
  );
  const [adminTab, setAdminTab] = useState('dashboard');
  const [adminMoreOpen, setAdminMoreOpen] = useState(false);
  // Seção dentro de cada destino (10 destinos -> 6, auditoria 17/12).
  const [leadsSection, setLeadsSection] = useState('pedidos');
  const [crmSection, setCrmSection] = useState('conversas');
  const [inventorySection, setInventorySection] = useState('produtos');
  const [sistemaSection, setSistemaSection] = useState('config');
  const [crmInitialQuery, setCrmInitialQuery] = useState(''); 
  const visualFrame = useVisualViewportFrame();
  const viewportOverlayStyle = { top: visualFrame.top, height: visualFrame.height || '100dvh' };
  const viewportPanelMaxHeight = visualFrame.height ? `calc(${visualFrame.height}px - 10px)` : 'calc(100dvh - 10px)';

  // Card de produto (não-kit) aberto: vira página em fluxo no mobile.
  const productPageOpen = !!(selectedProduct && !selectedProduct.is_kit);
  // Volta ao topo de forma robusta: zera TODOS os scrollers possíveis (window,
  // documento, body e #root). Roda agora E após o layout assentar (rAF), senão
  // a página de produto abre na posição em que o catálogo estava (parte de baixo).
  const scrollProductTop = () => {
    const reset = () => {
      try { window.scrollTo(0, 0); } catch {}
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      const root = document.getElementById('root');
      if (root) root.scrollTop = 0;
    };
    reset();
    requestAnimationFrame(reset);
  };
  // Enquanto aberto, o DOCUMENTO passa a rolar (URL recolhe) e a loja some no mobile.
  useEffect(() => {
    if (!productPageOpen) return;
    document.documentElement.classList.add('product-scroll');
    scrollProductTop();
    return () => document.documentElement.classList.remove('product-scroll');
  }, [productPageOpen]);
  // Troca de produto (relacionados) com a página aberta: volta ao topo.
  useEffect(() => {
    if (productPageOpen) scrollProductTop();
  }, [selectedProduct?.id, productPageOpen]);
  // Ao FECHAR o produto: restaura a posição do catálogo (#root, não window).
  // O home remonta e a altura assenta aos poucos -> reescreve algumas vezes até colar.
  useEffect(() => {
    if (productPageOpen) return;
    const y = catalogScrollRef.current;
    if (y > 0) {
      const doScroll = () => {
        const root = document.getElementById('root');
        if (root) root.scrollTop = y;
        try { window.scrollTo(0, y); } catch {}
      };
      requestAnimationFrame(() => requestAnimationFrame(doScroll));
      setTimeout(doScroll, 60);
      setTimeout(doScroll, 180);
      setTimeout(() => { doScroll(); catalogScrollRef.current = 0; }, 320);
    }
  }, [productPageOpen]);

  // Announcement bar: rotate phrases with fade
  const [marqueeIdx, setMarqueeIdx] = useState(0);
  useEffect(() => {
    const phrases = config.marqueePhrases || [];
    if (phrases.length <= 1) { setMarqueeIdx(0); return; }
    const t = setInterval(() => setMarqueeIdx(i => (i + 1) % phrases.length), 3500);
    return () => clearInterval(t);
  }, [config.marqueePhrases]);

  // Referência para o clique duplo
  const lastTapRef = useRef(0);
  useEffect(() => {
    // viewport-fit=cover é OBRIGATÓRIO aqui: sem ele o env(safe-area-inset-*) vira 0
    // no iPhone com notch e o CTA fixo/sacola colam no gesto de home.
    const VIEWPORT_CONTENT = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';
    const viewport = document.querySelector('meta[name="viewport"]');
    if (viewport) {
      viewport.content = VIEWPORT_CONTENT;
    } else {
      const meta = document.createElement('meta');
      meta.name = 'viewport';
      meta.content = VIEWPORT_CONTENT;
      document.head.appendChild(meta);
    }
    // Inicializa Meta Pixel + dispara PageView (com dedup via CAPI)
    try { initMetaPixel(); } catch (e) { console.warn('[pixel] init err', e); }
  }, []);

  // products + leads + banners + config vivem no Supabase.
  // localStorage removido para evitar divergência entre dispositivos.
  // config agora vive no Supabase; nada pra persistir localmente

  // Detecta desktop (>=1024px) p/ separar banners por dispositivo
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(min-width: 1024px)').matches : false
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e) => setIsDesktopViewport(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Banners: dados + sync com Supabase + derivados (activeBanners por dispositivo,
  // availableCollections) no hook. O carrossel e seu comportamento (slide, scroll,
  // auto-avanço, indicador) vivem no componente <BannerCarousel/>.
  const { banners, setBanners, bannersLoaded, activeBanners, midBanner, availableCollections } = useBanners(isDesktopViewport);


  // Auto-peek na vitrine de destaques: quando a seção entra no viewport, revela levemente os próximos cards
  useEffect(() => {
    const rail = featuredRailRef.current;
    if (!rail) return;
    featuredPeekedRef.current = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !featuredPeekedRef.current && rail.scrollWidth > rail.clientWidth) {
        featuredPeekedRef.current = true;
        observer.disconnect();
        setTimeout(() => {
          rail.scrollTo({ left: 110, behavior: 'smooth' });
          setTimeout(() => rail.scrollTo({ left: 0, behavior: 'smooth' }), 950);
        }, 650);
      }
    }, { threshold: 0.5 });
    observer.observe(rail);
    return () => observer.disconnect();
  }, [productsLoaded]);

  useEffect(() => {
    const onSyncError = (e) => showToast(e.detail || 'Não salvou no banco.', 'error');
    window.addEventListener('fluxo-sync-error', onSyncError);
    return () => window.removeEventListener('fluxo-sync-error', onSyncError);
  }, []);
  // Toast unico da loja (o Sonner e dependencia mas nunca foi montado; montar
  // um segundo sistema so pra sacola seria redundancia). Terceiro argumento:
  // numero = duracao (como ja era); objeto = opcoes do toast da sacola
  // (detalhe peca/tamanho, acoes Desfazer/Ver sacola, duracao maior).
  // Timer unico: um toast novo nunca e cortado pelo anterior.
  const dismissToast = () => {
    clearTimeout(toastTimerRef.current);
    setToast(null);
  };
  const showToast = (message, type = 'success', durationOrOpts = 3000) => {
    const opts = typeof durationOrOpts === 'number' ? { duration: durationOrOpts } : (durationOrOpts || {});
    clearTimeout(toastTimerRef.current);
    setToast({ message, type, ...opts });
    toastTimerRef.current = setTimeout(() => setToast(null), opts.duration || 3000);
  };

  // Retorno do Mercado Pago (?pagamento=sucesso|pendente|falha&pedido=N):
  // a URL NÃO é prova de pagamento. Abre o recibo, consulta o status
  // AUTENTICADO com polling curto e só limpa a sacola com paid
  // confirmado pelo servidor. Pendente/falha/indisponível mantêm a
  // sacola e dizem a verdade.
  const [paymentReceipt, setPaymentReceipt] = useState(null);
  const [resumingOrder, setResumingOrder] = useState(null);
  const pagamentoRetornoRef = useRef(false);
  useEffect(() => {
    if (pagamentoRetornoRef.current) return;
    pagamentoRetornoRef.current = true;
    let cancelado = false;
    (async () => {
      try {
        const url = new URL(window.location.href);
        const retorno = String(url.searchParams.get('pagamento') || '').toLowerCase();
        if (!['sucesso', 'pendente', 'falha'].includes(retorno)) return;
        let pendente = null;
        try { pendente = JSON.parse(sessionStorage.getItem('@fluxo-outlet:pending-payment') || 'null'); } catch {}
        const orderNumber = String(url.searchParams.get('pedido') || pendente?.order_number || '');
        url.searchParams.delete('pagamento');
        url.searchParams.delete('pedido');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        if (retorno === 'falha') {
          setPaymentReceipt({ status: 'failed', orderNumber });
          return;
        }
        if (!orderNumber || !getSessionToken()) {
          setPaymentReceipt({ status: 'unavailable', orderNumber });
          return;
        }
        setPaymentReceipt({ status: 'confirming', orderNumber });
        const tentativas = retorno === 'sucesso' ? 8 : 4;
        for (let i = 0; i < tentativas && !cancelado; i += 1) {
          try {
            const data = await fetchPaymentStatus({
              orderNumber,
              phone: pendente?.phone || accountProfile?.phone || userProfile?.phone || '',
              accountToken: getSessionToken(),
            });
            if (data?.paid) {
              try { sessionStorage.removeItem('@fluxo-outlet:pending-payment'); } catch {}
              setCart([]);
              setPaymentReceipt({ status: 'paid', orderNumber, data });
              return;
            }
            if (i === tentativas - 1) {
              setPaymentReceipt({ status: 'pending', orderNumber, data });
              return;
            }
          } catch (e) {
            if (e?.status === 401 || e?.status === 404) {
              setPaymentReceipt({ status: 'unavailable', orderNumber });
              return;
            }
            if (i === tentativas - 1) {
              setPaymentReceipt({ status: 'unavailable', orderNumber });
              return;
            }
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
      } catch { /* URL inválida: nada a fazer */ }
    })();
    return () => { cancelado = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Retomar pagamento de reserva viva (Meus Pedidos/drawer): mesma
  // preferência server-side, com a trava de conta verificada valendo.
  const handleResumePayment = async (order) => {
    if (!order?.order_number || resumingOrder) return;
    setResumingOrder(order.order_number);
    try {
      const data = await createPaymentPreference({
        orderNumber: order.order_number,
        phone: accountProfile?.phone || userProfile?.phone || '',
        method: order.payment_method === 'card' ? 'card' : 'pix',
        accountToken: getSessionToken(),
      });
      const initPoint = String(data?.init_point || '');
      let ok = false;
      try { ok = new URL(initPoint).protocol === 'https:'; } catch { ok = false; }
      if (!ok) throw new Error('sem init_point');
      try {
        sessionStorage.setItem('@fluxo-outlet:pending-payment', JSON.stringify({
          order_number: order.order_number,
          phone: accountProfile?.phone || userProfile?.phone || '',
          method: order.payment_method || 'pix',
        }));
      } catch {}
      window.location.assign(initPoint);
    } catch (e) {
      console.warn('[pagamento] retomar falhou:', e?.code || e?.message);
      showToast(
        e?.code === 'phone_not_verified'
          ? 'Confirma seu número na conta pra pagar online.'
          : 'Pagamento online ainda não liberado — fecha pelo WhatsApp que a gente resolve.',
        'error', 5000,
      );
      setResumingOrder(null);
    }
  };

  const handleSecretDoubleTap = async (e) => {
    e.preventDefault();
    const now = Date.now();
    if (now - lastTapRef.current < 400) {
      // Se a sessão ainda está sendo restaurada do storage, espera —
      // evita pedir login quando o usuário já está autenticado.
      if (!authReady) {
        showToast('Verificando sessão...', 'success');
        return;
      }
      // Se voltou para a loja sem deslogar, o estado visual fica como cliente,
      // mas a sessão continua salva. Revalida antes de pedir senha.
      if (isAdmin) return;
      try {
        const { data } = await supabase.auth.getSession();
        const logged = !!data?.session?.user;
        if (logged) {
          setIsAdmin(true);
          isAdminRef.current = true;
          markOwnerDevice();
          setShowAdminLogin(false);
          return;
        }
      } catch (err) {
        console.warn('[auth] restauração da sessão falhou:', err?.message);
      }
      setShowAdminLogin(true);
    }
    lastTapRef.current = now;
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if (loginLoading) return;
    setLoginLoading(true);
    try {
      const email = String(loginUser || '').trim();
      const password = String(loginPass || '');
      if (!email || !password) { showToast('Preencha email e senha.', 'error'); return; }
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      setShowAdminLogin(false);
      setLoginUser('');
      setLoginPass('');
      showToast('Acesso Concedido!', 'success');
      try {
        if ('Notification' in window && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
      } catch (e) {}
    } catch (err) {
      console.error('[auth] login falhou:', err);
      const msg = /Invalid login credentials/i.test(err?.message || '') ? 'Credenciais inválidas.' : 'Erro no login: ' + (err?.message || 'tente novamente');
      showToast(msg, 'error');
    } finally {
      setLoginLoading(false);
    }
  };

  // "Loja": volta para a aba do cliente sem encerrar a sessão admin.
  // Ao clicar 2x no cadeado depois, entra direto sem pedir senha.
  const handleBackToStore = () => {
    setIsAdmin(false);
  };

  // "Sair": encerra a sessão de verdade no Supabase (próximo acesso pedirá login).
  const handleLogout = async () => {
    try { await supabase.auth.signOut(); } catch (e) {}
    setIsAdmin(false);
  };

  // Categoria só aparece com peça vendável (ativa e com estoque): sem isso
  // tile vazio (TESTES, RELÓGIOS) levava o cliente pra grade com 0 peças.
  const categories = useMemo(() => ['TODOS', ...new Set((products || []).filter(p => !p.is_kit && p.is_active !== false && (p.stock || 0) > 0).map(p => p.category))], [products]);

  // ── Carrossel INFINITO de categorias (mobile) ──
  // 3 cópias da fileira + "teleporte" invisível nas bordas: passou de 1.5x a
  // largura de uma cópia, volta 1x; antes de 0.5x, avança 1x. Como as cópias são
  // idênticas, o salto não aparece. Desktop (flex-wrap, sem scroll) usa 1 cópia.
  const catRailRef = useRef(null);
  const onCatRailScroll = () => {
    const el = catRailRef.current;
    if (!el || isDesktopViewport) return;
    const W = el.scrollWidth / 3;
    if (W <= el.clientWidth) return; // cabe tudo na tela: sem loop
    if (el.scrollLeft < W * 0.5) el.scrollLeft += W;
    else if (el.scrollLeft > W * 1.5) el.scrollLeft -= W;
  };
  useEffect(() => {
    if (isDesktopViewport || kitsOnly) return;
    const el = catRailRef.current;
    if (!el) return;
    const W = el.scrollWidth / 3;
    if (W > el.clientWidth) el.scrollLeft = W; // começa na cópia do meio
  }, [isDesktopViewport, kitsOnly, categories.length, productsLoaded]);
  const subtotal = useMemo(() => (cart || []).reduce((acc, item) => acc + (item.price * item.quantity), 0), [cart]);

  // Oferta do Dia: ao expirar um relógio, este state muda e re-renderiza a loja toda,
  // recalculando preço/visibilidade (isOfferLive) de cada produto na hora certa.
  const [offerExpiryBump, setOfferExpiryBump] = useState(0);
  const bumpOffers = () => setOfferExpiryBump(v => v + 1);

  // Garantia CENTRAL de expiração: agenda um re-render no instante EXATO em que a
  // próxima oferta viva morre — não depende do timer de cada card (que pode não
  // disparar com aba em 2º plano ou card fora da tela). Reagenda a cada expiração.
  useEffect(() => {
    const live = (products || []).filter(p => isOfferLive(p));
    if (live.length === 0) return;
    const now = Date.now();
    const nextEnd = live
      .map(p => offerEndsAt(p)?.getTime())
      .filter(t => typeof t === 'number' && t > now)
      .sort((a, b) => a - b)[0];
    if (!nextEnd) return;
    // +250ms de folga; teto de 1h (offers distantes só precisam de precisão perto do fim).
    const delay = Math.min(nextEnd - now + 250, 60 * 60 * 1000);
    const id = setTimeout(bumpOffers, delay);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, offerExpiryBump]);

  // Revalida o carrinho contra os produtos atuais: se um item entrou com preço de
  // Oferta do Dia e a oferta JÁ EXPIROU (ao recarregar/voltar, ou ao virar a hora),
  // volta pro preço normal e tira a flag de oferta. Roda quando os produtos carregam
  // e a cada expiração (bumpOffers).
  useEffect(() => {
    if (!products || products.length === 0) return;
    setCart(prev => {
      if (!prev || prev.length === 0) return prev;
      let changed = false;
      const next = prev.map(item => {
        const product = products.find(p => p.id === item.id);
        if (!product) return item; // produto sumiu do catálogo: mantém como está
        const live = isOfferLive(product);
        const correctPrice = live ? offerPrice(product) : (product.price || 0);
        if (item.price !== correctPrice || !!item.offer_applied !== live) {
          changed = true;
          return { ...item, price: correctPrice, offer_applied: live };
        }
        return item;
      });
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, offerExpiryBump]);

  // Pix 5% NÃO incide sobre itens em oferta. Calcula só a base elegível.
  const pixBaseSubtotal = useMemo(
    () => (cart || []).filter(i => !i.offer_applied).reduce((acc, i) => acc + (i.price * i.quantity), 0),
    [cart]
  );

  // ── Cupom de desconto (NOVOFLUXO5: boas-vindas, 5%) ──────────────────
  // Mesma regra de margem do Pix: NÃO incide sobre itens em oferta.
  // Pix é forma de pagamento e incide sobre a base JÁ com cupom —
  // cupom+pix compõem (0,95 × 0,95), nunca somam 10% secos.
  // "Primeira compra" real exigiria consultar orders por telefone (RLS não
  // deixa o anon ler) — o controle é 1 uso por dispositivo.
  // REDESENHO 2026-07-17 (pesquisa mód. 2, aval do dono): o cupom NÃO exige
  // mais cadastro — 216 exposições → 8 usos (3,7%) provaram que pedir conta
  // na porta mata o presente. O telefone entra sozinho no checkout, onde o
  // CRM já pega o lead. `precisaCadastro` fica pra cupons futuros.
  const CUPONS = {
    NOVOFLUXO5: { pct: 0.05, precisaCadastro: false },
  };
  const CUPOM_USADO_KEY = '@fluxo-outlet:cupons-usados';
  const [cupomInput, setCupomInput] = useState('');
  const [cupomAtivo, setCupomAtivo] = useState(() => {
    try {
      const c = localStorage.getItem('@fluxo-outlet:cupom-ativo');
      return c && CUPONS[c] ? c : null;
    } catch { return null; }
  });
  const cupomDiscount = useMemo(
    () => (cupomAtivo && CUPONS[cupomAtivo] ? pixBaseSubtotal * CUPONS[cupomAtivo].pct : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cupomAtivo, pixBaseSubtotal]
  );

  const cupomJaUsado = (codigo) => {
    try { return JSON.parse(localStorage.getItem(CUPOM_USADO_KEY) || '[]').includes(codigo); } catch { return false; }
  };

  const aplicarCupom = (codigoRaw, { silencioso = false } = {}) => {
    const codigo = String(codigoRaw || '').trim().toUpperCase();
    if (!codigo) return false;
    const regra = CUPONS[codigo];
    if (!regra) { if (!silencioso) showToast('Cupom não encontrado. Confere o código!', 'error'); return false; }
    if (cupomJaUsado(codigo)) { if (!silencioso) showToast('Esse cupom já foi usado por aqui 😉', 'error'); return false; }
    if (regra.precisaCadastro && !userProfile) {
      if (!silencioso) {
        showToast('Cadastre-se rapidinho pra liberar o cupom!', 'error');
        setDrawerTab('profile');
        setShowUserDrawer(true);
      }
      return false;
    }
    setCupomAtivo(codigo);
    try { localStorage.setItem('@fluxo-outlet:cupom-ativo', codigo); } catch {}
    if (!silencioso) showToast(`Cupom ${codigo} aplicado — 5% OFF garantido!`, 'success');
    emitSignal('cupom_aplicado', { meta: { cupom: codigo } });
    return true;
  };

  const removerCupom = () => {
    setCupomAtivo(null);
    try { localStorage.removeItem('@fluxo-outlet:cupom-ativo'); } catch {}
  };

  const pixDiscount = useMemo(() => Math.max(0, pixBaseSubtotal - cupomDiscount) * 0.05, [pixBaseSubtotal, cupomDiscount]);
  const totalComPix = useMemo(() => subtotal - cupomDiscount - pixDiscount, [subtotal, cupomDiscount, pixDiscount]);
  const hasOfferInCart = useMemo(() => (cart || []).some(i => i.offer_applied), [cart]);

  // ── Engenharia da Atenção: sessão + funil (lib/attention.js) ──
  useEffect(() => { iniciarAtencao(); }, []);

  // ── Pop-up de boas-vindas (bloco: abre no MOBILE, 1x por visitante) ──
  // Auditoria 17/12: era o maior vazamento — cobria a peça em deep link
  // (/p/sku, ?kits=1, ?busca=) e a 1ª tela da home em 2,6s. Agora: NUNCA em
  // deep link (e sem marcar "visto", pra home limpa ainda poder mostrar) e,
  // na home, só depois de engajamento real: rolou além da 1ª tela (>700px,
  // já viu peça) ou 30s de permanência. Cupom é presente na sacola, não
  // catraca na porta.
  const [showWelcome, setShowWelcome] = useState(false);
  useEffect(() => {
    if (isDesktopViewport) return;   // o bloco pede mobile; desktop fica de fora
    if (userProfile) return;         // quem já é de casa não é "primeira vez"
    try {
      if (localStorage.getItem('@fluxo-outlet:welcome-visto')) return;
      if (cupomJaUsado('NOVOFLUXO5')) return;
    } catch {}
    const emDeepLink = () => {
      try {
        if (/^\/p\//.test(window.location.pathname)) return true;
        const sp = new URLSearchParams(window.location.search);
        return ['produto', 'produto_id', 'kits', 'busca', 'categoria', 'sub', 'marca', 'tamanho', 'colecao', 'selecao', 'sacola']
          .some((k) => sp.has(k));
      } catch { return false; }
    };
    if (emDeepLink()) return;
    let mostrado = false;
    const root = document.getElementById('root');
    const limpar = () => {
      clearTimeout(t);
      root?.removeEventListener('scroll', aoRolar);
      window.removeEventListener('scroll', aoRolar);
    };
    const mostrar = () => {
      if (mostrado || emDeepLink()) return; // abriu peça/busca no meio: não cobre
      mostrado = true;
      limpar();
      setShowWelcome(true);
      emitSignal('welcome_popup_visto', {});
      exposicaoElemento('cupom_boas_vindas');
      try { localStorage.setItem('@fluxo-outlet:welcome-visto', '1'); } catch {}
    };
    const aoRolar = () => {
      const y = Math.max(root?.scrollTop || 0, window.scrollY || 0);
      if (y > 700) mostrar();
    };
    const t = setTimeout(mostrar, 30000);
    root?.addEventListener('scroll', aoRolar, { passive: true });
    window.addEventListener('scroll', aoRolar, { passive: true });
    return limpar;
    // só na montagem: girar o celular depois não deve reabrir
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleProductClick = (product) => {
    if (!product) return;
    // Kits podem ser abertos mesmo sem estoque próprio (estoque vem dos componentes)
    if (!product.is_kit && product.stock <= 0) return;
    tocouCardComMeuNumero(product); // telemetria: card aberto tinha o chip "Seu nº"?
    tocouPecaImpulsionada(product); // telemetria: card estava em posição do motor?
    notarProdutoVisto(product);     // motor de intenção aprende a sessão
    // Guarda onde o catálogo estava p/ restaurar ao voltar (só quando vem da vitrine).
    // IMPORTANTE: o catálogo rola pelo #root (overflow-y:scroll), NÃO pela window.
    if (!productPageOpen) {
      const root = document.getElementById('root');
      catalogScrollRef.current = root ? root.scrollTop : (window.scrollY || 0);
    }
    const abrir = () => {
      setSelectedProduct(product);
      setSelectedSizes({});
    };
    // Morph nativo card→hero (View Transitions API): a foto do card se
    // transforma no hero da página do produto, estilo app. Progressivo: sem
    // suporte do navegador, sem card na vitrine, kit (abre modal, não página)
    // ou motion reduzido → abre como sempre abriu. O nome sai do card DENTRO
    // do callback: nome duplicado no mesmo frame desliga a transição inteira.
    const cardEl = document.querySelector(`[data-vt-card="${product.id}"]`);
    const motionReduzido = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (document.startViewTransition && cardEl && !product.is_kit && !motionReduzido && !productPageOpen && !isLowEndDevice()) {
      cardEl.style.viewTransitionName = 'produto-hero';
      const vt = document.startViewTransition(() => {
        cardEl.style.viewTransitionName = '';
        flushSync(abrir);
      });
      vt.finished.finally(() => { cardEl.style.viewTransitionName = ''; });
    } else {
      abrir();
    }
    // VOLTAR: empilha a abertura no histórico — o botão voltar do navegador
    // fecha o produto e volta ao catálogo em vez de sair do site. A URL já é
    // espelhada com ?produto= pelo efeito de sync (replaceState, que preserva
    // o state desta entrada). Só empilha quando abre a partir da vitrine.
    if (!productPageOpen) {
      try {
        const url = new URL(window.location.href);
        if (product.sku) { url.pathname = `/p/${encodeURIComponent(product.sku)}`; url.searchParams.delete('produto'); }
        window.history.pushState({ __fluxo: 'product', sku: product.sku || null }, '', url.pathname + url.search + url.hash);
      } catch {}
    }
    emitSignal('produto_visto', { product }); // sinal: lead olhou esta peça
    // Histórico "vistos recentemente" (id no topo, único, máx 12).
    setRecentlyViewed(prev => {
      const next = [product.id, ...prev.filter(id => id !== product.id)].slice(0, 12);
      try { localStorage.setItem('fluxo_recently_viewed', JSON.stringify(next)); } catch {}
      return next;
    });
  };

  // Compartilhar a peça: usa o share nativo do celular; sem suporte, copia o link.
  // Usa o deep link ?produto=SKU que o site já entende.
  const handleShareProduct = async (product) => {
    if (!product) return;
    // /p/SKU = rota com OG dinâmico (api/produto.js): preview rico no WhatsApp.
    const url = `https://www.fluxooutlet.com.br/p/${encodeURIComponent(String(product.sku || product.id))}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: `${product.name} — Fluxo Outlet`, text: 'Olha essa peça da Fluxo Outlet 👇', url });
      } else {
        await navigator.clipboard.writeText(url);
        showToast('Link copiado!');
      }
    } catch { /* cancelado pelo usuário — ignora */ }
  };

  const handleSizeSelect = (sizeName, maxStock) => {
    setSelectedSizes(prev => {
      const currentQty = prev[sizeName] || 0;
      const itemKey = `${selectedProduct?.id}-${sizeName || 'U'}`;
      const qtyInCart = (cart || []).find(i => i.itemKey === itemKey)?.quantity || 0;
      if (currentQty + qtyInCart >= maxStock) { showToast(`Estoque máximo!`, 'error'); return prev; }
      hapticTick(); // tick de aparelho ao marcar tamanho (Android; iOS ignora)
      return { ...prev, [sizeName]: currentQty + 1 };
    });
  };

  // Nucleo unico de entrada na sacola: pagina da peca (handleCommitToCart) e
  // quick-shop do card (quickAddToCart) passam pelo MESMO caminho — preco de
  // oferta, sinal, Pixel/CAPI e toast identicos, sem divergencia entre os dois.
  // PASSO 6 (atrito 18/12): sacola otimista. Adicionar NAO abre mais modal
  // bloqueando a navegacao — badge atualiza no mesmo toque e um toast curto
  // embaixo confirma peca+tamanho com Desfazer e Ver sacola. Desfazer
  // restaura o estado anterior EXATO (snapshot); se o cliente mexeu na
  // sacola no meio (qtd/remover), desfaz so o delta desta adicao, sem
  // atropelar o que ele fez depois. A trava de estoque le a sacola, entao
  // desfazer devolve a vaga na hora.
  const confirmarAdicaoSacola = ({ prevCart, nextCart, titulo, detalhe, added }) => {
    setCartBounce(true);
    setTimeout(() => setCartBounce(false), 400);
    const desfazer = () => {
      if (cartRef.current === nextCart) {
        setCart(prevCart);
      } else {
        setCart((cartRef.current || [])
          .map(item => {
            const delta = (added || []).filter(a => a.itemKey === item.itemKey).reduce((acc, a) => acc + a.quantity, 0);
            return delta ? { ...item, quantity: item.quantity - delta } : item;
          })
          .filter(item => item.quantity > 0));
      }
      dismissToast();
      showToast('Removido da sacola');
    };
    showToast(titulo, 'success', {
      detail: detalhe,
      sacola: true,
      duration: 5000,
      actions: [
        { label: 'Desfazer', testId: 'toast-sacola-desfazer', onClick: desfazer },
        { label: 'Ver sacola', testId: 'toast-sacola-ver', primary: true, onClick: () => { dismissToast(); setShowCart(true); } },
      ],
    });
  };

  const addEntriesToCart = (product, entries, sourceEl) => {
    hapticTick(18); // confirmação tátil: peça entrando na sacola
    rememberMySize(product, Object.fromEntries(entries)); // vitrine aprende o número (lib/mySize)
    limparRetorno(product.id); // entrou na sacola = sai da mira do motor

    // A PEÇA VOA PRA SACOLA: clona a foto ativa do hero e anima até o ícone
    // do header (WAAPI, só transform/opacity no compositor). Decorativo puro:
    // qualquer falha é engolida e a compra segue.
    try {
      const reduzido = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      const heroEl = sourceEl || document.querySelector('img[style*="produto-hero"]');
      const alvo = document.querySelector('[data-testid="btn-header-cart"]');
      if (!reduzido && heroEl && alvo) {
        const a = heroEl.getBoundingClientRect();
        const b = alvo.getBoundingClientRect();
        if (a.width > 0 && b.width > 0) {
          const ghost = document.createElement('img');
          ghost.src = heroEl.currentSrc || heroEl.src;
          Object.assign(ghost.style, {
            position: 'fixed', left: `${a.left}px`, top: `${a.top}px`,
            width: `${a.width}px`, height: `${a.height}px`,
            objectFit: 'cover', borderRadius: '18px', zIndex: 290,
            pointerEvents: 'none', willChange: 'transform, opacity',
          });
          document.body.appendChild(ghost);
          const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
          const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
          // Voo em ARCO e mais lento (1s): "pega" a peça (cresce um tico),
          // desvia lateral no meio do caminho e pousa no ícone — trajetória
          // curva é o que o olho consegue rastrear; reta rápida vira borrão.
          const voo = ghost.animate(
            [
              { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 0 },
              { transform: 'translate(0, -14px) scale(1.05)', opacity: 1, offset: 0.12 },
              { transform: `translate(${dx * 0.62}px, ${dy * 0.45}px) scale(0.45)`, opacity: 0.95, offset: 0.55 },
              { transform: `translate(${dx}px, ${dy}px) scale(0.07)`, opacity: 0.4, offset: 1 },
            ],
            { duration: 1000, easing: 'cubic-bezier(0.3, 0.8, 0.3, 1)' }
          );
          const pousar = () => {
            ghost.remove();
            // POUSO: a sacola "recebe" a peça — pulso no ícone + tique tátil.
            alvo.animate(
              [
                { transform: 'scale(1)' },
                { transform: 'scale(1.4)' },
                { transform: 'scale(1)' },
              ],
              { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
            );
            hapticTick(10);
          };
          voo.onfinish = pousar;
          voo.oncancel = () => ghost.remove();
        }
      }
    } catch { /* efeito decorativo — nunca trava a compra */ }

    let updatedCart = [...cart];
    entries.forEach(([sizeName, qty]) => {
      const quantity = Number(qty) || 1;
      emitSignal('carrinho_add', { product, size: sizeName || 'U', qty: quantity }); // sinal com detalhe (cor/tam/marca)
      const itemKey = `${product.id}-${sizeName || 'U'}`;
      const existingIdx = updatedCart.findIndex(item => item.itemKey === itemKey);
      if (existingIdx >= 0) {
        updatedCart[existingIdx] = {
          ...updatedCart[existingIdx],
          quantity: updatedCart[existingIdx].quantity + quantity,
        };
      } else {
        const live = isOfferLive(product);
        updatedCart.push({
          ...product,
          price: live ? offerPrice(product) : product.price,
          offer_applied: live,
          size: sizeName || 'U',
          quantity,
          itemKey,
        });
      }
    });
    
    setCart(updatedCart);
    const unitPriceToast = isOfferLive(product) ? offerPrice(product) : Number(product.price || 0);
    const tamanhos = entries.map(([sizeName, qty]) => `Tam ${sizeName || 'U'}${Number(qty) > 1 ? ` ×${Number(qty)}` : ''}`).join(' · ');
    confirmarAdicaoSacola({
      prevCart: cart,
      nextCart: updatedCart,
      titulo: product.name,
      detalhe: `${tamanhos} · ${formatBRL(unitPriceToast)}`,
      added: entries.map(([sizeName, qty]) => ({ itemKey: `${product.id}-${sizeName || 'U'}`, quantity: Number(qty) || 1 })),
    });
    // 🟣 AddToCart (Pixel + CAPI com mesmo event_id)
    try {
      // Valor do evento = preço EFETIVAMENTE cobrado no carrinho (oferta viva usa
      // o preço com desconto) — antes ia o preço cheio e inflava o funil vs Purchase.
      const unitPrice = isOfferLive(product) ? offerPrice(product) : Number(product.price || 0);
      const addedValue = entries.reduce((acc, [, qty]) => acc + (unitPrice * Number(qty || 0)), 0);
      const event_id = createMetaEventId();
      const catalogData = getMetaCatalogEventData(entries.map(([sizeName, qty]) => ({
        ...product,
        size: sizeName || 'U',
        quantity: Number(qty || 0),
        price: unitPrice,
      })), products);
      trackPixel('AddToCart', {
        event_id,
        value: addedValue,
        currency: 'BRL',
        content_name: product.name,
        ...catalogData,
      });
    } catch (e) { /* ignore */ }
  };

  const handleCommitToCart = () => {
    if (!selectedProduct) return;
    const entries = Object.entries(selectedSizes || {}).filter(([, qty]) => Number(qty) > 0);
    if (entries.length === 0) {
      showToast('Escolha um tamanho primeiro.', 'error');
      return;
    }
    addEntriesToCart(selectedProduct, entries);
    // Sem modal, a pagina da peca fica aberta: o toast confirma e o cliente
    // segue navegando (ou toca Ver sacola). So os tamanhos marcados zeram —
    // a trava de estoque passa a contar o que ja entrou na sacola.
    setSelectedSizes({});
  };

  // QUICK-SHOP DO CARD (passo 1 da fila de atrito, 18/12): tocar o tamanho na
  // faixa do card poe a peca na sacola sem abrir a pagina dela — mesmo nucleo,
  // mesmo toast com Desfazer. Trava de estoque igual a da pagina: o que ja
  // esta na sacola conta contra o estoque daquele tamanho.
  const quickAddToCart = (product, sizeName, maxStock, sourceEl) => {
    if (!product || product.is_kit || !sizeName) return;
    const itemKey = `${product.id}-${sizeName}`;
    const qtyInCart = (cart || []).find(i => i.itemKey === itemKey)?.quantity || 0;
    if (qtyInCart + 1 > maxStock) { showToast('Estoque máximo!', 'error'); return; }
    addEntriesToCart(product, [[sizeName, 1]], sourceEl);
  };

  // mode: 'whatsapp' (frete/entrega combinados na conversa) | 'pix' (5% OFF,
  // retirada) | 'card' (até 2x no cartão online a partir de R$50, retirada).
  // O pedido é criado
  // igual nos três; pix/card depois pedem a preferência ao Mercado Pago.
  const handleFinalize = async (mode = 'whatsapp') => {
    const finalizeVia = ['pix', 'card'].includes(mode) ? mode : 'whatsapp';
    if (isLoading) return;
    let redirectingToPayment = false;
    try {
      // OPÇÕES PRIMEIRO: a primeira tela não pede nome/telefone, então
      // aqui o carrinho valida antes de qualquer dado pessoal. Nome/
      // telefone resolvem DEPOIS da escolha: perfil da conta, lead
      // conhecido (currentLead/userProfile) ou passo de contato.
      if (!cart || cart.length === 0) { showToast('Carrinho vazio.', 'error'); return; }
      let customerName = String(currentLead?.name ?? '').trim();
      let customerPhone = canonicalPhoneBR(currentLead?.phone);
      const token = getSessionToken();
      let profile = accountProfile;
      // Perfil fresco quando falta dado ou a verificação pode ter
      // mudado fora daqui (link manual confirmado em outro aparelho/
      // aba). Verificado e completo não paga essa ida ao servidor.
      if (token && (!profile || !customerName || customerPhone.length < 10
        || (finalizeVia !== 'whatsapp' && !profile.phone_verified_at))) {
        try {
          const data = await fetchAccountProfile(token);
          if (data?.profile) { profile = data.profile; setAccountProfile(profile); }
        } catch { /* mantém o perfil em memória; o gate decide */ }
      }

      // Gate SÓ do pagamento online, ANTES de criar pedido ou queimar
      // cupom: logado + número confirmado = zero atrito (sem telefone
      // no checkout vale o do perfil; telefone válido DIFERENTE ainda
      // é mismatch guiado). Senão passo inline no LeadModal — é lá
      // que o cadastro coleta nome/telefone/senha — e retoma daqui.
      // WhatsApp nunca ganha parede.
      if (finalizeVia !== 'whatsapp') {
        const gate = decidePaymentGate({ token, profile, leadPhone: customerPhone });
        if (!gate.ok) {
          setCheckoutContactStep(false);
          setGatePassword('');
          setGateAuthMode(token ? 'login' : 'signup');
          setPaymentGate({
            mode: finalizeVia,
            step: gate.step,
            accountPhone: gate.accountPhone || profile?.phone || customerPhone,
            error: null,
            busy: false,
            recovery: null,
          });
          return;
        }
        // Pedido online sai no nome/telefone DO PERFIL confirmado.
        customerName = String(profile?.name ?? '').trim() || customerName;
        customerPhone = canonicalPhoneBR(profile?.phone) || customerPhone;
      } else {
        // WhatsApp: lead conhecido/perfil fecha direto; faltando
        // nome ou telefone, passo de contato simples dentro do modal
        // (sem senha) e então finaliza — sem criar pedido antes.
        if (!customerName) customerName = String(profile?.name || userProfile?.name || '').trim();
        if (customerPhone.length < 10) {
          customerPhone = canonicalPhoneBR(profile?.phone || userProfile?.phone);
        }
        if (!customerName || customerPhone.length < 10) {
          setPaymentGate(null);
          setCheckoutContactError(null);
          setCheckoutContactStep(true);
          return;
        }
      }
      if (!customerName || customerPhone.length < 10) {
        // Perfil confirmado sem nome/telefone utilizável: não inventa
        // dado — pede no passo de contato e retoma pelo WhatsApp.
        setPaymentGate(null);
        setCheckoutContactError(null);
        setCheckoutContactStep(true);
        return;
      }
      setKnownLead(customerPhone, customerName); // identifica o lead p/ os sinais
      setCurrentLead((lead) => (
        lead?.name === customerName && canonicalPhoneBR(lead?.phone) === customerPhone
          ? lead
          : { name: customerName, phone: customerPhone }
      ));
      setCheckoutContactStep(false);
      setCheckoutContactError(null);
      setPaymentGate(null);
      setIsLoading(true);
      setFinalizeMode(finalizeVia);
      setCheckoutPaymentNotice(null);

      // Retry do mesmo checkout reusa request_id + número (idempotência);
      // carrinho/telefone mudou, é pedido novo.
      const checkoutSignature = `${customerPhone}|${(cart || []).map((i) => `${i.id}-${i.size}-${i.quantity}`).join(',')}`;
      if (checkoutRequestRef.current?.signature !== checkoutSignature) {
        checkoutRequestRef.current = {
          signature: checkoutSignature,
          requestId: crypto.randomUUID(),
          orderNum: String(Math.floor(10000 + Math.random() * 90000)),
        };
      }
      const orderNum = checkoutRequestRef.current.orderNum;
      // Total do pedido JÁ com cupom (o Pix é forma de pagamento, negociada
      // no WhatsApp — o value gravado é o total "cheio" pós-cupom).
      const totalPedido = Math.max(0, (Number(subtotal) || 0) - (Number(cupomDiscount) || 0));
      const itensNormalizados = (cart || []).map((item) => ({
        id: Number(item?.id) || 0,
        name: String(item?.name ?? ''),
        sku: String(item?.sku ?? ''),
        meta_content_id: getMetaCatalogVariantId(item, item?.size, products),
        meta_group_id: getMetaCatalogId(item, products),
        size: String(item?.size ?? ''),
        price: Number(item?.price) || 0,
        qty: Number(item?.quantity) || 0,
        image: String(item?.image ?? '')
      }));

      // EMQ/CAPI: captura os parâmetros de browser do CLIENTE AGORA (ele está no
      // site) pra gravar no pedido. O Purchase é disparado depois pelo admin —
      // sem isso, iria com os dados do admin (IP/UA/cookies errados).
      const metaParams = getMetaBrowserParams();

      // Schema real da tabela: order_number | name | phone | items (jsonb) | value | status
      const payload = {
        order_number: orderNum,
        name: customerName,
        phone: customerPhone,
        items: itensNormalizados,
        value: totalPedido,
        status: 'NOVO',
        fbp: metaParams.fbp,
        fbc: metaParams.fbc,
        client_ua: metaParams.client_ua,
        src_url: metaParams.src_url,
        utm: getStoredUtm(), // de qual anúncio/campanha o cliente veio (last-touch)
      };

      payload.checkout_request_id = checkoutRequestRef.current.requestId;

      let { error } = await supabase.from('orders').insert([payload]);
      if (error && /checkout_request_id/.test(error.message || '')) {
        // Migration pré-pagamento ainda não rodou: pedido segue sem a
        // chave de idempotência, checkout não quebra.
        delete payload.checkout_request_id;
        ({ error } = await supabase.from('orders').insert([payload]));
      }
      if (error && /duplicate|unique/i.test(error.message || '')) {
        // Mesmo checkout_request_id: o pedido já existe (retry) —
        // segue com ele em vez de duplicar.
        error = null;
      }
      if (error) throw new Error(error.message);

      // Monta mensagem WhatsApp
      const itemsText = itensNormalizados
        .map((item) => {
          const prodOriginal = products.find(p => p.id === item.id);
          const categoria = prodOriginal?.category || '';
          const subcategoria = prodOriginal?.subcategory || '';
          const subLine = subcategoria ? ` | Sub: ${subcategoria}` : '';
          return `• ${item.name}\n  SKU: ${item.sku} | Tam: ${item.size}${subLine} | Cat: ${categoria}\n  Qtd: ${item.qty}x | R$ ${item.price.toFixed(2)}`;
        })
        .join('\n\n');
      const message = [
        `🛍️ NOVO PEDIDO — ${config.brandName}`,
        ``,
        `📋 Pedido: #${orderNum}`,
        ``,
        `👤 Cliente: ${customerName}`,
        `📱 WhatsApp: ${customerPhone}`,
        ``,
        `🧾 ITENS DO PEDIDO:`,
        itemsText,
        ``,
        ...(cupomAtivo ? [
          `🎟️ Cupom ${cupomAtivo}: -R$ ${cupomDiscount.toFixed(2)}`,
        ] : []),
        // DOIS totais, iguais aos da sacola: a sacola mostra o total no Pix,
        // então a mensagem leva o normal E o Pix — sem surpresa de valor.
        // A mensagem segue a mesma regra pública do site: até 2x no
        // cartão só em compra a partir de R$50, sem prometer juros zero
        // enquanto isso não estiver ativado na conta do Mercado Pago.
        totalPedido >= 50
          ? `💰 Total: R$ ${totalPedido.toFixed(2)} (em até 2x no cartão)`
          : `💰 Total: R$ ${totalPedido.toFixed(2)}`,
        ...(pixDiscount > 0
          ? [`⚡ No Pix (5% OFF): R$ ${totalComPix.toFixed(2)}`]
          : []),
        ...(finalizeVia !== 'whatsapp'
          ? [`💳 Tentou pagar online (${finalizeVia === 'pix' ? 'Pix' : 'cartão'}), mas o pagamento online ainda não liberou — fechando por aqui.`]
          : []),
        ``,
        `⚡ Enviado via ${config.brandName}`,
      ].join('\n');

      // Usa whatsapp do config (fallback pro hardcoded caso vazio)
      const waNumber = String(config?.whatsapp || '5534984148067').replace(/\D/g, '');
      const whatsappUrl = `https://wa.me/${waNumber}?text=${encodeURIComponent(message)}`;

      // (AddToCart REMOVIDO daqui: já dispara no momento real de adicionar à sacola.
      //  Duplicar no finalizar inflava o evento e distorcia o custo por AddToCart.)

      // 🟣 InitiateCheckout (gatilho híbrido — Pixel + CAPI com mesmo event_id)
      const checkoutEventId = createMetaEventId();
      trackPixel('InitiateCheckout', {
        event_id: checkoutEventId,
        value: totalPedido,
        currency: 'BRL',
        phone: customerPhone,
        ...getMetaCatalogEventData(itensNormalizados, products),
      });

      // ⚠️ P17: Purchase NÃO é mais disparado aqui (checkout do cliente).
      // O Purchase real (deduplicável e idempotente) sai SOMENTE na confirmação
      // da venda no admin (updateLeadStatus → CONCLUÍDO). Isso elimina a
      // inflação de eventos na Meta. AddToCart e InitiateCheckout acima ficam.

      // Cupom usado de verdade: queima neste dispositivo e limpa o ativo
      if (cupomAtivo) {
        try {
          const usados = JSON.parse(localStorage.getItem(CUPOM_USADO_KEY) || '[]');
          if (!usados.includes(cupomAtivo)) usados.push(cupomAtivo);
          localStorage.setItem(CUPOM_USADO_KEY, JSON.stringify(usados));
          localStorage.removeItem('@fluxo-outlet:cupom-ativo');
        } catch {}
        setCupomAtivo(null);
      }

      setWhatsappLink(whatsappUrl);
      setCheckoutOrderNumber(orderNum);

      // Pagamento online (Mercado Pago): pedido JÁ registrado acima; a Edge
      // Function cria a preferência e devolve o init_point. Sucesso redireciona
      // na mesma aba (sacola intacta se voltar). Erro/não configurado (503
      // payment_not_configured): cai pra tela de sucesso do WhatsApp com aviso
      // honesto — sem perder pedido nem sacola.
      if (finalizeVia !== 'whatsapp') {
        let initPoint = '';
        let paymentFailure = null;
        try {
          const data = await createPaymentPreference({
            orderNumber: orderNum,
            phone: customerPhone,
            method: finalizeVia,
            accountToken: getSessionToken(),
          });
          initPoint = String(data?.init_point || '');
        } catch (paymentError) {
          paymentFailure = paymentError;
          console.warn('[pagamento] create_preference falhou:', paymentError?.code || paymentError?.message || paymentError);
          // Erro de conta/verificação NÃO vira aviso genérico: reabre o
          // gate inline no passo certo. O retry reusa request_id+número
          // (idempotência), então o pedido já criado não duplica.
          const gateStep = {
            account_required: 'account',
            phone_not_verified: 'verify',
            phone_mismatch: 'phone_mismatch',
          }[paymentError?.code];
          if (gateStep) {
            setGatePassword('');
            setGateAuthMode(getSessionToken() ? 'login' : 'signup');
            setPaymentGate({
              mode: finalizeVia,
              step: gateStep,
              accountPhone: accountProfile?.phone || customerPhone,
              error: paymentError?.message || null,
              busy: false,
              recovery: null,
            });
            return;
          }
        }
        let initPointOk = false;
        try { initPointOk = new URL(initPoint).protocol === 'https:'; } catch { initPointOk = false; }
        if (initPointOk) {
          redirectingToPayment = true;
          // Contexto do recibo: na volta do MP, o status autenticado
          // confirma o pago antes de limpar a sacola.
          try {
            sessionStorage.setItem('@fluxo-outlet:pending-payment', JSON.stringify({
              order_number: orderNum, phone: customerPhone, method: finalizeVia,
            }));
          } catch {}
          showToast('Redirecionando pro pagamento seguro...', 'success', 6000);
          window.location.assign(initPoint);
          return;
        }
        // Motivo real, nunca aviso genérico: peça reservada/esgotada,
        // preço mudou etc. vêm do servidor com mensagem própria. Só
        // falta de configuração vira "ainda não liberado".
        const failureCode = paymentFailure?.code || '';
        const failureMessage = String(paymentFailure?.message || '').trim();
        const notice = failureCode === 'insufficient_stock'
          ? 'Uma peça da sacola acabou ou está reservada pra outro pagamento agora — seu pedido ficou registrado e sua sacola continua guardada. Tenta de novo em alguns minutos ou envia no WhatsApp que a gente fecha por lá.'
          : (failureMessage && !['payment_not_configured', 'verification_not_configured'].includes(failureCode))
            ? `${failureMessage} Seu pedido ficou registrado e sua sacola continua guardada. Envia no WhatsApp que a gente fecha por lá.`
            : 'O pagamento online ainda não foi liberado — mas seu pedido já está registrado e sua sacola continua guardada. Envia no WhatsApp que a gente fecha por lá.';
        setCheckoutPaymentNotice(notice);
        setCheckoutSuccess(true);
        showToast('Pedido registrado! Pagamento online não concluído.', 'error', 5000);
        return;
      }

      setCheckoutSuccess(true);   // Mostra tela de sucesso
      // A sacola NÃO limpa aqui: os itens ficam até o cliente fechar a tela
      // de sucesso (depois de abrir o WhatsApp). Se o popup for bloqueado,
      // ele ainda tem a sacola e o botão "Enviar WhatsApp" da tela.
      showToast('Pedido registrado!', 'success');

      // Pequeno delay garante que o beacon do Pixel saia antes da nova aba
      await new Promise((r) => setTimeout(r, 250));

      // Abre WhatsApp em nova aba (não quebra se o popup for bloqueado)
      try { window.open(whatsappUrl, '_blank'); } catch (e) { /* ignora */ }
    } catch (error) {
      console.error('[checkout] erro:', error);
      showToast('Erro ao enviar pedido: ' + (error?.message || 'tente novamente'), 'error');
    } finally {
      // Redirecionando pro Mercado Pago: mantém o estado de processamento até
      // a aba trocar, sem piscar os botões de volta.
      if (!redirectingToPayment) {
        setIsLoading(false);
        setFinalizeMode(null);
      }
    }
  };


  // ── Gate do pagamento online: handlers do passo inline ────────────
  // Depois de conta/verificação resolvidos, retoma o finalize sozinho
  // (o pedido ainda não existia: gate roda antes de criar/queimar).
  const gateResume = (profile) => {
    const mode = paymentGate?.mode || 'pix';
    if (profile) {
      setAccountProfile(profile);
      // Checkout opções-primeiro: o lead pode estar vazio — completa
      // com o perfil confirmado pra pedido/fallback não pedirem de novo.
      setCurrentLead((lead) => ({
        name: String(lead?.name ?? '').trim() || String(profile.name ?? '').trim(),
        phone: canonicalPhoneBR(lead?.phone).length >= 10 ? lead.phone : (profile.phone || lead?.phone || ''),
      }));
    }
    setPaymentGate(null);
    setTimeout(() => handleFinalize(mode), 50);
  };

  const gateNextStep = (profile) => {
    const gate = decidePaymentGate({
      token: getSessionToken(),
      profile,
      leadPhone: canonicalPhoneBR(currentLead?.phone),
    });
    if (gate.ok) { gateResume(profile); return; }
    setPaymentGate((g) => ({
      ...(g || {}),
      step: gate.step,
      accountPhone: gate.accountPhone || profile?.phone,
      error: null,
      busy: false,
      recovery: null,
    }));
  };

  const gateAuthSubmit = async () => {
    if (!paymentGate || paymentGate.busy) return;
    const phone = canonicalPhoneBR(currentLead?.phone);
    const name = String(currentLead?.name ?? '').trim();
    if (phone.length < 10) { setPaymentGate((g) => ({ ...g, error: 'Informe um WhatsApp válido com DDD.' })); return; }
    if (gateAuthMode === 'signup' && name.length < 2) { setPaymentGate((g) => ({ ...g, error: 'Informe seu nome.' })); return; }
    if (gatePassword.length < 6) { setPaymentGate((g) => ({ ...g, error: 'Senha muito curta (mínimo 6 caracteres).' })); return; }
    setPaymentGate((g) => ({ ...g, busy: true, error: null }));
    try {
      if (gateAuthMode === 'signup') {
        const data = await registerAccount({ phone, name, password: gatePassword });
        entrarNaConta(data);
        setGatePassword('');
        // Código de recuperação aparece UMA vez, aqui mesmo no gate.
        setPaymentGate((g) => ({ ...g, busy: false, recovery: data.recovery, pendingProfile: data.profile }));
      } else {
        const data = await loginAccount({ phone, password: gatePassword });
        entrarNaConta(data);
        setGatePassword('');
        gateNextStep(data.profile);
      }
    } catch (e) {
      if (gateAuthMode === 'signup' && e?.status === 409) {
        // Já tem conta nesse número: vira login sem beco.
        setGateAuthMode('login');
        setPaymentGate((g) => ({ ...g, busy: false, error: 'Já existe conta com esse WhatsApp — entra com sua senha pra continuar.' }));
        return;
      }
      setPaymentGate((g) => ({ ...g, busy: false, error: e?.message || 'Erro. Tenta de novo.' }));
    }
  };

  const paymentGateProps = paymentGate ? {
    ...paymentGate,
    authMode: gateAuthMode,
    setAuthMode: setGateAuthMode,
    password: gatePassword,
    setPassword: setGatePassword,
    accountToken: accountToken || getSessionToken(),
    onAuthSubmit: gateAuthSubmit,
    onRecoveryOk: () => gateNextStep(paymentGate.pendingProfile || accountProfile),
    onRecovered: (data) => {
      // Esqueci minha senha no gate: senha nova definida, número
      // confirmado pela posse; mostra o código de recuperação novo
      // uma vez e retoma a compra pelo gateNextStep.
      entrarNaConta(data);
      setGatePassword('');
      showToast('Senha redefinida!', 'success');
      setPaymentGate((g) => ({ ...(g || {}), busy: false, error: null, recovery: data.recovery, pendingProfile: data.profile }));
    },
    onUseAccountPhone: () => {
      setCurrentLead((lead) => ({
        name: String(lead?.name ?? '').trim() || String(accountProfile?.name ?? '').trim(),
        phone: paymentGate.accountPhone,
      }));
      const profile = accountProfile;
      setTimeout(() => {
        const gate = decidePaymentGate({ token: getSessionToken(), profile, leadPhone: paymentGate.accountPhone });
        if (gate.ok) gateResume(profile);
        else setPaymentGate((g) => ({ ...g, step: gate.step, error: null }));
      }, 50);
    },
    onSwitchAccount: () => {
      sairDaConta();
      setGateAuthMode('login');
      setPaymentGate((g) => ({ ...g, step: 'account', error: null }));
    },
    onVerified: (data) => {
      const profile = data?.profile || { ...(accountProfile || {}), phone_verified_at: data?.phone_verified_at || new Date().toISOString() };
      showToast('Número confirmado!', 'success');
      gateResume(profile);
    },
    onVerifyUnavailable: () => {
      // Backend da verificação ainda não está no ar: honesto, sem
      // beco — o WhatsApp fecha a compra do mesmo jeito.
      setPaymentGate((g) => ({
        ...g,
        step: 'account',
        error: 'A confirmação de número ainda não foi liberada, então o pagamento online segue fechado por enquanto. Fecha pelo WhatsApp aqui embaixo que a gente resolve na conversa — sua sacola continua guardada.',
      }));
    },
    onFallbackWhatsapp: () => {
      setPaymentGate(null);
      handleFinalize('whatsapp');
    },
    onCancel: () => setPaymentGate(null),
  } : null;

  // Fechar o checkout reseta gate/contato: reabrir volta pras opções
  // (primeira tela é só pagamento). Sucesso sem aviso limpa a sacola,
  // como já era no X/botão voltar.
  const closeLeadModal = () => {
    setShowLeadModal(false);
    setPaymentGate(null);
    setCheckoutContactStep(false);
    setCheckoutContactError(null);
    if (checkoutSuccess && !checkoutPaymentNotice) setCart([]);
    setCheckoutSuccess(false);
    setCheckoutPaymentNotice(null);
  };

  // Passo de contato do WhatsApp: valida e finaliza. Erro fica inline
  // no passo, sem toast perdido atrás do modal.
  const handleContactSubmit = () => {
    const name = String(currentLead?.name ?? '').trim();
    const phone = canonicalPhoneBR(currentLead?.phone);
    if (!name) { setCheckoutContactError('Informe seu nome.'); return; }
    if (phone.length < 10) { setCheckoutContactError('Informe um WhatsApp válido com DDD.'); return; }
    setCheckoutContactError(null);
    setKnownLead(phone, name);
    setTimeout(() => handleFinalize('whatsapp'), 50);
  };

  // BUSCA IMERSIVA: a grade reage à query com ~260ms de respiro — sem isso,
  // cada letra dispara uma coreografia por cima da anterior e o cliente não
  // PERCEBE os cards sumindo/flutuando. O input mostra o texto cru na hora;
  // só a filtragem espera a pausa entre teclas.
  const [settledQuery, setSettledQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSettledQuery(searchQuery), 260);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const searchIntent = useMemo(() => parseQueryIntent(settledQuery), [settledQuery]);
  const searchActive = hasActiveQuery(searchIntent);

  const filteredProducts = useMemo(() => {
    const base = (products || []).filter(p => {
      if (p.is_active === false) return false;
      if (kitsOnly) {
        if (!p.is_kit) return false;
        return productMatchesIntent(p, searchIntent);
      }
      if (p.is_kit) return false;
      if (p.stock <= 0) return false;
      const matchesCat = selectedCategory === 'TODOS' || p.category === selectedCategory;
      const matchesBrand = selectedBrand === 'TODOS' || brandOf(p) === selectedBrand;
      const matchesSub = selectedSubcategory === 'TODOS' || (p.subcategory || '').toUpperCase() === selectedSubcategory;
      const matchesSearch = productMatchesIntent(p, searchIntent);
      const sizeNorm = String(selectedSize || '').trim().toUpperCase();
      const matchesSize = sizeNorm === 'TODOS' || (Array.isArray(p.sizes) && p.sizes.some(s => {
        const sName = String((typeof s === 'string' ? s : s.size) || '').trim().toUpperCase();
        const sStock = typeof s === 'string' ? (p.stock || 0) : Number(s.stock || 0);
        return sName === sizeNorm && sStock > 0;
      }));
      const matchesCollection = !activeCollectionFilter || p.collection_name === activeCollectionFilter;
      const matchesSelection = !selectionSkus || selectionSkus.includes(String(p.sku || '').toUpperCase());
      const matchesColor = selectedColor === 'TODOS'
        || String(p.color || '').toLowerCase() === selectedColor
        || (Array.isArray(p.secondary_colors) && p.secondary_colors.some(c => String(c || '').toLowerCase() === selectedColor));
      let matchesPrice = true;
      if (priceRange !== 'TODOS') {
        const r = PRICE_RANGES.find(x => x.key === priceRange);
        if (r) {
          const eff = isOfferLive(p) ? offerPrice(p) : ((p.promotional_price > 0 && p.promotional_price < p.price) ? p.promotional_price : (p.price || 0));
          if (r.min != null && eff < r.min) matchesPrice = false;
          if (r.max != null && eff > r.max) matchesPrice = false;
        }
      }
      return matchesCat && matchesBrand && matchesSub && matchesSearch && matchesSize && matchesCollection && matchesSelection && matchesColor && matchesPrice;
    });
    if (!noveltyMode) return base;
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const recent = base.filter(p => getProductRecencyTimestamp(p) > thirtyDaysAgo);
    if (recent.length > 0) return recent;
    return [...base].sort((a, b) => getProductRecencyTimestamp(b) - getProductRecencyTimestamp(a)).slice(0, 8);
  }, [noveltyMode, kitsOnly, selectedCategory, selectedBrand, selectedSubcategory, searchIntent, selectedSize, selectedColor, priceRange, products, activeCollectionFilter, selectionSkus]);

  // Subcategorias disponíveis dentro da categoria atual (ignora produtos sem estoque)
  const availableSubcategories = useMemo(() => {
    const set = new Set();
    (products || []).forEach(p => {
      if (p.stock <= 0) return;
      if (selectedCategory !== 'TODOS' && p.category !== selectedCategory) return;
      if (activeCollectionFilter && p.collection_name !== activeCollectionFilter) return;
      const sub = (p.subcategory || '').toString().trim().toUpperCase();
      if (sub) set.add(sub);
    });
    return ['TODOS', ...Array.from(set)];
  }, [products, selectedCategory, activeCollectionFilter]);

  // Marcas disponíveis (com estoque, fora kits) na categoria atual, com
  // contagem — ordenadas da mais presente pra menos. Modelo não entra.
  const availableBrands = useMemo(() => {
    const counts = new Map();
    (products || []).forEach(p => {
      if (p.is_kit || p.is_active === false || (p.stock || 0) <= 0) return;
      if (selectedCategory !== 'TODOS' && p.category !== selectedCategory) return;
      const brand = brandOf(p);
      if (brand) counts.set(brand, (counts.get(brand) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([brand, count]) => ({ brand, count }))
      .sort((a, b) => b.count - a.count || a.brand.localeCompare(b.brand));
  }, [products, selectedCategory]);

  // Marca selecionada que não existe mais na categoria atual volta pra TODOS
  // (só depois que o catálogo carregou, pra não apagar o ?marca= da URL).
  useEffect(() => {
    if (!productsLoaded || selectedBrand === 'TODOS') return;
    if (availableBrands.length > 0 && !availableBrands.some(b => b.brand === selectedBrand)) {
      setSelectedBrand('TODOS');
    }
  }, [availableBrands, selectedBrand, productsLoaded]);

  const _subValidated = React.useRef(false);
  useEffect(() => {
    if (!products || products.length === 0) return;
    // Só valida depois que availableSubcategories tiver dados reais
    if (availableSubcategories.length <= 1) return; // só tem 'TODOS' = ainda carregando
    if (!_subValidated.current) {
      _subValidated.current = true;
      // Sub da URL está disponível — mantém, não reseta
      if (selectedSubcategory !== 'TODOS' && availableSubcategories.includes(selectedSubcategory)) return;
    }
    if (selectedSubcategory !== 'TODOS' && !availableSubcategories.includes(selectedSubcategory)) {
      setSelectedSubcategory('TODOS');
    }
  }, [availableSubcategories, selectedSubcategory, products]);

  // Ao trocar de categoria, sempre limpa a subcategoria — exceto no primeiro render
  // (preserva ?sub=... da URL) e em navegação programática categoria+sub (abaixo).
  const _isFirstCategoryChange = React.useRef(true);
  const _skipNextSubReset = React.useRef(false);
  // Navegação de campanha (CTA do sub-banner): seta categoria E subcategoria de
  // uma vez; o ref pula o reset automático que apagaria a sub logo em seguida.
  const navigateToSubcategory = (cat, sub) => {
    _skipNextSubReset.current = cat !== selectedCategory;
    setSelectedCategory(cat);
    setSelectedSubcategory(sub);
    document.getElementById('catalog-section')?.scrollIntoView({ behavior: 'smooth' });
  };
  useEffect(() => {
    if (_isFirstCategoryChange.current) { _isFirstCategoryChange.current = false; return; }
    if (_skipNextSubReset.current) { _skipNextSubReset.current = false; return; }
    setSelectedSubcategory('TODOS');
    // Limpa refinamentos de cor/preço ao trocar de categoria (some os chips no home).
    setSelectedColor('TODOS');
    setPriceRange('TODOS');
  }, [selectedCategory]);

  // Sincroniza filtros com a URL (query params) sem recarregar a página.
  // Usa history.replaceState para não poluir o histórico e debounce na busca.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handle = setTimeout(() => {
      try {
        const url = new URL(window.location.href);
        const sp = url.searchParams;
        const setOrDel = (k, v, def) => {
          if (v && v !== def) sp.set(k, v); else sp.delete(k);
        };
        setOrDel('categoria', selectedCategory, 'TODOS');
        setOrDel('sub', selectedSubcategory, 'TODOS');
        setOrDel('marca', selectedBrand, 'TODOS');
        setOrDel('tamanho', selectedSize, 'TODOS');
        setOrDel('busca', (searchQuery || '').trim(), '');
        setOrDel('kits', kitsOnly ? '1' : '', '');
        setOrDel('colecao', activeCollectionFilter || '', '');
        setOrDel('selecao', selectionSkus ? selectionSkus.join(',') : '', '');
        const newSearch = sp.toString();
        const newUrl = url.pathname + (newSearch ? `?${newSearch}` : '') + url.hash;
        const current = window.location.pathname + window.location.search + window.location.hash;
        // Preserva o state (mantém o marcador __anchor da navegação) ao espelhar a URL.
        if (newUrl !== current) window.history.replaceState(window.history.state, '', newUrl);
      } catch {}
    }, 200);
    return () => clearTimeout(handle);
  }, [selectedCategory, selectedBrand, selectedSubcategory, selectedSize, searchQuery, kitsOnly, activeCollectionFilter, selectionSkus]);

  // (O "voltar" agora é gerenciado pela ÂNCORA DE HISTÓRICO mais abaixo —
  //  fecha a camada do topo / pede confirmação de saída. A URL continua
  //  espelhada via replaceState acima só para deep-link/compartilhamento.)

  // Deep link de coleção (?colecao=X): rola direto pro catálogo já filtrado.
  const _scrolledToColecao = React.useRef(false);
  useEffect(() => {
    if (_scrolledToColecao.current || !productsLoaded || (!_initialUrlFilters.colecao && !_initialUrlFilters.selecao)) return;
    _scrolledToColecao.current = true;
    setTimeout(() => (document.getElementById('products-grid-anchor') || document.getElementById('catalog-section'))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
  }, [productsLoaded]);

  // Sincroniza produto aberto com a URL: /p/SKU canonico e compartilhavel
  // (copiar a barra/refresh nao perde a peca; o refresh cai no api/produto,
  // que devolve pra SPA). Nao apaga deeplink ainda nao resolvido — era a
  // corrida que transformava /?produto=0260 em "/" com a peca aberta.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!productsLoaded && !selectedProduct) return;
    if (!selectedProduct && (initialUrlProduto.current || initialUrlProdutoId.current)) return;
    try {
      const url = new URL(window.location.href);
      if (selectedProduct && hasDuplicateMetaSku(selectedProduct, products)) {
        if (/^\/p\//.test(url.pathname)) url.pathname = '/';
        url.searchParams.delete('produto');
        url.searchParams.set('produto_id', String(selectedProduct.id));
      } else if (selectedProduct?.sku) {
        url.pathname = `/p/${encodeURIComponent(selectedProduct.sku)}`;
        url.searchParams.delete('produto');
        url.searchParams.delete('produto_id');
      } else {
        if (/^\/p\//.test(url.pathname)) url.pathname = '/';
        url.searchParams.delete('produto');
        url.searchParams.delete('produto_id');
      }
      const newUrl = url.pathname + (url.search ? url.search : '') + url.hash;
      const current = window.location.pathname + window.location.search + window.location.hash;
      if (newUrl !== current) window.history.replaceState(window.history.state, '', newUrl);
    } catch {}
  }, [selectedProduct, productsLoaded]);

  // Abre produto automaticamente via deeplink (?produto=SKU).
  // Usa ref capturado no mount para não depender da URL atual (que o efeito de sync pode ter alterado).
  useEffect(() => {
    if (!productsLoaded) return;
    const sku = initialUrlProduto.current;
    const productId = initialUrlProdutoId.current;
    if ((!sku && !productId) || selectedProduct) return;
    initialUrlProduto.current = null; // evita re-trigger
    initialUrlProdutoId.current = null;
    const found = productId
      ? (products || []).find(p => String(p.id) === productId)
      : (products || []).find(p => (p.sku || '').toUpperCase() === sku.toUpperCase());
    if (found && (found.is_kit || (found.stock || 0) > 0)) {
      setSelectedProduct(found);
      setSelectedSizes({});
    } else {
      // Esgotada ou inexistente: quem veio de post antigo merece contexto,
      // parecidas e WhatsApp — nao a home muda.
      setProdutoIndisponivel({ sku: sku || productId, found: found || null });
      trackEvent('PageView');
    }
  }, [productsLoaded, products]);

  // Monta a sacola via deeplink (?sacola=SKU:TAM:QTD,...) — o vendedor fecha o
  // pedido no WhatsApp e manda um link que já abre com tudo na sacola.
  // Valida estoque por tamanho; item inválido/esgotado é pulado (avisa no toast).
  useEffect(() => {
    if (!productsLoaded || !(products || []).length) return;
    const raw = initialUrlSacola.current;
    if (!raw) return;
    initialUrlSacola.current = null; // evita re-trigger
    let added = 0, skipped = 0;
    setCart(prev => {
      const updated = [...(prev || [])];
      raw.split(',').forEach(part => {
        const [skuRaw, sizeRaw, qtyRaw] = part.split(':');
        const sku = (skuRaw || '').trim();
        if (!sku) return;
        const product = products.find(p =>
          String(p.sku || '').toUpperCase() === sku.toUpperCase() || String(p.id) === sku
        );
        // Kit não entra direto (as peças dele é que vão pra sacola) — pula.
        if (!product || product.is_kit) { skipped++; return; }
        // Resolve o tamanho contra o formato real do banco (string ou {size, stock}).
        const sizes = product.sizes || [];
        const sizeName = (sizeRaw || '').trim().toUpperCase() || 'U';
        const szEntry = sizes.find(s => String(typeof s === 'string' ? s : s.size).toUpperCase() === sizeName);
        if (!szEntry && sizes.length > 0) { skipped++; return; }
        const maxStock = szEntry ? (typeof szEntry === 'string' ? (product.stock || 0) : (szEntry.stock || 0)) : (product.stock || 0);
        if (maxStock <= 0) { skipped++; return; }
        const wanted = Math.max(1, parseInt(qtyRaw, 10) || 1);
        const itemKey = `${product.id}-${sizeName}`;
        const existingIdx = updated.findIndex(i => i.itemKey === itemKey);
        const already = existingIdx >= 0 ? updated[existingIdx].quantity : 0;
        const quantity = Math.min(wanted, maxStock - already);
        if (quantity <= 0) { skipped++; return; }
        if (existingIdx >= 0) {
          updated[existingIdx] = { ...updated[existingIdx], quantity: already + quantity };
        } else {
          const live = isOfferLive(product);
          updated.push({
            ...product,
            price: live ? offerPrice(product) : product.price,
            offer_applied: live,
            size: sizeName,
            quantity,
            itemKey,
          });
        }
        added++;
      });
      return added > 0 ? updated : prev;
    });
    // Limpa o param da URL (o link já cumpriu o papel; evita re-adicionar no F5).
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('sacola');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch {}
    if (added > 0) {
      setShowCart(true);
      showToast(skipped > 0 ? `Sacola montada ✓ (${skipped} peça(s) esgotada(s))` : 'Sacola montada pra você ✓');
    } else if (skipped > 0) {
      showToast('As peças desse link esgotaram 😔', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productsLoaded, products]);

  const sortedProducts = useMemo(() => {
    // Ordenação EXPLÍCITA do cliente tem prioridade (inclusive sobre a busca).
    if (sortMode === 'novidades') {
      return [...filteredProducts].sort((a, b) => getProductRecencyTimestamp(b) - getProductRecencyTimestamp(a));
    }
    // Ordenação por preço (menor→maior / maior→menor): usa o preço EFETIVO
    // (oferta > promo > cheio), o mesmo que o card mostra e o filtro de faixa usa.
    if (sortMode === 'menor_preco' || sortMode === 'maior_preco') {
      const eff = (p) => (isOfferLive(p) ? offerPrice(p) : ((p.promotional_price > 0 && p.promotional_price < p.price) ? p.promotional_price : (p.price || 0)));
      const dir = sortMode === 'menor_preco' ? 1 : -1;
      return [...filteredProducts].sort((a, b) => dir * (eff(a) - eff(b)));
    }
    // Com busca ativa: ordena por RELEVÂNCIA (nome exato > começa com > contém...).
    if (searchActive) {
      return [...filteredProducts]
        .map(p => ({ p, s: scoreProductForSearch(p, searchIntent) }))
        .sort((a, b) => b.s - a.s || (b.p.sales || 0) - (a.p.sales || 0))
        .map(x => x.p);
    }
    // O modo escolhido no admin só vale para o padrão da vitrine. A busca mantém
    // relevância e a opção manual "Novidades" continua acima desta configuração.
    const allowedModes = ['inteligente', 'recentes', 'mais_vendidos', 'mais_avaliados', 'mais_vistos'];
    const siteSortMode = allowedModes.includes(config.catalogSortMode) ? config.catalogSortMode : 'inteligente';
    const ranked = ordenarGradePadrao(filteredProducts, ratingsMap, siteSortMode, viewCountsMap);
    // Personalização por intenção permanece somente no modo inteligente atual.
    return siteSortMode === 'inteligente' ? aplicarMotor(ranked) : ranked;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredProducts, ratingsMap, searchActive, searchIntent, sortMode, selectedProduct, config.catalogSortMode, viewCountsMap]);

  // Produtos do histórico (ids -> objetos atuais), só os que ainda existem/têm estoque
  // e excluindo o que está aberto agora.
  const recentlyViewedProducts = useMemo(() => (
    (recentlyViewed || [])
      .map(id => (products || []).find(p => p.id === id))
      .filter(p => p && (p.is_kit || (p.stock || 0) > 0) && p.id !== selectedProduct?.id)
      .slice(0, 10)
  ), [recentlyViewed, products, selectedProduct?.id]);

  const totalPages = Math.max(1, Math.ceil(sortedProducts.length / PRODUCTS_PER_PAGE));
  const paginatedProducts = useMemo(() => {
    const start = (currentPage - 1) * PRODUCTS_PER_PAGE;
    return sortedProducts.slice(start, start + PRODUCTS_PER_PAGE);
  }, [sortedProducts, currentPage]);

  // Sempre que os filtros/busca mudarem, volta para a primeira página.
  // IMPORTANTE: não dispara no mount inicial — preserva a página vinda da URL (?page=N).
  const isFirstFilterRun = React.useRef(true);
  useEffect(() => {
    if (isFirstFilterRun.current) { isFirstFilterRun.current = false; return; }
    setCurrentPage(1);
  }, [selectedCategory, selectedBrand, selectedSubcategory, searchQuery, selectedSize, selectedColor, priceRange, activeCollectionFilter]);
  // Se a página atual ficar fora do range (ex.: filtro reduziu lista), corrige.
  // Só corrige depois que a carga remota terminou — evita /pagina2 voltar para / na primeira renderização.
  useEffect(() => {
    if (!productsLoaded) return;
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [totalPages, currentPage, productsLoaded]);
  // Espelha a página atual na URL como /paginaN — replaceState (NÃO cria
  // entrada de histórico; o "voltar" é dono da âncora abaixo). Mantém a URL
  // compartilhável/deep-linkável; os botões de paginação na tela seguem iguais.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (/^\/p\//.test(window.location.pathname)) return; // produto aberto: URL e dele
    // Remove qualquer segmento /pagina(/)?N existente do path.
    const cleanPath = window.location.pathname.replace(/\/pagina\/?\d+\/?$/i, '') || '/';
    // Remove ?page= legado também.
    const sp = new URLSearchParams(window.location.search);
    sp.delete('page');
    const qs = sp.toString();
    const base = cleanPath === '/' ? '' : cleanPath.replace(/\/$/, '');
    const newPath = currentPage <= 1 ? (cleanPath || '/') : `${base}/pagina${currentPage}`;
    const newUrl = newPath + (qs ? `?${qs}` : '') + window.location.hash;
    const fullCurrent = window.location.pathname + window.location.search + window.location.hash;
    if (newUrl !== fullCurrent) {
      window.history.replaceState(window.history.state, '', newUrl);
    }
    try { sessionStorage.setItem('catalog:page', String(currentPage)); } catch {}
  }, [currentPage]);

  // ──────────────────────────────────────────────────────────────
  // BOTÃO/GESTO "VOLTAR" DO CELULAR — NUNCA SAI DO SITE SEM QUERER.
  // Loja é página única / primeiro contato. O "voltar" do Android:
  //   1) fecha a camada aberta do topo (card, carrinho, menu, filtro/categoria);
  //   2) se NADA estiver aberto, pede confirmação ("toque de novo pra sair").
  // 'backLayers' lista as camadas fecháveis, do topo (fecha 1º) pro fundo;
  // 'closeTopRef' aponta sempre pra do topo. A âncora de histórico (abaixo)
  // garante que o "voltar" caia sempre no nosso handler.
  // ──────────────────────────────────────────────────────────────
  const filtersActive = (
    selectedCategory !== 'TODOS' ||
    selectedBrand !== 'TODOS' ||
    (selectedSize && selectedSize !== 'TODOS') ||
    selectedColor !== 'TODOS' ||
    priceRange !== 'TODOS' ||
    kitsOnly ||
    !!activeCollectionFilter ||
    !!(searchQuery || '').trim()
  );
  // Ordem = prioridade do topo p/ o fundo (camada mais "por cima" fecha primeiro).
  const backLayers = [
    !!confirmLinkToken && (() => closeConfirmLink()),
    !!zoomImage        && (() => setZoomImage(null)),
    !!stockAlertTarget && (() => setStockAlertTarget(null)),
    showSizeGuide      && (() => setShowSizeGuide(false)),
    !!infoPage         && (() => setInfoPage(null)),
    showLeadModal     && (() => closeLeadModal()),
    showCart          && (() => setShowCart(false)),
    showUserDrawer    && (() => setShowUserDrawer(false)),
    showQuickMenu     && (() => setShowQuickMenu(false)),
    showAdminLogin    && (() => setShowAdminLogin(false)),
    !!selectedProduct && (() => { setSelectedProduct(null); setSelectedSizes({}); }),
    filtersActive     && (() => {
      setSelectedCategory('TODOS'); setSelectedBrand('TODOS'); setSelectedSubcategory('TODOS'); setSelectedSize('TODOS');
      setSelectedColor('TODOS'); setPriceRange('TODOS'); setKitsOnly(false);
      setActiveCollectionFilter(null); setSearchQuery('');
    }),
  ].filter(Boolean);
  const closeTopRef = React.useRef(null);
  closeTopRef.current = backLayers[0] || null; // sempre aponta pra camada do topo atual

  // ESC = mesmo "fechar o topo" do botão voltar (passo 7 atrito 18/12):
  // uma ordem só (backLayers), sem pilha paralela — zoom/guia/lead acima
  // da sacola/produto/menu fecham antes deles. O sheet de filtros fecha
  // sozinho (estado local do CatalogMain) e as sugestões da busca já
  // deram preventDefault; nos dois casos o Esc não desce pra camada abaixo.
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isAdminRef.current) return;
      if (document.querySelector('[data-testid="filters-sheet"]')) return;
      const close = closeTopRef.current;
      if (typeof close === 'function') { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ── ÂNCORA DE HISTÓRICO ────────────────────────────────────────
  // Mantém SEMPRE 1 entrada-âncora no topo do histórico e a re-arma a cada
  // "voltar". Assim o popstate dispara aqui em vez de descarregar a página —
  // robusto no Android, sem contagem nem corrida com os syncs de URL.
  const exitArmedRef = React.useRef(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let leaving = false;
    // Entrada nossa = âncora OU navegação interna (ex.: produto aberto): não
    // empilha âncora por cima dela, senão o "voltar" consumiria a âncora em
    // vez de fechar a tela (o produto).
    const isOurEntry = (s) => !!(s && (s.__anchor || s.__fluxo));
    const pushAnchor = () => { try { window.history.pushState({ __anchor: true }, ''); } catch {} };
    // Garante a âncora no topo SEM empilhar várias: os syncs de URL usam
    // replaceState preservando o state, então o marcador __anchor sobrevive e
    // este guard sabe se a âncora já existe.
    const ensureAnchor = () => { if (!isOurEntry(window.history.state)) pushAnchor(); };
    ensureAnchor();
    const onPop = () => {
      if (leaving) return;
      const close = closeTopRef.current;
      if (typeof close === 'function') {
        // Tem camada aberta -> fecha só o topo e continua no site.
        close();
        exitArmedRef.current = false;
        pushAnchor();
        return;
      }
      // Nada aberto -> confirma a saída ("toque de novo pra sair").
      if (exitArmedRef.current) {
        exitArmedRef.current = false;
        leaving = true;
        window.history.back(); // deixa sair de verdade
        return;
      }
      exitArmedRef.current = true;
      showToast('Toque em voltar de novo para sair', 'success');
      setTimeout(() => { exitArmedRef.current = false; }, 2500);
      pushAnchor();
    };
    // Em muitos browsers mobile / webview (WhatsApp) o pushState disparado no
    // load — sem gesto do usuário — é IGNORADO, e o 1º "voltar" fecha o site.
    // Re-garantir a âncora no 1º toque (já com gesto) e ao voltar do bfcache
    // resolve, sem empilhar entradas.
    const onGesture = () => ensureAnchor();
    const onPageShow = (e) => { if (e.persisted) { leaving = false; ensureAnchor(); } };
    window.addEventListener('popstate', onPop);
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  const availableSizes = useMemo(() => {
    const set = new Set();
    (products || []).forEach(p => {
      if (p.stock <= 0) return;
      // Filtra apenas pelos produtos da categoria atualmente selecionada
      if (selectedCategory !== 'TODOS' && p.category !== selectedCategory) return;
      // Respeita também a subcategoria selecionada
      if (selectedSubcategory !== 'TODOS' && (p.subcategory || '').toUpperCase() !== selectedSubcategory) return;
      // Respeita também o filtro de coleção ativo (banner)
      if (activeCollectionFilter && p.collection_name !== activeCollectionFilter) return;
      (p.sizes || []).forEach(s => {
        const sName = String((typeof s === 'string' ? s : s.size) || '').trim().toUpperCase();
        const sStock = typeof s === 'string' ? (p.stock || 0) : Number(s.stock || 0);
        if (sName && sStock > 0) set.add(sName);
      });
    });
    return ['TODOS', ...Array.from(set)];
  }, [products, selectedCategory, selectedSubcategory, activeCollectionFilter]);

  // Cores disponíveis na categoria/sub atual (com estoque). Inclui cores secundárias.
  const availableColors = useMemo(() => {
    const set = new Set();
    (products || []).forEach(p => {
      if (p.stock <= 0 || p.is_kit) return;
      if (selectedCategory !== 'TODOS' && p.category !== selectedCategory) return;
      if (selectedSubcategory !== 'TODOS' && (p.subcategory || '').toUpperCase() !== selectedSubcategory) return;
      if (selectedBrand !== 'TODOS' && brandOf(p) !== selectedBrand) return;
      if (activeCollectionFilter && p.collection_name !== activeCollectionFilter) return;
      if (p.color) set.add(String(p.color).toLowerCase());
      (Array.isArray(p.secondary_colors) ? p.secondary_colors : []).forEach(c => c && set.add(String(c).toLowerCase()));
    });
    return ['TODOS', ...Array.from(set)];
  }, [products, selectedCategory, selectedBrand, selectedSubcategory, activeCollectionFilter]);

  // Se a cor selecionada sumir da lista (troca de categoria), volta pra TODOS.
  useEffect(() => {
    if (selectedColor !== 'TODOS' && !availableColors.includes(selectedColor)) setSelectedColor('TODOS');
  }, [availableColors, selectedColor]);

  const categorySizesMap = useMemo(() => {
    const map = {};
    (products || []).forEach(p => {
      if (!p.category || p.stock <= 0 || p.is_kit) return;
      if (!map[p.category]) map[p.category] = new Set();
      (p.sizes || []).forEach(s => {
        const name = String((typeof s === 'string' ? s : s.size) || '').trim().toUpperCase();
        const stock = typeof s === 'string' ? (p.stock || 0) : Number(s.stock || 0);
        if (name && stock > 0) map[p.category].add(name);
      });
    });
    return Object.fromEntries(
      Object.entries(map).filter(([, v]) => v.size > 0).map(([k, v]) => [k, [...v]])
    );
  }, [products]);

  useEffect(() => {
    setNoveltyMode(false);
  }, [selectedCategory, selectedSubcategory, selectedSize, searchQuery, kitsOnly, activeCollectionFilter]);

  const _sizeValidated = React.useRef(false);
  useEffect(() => {
    if (!products || products.length === 0) return;
    if (availableSizes.length <= 1) return; // ainda carregando
    if (!_sizeValidated.current) {
      _sizeValidated.current = true;
      if (selectedSize !== 'TODOS' && availableSizes.includes(selectedSize)) return;
    }
    if (selectedSize !== 'TODOS' && !availableSizes.includes(selectedSize)) {
      setSelectedSize('TODOS');
    }
  }, [availableSizes, selectedSize, products]);

  // Quando a página é aberta com filtros na URL, rola até a vitrine após o catálogo carregar.
  const _didScrollToFiltered = React.useRef(false);
  useEffect(() => {
    if (_didScrollToFiltered.current) return;
    if (typeof window === 'undefined') return;
    if (!products || products.length === 0) return;
    const sp = new URLSearchParams(window.location.search);
    const hasFilter = sp.has('tamanho') || sp.has('categoria') || sp.has('sub') || sp.has('busca') || sp.has('kits');
    if (!hasFilter) return;
    _didScrollToFiltered.current = true;
    setTimeout(() => {
      // Resultado, nao categorias: no modo busca a fileira some e o
      // catalog-section nem existe — a ancora da grade e o alvo certo.
      (document.getElementById('products-grid-anchor') || document.getElementById('catalog-section'))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 300);
  }, [products]);

  // Pedidos agora vêm da edge function site-account com o TOKEN da sessão:
  // o servidor só devolve pedidos do telefone dono do token. (Antes o site
  // consultava orders por telefone digitado — qualquer um via pedido de
  // qualquer um. Esse furo morreu junto com a conta sem senha.)
  const handleSearchMyOrders = async () => {
    const token = getSessionToken();
    if (!token) {
      setMyOrdersResults([]);
      showToast('Entre na sua conta pra ver seus pedidos.', 'error');
      setDrawerTab('profile');
      setAuthMode('login');
      setShowUserDrawer(true);
      return;
    }
    setMyOrdersLoading(true);
    try {
      const { orders } = await fetchAccountOrders(token);
      setMyOrdersResults(orders || []);
    } catch (e) {
      if (e?.status === 401) {
        sairDaConta();
        showToast('Sessão expirada. Entre de novo.', 'error');
      } else {
        showToast('Erro ao buscar pedidos: ' + (e?.message || 'tente novamente'), 'error');
      }
      setMyOrdersResults([]);
    } finally {
      setMyOrdersLoading(false);
    }
  };

  useEffect(() => {
    if (!products || products.length === 0) return;
    fetchRatingsBatch(products.map(p => p.id))
      .then(map => setRatingsMap(map))
      .catch(() => {});
  }, [products]);

  // A contagem agregada só é consultada quando o admin escolhe Mais vistos.
  useEffect(() => {
    if (config.catalogSortMode !== 'mais_vistos') {
      setViewCountsMap({});
      return;
    }
    if (!productsLoaded) return;
    let active = true;
    supabase.rpc('get_catalog_product_view_counts', { p_days: 30 })
      .then(({ data, error }) => {
        if (error) throw error;
        if (active) setViewCountsMap(Object.fromEntries((data || []).map(row => [row.product_id, Number(row.view_count) || 0])));
      })
      .catch(error => { if (active) console.warn('[catalog views] fetch falhou:', error?.message); });
    return () => { active = false; };
  }, [config.catalogSortMode, productsLoaded]);

  // Avisos de estoque pendentes (badge na aba admin "Avisos").
  useEffect(() => {
    if (!isAdmin) return;
    fetchStockAlerts()
      .then(rows => setStockAlertsPending(rows.filter(r => !r.notified).length))
      .catch(() => {});
  }, [isAdmin]);

  const handleOpenUserDrawer = () => {
    if (accountToken && userProfile?.phone) {
      // logado de verdade (senha): direto pros pedidos
      setDrawerTab('orders');
      setTimeout(() => handleSearchMyOrders(), 100);
    } else if (userProfile?.phone) {
      // perfil antigo sem senha: convida a proteger a conta (cadastro pré-preenchido)
      setDrawerTab('profile');
      setAuthMode('signup');
      setAuthForm(f => ({ ...f, name: userProfile.name || '', phone: userProfile.phone || '' }));
    } else {
      setDrawerTab('profile');
      setAuthMode('login');
    }
    setShowUserDrawer(true);
  };

  // Nav do admin: 6 destinos (auditoria 17/12 — 10 era redundância).
  // Recuperar vive em Pedidos, Reativar/Campanha no WhatsApp, Avisos no
  // Estoque, Rewards + Auditoria Meta (única) + Atenção em Sistema.
  // Mobile: 4 destinos + "Mais".
  const adminNavGroups = [
    { label: 'Vender', items: [
      { key: 'dashboard', icon: <LayoutDashboard size={17}/>, label: 'Painel' },
      { key: 'leads', icon: <ClipboardList size={17}/>, label: 'Pedidos', badge: newOrdersCount > 0 ? (newOrdersCount > 99 ? '99+' : String(newOrdersCount)) : null },
      { key: 'crm', icon: <MessageCircle size={17}/>, label: 'WhatsApp' },
    ]},
    { label: 'Loja', items: [
      { key: 'inventory', icon: <Box size={17}/>, label: 'Estoque', badge: stockAlertsPending > 0 ? (stockAlertsPending > 99 ? '99+' : String(stockAlertsPending)) : null },
      { key: 'banners', icon: <Megaphone size={17}/>, label: 'Promoções' },
    ]},
    { label: 'Sistema', items: [
      { key: 'sistema', icon: <Settings size={17}/>, label: 'Sistema' },
    ]},
  ];
  const adminNavItems = adminNavGroups.flatMap(g => g.items);
  const adminMobileMain = ['dashboard', 'leads', 'inventory', 'crm']
    .map(k => adminNavItems.find(i => i.key === k)).filter(Boolean);
  const goAdminTab = (key) => {
    const item = adminNavItems.find(i => i.key === key);
    if (item?.href) { window.location.href = item.href; return; }
    setAdminTab(key);
    setAdminMoreOpen(false);
    if (key === 'leads') setNewOrdersCount(0);
  };

  if (isAdmin) {
    return (
      <div className="app-shell admin-pro min-h-dvh bg-[#09090B] font-sans text-zinc-100">
        {/* Toast do admin: sem isto todo feedback (sucesso/erro) era invisível aqui */}
        {toast && (
          <div className="fixed left-1/2 top-16 z-[300] w-[calc(100%-32px)] max-w-md -translate-x-1/2" role="status" aria-live="polite">
            <div className={`rounded-xl px-4 py-3 text-[13px] font-medium shadow-2xl ${toast.type === 'error' ? 'bg-[#3B1113] text-[#FCA5A5] border border-red-400/30' : 'bg-[#0B2E1F] text-[#6EE7B7] border border-emerald-400/30'}`}>
              {toast.message}
            </div>
          </div>
        )}
        <AdminHeader handleLogout={handleLogout} handleBackToStore={handleBackToStore} newOrdersCount={newOrdersCount} onBell={() => { setAdminTab('leads'); setNewOrdersCount(0); }} />

        <div className="lg:flex">
          {/* SIDEBAR desktop — agrupada por trabalho */}
          <aside className="hidden lg:block lg:w-60 lg:shrink-0 lg:border-r lg:border-white/[0.08] lg:sticky lg:top-[57px] lg:self-start" style={{ height: 'calc(100vh - 57px)', overflowY: 'auto' }}>
            <nav className="flex flex-col gap-5 p-3" aria-label="Admin">
              {adminNavGroups.map(group => (
                <div key={group.label}>
                  <p className="px-2.5 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">{group.label}</p>
                  <div className="flex flex-col gap-0.5">
                    {group.items.map(item => (
                      <button
                        key={item.key}
                        onClick={() => goAdminTab(item.key)}
                        aria-current={adminTab === item.key ? 'page' : undefined}
                        className={`flex min-h-[38px] items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors ${adminTab === item.key ? 'bg-white/[0.08] text-white' : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'}`}
                      >
                        {item.icon}
                        {item.label}
                        {item.badge && (
                          <span className="ml-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#F87171] px-1 text-[10px] font-semibold text-[#1A0505]">
                            {item.badge}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </nav>
          </aside>

          {/* CONTEÚDO PRINCIPAL */}
          <main className="flex-1 max-w-[640px] mx-auto lg:max-w-none lg:mx-0 pb-24 lg:pb-8">
            <AdminTabErrorBoundary resetKey={adminTab}>
              <React.Suspense fallback={<div className="flex items-center justify-center py-20 text-zinc-400 text-[11px] font-black uppercase tracking-widest">Carregando…</div>}>
              {adminTab === 'dashboard' && <AdminDashboard leads={leads} products={products} loading={!leadsLoaded} setAdminTab={setAdminTab} />}
              {adminTab === 'leads' && (<>
                <AdminSectionTabs label="Pedidos" value={leadsSection} onChange={setLeadsSection}
                  items={[{ key: 'pedidos', label: 'Pedidos' }, { key: 'recuperar', label: 'Recuperar parados' }]} />
                {leadsSection === 'pedidos'
                  ? <AdminLeads leads={leads} setLeads={setLeads} products={products} setProducts={setProducts} showToast={showToast} config={config} mapOrderRow={mapOrderRow} onOpenCrm={(phone) => { setCrmInitialQuery(phone || ''); setCrmSection('conversas'); setAdminTab('crm'); }} />
                  : <AdminGrowth key="recuperar" section="recuperar" leads={leads} products={products} config={config} showToast={showToast} />}
              </>)}
              {adminTab === 'crm' && (<>
                <AdminSectionTabs label="WhatsApp" value={crmSection} onChange={setCrmSection}
                  items={[{ key: 'conversas', label: 'Conversas' }, { key: 'reativar', label: 'Reativar' }, { key: 'campanha', label: 'Campanha' }]} />
                {crmSection === 'conversas'
                  ? <AdminCRM key={crmInitialQuery} initialQuery={crmInitialQuery} showToast={showToast} products={products} setProducts={setProducts} setLeads={setLeads} mapOrderRow={mapOrderRow} />
                  : <AdminGrowth key={crmSection} section={crmSection} leads={leads} products={products} config={config} showToast={showToast} />}
              </>)}
              {adminTab === 'inventory' && (<>
                <AdminSectionTabs label="Estoque" value={inventorySection} onChange={setInventorySection}
                  items={[{ key: 'produtos', label: 'Produtos' }, { key: 'tabela', label: 'Tabela e tamanhos' }, { key: 'avisos', label: 'Avisos de tamanho', badge: stockAlertsPending > 0 ? (stockAlertsPending > 99 ? '99+' : String(stockAlertsPending)) : null }]} />
                {inventorySection === 'produtos' && <AdminInventory products={products} setProducts={setProducts} showToast={showToast} availableCollections={availableCollections} productImageFile={productImageFile} setProductImageFile={setProductImageFile} uploadImage={uploadImage} />}
                {inventorySection === 'tabela' && <AdminStockTable products={products} setProducts={setProducts} showToast={showToast} />}
                {inventorySection === 'avisos' && <AdminStockAlerts showToast={showToast} onPendingChange={setStockAlertsPending} products={products} />}
              </>)}
              {adminTab === 'banners' && <AdminBanners banners={banners} setBanners={setBanners} showToast={showToast} bannerImageFile={bannerImageFile} setBannerImageFile={setBannerImageFile} uploadImage={uploadImage} uploadVideo={uploadVideo} products={products} setProducts={setProducts} />}
              {adminTab === 'sistema' && (<>
                <AdminSectionTabs label="Sistema" value={sistemaSection} onChange={setSistemaSection}
                  items={[{ key: 'config', label: 'Loja' }, { key: 'rewards', label: 'Rewards' }, { key: 'auditoria', label: 'Auditoria Meta' }, { key: 'atencao', label: 'Atenção do site' }, { key: 'conectar', label: 'Conectar WhatsApp' }]} />
                {sistemaSection === 'config' && <AdminConfig config={config} setConfig={setConfig} showToast={showToast} products={products} setProducts={setProducts} uploadImage={uploadImage} />}
                {sistemaSection === 'rewards' && <AdminRewards showToast={showToast} />}
                {sistemaSection === 'auditoria' && (<>
                  <AdminRastreio />
                  <AdminGrowth key="meta" section="meta" leads={leads} products={products} config={config} showToast={showToast} />
                </>)}
                {sistemaSection === 'atencao' && <AdminGrowth key="atencao" section="atencao" leads={leads} products={products} config={config} showToast={showToast} />}
                {sistemaSection === 'conectar' && (
                  <div className="p-4 lg:p-6">
                    <p className="text-[13px] text-zinc-400 leading-relaxed">Conexão do número oficial com a Meta. Uso raro: só ao trocar de número ou reconectar.</p>
                    <a href="/admin/conectar-whatsapp" className="mt-3 inline-flex min-h-[44px] items-center rounded-lg bg-white/[0.06] px-4 text-[13px] font-medium text-white border border-white/[0.08]">Abrir conectar WhatsApp</a>
                  </div>
                )}
              </>)}
              </React.Suspense>
            </AdminTabErrorBoundary>
          </main>
        </div>

        {/* BOTTOM NAV mobile — 4 destinos + Mais */}
        <nav className="fixed inset-x-0 bottom-0 z-50 border-t border-white/[0.08] bg-[#0C0C0E]/95 backdrop-blur lg:hidden"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }} aria-label="Admin">
          <div className="mx-auto grid max-w-md grid-cols-5">
            {adminMobileMain.map(item => (
              <button
                key={item.key}
                onClick={() => goAdminTab(item.key)}
                aria-current={adminTab === item.key ? 'page' : undefined}
                className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-medium ${adminTab === item.key ? 'text-white' : 'text-zinc-500'}`}
              >
                {item.icon}
                {item.label}
                {item.badge && (
                  <span className="absolute top-1.5 right-[calc(50%-18px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-[#F87171] px-1 text-[10px] font-semibold text-[#1A0505]">
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
            <button
              onClick={() => setAdminMoreOpen(true)}
              aria-haspopup="dialog"
              className={`flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-medium ${!adminMobileMain.some(i => i.key === adminTab) ? 'text-white' : 'text-zinc-500'}`}
            >
              <Menu size={17} />
              Mais
            </button>
          </div>
        </nav>

        {/* Folha "Mais" — resto da nav agrupado, sem rolagem escondida */}
        {adminMoreOpen && (
          <div className="fixed inset-0 z-[60] lg:hidden" role="dialog" aria-modal="true" aria-label="Mais áreas do admin">
            <button aria-label="Fechar" className="absolute inset-0 bg-black/60" onClick={() => setAdminMoreOpen(false)} />
            <div className="absolute inset-x-0 bottom-0 max-h-[82dvh] overflow-y-auto rounded-t-2xl border-t border-white/10 bg-[#101013] px-4 pt-3"
              style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)' }}>
              <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15" aria-hidden="true" />
              {adminNavGroups.map(group => (
                <div key={group.label} className="mb-4">
                  <p className="pb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">{group.label}</p>
                  <div className="overflow-hidden rounded-xl border border-white/[0.08]">
                    {group.items.map((item, i) => (
                      <button
                        key={item.key}
                        onClick={() => goAdminTab(item.key)}
                        aria-current={adminTab === item.key ? 'page' : undefined}
                        className={`flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[14px] font-medium ${i ? 'border-t border-white/[0.05]' : ''} ${adminTab === item.key ? 'bg-white/[0.06] text-white' : 'text-zinc-300'}`}
                      >
                        {item.icon}
                        {item.label}
                        {item.badge && (
                          <span className="ml-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#F87171] px-1 text-[10px] font-semibold text-[#1A0505]">
                            {item.badge}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // RESET TOTAL (ordem da dona 18/12): logo clicada = home limpa, zero.
  // Um unico dono do reset: logo, "Limpar tudo" e "Ver tudo" usam ESTA
  // funcao — antes cada lugar limpava um pedaco e marca/cor/preco/
  // ordenacao/selecao sobreviviam, prendendo o cliente no filtro.
  const resetCatalog = ({ scrollTop = true } = {}) => {
    setSelectedProduct(null);
    setProdutoIndisponivel(null);
    setSelectedSizes({});
    setSelectedCategory('TODOS');
    setSelectedSubcategory('TODOS');
    setSelectedBrand('TODOS');
    setSelectedSize('TODOS');
    setSelectedColor('TODOS');
    setPriceRange('TODOS');
    setSearchQuery('');
    setKitsOnly(false);
    setNoveltyMode(false);
    setSortMode('relevancia');
    setActiveCollectionFilter(null);
    setSelectionSkus(null);
    setCurrentPage(1);
    try { sessionStorage.removeItem('catalog:page'); } catch {}
    try { window.history.replaceState(window.history.state, '', '/'); } catch {}
    if (scrollTop) (document.getElementById('root') || window).scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className={`app-shell flux-storefront brilho-ambient min-h-dvh font-sans text-white pb-0 selection:bg-flux selection:text-flux-ink ${!productPageOpen ? 'home-liquid-glass-preview' : ''}`}>

      {/* Atmosfera 3D (three.js lazy): profundidade pro brilho-ambient, z -1
          dentro do shell isolado — acima do fundo, abaixo de TODO o conteúdo.
          Motion só com scroll; parada, não repinta nada. */}
      <ThreeAtmosphere />
      {/* Luz neon que segue o dedo/cursor — continuação do galpão do hero */}
      <TouchGlow />
      {!productPageOpen && (
        <div
          aria-hidden="true"
          className="home-liquid-glass-wall"
          style={{
            backgroundImage: `linear-gradient(rgba(9, 9, 11, 0.12), rgba(9, 9, 11, 0.18)), url("${storeWallBackground}")`,
          }}
        />
      )}

      {/* LETREIRO SUPERIOR DINÂMICO */}
      {(config.marqueePhrases || []).length > 0 && (
        <div className={`py-2.5 ${productPageOpen ? 'hidden lg:flex' : 'flex'} items-center justify-center border-b`} style={{ background: 'var(--bg-header)', borderColor: 'var(--border)', color: 'var(--text-secondary)', minHeight: '34px' }}>
          <AnimatePresence mode="wait">
            <motion.span
              key={marqueeIdx}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.35, ease: 'easeInOut' }}
              className="text-[9px] font-black uppercase tracking-[0.25em]"
            >
              ✦ {config.marqueePhrases[marqueeIdx % config.marqueePhrases.length]} ✦
            </motion.span>
          </AnimatePresence>
        </div>
      )}

      <NeveNatal />
      {toast && !toast.sacola && <div className="fixed top-24 lg:top-20 left-1/2 -translate-x-1/2 z-[200] animate-slide-down"><div className="px-6 py-3 rounded-full font-black text-[10px] uppercase bg-white text-zinc-950 shadow-2xl">{toast.message}</div></div>}
      {/* TOAST DA SACOLA (passo 6): confirma embaixo, sem bloquear a tela.
          Enquanto ele vive, a barra flutuante e o WhatsApp flutuante somem
          (redundancia zero: o Ver sacola esta aqui). Na pagina da peca
          sobe acima da sticky-bar. */}
      {toast?.sacola && !showCart && (
        <div
          data-testid="toast-sacola"
          role="status"
          aria-live="polite"
          className="fixed left-4 right-4 z-[210] card-enter md:left-auto md:right-6 md:w-[400px]"
          style={{ bottom: `calc(env(safe-area-inset-bottom, 0px) + ${productPageOpen && !isDesktopViewport ? 96 : 12}px)` }}
        >
          <div className="rounded-2xl border border-white/10 bg-zinc-950/95 backdrop-blur-xl px-4 py-3 shadow-[0_16px_48px_rgba(0,0,0,0.6)]">
            <div className="flex items-center gap-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-flux text-flux-ink">
                <Check size={16} strokeWidth={3} />
              </span>
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[12px] font-black uppercase tracking-wide text-white">{toast.message}</p>
                {toast.detail && <p className="mt-0.5 truncate text-[11px] font-bold text-zinc-400">{toast.detail} · na sacola</p>}
              </div>
              <button onClick={dismissToast} aria-label="Fechar aviso" data-testid="toast-sacola-fechar" className="shrink-0 p-1.5 -mr-1 text-zinc-500 touch-manipulation"><X size={15} /></button>
            </div>
            <div className="mt-3 flex gap-2">
              {(toast.actions || []).map(a => (
                <button
                  key={a.label}
                  data-testid={a.testId}
                  onClick={a.onClick}
                  className={a.primary
                    ? 'flex-[1.4] rounded-xl bg-flux px-3.5 py-2.5 text-[11px] font-black uppercase tracking-wide text-flux-ink active:scale-95 transition-transform touch-manipulation'
                    : 'flex-1 rounded-xl border border-white/15 px-3 py-2.5 text-[11px] font-black uppercase tracking-wide text-zinc-300 active:scale-95 transition-transform touch-manipulation'}
                >{a.label}</button>
              ))}
            </div>
          </div>
        </div>
      )}

      <HeaderBar {...{ resetCatalog, cart, cartBounce, categories, config, handleOpenUserDrawer, selectedCategory, setActiveCollectionFilter, setCurrentPage, setKitsOnly, setSearchQuery, setSelectedCategory, setSelectedProduct, setSelectedSize, setSelectedSizes, setSelectedSubcategory, setShowCart, setShowQuickMenu, liquidGlassPreview: !productPageOpen, userProfile }} />

      {/* CORPO DA LOJA — DESMONTADO (não só escondido) quando a página de produto
          está aberta. Ao abrir um produto, o site inteiro (catálogo, banners e TODOS
          os observers/imagens dos cards) sai da árvore React = libera banda e CPU
          100% pro card aberto (imagens extras + vídeo carregam rápido, nada do site
          carrega junto). Fechar o produto remonta o home. */}
      {!productPageOpen && (
      <div>

      {/* ── Barra de Benefícios ─────────────────────────────── */}
      <div
        className="home-benefit-bar w-full overflow-x-auto no-scrollbar hidden lg:flex items-center justify-start lg:justify-center border-b"
        style={{ background: 'var(--flux-surface)', borderColor: 'var(--flux-border)', height: '44px' }}
      >
        <div className="flex items-center gap-6 lg:gap-10 px-6 shrink-0">
          {[
            { icon: <Zap size={13} />, label: entregaLabel() },
            { icon: <MapPin size={13} />, label: 'Retire na loja' },
            { icon: <CreditCard size={13} />, label: 'Até 2x no cartão a partir de R$50' },
            { icon: <PixIcon size={13} />, label: '5% OFF no Pix' },
            { icon: <ShieldCheck size={13} />, label: 'Enviamos pra todo Brasil' },
          ].map(({ icon, label }) => (
            <div key={label} className="flex items-center gap-1.5 shrink-0">
              <span style={{ color: label.includes('Pix') ? 'var(--flux-pix)' : 'var(--flux-signal-deep)' }}>{icon}</span>
              <span style={{ color: 'var(--text-secondary)', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>{label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Hero de vídeo da marca no lugar do carrossel (dono, 2026-07-11).
          Pra voltar: <BannerCarousel activeBanners={activeBanners} bannersLoaded={bannersLoaded} isAdmin={isAdmin} onCollectionFilter={setActiveCollectionFilter} /> */}
      {/* Hero com chamada curta sobre o vídeo (autoplay intocado): o cliente
          que chega do anúncio entende a loja e tem pra onde tocar. */}
      <div className="relative">
        <HeroVideo />
        <div className="flux-hero-overlay pointer-events-none">
          <div className="flux-hero-inner">
            <div className="min-w-0">
              <p className="flux-hero-title">Grife masculina em Uberaba</p>
            </div>
            <button
              type="button"
              onClick={() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              data-testid="hero-cta-catalogo"
              className="flux-hero-cta pointer-events-auto"
            >
              Ver catálogo
            </button>
          </div>
        </div>
      </div>

      {/* Peça+preço na 1ª tela mobile (P0.3, ordem 17/12): trilho horizontal
          logo abaixo do hero, só mobile — desktop intacto. Enquanto o
          catálogo não chega, skeleton com a MESMA altura (CLS zero e o boot
          shell do index.html replica esta mesma geometria). */}
      {(() => {
        const emAlta = (products || []).filter(p => p && !p.is_kit && (p.stock || 0) > 0 && p.is_active !== false && !isHighlightExcluded(p))
          .sort((x, y) => (y.featured ? 1 : 0) - (x.featured ? 1 : 0) || (y.sales || 0) - (x.sales || 0))
          .slice(0, 8);
        if (productsLoaded && emAlta.length === 0) return null;
        return (
          <section className="lg:hidden pt-4" data-testid="pecas-em-alta" aria-label="Peças em alta">
            <div className="px-6 flex items-baseline justify-between">
              <h2 className="text-[11px] font-black uppercase tracking-[0.25em] text-zinc-300">Peças em alta</h2>
              <span className="text-[10px] font-bold text-zinc-500">5% OFF no Pix</span>
            </div>
            <div className="mt-3 flex gap-3 overflow-x-auto no-scrollbar px-6 pb-1">
              {emAlta.length === 0
                ? [0, 1, 2].map(i => (
                    <div key={i} aria-hidden="true" className="shrink-0 w-[132px]">
                      <span className="block aspect-[3/4] rounded-2xl bg-zinc-900 border border-white/5 animate-pulse" />
                      <span className="mt-2 block text-[10px] font-black uppercase tracking-wide text-transparent select-none">Peça</span>
                      <span className="block text-[13px] font-black text-transparent select-none">R$ 0,00</span>
                    </div>
                  ))
                : emAlta.map(p => (
                    <button key={p.id} type="button" onClick={() => handleProductClick(p)} className="shrink-0 w-[132px] text-left touch-manipulation active:scale-[0.98] transition-transform">
                      <span className="block aspect-[3/4] rounded-2xl overflow-hidden bg-zinc-900 border border-white/5">
                        <img src={optimizeImage(p.image, 300, 78)} alt={p.name} className="w-full h-full object-cover" loading="lazy" />
                      </span>
                      <span className="mt-2 block text-[10px] font-black uppercase tracking-wide text-zinc-200 truncate">{p.name}</span>
                      <span className="block text-[13px] font-black text-white">{formatBRL(p.promotional_price > 0 && p.promotional_price < p.price ? p.promotional_price : p.price)}</span>
                    </button>
                  ))}
            </div>
          </section>
        );
      })()}

      {/* Faixa de virada de ano (31/12/2026–04/01/2027): hoje aberto com
          entrega no mesmo dia; feriado fechado, volta terça-feira, 05/01.
          Troca sozinha por data (lib/feriado) e some no retorno. */}
      {(() => {
        const estado = estadoFeriado();
        if (estado === 'normal') return null;
        return (
          <section className="flux-natal-wrap" data-testid="faixa-virada">
            <div className="flux-natal">
              <div className="min-w-0 flex-1">
                <p className="flux-natal-eyebrow">Virada na Fluxo</p>
                <p className="flux-natal-text">
                  {estado === 'hoje'
                    ? `Hoje, 31/12, a loja tá aberta e entrega no mesmo dia em Uberaba. No feriado fechamos e voltamos ${RETORNO}.`
                    : `Estamos fechados no feriado e voltamos ${RETORNO}. Pode olhar as peças e chamar no WhatsApp que a gente responde na volta.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                data-testid="faixa-virada-cta"
                className="flux-natal-cta"
              >
                Ver peças
              </button>
            </div>
          </section>
        );
      })()}

      {rotaInvalida && !productPageOpen && (
        <section className="mx-6 lg:mx-auto lg:max-w-[900px] mt-6 rounded-3xl border border-white/10 bg-zinc-950/70 p-6 text-center" style={{ scrollMarginTop: '96px' }} data-testid="rota-invalida">
          <h2 className="text-xl font-black uppercase text-white">Esse link não existe</h2>
          <p className="mt-2 text-[13px] leading-relaxed text-zinc-400">
            O endereço pode estar errado ou ser de uma página que já saiu. A vitrine está logo abaixo — ou chama no WhatsApp que a gente te mostra a peça.
          </p>
          <div className="mt-5 flex flex-col sm:flex-row justify-center gap-2.5">
            <button type="button"
              onClick={() => { setRotaInvalida(null); window.history.replaceState(window.history.state, '', '/'); }}
              className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-full border border-white/25 text-white text-[11px] font-black uppercase tracking-widest hover:bg-white hover:text-zinc-950 active:scale-95 transition-all touch-manipulation">
              Ver a vitrine
            </button>
            <a href={`https://wa.me/${String(config?.whatsapp || '5534984148067').replace(/\D/g, '')}?text=${encodeURIComponent('Olá! Abri um link da Fluxo Outlet e caiu numa página que não existe. Podem me ajudar?')}`}
              target="_blank" rel="noopener noreferrer" data-testid="rota-invalida-whatsapp"
              className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-full border border-[#25D366] text-[#25D366] text-[11px] font-black uppercase tracking-widest active:scale-95 transition-all touch-manipulation">
              Perguntar no WhatsApp
            </a>
          </div>
        </section>
      )}

      {produtoIndisponivel && !productPageOpen && (() => {
        const found = produtoIndisponivel.found;
        const parecidas = (products || [])
          .filter((p) => p && !p.is_kit && (p.stock || 0) > 0 && p.id !== found?.id && !isHighlightExcluded(p))
          .sort((a, b) => {
            const score = (p) => (found && p.subcategory && p.subcategory === found.subcategory ? 2 : 0)
              + (found && p.category === found.category ? 1 : 0) + (p.featured ? 0.5 : 0);
            return score(b) - score(a) || (b.sales || 0) - (a.sales || 0);
          })
          .slice(0, 4);
        const waText = found
          ? `Olá! Vi a peça ${found.name} (SKU ${found.sku || produtoIndisponivel.sku}) no site, mas ela esgotou. Vocês têm parecida ou vai voltar?`
          : `Olá! Abri um link de produto (SKU ${produtoIndisponivel.sku}) da Fluxo Outlet e não achei a peça. Podem me ajudar?`;
        return (
          <section className="mx-6 lg:mx-auto lg:max-w-[900px] mt-6 rounded-3xl border border-white/10 bg-zinc-950/70 p-6 text-center" style={{ scrollMarginTop: '96px' }} data-testid="produto-indisponivel">
            <p className="text-[10px] font-black uppercase tracking-[0.25em] text-zinc-500">Ref. {produtoIndisponivel.sku}</p>
            <h2 className="mt-2 text-xl font-black uppercase text-white">
              {found ? 'Essa peça esgotou' : 'Não achamos essa peça'}
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-zinc-400">
              {found
                ? `${found.name} saiu da vitrine. Dá uma olhada nas parecidas ou chama no WhatsApp que a gente confere se volta.`
                : 'O link pode ser de uma peça que já saiu. Veja as parecidas ou chama no WhatsApp.'}
            </p>
            {parecidas.length > 0 && (
              <div className="mt-5 grid grid-cols-4 gap-2.5">
                {parecidas.map((p) => (
                  <button key={p.id} type="button"
                    onClick={() => { setProdutoIndisponivel(null); handleProductClick(p); }}
                    className="text-left group touch-manipulation">
                    <span className="block aspect-[3/4] rounded-xl overflow-hidden bg-zinc-900 border border-white/5 mb-1.5">
                      <img src={optimizeImage(p.image, 300, 80)} alt={p.name} loading="lazy" className="w-full h-full object-cover" />
                    </span>
                    <span className="block text-[9px] font-black uppercase text-zinc-300 truncate">{p.name}</span>
                    <span className="block text-[10px] font-black text-white">{formatBRL(p.promotional_price || p.price || 0)}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="mt-5 flex flex-col sm:flex-row justify-center gap-2.5">
              <a href={`https://wa.me/${String(config?.whatsapp || '5534984148067').replace(/\D/g, '')}?text=${encodeURIComponent(waText)}`}
                target="_blank" rel="noopener noreferrer" data-testid="indisponivel-whatsapp"
                className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-full border border-[#25D366] text-[#25D366] text-[11px] font-black uppercase tracking-widest active:scale-95 transition-all touch-manipulation">
                Perguntar no WhatsApp
              </a>
              <button type="button" onClick={() => setProdutoIndisponivel(null)}
                className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-full border border-white/25 text-white text-[11px] font-black uppercase tracking-widest hover:bg-white hover:text-zinc-950 active:scale-95 transition-all touch-manipulation">
                Ver a vitrine
              </button>
            </div>
          </section>
        );
      })()}

      <CatalogMain {...{ resetCatalog, activeCollectionFilter, availableBrands, availableColors, availableSizes, availableSubcategories, bumpOffers, catRailRef, categories, config, currentPage, filteredProducts, handleProductClick, isDesktopViewport, quickAddToCart, kitsOnly, midBanner, navigateToSubcategory, noveltyMode, onCatRailScroll, paginatedProducts, prefersReducedMotion, priceRange, products, productsLoaded, ratingsMap, recentlyViewedProducts, searchActive, searchIntent, searchQuery, selectedBrand, selectedCategory, selectedColor, selectedProduct, selectedSize, selectedSubcategory, selectionSkus, setActiveCollectionFilter, setCurrentPage, setDrawerTab, setKitsOnly, setNoveltyMode, setPriceRange, setRatingsMap, setSearchQuery, setSelectedBrand, setSelectedCategory, setSelectedColor, setSelectedProduct, setSelectedSize, setSelectedSizes, setSelectedSubcategory, setSelectionSkus, setShowUserDrawer, setSortMode, showToast, sortMode, sortedProducts, totalPages, userProfile }} />

      {/* ── BLOCO DE CONFIANÇA — loja real e local (reforço antes do rodapé) ── */}
      <TrustBadges {...{ config }} />

      {/* Footer também com fundo sólido (era zinc-900/50 translúcido — mesma causa de flicker no Android) */}
      <StoreFooter {...{ accountToken, config, handleSearchMyOrders, handleSecretDoubleTap, setInfoPage, setShowMyOrders }} />
      </div>
      )}
      {/* /CORPO DA LOJA */}

      {showAdminLogin && (
        <div className="fixed inset-0 z-[300] bg-black/95 backdrop-blur-xl flex items-center justify-center p-6 animate-in">
          <form onSubmit={handleLoginSubmit} className="bg-zinc-950 border border-white/10 rounded-[40px] p-8 w-full max-w-sm space-y-6 shadow-[0_20px_60px_rgba(0,0,0,0.8)] relative">
            <button type="button" onClick={() => setShowAdminLogin(false)} className="absolute top-6 right-6 text-zinc-600 hover:text-white touch-manipulation"><X size={18}/></button>
            
            <div className="text-center space-y-2 mt-2">
              <div className="w-16 h-16 bg-zinc-900 border border-white/5 rounded-[20px] flex items-center justify-center mx-auto mb-6 text-emerald-500 shadow-xl"><ShieldCheck size={32}/></div>
              <h2 className="text-2xl font-black uppercase text-white tracking-tighter">Acesso Restrito</h2>
              <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-widest">Painel Operacional Tático</p>
            </div>

            <div className="space-y-4 mt-8">
              <div className="space-y-1">
                <label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">Email</label>
                <div className="relative">
                  <User className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-600" size={16} />
                  <input required type="email" placeholder="seuemail@exemplo.com" autoComplete="email" value={loginUser} onChange={(e) => setLoginUser(e.target.value)} data-testid="input-admin-email" className="w-full bg-zinc-900 border border-white/5 py-4 pl-12 pr-6 rounded-2xl text-[16px] font-bold text-white outline-none focus:border-emerald-500/50 shadow-inner client-input" />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">Senha</label>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-600" size={16} />
                  <input required type="password" placeholder="••••••••" autoComplete="current-password" value={loginPass} onChange={(e) => setLoginPass(e.target.value)} data-testid="input-admin-password" className="w-full bg-zinc-900 border border-white/5 py-4 pl-12 pr-6 rounded-2xl text-[16px] font-bold text-white outline-none focus:border-emerald-500/50 shadow-inner client-input" />
                </div>
              </div>
            </div>

            <button type="submit" disabled={loginLoading} data-testid="btn-admin-login" className="w-full py-5 mt-4 bg-emerald-500 text-zinc-950 rounded-2xl font-black text-[11px] uppercase tracking-widest active:scale-95 flex justify-center items-center gap-2 shadow-[0_10px_30px_rgba(16,185,129,0.2)] transition-transform touch-manipulation disabled:opacity-60">
              {loginLoading ? 'Autenticando...' : <>Autenticar <ChevronRight size={14}/></>}
            </button>
          </form>
        </div>
      )}

      {selectedProduct && selectedProduct.is_kit && (
        <ProductVideoPip key={`pip-kit-${selectedProduct.id}`} src={selectedProduct.video_url} poster={selectedProduct.image} />
      )}
      {selectedProduct && selectedProduct.is_kit && (
        <KitModal
          kit={selectedProduct}
          products={products}
          kitItemsByKit={kitItemsByKit}
          cart={cart}
          setCart={setCart}
          confirmarAdicaoSacola={confirmarAdicaoSacola}
          setZoomImage={setZoomImage}
          showToast={showToast}
          onClose={() => { setSelectedProduct(null); setSelectedSizes({}); }}
        />
      )}

      <ProductPageOverlay {...{ activeProductImage, bumpOffers, config, handleCommitToCart, handleShareProduct, handleSizeSelect, kitItemsByKit, productSwipeRef, products, ratingsMap, selectedProduct, selectedSizes, setActiveCollectionFilter, setActiveProductImage, setDrawerTab, setRatingsMap, setSelectedCategory, setSelectedProduct, setSelectedSizes, setSelectedSubcategory, setShowSizeGuide, setShowUserDrawer, setStockAlertTarget, setZoomImage, showToast, userProfile }} />

      {/* Modal "Avise-me quando voltar" (estoque) */}
      <StockAlertModal target={stockAlertTarget} onClose={() => setStockAlertTarget(null)} showToast={showToast} whatsapp={config?.whatsapp} />

      {/* Guia de medidas (página do produto) */}
      {showSizeGuide && selectedProduct && (
        <SizeGuideModal product={selectedProduct} whatsapp={config?.whatsapp} onClose={() => setShowSizeGuide(false)} />
      )}

      {/* Páginas institucionais do rodapé (Sobre / Trocas / Privacidade) */}
      <InfoModal page={infoPage} config={config} onClose={() => setInfoPage(null)} />

      {/* BARRA FLUTUANTE DA SACOLA */}
      {cart.length > 0 && !showCart && !toast?.sacola && !productPageOpen && (
        <div
          className="fixed bottom-0 left-0 right-0 z-[90] pt-3 md:left-auto md:right-6 md:bottom-6 md:w-auto md:pt-0 pointer-events-none"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)', paddingLeft: '1rem', paddingRight: '1rem' }}
        >
          <button
            onClick={() => setShowCart(true)}
            className="pointer-events-auto w-full md:w-auto flex items-center justify-between md:justify-start gap-4 bg-gunmetal text-white border border-[var(--flux-border)] px-5 py-4 md:px-6 md:py-4 rounded-2xl shadow-[0_8px_32px_rgba(0,0,0,0.5)] touch-manipulation active:scale-95 transition-transform"
          >
            <div className="flex items-center gap-3">
              <div className="relative">
                <ShoppingBag size={22} strokeWidth={2.5} className="text-flux" />
                <span className="absolute -top-2 -right-2 bg-flux text-flux-ink text-[9px] font-black w-4 h-4 rounded-full flex items-center justify-center">
                  {cart.reduce((a, i) => a + i.quantity, 0)}
                </span>
              </div>
              <div className="flex flex-col items-start leading-tight">
                <span className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Ver Sacola</span>
                <span className="text-[11px] font-black text-white">{formatBRL(subtotal)}</span>
              </div>
            </div>
            <ChevronRight size={18} strokeWidth={3} className="md:hidden text-zinc-500" />
          </button>
        </div>
      )}

      {/* BOTÃO FLUTUANTE DE WHATSAPP — discreto, some quando uma camada de
          compra está aberta e sobe acima da barra da sacola no mobile pra
          nunca cobrir o CTA dela. */}
      {!productPageOpen && !showCart && !showLeadModal && !toast?.sacola && (
        <a
          href={`https://wa.me/${String(config?.whatsapp || '5534984148067').replace(/\D/g, '')}?text=${encodeURIComponent('Olá! Vim pelo site da Fluxo Outlet e quero ajuda pra escolher uma peça.')}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Falar com a Fluxo Outlet no WhatsApp"
          data-testid="whatsapp-flutuante"
          onClick={() => { try { emitSignal('whatsapp_flutuante', {}); } catch {} }}
          className={`flux-wa-float ${cart.length > 0 ? 'bottom-[104px] md:bottom-[104px]' : 'bottom-5 md:bottom-6'}`}
          style={{ marginBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="#25D366" aria-hidden="true">
            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
          </svg>
        </a>
      )}

      {/* LIGHTBOX — Zoom em tela cheia */}
      {zoomImage && (
        <div
          className="fixed inset-x-0 z-[300] bg-black/95 backdrop-blur-xl flex items-center justify-center animate-in p-4 overflow-hidden"
          style={viewportOverlayStyle}
          onClick={() => setZoomImage(null)}
        >
          <button
            onClick={(e) => { e.stopPropagation(); setZoomImage(null); }}
            className="absolute top-6 right-6 text-white bg-white/10 backdrop-blur-md rounded-full p-3 touch-manipulation border border-white/20 active:scale-90 transition-transform z-10"
            aria-label="Fechar"
          >
            <X size={20}/>
          </button>
          <img
            src={optimizeImage(zoomImage, 2000, 92)}
            alt="Visualização ampliada"
            className="max-w-full max-h-full object-contain rounded-3xl shadow-[0_20px_80px_rgba(0,0,0,0.6)] animate-in"
            onClick={(e) => e.stopPropagation()}
          />
          <div className="absolute bottom-8 left-1/2 -translate-x-1/2 text-[9px] font-black text-white/60 uppercase tracking-widest">
            Toque fora para fechar
          </div>
        </div>
      )}

      <CartOverlay {...{ aplicarCupom, cart, cupomAtivo, cupomDiscount, cupomInput, hasOfferInCart, pixDiscount, products, removerCupom, setActiveProductImage, setCart, setCupomInput, setSelectedProduct, setSelectedSizes, setShowCart, setShowLeadModal, showCart, showToast, subtotal, totalComPix, viewportOverlayStyle }} />

      {/* Pop-up de boas-vindas com cupom (bloco: mobile, 1ª visita) */}
      <WelcomeCoupon
        aberto={showWelcome}
        cupom="NOVOFLUXO5"
        onFechar={() => setShowWelcome(false)}
        onQueroCupom={() => {
          interacaoElemento('cupom_boas_vindas');
          setShowWelcome(false);
          // Sem catraca: um toque e o cupom fica ativo (persistido) — aplica
          // sozinho quando a sacola montar. Cadastro saiu da frente (3,7%!).
          aplicarCupom('NOVOFLUXO5');
        }}
      />

      <LeadModalOverlay {...{ cart, checkoutOrderNumber, checkoutPaymentNotice, checkoutSuccess, contactError: checkoutContactError, contactStep: checkoutContactStep, currentLead, finalizeMode, handleFinalize, isLoading, paymentGate: paymentGateProps, storeWhatsapp: config?.whatsapp, onCloseModal: closeLeadModal, onCloseSuccess: () => { if (!checkoutPaymentNotice) setCart([]); setCheckoutPaymentNotice(null); }, onContactCancel: () => { setCheckoutContactStep(false); setCheckoutContactError(null); }, onContactSubmit: handleContactSubmit, setCheckoutSuccess, setCurrentLead, setShowLeadModal, showLeadModal, showToast, totalCheio: Math.max(0, subtotal - cupomDiscount), totalPix: totalComPix, viewportOverlayStyle, whatsappLink }} />

      <ConfirmLinkOverlay
        linkToken={confirmLinkToken}
        storeWhatsapp={config?.whatsapp}
        viewportOverlayStyle={viewportOverlayStyle}
        onClose={closeConfirmLink}
        onConfirmed={() => {
          // Confirmou neste aparelho: perfil local já reflete, sem
          // esperar o próximo fetch do gate.
          const token = getSessionToken();
          if (token) {
            fetchAccountProfile(token)
              .then((data) => { if (data?.profile) setAccountProfile(data.profile); })
              .catch(() => {});
          }
        }}
      />

      <MyOrdersOverlay {...{ accountToken, myOrdersResults, onResumePayment: handleResumePayment, resumingOrder, setAuthForm, setAuthMode, setDrawerTab, setMyOrdersPhone, setMyOrdersResults, setShowMyOrders, setShowUserDrawer, showMyOrders, userProfile, viewportOverlayStyle }} />
      <PaymentReceiptOverlay receipt={paymentReceipt} onClose={() => setPaymentReceipt(null)} onTrackOrder={() => { setPaymentReceipt(null); if (getSessionToken()) setShowMyOrders(true); handleSearchMyOrders(); }} storeWhatsapp={config?.whatsapp} viewportOverlayStyle={viewportOverlayStyle} />

      <UserDrawerOverlay {...{ accountProfile, accountToken, authForm, onAccountVerified: (data) => setAccountProfile(data?.profile || { ...(accountProfile || {}), phone_verified_at: data?.phone_verified_at || new Date().toISOString() }), onResumePayment: handleResumePayment, onWhatsappRecovered: (data) => { entrarNaConta(data); setRecoveryToShow(data.recovery); showToast('Senha redefinida!', 'success'); }, resumingOrder, authLoading, authMode, config, drawerTab, handleAuthSubmit, handleSearchMyOrders, myOrdersLoading, myOrdersResults, recoveryToShow, sairDaConta, saveUserProfile, setAuthForm, setAuthMode, setCurrentLead, setDrawerTab, setMyOrdersPhone, setMyOrdersResults, setRecoveryToShow, setShowUserDrawer, showToast, showUserDrawer, userProfile, viewportOverlayStyle, viewportPanelMaxHeight }} />

      {/* ── Quick Menu Drawer ── */}
      <QuickMenuOverlay {...{ resetCatalog, categories, categorySizesMap, config, expandedSizeCategory, handleOpenUserDrawer, kitsOnly, noveltyMode, products, searchQuery, selectedBrand, selectedCategory, selectedSize, setExpandedSizeCategory, setKitsOnly, setNoveltyMode, setSearchQuery, setSelectedBrand, setSelectedCategory, setSelectedSize, setSelectedSubcategory, setShowQuickMenu, setShowSizeFilter, showQuickMenu, showSizeFilter }} />

      <GlobalStyles />
    </div>
  );
}

export default App;
// Force redeploy Thu Apr 23 13:43:02 EDT 2026
