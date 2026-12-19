import AutoScrollGallery from './AutoScrollGallery';
import OfferCountdown from './OfferCountdown';
import PixIcon from './PixIcon';
import ProductImage from './ProductImage';
import React from 'react';
import StarRatingInline from './StarRatingInline';
import SubBanner from './SubBanner';
import WaterRippleFX from './WaterRippleFX';
import LiquidMetalCheckoutButton from './LiquidMetalCheckoutButton';
import { ArrowRight, ChevronLeft, CreditCard, Eye, Flame, Package, Plus, Search, SlidersHorizontal, X, Zap } from 'lucide-react';
import SearchDropBar from './SearchDropBar';
import { CAMPAIGN_LABELS, OFFER_CAMPAIGNS, isOfferLive, offerCampaign, offerEndsAt, offerPercent, offerPrice } from '../lib/offers';
import { PRICE_RANGES, brandOf, brandOfSubcategory, colorDot, pluralCat } from '../lib/catalogUi';
import { emitSignal } from '../lib/leadSignals';
import { trackEvent } from '../lib/metaPixel';
import { formatBRL } from '../lib/format';
import { getCatImgData, optimizeImage } from '../lib/images';
import { hasMyNumber, marcarMeuNumeroExposto } from '../lib/mySize';
import { estaNaMira, getProductRecencyTimestamp } from '../lib/intentEngine';
import { AnimatePresence, motion } from 'framer-motion';
import { isLowEndDevice } from '../lib/deviceTier';
import { isHighlightExcluded } from '../lib/highlights';
import { buildSearchSuggestions } from '../lib/search';

// Extraído do App.jsx (verbatim) — recebe estado/handlers do App por props.
const CatalogMain = ({
  resetCatalog,
  activeCollectionFilter,
  availableBrands,
  availableColors,
  availableSizes,
  availableSubcategories,
  bumpOffers,
  catRailRef,
  categories,
  config,
  currentPage,
  filteredProducts,
  handleProductClick,
  isDesktopViewport,
  kitsOnly,
  midBanner,
  navigateToSubcategory,
  noveltyMode,
  onCatRailScroll,
  paginatedProducts,
  prefersReducedMotion,
  priceRange,
  products,
  productsLoaded,
  quickAddToCart,
  ratingsMap,
  recentlyViewedProducts,
  searchActive,
  searchIntent,
  searchQuery,
  selectedBrand,
  selectedCategory,
  selectedColor,
  selectedProduct,
  selectedSize,
  selectedSubcategory,
  selectionSkus,
  setActiveCollectionFilter,
  setCurrentPage,
  setDrawerTab,
  setKitsOnly,
  setNoveltyMode,
  setPriceRange,
  setRatingsMap,
  setSearchQuery,
  setSelectedBrand,
  setSelectedCategory,
  setSelectedColor,
  setSelectedProduct,
  setSelectedSize,
  setSelectedSizes,
  setSelectedSubcategory,
  setSelectionSkus,
  setShowUserDrawer,
  setSortMode,
  showToast,
  sortMode,
  sortedProducts,
  totalPages,
  userProfile,
}) => {
  // DOCK DA BUSCA: ao focar, as seções entre a barra e a grade somem e a
  // barra ancora sob o header — os cards (FLIP) sobem fisicamente até ela.
  const [searchFocused, setSearchFocused] = React.useState(false);
  // LINK FILTRADO (18/12, cobrança da Vitoria): abrir ?categoria=BERMUDA&
  // tamanho=44 pousava direto na grade, PASSANDO por cima dos chips
  // "Você está vendo: BERMUDAS · Tam 44" — filtro certo, marcação invisível,
  // parecia link quebrado. Agora a entrada por URL pousa nos chips ativos
  // (depois do scroll do App pra grade, que continua valendo pras trocas
  // dentro da página), com as peças logo abaixo na mesma tela.
  const _deepLinkFilterScrolled = React.useRef(false);
  React.useEffect(() => {
    if (_deepLinkFilterScrolled.current || !productsLoaded) return;
    const sp = new URLSearchParams(window.location.search);
    if (!['categoria', 'tamanho', 'marca', 'sub', 'busca', 'kits'].some(k => sp.has(k))) return;
    _deepLinkFilterScrolled.current = true;
    const t = setTimeout(() => {
      document.getElementById('active-filters-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 700);
    return () => clearTimeout(t);
  }, [productsLoaded]);
  const searchBlurTimer = React.useRef(null);
  const handleSearchFocus = () => {
    if (searchBlurTimer.current) clearTimeout(searchBlurTimer.current);
    setSearchFocused(true);
    // SEM scrollIntoView: rolar a página enquanto o teclado abre bugava a
    // tela. O toque não move nada — a mesa limpa (FLIP) acontece no lugar.
  };
  const handleSearchBlur = () => {
    // blur dispara ANTES do toque num card: restaurar as seções na hora
    // empurraria o card debaixo do dedo (misclick). 350ms deixa o toque pousar.
    searchBlurTimer.current = setTimeout(() => setSearchFocused(false), 350);
  };
  // SUGESTÕES PREDITIVAS (passo 2 atrito 18/12): enquanto digita, painel
  // agrupado Marcas/Peças tolerante a erro ("pradda" -> Prada). Deriva do
  // catálogo já carregado (lib/search), sem chamada nova. Toque aplica a
  // query certa e leva à grade; Esc/blur fecha; setas+Enter navegam.
  const [suggestDismissedFor, setSuggestDismissedFor] = React.useState(null);
  const [activeSuggest, setActiveSuggest] = React.useState(-1);
  React.useEffect(() => { setActiveSuggest(-1); }, [searchQuery]);
  const suggestions = React.useMemo(
    () => (searchFocused ? buildSearchSuggestions(products, searchQuery) : { brands: [], pieces: [] }),
    [searchFocused, products, searchQuery]
  );
  const suggestItems = [
    ...suggestions.brands.map(s => ({ ...s, group: 'Marcas' })),
    ...suggestions.pieces.map(s => ({ ...s, group: 'Peças' })),
  ];
  const suggestOpen = searchFocused && suggestDismissedFor !== searchQuery && suggestItems.length > 0;
  const applySuggestion = (item) => {
    if (!item) return;
    try { emitSignal('busca_sugestao', { meta: { label: item.label, kind: item.kind, termo: searchQuery } }); } catch {}
    // Filtro velho (categoria/modelo) brigando com a sugestão zeraria a grade.
    setSelectedCategory('TODOS'); setSelectedSubcategory('TODOS');
    setSelectedBrand(item.kind === 'marca' ? item.label : 'TODOS');
    if (item.kind === 'kit') { setSearchQuery(''); setKitsOnly(true); }
    else { setKitsOnly(false); setSearchQuery(item.apply); }
    setSuggestDismissedFor(item.apply || '');
    setCurrentPage(1);
    document.getElementById('search-input')?.blur();
    setSearchFocused(false);
    setTimeout(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
  };
  const handleSearchKeyDown = (e) => {
    if (e.key === 'Escape' && suggestOpen) { e.preventDefault(); setSuggestDismissedFor(searchQuery); return; }
    if (suggestOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      setActiveSuggest(i => (i + dir + suggestItems.length) % suggestItems.length);
      return;
    }
    if (e.key === 'Enter') {
      if (suggestOpen && activeSuggest >= 0) { applySuggestion(suggestItems[activeSuggest]); return; }
      e.currentTarget.blur();
      setTimeout(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    }
  };
  // A BARRA-GOTA (SearchDropBar): qualquer toque faz a barra tremer gelatina.
  const dropletRef = React.useRef(null);
  // BUSCA IMERSIVA: focado OU com query ativa, a página limpa tudo — sobra a
  // barra + "Produtos Disponíveis" + grade COMPLETA (sem paginação). Com o
  // catálogo inteiro montado, digitar só REMOVE cards (fade) e reordena os
  // sobreviventes (FLIP flutuando pra cima) — nenhum card "surge" do nada.
  const searchMode = searchFocused || searchActive;
  // Cap de segurança: aparelho fraco não monta o catálogo inteiro de uma vez.
  // Acima do cap um match poderia "surgir" ao digitar — com o catálogo atual
  // (dezenas de peças) o cap raramente ativa.
  const searchGridCap = isLowEndDevice() ? 40 : 120;
  const gridProducts = searchMode ? (sortedProducts || []).slice(0, searchGridCap) : paginatedProducts;
  // SHEET DE FILTROS MOBILE (passo 3 atrito 18/12): as 4-5 barras empilhadas
  // saem do caminho da grade no mobile e viram uma folha única (categoria/
  // marca/tamanho/cor/preço/modelo/ordenar) com contagem por opção. A escolha
  // é RASCUNHO: só aplica no "Ver X peças" (X = contagem real da combinação,
  // facetada dos produtos já carregados); Limpar zera o rascunho. Desktop
  // mantém o painel de barras como estava. Tiles de categoria ficam: são a
  // vitrine de 1 fileira, não barra de filtro.
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [draft, setDraft] = React.useState(null);
  const [dragY, setDragY] = React.useState(0);
  const sheetRef = React.useRef(null);
  const filtersBtnRef = React.useRef(null);
  const dragRef = React.useRef(null);
  const activeFilterCount = [
    kitsOnly || selectedCategory !== 'TODOS',
    selectedSubcategory !== 'TODOS',
    selectedBrand !== 'TODOS',
    !!selectedSize && selectedSize !== 'TODOS',
    selectedColor !== 'TODOS',
    priceRange !== 'TODOS',
    sortMode !== 'relevancia',
  ].filter(Boolean).length;
  const openSheet = () => {
    setDraft({
      cat: kitsOnly ? '__KITS__' : selectedCategory,
      sub: selectedSubcategory,
      brand: selectedBrand,
      size: selectedSize || 'TODOS',
      color: selectedColor,
      price: priceRange,
      sort: sortMode,
    });
    setDragY(0);
    setSheetOpen(true);
  };
  const closeSheet = () => {
    setSheetOpen(false);
    setTimeout(() => filtersBtnRef.current?.focus(), 60);
  };
  React.useEffect(() => {
    if (!sheetOpen) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => sheetRef.current?.querySelector('[data-testid="sheet-close"]')?.focus(), 80);
    return () => { document.body.style.overflow = prevOverflow; clearTimeout(t); };
  }, [sheetOpen]);
  const sheetPool = React.useMemo(
    () => (products || []).filter(p => !p.is_kit && p.is_active !== false && (p.stock || 0) > 0),
    [products]
  );
  const kitsCount = React.useMemo(
    () => (products || []).filter(p => p.is_kit && p.is_active !== false).length,
    [products]
  );
  const effPriceOf = (p) => (isOfferLive(p) ? offerPrice(p)
    : ((p.promotional_price > 0 && p.promotional_price < p.price) ? p.promotional_price : (p.price || 0)));
  const matchesDraft = (p, d, except) => {
    if (except !== 'cat' && d.cat !== 'TODOS' && d.cat !== '__KITS__' && p.category !== d.cat) return false;
    if (except !== 'brand' && d.brand !== 'TODOS' && brandOf(p) !== d.brand) return false;
    if (except !== 'sub' && d.sub !== 'TODOS' && (p.subcategory || '').toUpperCase() !== d.sub) return false;
    if (except !== 'size' && d.size !== 'TODOS' && !(Array.isArray(p.sizes) && p.sizes.some(s => {
      const sName = String((typeof s === 'string' ? s : s.size) || '').trim().toUpperCase();
      const sStock = typeof s === 'string' ? (p.stock || 0) : Number(s.stock || 0);
      return sName === d.size && sStock > 0;
    }))) return false;
    if (except !== 'color' && d.color !== 'TODOS'
      && String(p.color || '').toLowerCase() !== d.color
      && !(Array.isArray(p.secondary_colors) && p.secondary_colors.some(c => String(c || '').toLowerCase() === d.color))) return false;
    if (except !== 'price' && d.price !== 'TODOS') {
      const r = PRICE_RANGES.find(x => x.key === d.price);
      if (r) {
        const eff = effPriceOf(p);
        if (r.min != null && eff < r.min) return false;
        if (r.max != null && eff > r.max) return false;
      }
    }
    return true;
  };
  // Opções + contagem facetada (cada dimensão conta contra as OUTRAS
  // escolhas do rascunho — o número no chip é a grade que abre ao tocar).
  const sheetFacets = React.useMemo(() => {
    if (!draft) return null;
    const countWhere = (except, pred) => sheetPool.filter(p => matchesDraft(p, draft, except) && pred(p)).length;
    const tally = (except, valuesOf) => {
      const map = new Map();
      sheetPool.forEach(p => {
        if (!matchesDraft(p, draft, except)) return;
        valuesOf(p).forEach(v => { if (v) map.set(v, (map.get(v) || 0) + 1); });
      });
      return map;
    };
    const byCount = (map) => [...map.entries()].map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
    const SIZE_ORDER = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XXG'];
    const sizeRank = (s) => {
      const i = SIZE_ORDER.indexOf(s);
      if (i >= 0) return i;
      const n = parseInt(s, 10);
      return Number.isFinite(n) ? 100 + n : 500;
    };
    const realCats = (categories || []).filter(c => c !== 'TODOS');
    return {
      total: draft.cat === '__KITS__' ? kitsCount : sheetPool.filter(p => matchesDraft(p, draft, null)).length,
      cats: [
        { value: 'TODOS', label: 'Todas', count: countWhere('cat', () => true) },
        ...realCats.map(c => ({ value: c, label: pluralCat(c), count: countWhere('cat', p => p.category === c) })),
        ...(kitsCount > 0 ? [{ value: '__KITS__', label: 'Kits', count: kitsCount }] : []),
      ],
      brands: [
        { value: 'TODOS', label: 'Todas', count: countWhere('brand', () => true) },
        ...byCount(tally('brand', p => [brandOf(p)])).map(o => ({ ...o, label: o.value })),
      ],
      sizes: [
        { value: 'TODOS', label: 'Todos', count: countWhere('size', () => true) },
        ...[...tally('size', p => [...new Set((p.sizes || []).filter(s => {
          const sStock = typeof s === 'string' ? (p.stock || 0) : Number(s.stock || 0);
          return sStock > 0;
        }).map(s => String((typeof s === 'string' ? s : s.size) || '').trim().toUpperCase()))]).entries()]
          .map(([value, count]) => ({ value, label: value, count }))
          .sort((a, b) => sizeRank(a.value) - sizeRank(b.value) || a.value.localeCompare(b.value)),
      ],
      colors: [
        { value: 'TODOS', label: 'Todas', count: countWhere('color', () => true) },
        ...byCount(tally('color', p => [...new Set([
          String(p.color || '').toLowerCase(),
          ...(Array.isArray(p.secondary_colors) ? p.secondary_colors.map(c => String(c || '').toLowerCase()) : []),
        ])])).map(o => ({ ...o, label: o.value, dot: colorDot(o.value) })),
      ],
      prices: [
        { value: 'TODOS', label: 'Todos', count: countWhere('price', () => true) },
        ...PRICE_RANGES.map(r => ({
          value: r.key, label: r.label,
          count: countWhere('price', p => {
            const eff = effPriceOf(p);
            return (r.min == null || eff >= r.min) && (r.max == null || eff <= r.max);
          }),
        })),
      ],
      models: draft.cat !== 'TODOS' && draft.cat !== '__KITS__'
        ? [
          { value: 'TODOS', label: 'Todos', count: countWhere('sub', () => true) },
          ...byCount(tally('sub', p => {
            const sub = (p.subcategory || '').toString().trim().toUpperCase();
            return sub && !brandOfSubcategory(sub) ? [sub] : [];
          })).map(o => ({ ...o, label: o.value })),
        ]
        : [],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, sheetPool, kitsCount, categories]);
  // Escolha que deixou de existir na nova combinação (ex.: marca sem peça na
  // categoria nova) cai sozinha — filtro invisível prendendo a grade, nunca.
  React.useEffect(() => {
    if (!draft || !sheetFacets || draft.cat === '__KITS__') return;
    const patch = {};
    if (draft.brand !== 'TODOS' && !sheetFacets.brands.some(o => o.value === draft.brand)) patch.brand = 'TODOS';
    if (draft.size !== 'TODOS' && !sheetFacets.sizes.some(o => o.value === draft.size)) patch.size = 'TODOS';
    if (draft.color !== 'TODOS' && !sheetFacets.colors.some(o => o.value === draft.color)) patch.color = 'TODOS';
    if (draft.sub !== 'TODOS' && !sheetFacets.models.some(o => o.value === draft.sub)) patch.sub = 'TODOS';
    if (Object.keys(patch).length > 0) setDraft(d => ({ ...d, ...patch }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetFacets]);
  const applySheet = () => {
    if (!draft) return;
    const d = draft;
    try { emitSignal('filtros_sheet_aplicar', { meta: { cat: d.cat, brand: d.brand, size: d.size, color: d.color, price: d.price, sort: d.sort } }); } catch {}
    if (d.cat === '__KITS__') {
      setKitsOnly(true);
      setSelectedCategory('TODOS'); setSelectedSubcategory('TODOS'); setSelectedBrand('TODOS');
      setSelectedSize('TODOS'); setSelectedColor('TODOS'); setPriceRange('TODOS');
      setSortMode(d.sort);
    } else {
      setKitsOnly(false);
      const catChanged = d.cat !== selectedCategory;
      setSelectedCategory(d.cat);
      setSelectedBrand(d.brand);
      setSortMode(d.sort);
      // Trocar de categoria dispara no App a limpeza de modelo/cor/preço —
      // reaplica essas (e o tamanho, validado contra categoria+modelo) logo
      // depois, senão o Aplicar perderia metade da combinação.
      const rest = () => {
        setSelectedSubcategory(d.sub); setSelectedSize(d.size);
        setSelectedColor(d.color); setPriceRange(d.price);
      };
      if (catChanged) setTimeout(rest, 90); else rest();
    }
    setCurrentPage(1);
    closeSheet();
    setTimeout(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 180);
  };
  const clearDraft = () => setDraft({ cat: 'TODOS', sub: 'TODOS', brand: 'TODOS', size: 'TODOS', color: 'TODOS', price: 'TODOS', sort: 'relevancia' });
  const sheetKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
    if (e.key !== 'Tab' || !sheetRef.current) return;
    const focusables = [...sheetRef.current.querySelectorAll('button:not([disabled])')];
    if (focusables.length === 0) return;
    const first = focusables[0]; const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  const renderSheetSection = (title, key, options, value, onPick) => (
    <div data-sheet-section={key}>
      <p className="text-[10px] font-black uppercase tracking-[0.28em] text-zinc-400 mb-2.5">{title}</p>
      <div className="flex flex-wrap gap-2">
        {options.map(o => {
          const active = value === o.value;
          return (
            <button key={o.value} type="button" aria-pressed={active}
              data-testid={`sheet-opt-${key}-${o.value}`}
              onClick={() => onPick(active && o.value !== 'TODOS' ? 'TODOS' : o.value)}
              className={`flux-chip min-h-[44px] ${active ? 'flux-chip--active' : ''}`}>
              {o.dot !== undefined && o.value !== 'TODOS' && (
                <span className="w-2.5 h-2.5 rounded-full border border-white/20 shrink-0" style={o.dot ? { background: o.dot } : { background: 'conic-gradient(from 0deg,#f87171,#fbbf24,#34d399,#60a5fa,#c084fc,#f87171)' }} />
              )}
              {o.label} <span className="opacity-50">{o.count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
  // GRADE COM RITMO EDITORIAL + PAGINACAO DE VERDADE (correcao 18/12):
  // a dona pediu mudar a ORDEM da grade, nao trocar paginacao por pagina
  // infinita. Mobile home limpa: cada pagina tem 20 pecas em dois blocos
  // de 10, com ofertas/destaque/kits/novidades entre eles e sub-banner
  // depois do bloco 2; embaixo, paginacao numerada anterior/proxima (a
  // mesma do desktop/filtrado, currentPage/totalPages do App, URL
  // /paginaN). Filtro/busca reseta pra pagina 1 no App. Desktop intacto:
  // vitrines so na pagina 1, grade paginada de 20.
  const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && !searchFocused;
  const editorialMobile = !isDesktopViewport && isDefaultView && !searchMode;
  const BLOCO = 10;
  const editorialProducts = editorialMobile ? (paginatedProducts || []) : [];
  // GRADE VIVA só em touch — no desktop transform persistente borra a imagem.
  const gradeViva = !isDesktopViewport && !prefersReducedMotion;
  // Título do card (auditoria 2026-12-16): 36 de 75 nomes se repetem entre peças
  // diferentes ("Camisa premium" x várias). Quando o nome repete no catálogo
  // ativo, o card mostra marca (subcategory) + cor pra cliente distinguir sem
  // abrir. Nome único fica como está. Mesmo texto vai pro alt da foto.
  const nameCounts = React.useMemo(() => {
    const map = new Map();
    (products || []).forEach((p) => {
      if (p.is_active === false) return;
      const k = String(p.name || '').trim().toLowerCase();
      if (k) map.set(k, (map.get(k) || 0) + 1);
    });
    return map;
  }, [products]);
  // NOVIDADES: peças mais recentes do catálogo (created_at, senão id) com
  // estoque — alimentam a seção Novidades e o selo NOVO no card da grade.
  const newestProducts = React.useMemo(() => (products || [])
    .filter(p => !p.is_kit && p.is_active !== false && (p.stock || 0) > 0 && !isHighlightExcluded(p))
    .sort((a, b) => getProductRecencyTimestamp(b) - getProductRecencyTimestamp(a) || (Number(b.id) || 0) - (Number(a.id) || 0))
    .slice(0, 10), [products]);
  const newestIds = React.useMemo(() => new Set(newestProducts.map(p => p.id)), [newestProducts]);

  // Beco sem saida vira venda: sugestoes tocaveis + WhatsApp ja com o termo
  // buscado + limpar filtros. Antes era so "nenhum produto encontrado".
  const renderEmptyState = () => {
    const termo = String(searchQuery || '').trim();
    const waText = termo
      ? `Olá! Procurei por "${termo}" no site da Fluxo Outlet e não achei. Vocês têm algo parecido?`
      : 'Olá! Estava vendo o site da Fluxo Outlet e não achei o que procurava. Podem me ajudar?';
    const limpar = () => resetCatalog({ scrollTop: false });
    const sugerir = (t) => { setKitsOnly(false); setSearchQuery(t); setTimeout(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350); };
    return (
      <div className="text-center py-14 animate-in px-2" data-testid="empty-state">
        <Package size={44} className="mx-auto mb-4 text-zinc-600" />
        <h3 className="font-black uppercase text-sm tracking-widest text-zinc-300">
          {termo ? `Não achamos "${termo}"` : 'Nenhum produto encontrado'}
        </h3>
        <p className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
          Pode ter esgotado — chama no WhatsApp que a gente confere na loja e te mostra parecidas.
        </p>
        <div className="flex flex-wrap justify-center gap-2 mt-5">
          {['Lacoste', 'Prada', 'Boss', 'Calça jogador'].map((t) => (
            <button key={t} type="button" onClick={() => sugerir(t)}
              className="min-h-[44px] px-4 rounded-full border border-white/20 text-white text-[10px] font-black uppercase tracking-widest hover:bg-white hover:text-zinc-950 active:scale-95 transition-all touch-manipulation">
              {t}
            </button>
          ))}
          <button type="button" onClick={() => { limpar(); setKitsOnly(true); setTimeout(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350); }}
            className="min-h-[44px] px-4 rounded-full border border-white/20 text-white text-[10px] font-black uppercase tracking-widest hover:bg-white hover:text-zinc-950 active:scale-95 transition-all touch-manipulation">
            Ver kits
          </button>
        </div>
        <div className="flex flex-col sm:flex-row justify-center gap-2.5 mt-4">
          <a href={`https://wa.me/${String(config?.whatsapp || '5534984148067').replace(/\D/g, '')}?text=${encodeURIComponent(waText)}`}
            target="_blank" rel="noopener noreferrer" data-testid="vazio-whatsapp"
            onClick={() => { try { emitSignal('whatsapp_busca_vazia', { meta: { termo } }); } catch {} }}
            className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-full border border-[#25D366] text-[#25D366] text-[11px] font-black uppercase tracking-widest active:scale-95 transition-all touch-manipulation">
            Perguntar no WhatsApp
          </a>
          <button type="button" onClick={limpar} data-testid="limpar-filtros"
            className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-full border border-white/25 text-white text-[11px] font-black uppercase tracking-widest hover:bg-white hover:text-zinc-950 active:scale-95 transition-all touch-manipulation">
            Limpar filtros
          </button>
        </div>
      </div>
    );
  };
  const displayName = (product) => {
    const base = String(product?.name || '').trim();
    if (!base || (nameCounts.get(base.toLowerCase()) || 0) <= 1) return base;
    const brand = String(product.subcategory || '').trim();
    const color = String(product.color || '').trim();
    const parts = [base];
    const lower = base.toLowerCase();
    if (brand && !lower.includes(brand.toLowerCase())) parts.push(brand);
    if (color && !lower.includes(color.toLowerCase())) parts.push(color);
    return parts.join(' · ');
  };
  // 1ª pintura da grade NÃO anima (dono, 2026-07-19): card piscando com a foto
  // ainda baixando = retângulo preto surgindo, cara de site bugado. A onda da
  // grade viva fica só pras TROCAS (categoria/busca), e sem mexer em opacidade.
  const firstPaintRef = React.useRef(true);
  React.useEffect(() => { firstPaintRef.current = false; }, []);
  // Card da grade (extraido p/ renderizar em blocos no mobile editorial;
  // mesmo JSX/comportamento de antes, desktop incluso).
  const renderCard = (product, idx) => {
               const isOutOfStock = !product.is_kit && product.stock <= 0;
                // GRADE VIVA (só touch): ao filtrar/buscar, card que PERMANECE
                // desliza pra nova posição (FLIP, layout='position'), card que
                // SAI desvanece (exit via AnimatePresence) e card NOVO entra em
                // onda (spring + stagger) — categoria→categoria troca 100% dos
                // cards, então sem entrada animada nada aparece.
                const CardShell = gradeViva ? motion.div : 'div';
                return (
                  // Desktop segue no div puro + hover via CSS: transform persistente
                  // em card no desktop = imagem borrada (framer mantinha
                  // will-change:transform sempre ligado = downscale ruim do Chrome).
                  <CardShell
                    key={product.id}
                    {...(gradeViva ? {
                      layout: 'position',
                      // Entrada SEM opacidade (e nenhuma na 1ª pintura): card
                      // nunca nasce invisível — com foto ainda baixando ele
                      // piscava PRETO antes da imagem surgir (queixa do dono).
                      // A onda das trocas segue viva, só que por deslize.
                      initial: firstPaintRef.current ? false : { y: 18, scale: 0.98 },
                      animate: { y: 0, scale: 1 },
                      // exit com transition PRÓPRIA: sem ela herdaria o spring +
                      // delay do stagger. No searchMode o desvanecer é LENTO de
                      // propósito (dono: rápido demais não dá pra perceber).
                      exit: { opacity: 0, scale: 0.94, transition: { duration: searchMode ? 0.55 : 0.25, ease: 'easeOut' } },
                      // No searchMode a mola é macia (flutuação visível, não
                      // teleporte) e o re-add do backspace entra logo; fora dele
                      // mantém a onda viva da troca de categoria.
                      transition: searchMode
                        ? { type: 'spring', stiffness: 150, damping: 26, delay: 0.08 }
                        : { type: 'spring', stiffness: 320, damping: 32, delay: Math.min(idx * 0.035, 0.28) },
                    } : {})}
                    className={`cv-card group relative rounded-2xl overflow-hidden border flex flex-col touch-manipulation transition-colors duration-200 ${!isOutOfStock ? 'hover:border-white/25' : ''} ${selectedProduct?.id === product.id ? 'border-flux/60' : ''} ${isOutOfStock ? 'opacity-80' : ''}`}
                    style={{ background: 'var(--bg-surface)', borderColor: selectedProduct?.id === product.id ? undefined : 'var(--border)', boxShadow: '0 20px 50px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.08)' }}
                    data-testid={`product-card-${product.id}`}
                  >
                    {/* X de fechar — aparece quando este card está selecionado */}
                    {selectedProduct?.id === product.id && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setSelectedProduct(null); setSelectedSizes({}); }}
                        className="absolute top-2 right-2 z-30 bg-zinc-950/90 border border-white/20 text-white rounded-full w-7 h-7 flex items-center justify-center touch-manipulation active:scale-90 transition-transform shadow-lg"
                        aria-label="Fechar"
                      >
                        <X size={14} />
                      </button>
                    )}
                    {!isOutOfStock && (product.sales || 0) >= 10 && <div className="absolute top-2 right-2 z-10 bg-gradient-to-r from-red-600 to-red-500 text-white text-[8px] font-black uppercase px-2 py-1 rounded-md shadow-[0_0_10px_rgba(239,68,68,0.5)] flex items-center gap-1" data-testid={`badge-best-seller-${product.id}`}><Flame size={9}/> Top</div>}

                       {/* Foto abre o produto (toque/clique) — vale p/ 1 ou varias fotos:
                           a galeria so troca foto no hover/descanso do dedo; o tap seco nao
                           dispara a troca, entao o clique abre o produto sem conflito. */}
                       <div
                         className="aspect-[4/5] relative overflow-hidden"
                         data-vt-card={product.id}
                         onClick={() => !isOutOfStock && handleProductClick(product)}
                         style={!isOutOfStock ? { cursor: 'pointer' } : undefined}
                       >
                         {/* "Na sua mira" — peça que ESTE visitante abriu em 2+ sessões
                             (motor de intenção); desconto tem prioridade no canto */}
                         {!isOutOfStock && estaNaMira(product.id) && !isOfferLive(product) && !(product.promotional_price && product.promotional_price < product.price) && (
                           <div className="absolute top-2 left-2 z-10 bg-zinc-950/85 backdrop-blur-sm border border-flux/35 text-flux text-[8px] font-black uppercase tracking-wide px-2 py-1 rounded-md flex items-center gap-1">
                             <Eye size={9}/> Na sua mira
                           </div>
                         )}
                         {/* Badge de desconto % — oferta tem prioridade sobre a promo */}
                         {!isOutOfStock && (() => {
                           const live = isOfferLive(product);
                           const promo = product.promotional_price;
                           const pct = live
                             ? offerPercent(product)
                             : (promo && promo < product.price ? Math.round((1 - promo / product.price) * 100) : 0);
                           if (pct <= 0) return null;
                           return (
                             <div style={{
                               position: 'absolute', top: '8px', left: '8px',
                               zIndex: 20, color: '#fff',
                               fontWeight: 800, fontSize: '11px', borderRadius: '5px',
                               padding: '3px 7px', lineHeight: 1.2,
                               display: 'flex', alignItems: 'center', gap: '3px',
                               background: live ? 'linear-gradient(135deg, #f59e0b, #ef4444)' : '#e53e3e',
                               boxShadow: live ? '0 2px 10px rgba(245,158,11,0.45)' : 'none',
                             }}>
                               {live && <Flame size={9} style={{ fill: '#fff' }} />}
                               -{pct}% OFF
                             </div>
                           );
                         })()}

                         {/* Selo NOVO — peça entre as mais recentes do catálogo */}
                         {!isOutOfStock && newestIds.has(product.id) && (
                           <div className={`absolute left-2 z-10 flux-badge-novo ${(isOfferLive(product) || (product.promotional_price && product.promotional_price < product.price)) ? 'top-9' : 'top-2'}`} data-testid={`badge-novo-${product.id}`}>Novo</div>
                         )}

                         {/* Galeria do card (catálogo) — passa as fotos ao TOQUE (dedo parado) */}
                         <AutoScrollGallery count={[product.image, ...((Array.isArray(product.gallery) ? product.gallery : []))].filter(Boolean).length}>
                           {[product.image, ...((Array.isArray(product.gallery) ? product.gallery : []))].filter(Boolean).map((imgSrc, i) => (
                             <div key={i} style={{ scrollSnapAlign: 'start', scrollSnapStop: 'always', flexShrink: 0, width: '100%', height: '100%', position: 'relative' }}>
                               <ProductImage src={imgSrc} alt={displayName(product)} isOutOfStock={isOutOfStock} priority={idx < 2 && i === 0} order={i === 0 ? 100 + idx : 2000 + idx * 10 + i} sizes="(min-width: 1536px) 290px, (min-width: 1024px) 19vw, (min-width: 768px) 24vw, 48vw" fixedWidth={isDesktopViewport ? Math.round(360 * Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2.5)) : undefined} />
                             </div>
                           ))}
                         </AutoScrollGallery>

                        {isOutOfStock && (
                           <div className="absolute inset-0 bg-zinc-950/60 backdrop-blur-[2px] flex items-center justify-center">
                               <span className="bg-zinc-950 text-white text-[9px] font-black uppercase tracking-widest leading-none pl-[calc(1rem+0.1em)] pr-4 py-2.5 rounded-full border border-white/20 shadow-2xl inline-flex items-center justify-center">Esgotado</span>
                           </div>
                        )}

                        {!isOutOfStock && (() => {
                           const avail = (product.sizes || [])
                             .map(s => ({ name: typeof s === 'string' ? s : s.size, stock: typeof s === 'string' ? (product.stock || 0) : Number(s.stock || 0) }))
                             .filter(s => s.name && s.stock > 0);
                           if (avail.length === 0) return null;
                           // "Seu 42": o número aprendido do cliente (lib/mySize) ganha chip
                           // titânio e fura o corte dos 4 visíveis — a faixa que já existia
                           // vira resposta pessoal da dúvida nº1 do WhatsApp ("tem no meu?").
                           const meuNum = hasMyNumber(product);
                           const meuIdx = meuNum ? avail.findIndex(s => s.name === meuNum) : -1;
                           const visible = meuIdx >= 4 ? [...avail.slice(0, 3), avail[meuIdx]] : avail.slice(0, 4);
                           const extra = avail.length - visible.length;
                           // QUICK-SHOP (passo 1 da fila de atrito, 18/12): a faixa de
                           // tamanhos que ja existia vira a acao — tocar o tamanho poe
                           // a peca na sacola sem abrir a pagina dela. Nao e um terceiro
                           // CTA: e o mesmo elemento, agora tocavel (34px, fundo solido
                           // pra ler como botao sobre a foto). Kit fica so informativo:
                           // kit se monta no KitModal, nao por tamanho solto.
                           const quickShop = !product.is_kit && typeof quickAddToCart === 'function';
                           const chipBase = 'relative h-[34px] flex items-center justify-center border-r border-white/15 last:border-r-0 whitespace-nowrap leading-none';
                           const chipTouch = quickShop ? 'touch-manipulation cursor-pointer transition-colors hover:bg-white hover:text-zinc-950 active:bg-white active:text-zinc-950' : '';
                           const tocarTamanho = (e, s) => {
                             e.stopPropagation();
                             const foto = e.currentTarget.closest('[data-testid^="product-card-"]')?.querySelector('img');
                             quickAddToCart(product, s.name, s.stock, foto);
                           };
                            return (
                               <div
                                 className="absolute bottom-0 left-0 z-10 flex overflow-hidden bg-zinc-950/70 backdrop-blur-md border-t border-r border-white/25 rounded-tr-lg shadow-[0_4px_20px_rgba(0,0,0,0.35)]"
                                 data-testid={`product-sizes-${product.id}`}
                               >
                                 {visible.map(s => {
                                   const rotulo = s.name === meuNum ? `Seu ${s.name}` : s.name;
                                   // Nome longo (PADRAO de bone/cinto/oculos): chip cresce
                                   // com o texto, sem mudar o visual dos curtos (M, G, 42...).
                                   const chipClass = `${chipBase} ${chipTouch} ${s.name === meuNum ? 'px-2.5 text-[10px] font-black uppercase tracking-wide bg-white/[0.08] text-white' : String(s.name).length > 2 ? 'min-w-[34px] px-2 text-[10px] font-black uppercase tracking-wide text-white/95' : 'min-w-[34px] px-1 text-[11px] font-bold text-white/95'}`;
                                   return quickShop ? (
                                     <button
                                       key={s.name}
                                       type="button"
                                       ref={s.name === meuNum ? marcarMeuNumeroExposto : undefined}
                                       onClick={(e) => tocarTamanho(e, s)}
                                       data-testid={`quick-size-${product.id}-${s.name}`}
                                       aria-label={`Adicionar tamanho ${s.name} à sacola`}
                                       title={`Adicionar tamanho ${s.name} à sacola`}
                                       className={`${chipClass} gap-0.5`}
                                     >
                                       <Plus size={11} strokeWidth={3} aria-hidden="true" />
                                       {rotulo}
                                     </button>
                                   ) : (
                                     <span key={s.name} ref={s.name === meuNum ? marcarMeuNumeroExposto : undefined} className={chipClass}>
                                       {rotulo}
                                     </span>
                                   );
                                 })}
                                 {extra > 0 && (quickShop ? (
                                   <button
                                     type="button"
                                     onClick={(e) => { e.stopPropagation(); handleProductClick(product); }}
                                     data-testid={`quick-size-mais-${product.id}`}
                                     aria-label="Ver todos os tamanhos"
                                     title="Ver todos os tamanhos"
                                     className={`${chipBase} ${chipTouch} min-w-[34px] px-1 text-[11px] font-bold text-white/95`}
                                   >
                                     +{extra}
                                   </button>
                                 ) : (
                                   <span className={`${chipBase} min-w-[34px] px-1 text-[11px] font-bold text-white/95`}>
                                     +{extra}
                                   </span>
                                 ))}
                               </div>
                            );
                         })()}

                       {!isOutOfStock && (
                          <div className="absolute top-3 right-3 bg-white text-zinc-950 p-2 rounded-full shadow-xl opacity-0 translate-y-[-4px] group-hover:opacity-100 group-hover:translate-y-0 transition-all pointer-events-none"><Plus size={16}/></div>
                       )}
                     </div>
                      <motion.div
                        className="px-[10px] py-3 flex-1 flex flex-col justify-between"
                        style={{
                          cursor: isOutOfStock ? 'default' : 'pointer',
                          position: 'relative',
                          zIndex: 4,
                          background: 'linear-gradient(to bottom, var(--flux-gunmetal) 0%, var(--flux-surface) 100%)',
                          boxShadow: '0 -1px 0 rgba(255,255,255,0.06), inset 0 1px 0 rgba(255,255,255,0.04)',
                        }}
                        onClick={() => !isOutOfStock && handleProductClick(product)}
                      >
                        {/* Água WebGL na base do card: ondas suaves de luz seguem
                            o mouse POR BAIXO do nome/preço (conteúdo fica no z 6).
                            Desktop only; canvas nasce no hover e morre depois. */}
                        {!isOutOfStock && !prefersReducedMotion && <WaterRippleFX />}
                        <div style={{ position: 'relative', zIndex: 6 }}>
                          {/* Linha 1 — nome. É o que o cliente compra: legível (11.5px, quase branco),
                              2 linhas com altura RESERVADA (cards continuam alinhados no grid). */}
                          <h3 className="uppercase line-clamp-2 mb-1.5" style={{ color: 'var(--text-primary)', fontSize: '11.5px', fontWeight: 600, letterSpacing: '0.04em', lineHeight: 1.35, minHeight: '2.7em' }}>
                            {displayName(product)}
                          </h3>
                          {(() => {
                            const live = !isOutOfStock && isOfferLive(product);
                            const promo = product.promotional_price;
                            const hasPromo = !isOutOfStock && !live && promo && promo < product.price;
                            const mainPrice = live ? offerPrice(product) : (hasPromo ? promo : product.price);
                            const showStrike = live || hasPromo;
                            return (
                              <>
                                {/* Linha 2 — preço (com riscado) + botão SEMPRE lado a lado.
                                    O Pix/contador saiu daqui pra uma linha própria abaixo, então
                                    o botão tem espaço e nunca sobrepõe o preço, mesmo em cards estreitos. */}
                                <div className="flex items-center justify-between gap-x-1.5 mb-1.5 flex-nowrap">
                                  <div className="flex flex-col leading-none shrink-0">
                                    {showStrike && (
                                      <span style={{ color: 'var(--text-muted)', fontSize: '10px', fontWeight: 600, textDecoration: 'line-through' }}>
                                        {formatBRL(product.price || 0)}
                                      </span>
                                    )}
                                    <p className="leading-none" style={{ color: isOutOfStock ? 'var(--text-muted)' : (live ? 'var(--flux-offer)' : 'var(--text-primary)'), fontSize: '16px', fontFamily: "'Archivo', sans-serif", fontWeight: '800', letterSpacing: '-0.01em', textDecoration: isOutOfStock ? 'line-through' : 'none', marginTop: showStrike ? '2px' : 0, whiteSpace: 'nowrap', textShadow: (!isOutOfStock && live) ? '0 0 16px oklch(0.78 0.165 72 / 0.28)' : 'none' }}>
                                      {formatBRL(mainPrice || 0)}
                                    </p>
                                  </div>
                                  {!isOutOfStock && (
                                    <LiquidMetalCheckoutButton
                                      icon="bag"
                                      label="Comprar"
                                      size="card"
                                      onClick={(e) => { e.stopPropagation(); handleProductClick(product); }}
                                    />
                                  )}
                                </div>
                                {/* Linha 2b — Pix / contador: LARGURA CHEIA embaixo, não disputa espaço com o botão */}
                                {!isOutOfStock && live ? (
                                  <OfferCountdown
                                    target={offerEndsAt(product)}
                                    variant="compact"
                                    onExpire={bumpOffers}
                                    style={{ marginBottom: '6px' }}
                                  />
                                ) : !isOutOfStock ? (
                                  <span style={{ color: '#A1A1AA', fontSize: '9px', fontWeight: 600, letterSpacing: '0.01em', marginBottom: '7px', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                    <span style={{ color: '#32BCAD', display: 'inline-flex' }}><PixIcon size={11} /></span>
                                    {formatBRL((mainPrice || 0) * 0.95)} no Pix
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', marginLeft: 'auto', color: '#A1A1AA' }}>
                                      <CreditCard size={11} strokeWidth={2.2} />
                                      {(mainPrice || 0) >= 50 ? 'até 2x no cartão' : '1x no cartão'}
                                    </span>
                                  </span>
                                ) : null}
                              </>
                            );
                          })()}

                          {/* Cor da peca. Entrega local e da loja: uma vez na faixa do topo, nao em todo card. */}
                          {!isOutOfStock && product.color && (
                            <div className="flex items-center mb-1.5">
                                <span className="ml-auto flex items-center gap-1 shrink-0" style={{ fontSize: '7.5px', fontWeight: 800, letterSpacing: '0.01em', textTransform: 'uppercase', color: '#A1A1AA', whiteSpace: 'nowrap' }}>
                                  <span className="w-1.5 h-1.5 rounded-full border border-white/25 inline-block shrink-0" style={{ background: colorDot(product.color) || '#71717A' }} />
                                  {product.color}
                                </span>
                            </div>
                          )}

                          {/* Linha 3 — WhatsApp */}
                          {!isOutOfStock && (
                            <a
                              href={`https://wa.me/${String(config?.whatsapp || '5534984148067').replace(/\D/g,'')}?text=${encodeURIComponent(`Olá! Tenho interesse em um produto da Fluxo Outlet 👇\n\n*${product.name}*\nSKU: ${product.sku || 'N/A'}\nCategoria: ${product.category || ''}${product.subcategory ? ' > ' + product.subcategory : ''}\n${isOfferLive(product) ? `🔥 OFERTA DO DIA (-${offerPercent(product)}%): R$ ${offerPrice(product).toFixed(2).replace('.', ',')} (de R$ ${product.price?.toFixed(2).replace('.', ',')})` : `Preço: R$ ${product.price?.toFixed(2).replace('.', ',')}`}\nLink: ${'https://www.fluxooutlet.com.br/p/' + product.sku}\n\nPodem me ajudar?`)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={e => { e.stopPropagation(); emitSignal('whatsapp_produto', { product, meta: { via: 'card' } }); trackEvent('Lead', { value: isOfferLive(product) ? offerPrice(product) : (product.price || 0), content_name: product.name, content_ids: product.sku ? [String(product.sku)] : undefined, content_type: 'product' }); }}
                              className="flex items-center justify-center gap-1.5 w-full touch-manipulation transition-colors mb-1.5"
                              style={{
                                minHeight: '44px', borderRadius: '999px',
                                border: '1px solid #25D366', color: '#25D366',
                                fontSize: '10px', fontWeight: 700,
                                letterSpacing: '0.06em', textTransform: 'uppercase',
                                background: 'transparent', textDecoration: 'none',
                              }}
                              onMouseEnter={e => e.currentTarget.style.background = 'rgba(37,211,102,0.08)'}
                              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="#25D366" style={{ flexShrink: 0 }}>
                                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                              </svg>
                              WhatsApp
                            </a>
                          )}

                          {/* Prova social (so quando existe). Exclusividade implicita: curadoria + grade real; escassez uma vez, no tamanho escolhido. Selo repetido = redundancia zero. */}
                          <div className="flex items-center gap-2 flex-wrap" onClick={e => e.stopPropagation()}>
                            <StarRatingInline
                              product={product}
                              ratingsMap={ratingsMap}
                              userProfile={userProfile}
                              setRatingsMap={setRatingsMap}
                              setShowUserDrawer={setShowUserDrawer}
                              setDrawerTab={setDrawerTab}
                              showToast={showToast}
                            />
                          </div>
                        </div>
                      </motion.div>
                  </CardShell>
                )
  };
  const renderBloco = (list, offset, testid, extraClass) => (
    <div className={`products-grid-container relative grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-2.5 lg:gap-4 -mx-5 lg:mx-0 px-1 lg:px-0 w-[calc(100%+40px)] lg:w-full ${extraClass}`} data-testid={testid}>
      {(() => {
        const cards = list.map((product, i) => renderCard(product, offset + i));
        // Touch: AnimatePresence roda o exit fade de quem sai (popLayout
        // tira do fluxo pros vizinhos FLIParem na hora). Desktop: cards
        // crus, fora do AnimatePresence (mina do transform/imagem borrada).
        return gradeViva ? <AnimatePresence mode="popLayout">{cards}</AnimatePresence> : cards;
      })()}
    </div>
  );

  return (
<main className="w-full px-6 lg:px-10 mt-6 lg:mt-12 space-y-5 lg:space-y-12 min-h-dvh lg:max-w-[1500px] lg:mx-auto" data-testid="catalog-main">
        <div id="search-dock" className="group relative" style={{ scrollMarginTop: '88px' }} onPointerDown={() => dropletRef.current?.wobble()}>
          <SearchDropBar ref={dropletRef} focused={searchFocused}>
            <Search className="absolute left-5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" size={18} />
            <input
              id="search-input" placeholder="Busque peça, cor, tamanho, preço" data-testid="input-search"
              role="combobox" aria-expanded={suggestOpen} aria-controls="search-suggestions" aria-autocomplete="list"
              aria-activedescendant={suggestOpen && activeSuggest >= 0 ? `search-suggestion-${activeSuggest}` : undefined}
              className={`w-full bg-transparent py-4 pl-12 ${searchQuery ? 'pr-12' : 'pr-5'} text-[16px] font-bold outline-none client-input`}
              style={{ color: 'var(--text-primary)' }}
              value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} onFocus={handleSearchFocus} onBlur={handleSearchBlur}
              onKeyDown={handleSearchKeyDown}
            />
            {searchQuery && (
              <button onClick={() => { setSearchQuery(''); dropletRef.current?.wobble(); }} aria-label="Limpar busca" className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white bg-zinc-800/60 rounded-full p-1.5 touch-manipulation active:scale-90 transition-all"><X size={13} /></button>
            )}
          </SearchDropBar>
          {suggestOpen && (
            <div id="search-suggestions" role="listbox" aria-label="Sugestões de busca" data-testid="search-suggestions"
              className="absolute inset-x-0 top-full mt-2 z-50 max-h-[46dvh] overflow-y-auto rounded-3xl border border-white/10 py-2 text-left shadow-[0_24px_60px_rgba(0,0,0,0.65)]"
              style={{ background: 'rgba(10,10,12,0.97)', backdropFilter: 'blur(16px)' }}>
              {suggestItems.map((item, i) => (
                <React.Fragment key={`${item.kind}-${item.label}`}>
                  {(i === 0 || suggestItems[i - 1].group !== item.group) && (
                    <p className="px-5 pt-2 pb-1 text-[9px] font-black uppercase tracking-[0.2em] text-zinc-500">{item.group}</p>
                  )}
                  <button type="button" role="option" id={`search-suggestion-${i}`} aria-selected={i === activeSuggest}
                    data-testid="search-suggestion" data-label={item.label} tabIndex={-1}
                    onPointerDown={(e) => { e.preventDefault(); applySuggestion(item); }}
                    onMouseEnter={() => setActiveSuggest(i)}
                    className={`flex w-full items-center justify-between gap-3 min-h-[48px] px-5 py-2 text-left touch-manipulation transition-colors ${i === activeSuggest ? 'bg-white/10' : ''}`}>
                    <span className="flex items-center gap-3 min-w-0">
                      <Search size={14} className="shrink-0 text-zinc-500" />
                      <span className="truncate text-[15px] font-bold text-white">{item.label}</span>
                    </span>
                    <span className="shrink-0 text-[10px] font-black uppercase tracking-widest text-zinc-500">
                      {item.count} {item.count === 1 ? 'peça' : 'peças'}
                    </span>
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
        {/* Chips do que a busca entendeu — feedback de busca inteligente */}
        {searchActive && (() => {
          const chips = [];
          if (searchIntent.onlyOffer) chips.push({ k: 'promo', label: 'Em promoção', icon: <Flame size={10} className="fill-amber-400 text-amber-400" /> });
          if (searchIntent.onlyNew) chips.push({ k: 'novo', label: 'Novidades' });
          if (searchIntent.priceMin != null && searchIntent.priceMax != null) chips.push({ k: 'faixa', label: `${formatBRL(searchIntent.priceMin)} – ${formatBRL(searchIntent.priceMax)}` });
          else if (searchIntent.priceMax != null) chips.push({ k: 'ate', label: `Até ${formatBRL(searchIntent.priceMax)}` });
          else if (searchIntent.priceMin != null) chips.push({ k: 'apartir', label: `A partir de ${formatBRL(searchIntent.priceMin)}` });
          if (searchIntent.sizes.length > 0) chips.push({ k: 'tam', label: `Tam: ${searchIntent.sizes.join(', ')}` });
          if (chips.length === 0) return null;
          return (
            <div className="flex flex-wrap items-center gap-2 -mt-2">
              <span className="text-[9px] font-black uppercase tracking-widest text-zinc-500">Filtrando:</span>
              {chips.map(c => (
                <span key={c.k} className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wide text-amber-300 bg-amber-400/10 border border-amber-400/25 rounded-full px-2.5 py-1">
                  {c.icon}{c.label}
                </span>
              ))}
            </div>
          );
        })()}

        {/* BUSCA IMERSIVA: no searchMode a mesa limpa TUDO — categorias e
            barras de filtro inclusive. Sobra barra + rótulo + grade. */}
        {!searchMode && (
        <div>
        {/* Título da fileira — nem todo mundo deduz que os tiles são categorias.
            min-h na fileira: tiles chegam com os produtos; altura reservada
            = nada pula na frente do cliente (visita limpa 17/12). */}
        <p className="flux-section-eyebrow lg:text-center">Categorias</p>
        <div id="catalog-section" ref={catRailRef} onScroll={onCatRailScroll} className="flex gap-3 lg:gap-5 overflow-x-auto lg:overflow-x-visible lg:flex-wrap lg:justify-center no-scrollbar pb-1 lg:pb-0 mask-linear lg:[mask-image:none] native-x-scroll items-start min-h-[119px] lg:min-h-[150px]" style={{ touchAction: 'pan-x pan-y' }}>
          {(() => {
            // Fileira renderizada por função p/ permitir o LOOP INFINITO: no mobile
            // são 3 cópias idênticas + teleporte nas bordas (onCatRailScroll).
            // SEM tile "TODOS" (padrão das grandes): clicar na categoria ATIVA
            // desmarca; voltar do Android, logo e breadcrumb também limpam.
            const hasKits = (products || []).some(p => p.is_kit);
            const kitCover = hasKits ? ((products || []).find(p => p.is_kit && p.is_active !== false && p.image)?.image) : null;
            const realCats = categories.filter(c => c !== 'TODOS');
            // Fallback de foto do tile: categoria sem imagem configurada em
            // config.category_images (ex.: BAG/BOLSA, CINTO) usava só a letra
            // inicial. Agora usa a foto da primeira peça da categoria (prefere
            // com estoque) — o tile nunca mais fica só com a letra.
            const fallbackCatProduct = {};
            (products || []).forEach(p => {
              if (!p || p.is_active === false || !p.image || !p.category) return;
              const cur = fallbackCatProduct[p.category];
              if (!cur || ((cur.stock || 0) <= 0 && (p.stock || 0) > 0)) fallbackCatProduct[p.category] = p;
            });

            const renderKitsTile = (copy) => (
              <button
                key={`__kits__${copy}`}
                onClick={() => { setKitsOnly(v => !v); }}
                data-testid="category-filter-KITS"
                className={`relative shrink-0 w-[92px] h-[115px] lg:w-[120px] lg:h-[150px] rounded-2xl overflow-hidden border-2 transition-all duration-200 touch-manipulation bg-zinc-950 ${kitsOnly
                  ? 'border-amber-300 shadow-[0_0_24px_rgba(251,191,36,0.45)]'
                  : 'border-amber-400/40 hover:border-amber-300 shadow-[0_0_14px_rgba(251,191,36,0.15)]'}`}
              >
                {kitCover ? (
                  <img src={optimizeImage(kitCover, 300, 82)} alt="Kits" className="absolute inset-0 w-full h-full object-cover" loading="lazy" decoding="async" />
                ) : (
                  <span className="absolute inset-0 bg-offer flex items-center justify-center">
                    <Zap size={30} className="-mt-4 text-zinc-950 fill-zinc-950" />
                  </span>
                )}
                <div className="absolute inset-x-0 bottom-0 h-[55%] bg-gradient-to-t from-black/85 via-black/35 to-transparent pointer-events-none" />
                <span className="absolute top-2 left-2 w-6 h-6 lg:w-7 lg:h-7 rounded-full bg-offer flex items-center justify-center shadow-[0_2px_8px_rgba(251,191,36,0.32)]">
                  <Zap size={13} className="text-zinc-950 fill-zinc-950" />
                </span>
                <span
                  className={`absolute bottom-2.5 left-2.5 right-2.5 text-left text-[10px] lg:text-[11px] font-black uppercase tracking-wider leading-tight transition-colors ${kitsOnly ? 'text-amber-300' : 'text-white'}`}
                  style={{ textShadow: '0 1px 8px rgba(0,0,0,0.8)' }}
                >
                  Kits
                </span>
              </button>
            );

            const renderCatTile = (cat, copy) => {
              const isActive = selectedCategory === cat;
              const catImgData = getCatImgData((config.category_images || {})[cat]);
              const imgUrl = catImgData.url || (fallbackCatProduct[cat] || {}).image || null;
              const imgPos = catImgData.url ? catImgData.pos : '50% 50%';
              return (
                <motion.button
                  key={`${cat}-${copy}`}
                  onClick={() => setSelectedCategory(isActive ? 'TODOS' : cat)}
                  data-testid={`category-filter-${cat}`}
                  whileTap={{ scale: 0.96 }}
                  className={`relative shrink-0 w-[92px] h-[115px] lg:w-[120px] lg:h-[150px] rounded-2xl overflow-hidden border-2 transition-all duration-200 touch-manipulation bg-zinc-950 ${
                    isActive
                      ? 'border-flux shadow-[0_0_18px_rgba(232,234,236,0.25)]'
                      : 'border-white/10 hover:border-white/30'
                  }`}
                >
                  {imgUrl ? (
                    <img src={optimizeImage(imgUrl, 300, 82)} alt={cat} className="absolute inset-0 w-full h-full object-cover" style={{ objectPosition: imgPos }} loading="lazy" decoding="async" />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center -mt-4">
                      <span className={`text-3xl font-black select-none transition-colors ${isActive ? 'text-flux/80' : 'text-white/25'}`}>
                        {(cat || '?').charAt(0)}
                      </span>
                    </span>
                  )}
                  <div className="absolute inset-x-0 bottom-0 h-[55%] bg-gradient-to-t from-black/85 via-black/35 to-transparent pointer-events-none" />
                  <span
                    className={`absolute bottom-2.5 left-2.5 right-2.5 text-left text-[10px] lg:text-[11px] font-black uppercase tracking-wider leading-tight transition-colors ${isActive ? 'text-flux' : 'text-white'}`}
                    style={{ textShadow: '0 1px 8px rgba(0,0,0,0.8)' }}
                  >
                    {pluralCat(cat)}
                  </span>
                </motion.button>
              );
            };

            if (kitsOnly) return (
              <>
                {hasKits && renderKitsTile(0)}
                <button
                  onClick={() => setKitsOnly(false)}
                  className="relative px-3 py-2.5 rounded-xl text-[10px] font-black uppercase whitespace-nowrap border transition-all touch-manipulation flex items-center gap-1 shrink-0 self-center text-amber-400 border-amber-400/25 bg-amber-400/5 hover:bg-amber-400/10 hover:border-amber-400/50 active:scale-95"
                >
                  <ChevronLeft size={12} /> Voltar
                </button>
              </>
            );

            return (isDesktopViewport ? [0] : [0, 1, 2]).map((copy) => (
              <React.Fragment key={copy}>
                {hasKits && renderKitsTile(copy)}
                {realCats.map((cat) => renderCatTile(cat, copy))}
              </React.Fragment>
            ));
          })()}
        </div>
        </div>
        )}

        {/* Botão FILTROS (mobile): substitui as barras empilhadas; contagem
            de ativos no próprio botão. Desktop segue com o painel abaixo. */}
        {!isDesktopViewport && !searchMode && (
          <div className="flex items-center gap-2" data-testid="filters-button-row">
            <button type="button" ref={filtersBtnRef} onClick={openSheet}
              data-testid="open-filters-sheet" aria-haspopup="dialog" aria-expanded={sheetOpen}
              className={`inline-flex items-center gap-2 min-h-[48px] px-5 rounded-full text-[11px] font-black uppercase tracking-widest touch-manipulation active:scale-95 transition-transform border ${activeFilterCount > 0 ? 'bg-white text-zinc-950 border-white' : 'bg-white/5 text-white border-white/20'}`}>
              <SlidersHorizontal size={15} strokeWidth={2.5} />
              Filtros
              {activeFilterCount > 0 && (
                <span data-testid="filters-active-count" className="inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full bg-zinc-950 text-white text-[10px] font-black">{activeFilterCount}</span>
              )}
            </button>
            {activeFilterCount > 0 && (
              <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                {filteredProducts.length} {filteredProducts.length === 1 ? 'peça' : 'peças'}
              </span>
            )}
          </div>
        )}

        {/* SHEET DE FILTROS (mobile) */}
        <AnimatePresence>
          {sheetOpen && draft && sheetFacets && (
            <div className="fixed inset-0 z-[160]" role="dialog" aria-modal="true" aria-label="Filtros" data-testid="filters-sheet-wrap">
              <motion.div className="absolute inset-0 bg-black/70" data-testid="sheet-backdrop"
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                onClick={closeSheet} />
              <motion.div ref={sheetRef} data-testid="filters-sheet" onKeyDown={sheetKeyDown}
                className="absolute inset-x-0 bottom-0 max-h-[88dvh] flex flex-col rounded-t-[28px] border-t border-white/10 shadow-[0_-24px_60px_rgba(0,0,0,0.65)]"
                style={{ background: 'linear-gradient(180deg,#141417,#0b0b0d)', transform: dragY > 0 ? `translateY(${dragY}px)` : undefined }}
                initial={prefersReducedMotion ? { opacity: 0 } : { y: '100%' }}
                animate={prefersReducedMotion ? { opacity: 1 } : { y: 0 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { y: '100%' }}
                transition={{ type: 'spring', damping: 32, stiffness: 320 }}>
                <div className="shrink-0 px-5 pt-2.5 pb-3" style={{ touchAction: 'none' }}
                  onPointerDown={(e) => { dragRef.current = { startY: e.clientY }; e.currentTarget.setPointerCapture?.(e.pointerId); }}
                  onPointerMove={(e) => { if (dragRef.current) setDragY(Math.max(0, e.clientY - dragRef.current.startY)); }}
                  onPointerUp={() => { const y = dragY; dragRef.current = null; setDragY(0); if (y > 90) closeSheet(); }}
                  onPointerCancel={() => { dragRef.current = null; setDragY(0); }}>
                  <div className="mx-auto w-10 h-1 rounded-full bg-white/25 mb-3" aria-hidden="true" />
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-black uppercase tracking-[0.2em] text-white">Filtros</h2>
                    <button type="button" onClick={closeSheet} data-testid="sheet-close" aria-label="Fechar filtros"
                      className="inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-full bg-white/5 border border-white/10 text-white touch-manipulation active:scale-90 transition-transform">
                      <X size={16} />
                    </button>
                  </div>
                </div>
                <div className="overflow-y-auto px-5 pb-5 space-y-6">
                  {renderSheetSection('Categoria', 'cat', sheetFacets.cats, draft.cat,
                    (v) => setDraft(d => ({ ...d, cat: v, sub: 'TODOS' })))}
                  {draft.cat === '__KITS__' ? (
                    <p className="text-[11px] text-zinc-400 leading-relaxed">Kits são conjuntos prontos — marca, tamanho, cor e preço não se aplicam a eles.</p>
                  ) : (
                    <>
                      {sheetFacets.brands.length > 2 && renderSheetSection('Marca', 'brand', sheetFacets.brands, draft.brand,
                        (v) => setDraft(d => ({ ...d, brand: v })))}
                      {sheetFacets.sizes.length > 2 && renderSheetSection('Tamanho', 'size', sheetFacets.sizes, draft.size,
                        (v) => setDraft(d => ({ ...d, size: v })))}
                      {sheetFacets.colors.length > 2 && renderSheetSection('Cor', 'color', sheetFacets.colors, draft.color,
                        (v) => setDraft(d => ({ ...d, color: v })))}
                      {renderSheetSection('Preço', 'price', sheetFacets.prices, draft.price,
                        (v) => setDraft(d => ({ ...d, price: v })))}
                      {sheetFacets.models.length > 2 && renderSheetSection('Modelo', 'sub', sheetFacets.models, draft.sub,
                        (v) => setDraft(d => ({ ...d, sub: v })))}
                    </>
                  )}
                  <div data-sheet-section="sort">
                    <p className="text-[10px] font-black uppercase tracking-[0.28em] text-zinc-400 mb-2.5">Ordenar</p>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { value: 'relevancia', label: 'Padrão da loja' },
                        { value: 'novidades', label: 'Novidades' },
                        { value: 'menor_preco', label: 'Menor preço' },
                        { value: 'maior_preco', label: 'Maior preço' },
                      ].map(o => (
                        <button key={o.value} type="button" aria-pressed={draft.sort === o.value}
                          data-testid={`sheet-opt-sort-${o.value}`}
                          onClick={() => setDraft(d => ({ ...d, sort: o.value }))}
                          className={`flux-chip min-h-[44px] ${draft.sort === o.value ? 'flux-chip--active' : ''}`}>
                          {o.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-3 px-5 pt-3 border-t border-white/10"
                  style={{ paddingBottom: 'calc(14px + env(safe-area-inset-bottom))', background: 'rgba(11,11,13,0.96)' }}>
                  <button type="button" onClick={clearDraft} data-testid="sheet-clear"
                    className="inline-flex items-center justify-center min-h-[52px] px-5 rounded-full border border-white/25 text-white text-[11px] font-black uppercase tracking-widest underline underline-offset-4 touch-manipulation active:scale-95 transition-transform">
                    Limpar
                  </button>
                  <button type="button" onClick={applySheet} data-testid="sheet-apply"
                    disabled={sheetFacets.total === 0}
                    className="flex-1 inline-flex items-center justify-center min-h-[52px] px-5 rounded-full bg-white text-zinc-950 text-[12px] font-black uppercase tracking-widest touch-manipulation active:scale-[0.98] transition-transform disabled:opacity-40">
                    {sheetFacets.total === 0
                      ? 'Sem peças nessa combinação'
                      : `Ver ${sheetFacets.total} ${sheetFacets.total === 1 ? 'peça' : 'peças'}`}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* FILTROS ATIVOS (18/12): o que esta marcado aparece com X pra
            desmarcar um a um + Limpar tudo visivel. Padrao das grandes
            (Baymard/Algolia): filtro sem saida obvia prende o cliente. */}
        {(() => {
          const ativos = [];
          if (searchQuery.trim()) ativos.push({ k: 'busca', label: `"${searchQuery.trim()}"`, clear: () => setSearchQuery('') });
          if (kitsOnly) ativos.push({ k: 'kits', label: 'Kits', clear: () => setKitsOnly(false) });
          if (selectedCategory !== 'TODOS') ativos.push({ k: 'cat', label: pluralCat(selectedCategory), clear: () => { setSelectedCategory('TODOS'); setSelectedSubcategory('TODOS'); } });
          if (selectedSubcategory !== 'TODOS') ativos.push({ k: 'sub', label: selectedSubcategory, clear: () => setSelectedSubcategory('TODOS') });
          if (selectedBrand !== 'TODOS') ativos.push({ k: 'marca', label: selectedBrand, clear: () => setSelectedBrand('TODOS') });
          if (selectedSize && selectedSize !== 'TODOS') ativos.push({ k: 'tam', label: `Tam ${selectedSize}`, clear: () => setSelectedSize('TODOS') });
          if (selectedColor !== 'TODOS') ativos.push({ k: 'cor', label: selectedColor, clear: () => setSelectedColor('TODOS') });
          if (priceRange !== 'TODOS') ativos.push({ k: 'preco', label: (PRICE_RANGES.find(r => r.key === priceRange) || {}).label || priceRange, clear: () => setPriceRange('TODOS') });
          if (noveltyMode) ativos.push({ k: 'novidades', label: 'Novidades', clear: () => setNoveltyMode(false) });
          if (sortMode !== 'relevancia') ativos.push({ k: 'ordem', label: { novidades: 'Ordenar: Novidades', menor_preco: 'Menor preço', maior_preco: 'Maior preço' }[sortMode] || sortMode, clear: () => setSortMode('relevancia') });
          if (ativos.length === 0) return null;
          return (
            <div id="active-filters-anchor" className="flex flex-wrap items-center gap-2" data-testid="active-filters" aria-label="Filtros ativos" style={{ scrollMarginTop: '88px' }}>
              <span className="text-[9px] font-black uppercase tracking-widest text-zinc-500">Você está vendo:</span>
              {ativos.map(a => (
                <button key={a.k} type="button" onClick={a.clear} data-testid={`active-filter-${a.k}`}
                  aria-label={`Desmarcar ${a.label}`} title="Desmarcar"
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full bg-white text-zinc-950 text-[10px] font-black uppercase tracking-wide touch-manipulation active:scale-95 transition-transform">
                  {a.label} <X size={13} strokeWidth={3} />
                </button>
              ))}
              <button type="button" onClick={() => resetCatalog({ scrollTop: false })} data-testid="clear-all-filters"
                className="inline-flex items-center min-h-[44px] px-3.5 rounded-full border border-white/30 text-white text-[10px] font-black uppercase tracking-widest underline underline-offset-4 touch-manipulation active:scale-95 transition-transform">
                Limpar tudo
              </button>
            </div>
          );
        })()}

        {/* Filtros reorganizados (2026-12-16): painel unico, ordem logica
            Marca > Tamanho > Cor > Preco > Modelo, rotulos alinhados.
            DESKTOP apenas (passo 3): no mobile quem filtra é o sheet —
            painel + sheet juntos seria redundância. */}
        {isDesktopViewport && !searchMode && !kitsOnly && (
        <div className="flux-filters" data-testid="filters-panel">
        {/* Filtro de MARCA — visível já na home. Marca deriva da subcategoria
            (lista de marcas conhecidas); modelo (Jogador/Destroyed/Linho)
            não entra aqui, fica na barra de modelos abaixo. */}
        {!searchMode && !kitsOnly && (availableBrands || []).length > 1 && (
          <div className="flux-filter-bar" data-testid="brand-bar">
            <span className="flux-filter-label">Marca</span>
            <button onClick={() => setSelectedBrand('TODOS')} data-testid="brand-filter-TODOS" className={`flux-chip ${selectedBrand === 'TODOS' ? 'flux-chip--active' : ''}`}>Todas</button>
            {availableBrands.map(({ brand, count }) => (
              <button key={brand} onClick={() => setSelectedBrand(selectedBrand === brand ? 'TODOS' : brand)} aria-pressed={selectedBrand === brand} data-testid={`brand-filter-${brand}`} className={`flux-chip ${selectedBrand === brand ? 'flux-chip--active' : ''}`}>{brand} <span className="opacity-50">{count}</span></button>
            ))}
          </div>
        )}

        {!searchMode && !kitsOnly && availableSizes.length > 1 && (
          <div className="flux-filter-bar">
            <span className="flux-filter-label">Tamanho</span>
            {availableSizes.map(sz => (
              <button key={sz} onClick={() => setSelectedSize(selectedSize === sz && sz !== 'TODOS' ? 'TODOS' : sz)} aria-pressed={selectedSize === sz} data-testid={`size-filter-${sz}`} className={`flux-chip ${selectedSize === sz ? 'flux-chip--active' : ''}`}>{sz === 'TODOS' ? 'Todos tamanhos' : sz}</button>
            ))}
          </div>
        )}

        {/* Filtro de COR — também na home (cor é decisão de compra) */}
        {!searchMode && !kitsOnly && availableColors.length > 1 && (
          <div className="flux-filter-bar" data-testid="color-bar">
            <span className="flux-filter-label">Cor</span>
            {availableColors.map(c => {
              const active = selectedColor === c;
              const dot = c !== 'TODOS' ? colorDot(c) : null;
              return (
                <button key={c} onClick={() => setSelectedColor(selectedColor === c && c !== 'TODOS' ? 'TODOS' : c)} aria-pressed={selectedColor === c} data-testid={`color-filter-${c}`} className={`flex items-center gap-1.5 flux-chip ${active ? 'flux-chip--active' : ''}`}>
                  {c !== 'TODOS' && (
                    <span className="w-2.5 h-2.5 rounded-full border border-white/20 shrink-0" style={dot ? { background: dot } : { background: 'conic-gradient(from 0deg,#f87171,#fbbf24,#34d399,#60a5fa,#c084fc,#f87171)' }} />
                  )}
                  {c === 'TODOS' ? 'Todas as cores' : c}
                </button>
              );
            })}
          </div>
        )}


        {/* Filtro de PREÇO por faixa (a busca segue entendendo "até 100") */}
        {!searchMode && !kitsOnly && (
          <div className="flux-filter-bar" data-testid="price-bar">
            <span className="flux-filter-label">Preço</span>
            <button onClick={() => setPriceRange('TODOS')} data-testid="price-filter-TODOS" className={`flux-chip ${priceRange === 'TODOS' ? 'flux-chip--active' : ''}`}>Todos</button>
            {PRICE_RANGES.map(r => (
              <button key={r.key} onClick={() => setPriceRange(priceRange === r.key ? 'TODOS' : r.key)} aria-pressed={priceRange === r.key} data-testid={`price-filter-${r.key}`} className={`flux-chip ${priceRange === r.key ? 'flux-chip--active' : ''}`}>{r.label}</button>
            ))}
          </div>
        )}

        {/* Modelos da categoria (subcategorias que NÃO são marca) */}
        {!searchMode && !kitsOnly && selectedCategory !== 'TODOS' && availableSubcategories.filter(sub => sub === 'TODOS' || !brandOfSubcategory(sub)).length > 1 && (
          <div className="flux-filter-bar" data-testid="subcategory-bar">
            <span className="flux-filter-label">Modelo</span>
            {availableSubcategories.filter(sub => sub === 'TODOS' || !brandOfSubcategory(sub)).map(sub => (
              <button key={sub} onClick={() => setSelectedSubcategory(selectedSubcategory === sub && sub !== 'TODOS' ? 'TODOS' : sub)} aria-pressed={selectedSubcategory === sub} data-testid={`subcategory-filter-${sub}`} className={`flux-chip ${selectedSubcategory === sub ? 'flux-chip--active' : ''}`}>{sub === 'TODOS' ? 'Todos os modelos' : sub}</button>
            ))}
          </div>
        )}

        </div>
        )}

        {activeCollectionFilter && (
          <div className="flex items-center justify-between bg-zinc-500/10 border border-zinc-400/20 p-4 rounded-2xl animate-in" data-testid="filter-chip">
            <div className="flex flex-col">
              <span className="text-[8px] font-black uppercase text-zinc-300 tracking-widest">Coleção Ativa</span>
              <span className="text-xs font-black uppercase text-white">{activeCollectionFilter}</span>
            </div>
            <button onClick={() => setActiveCollectionFilter(null)} className="p-2 bg-zinc-300 text-zinc-950 rounded-xl active:scale-90 transition-transform"><X size={14}/></button>
          </div>
        )}
        {selectionSkus && (
          <div className="flex items-center justify-between bg-zinc-500/10 border border-zinc-400/20 p-4 rounded-2xl animate-in" data-testid="selection-chip">
            <div className="flex flex-col">
              <span className="text-[8px] font-black uppercase text-zinc-300 tracking-widest">Seleção montada pra você</span>
              <span className="text-xs font-black uppercase text-white">{selectionSkus.length} peça(s) escolhida(s)</span>
            </div>
            <button onClick={() => setSelectionSkus(null)} className="p-2 bg-zinc-300 text-zinc-950 rounded-xl active:scale-90 transition-transform" aria-label="Ver loja toda"><X size={14}/></button>
          </div>
        )}
        {noveltyMode && (
          <div className="flex items-center justify-between bg-zinc-500/10 border border-zinc-400/20 p-4 rounded-2xl animate-in" data-testid="filter-chip">
            <div className="flex flex-col">
              <span className="text-[8px] font-black uppercase text-zinc-300 tracking-widest">Filtro Ativo</span>
              <span className="text-xs font-black uppercase text-white">🔥 Novidades</span>
            </div>
            <button onClick={() => setNoveltyMode(false)} className="p-2 bg-zinc-300 text-zinc-950 rounded-xl active:scale-90 transition-transform"><X size={14}/></button>
          </div>
        )}

        {/* OFERTAS — carrosséis por campanha (Dia/Semana/Mês), na ordem do Setup */}
        {(() => {
          const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && (currentPage === 1 || !isDesktopViewport) && !searchFocused;
          if (!isDefaultView) return null;
          const orderCfg = Array.isArray(config?.offerCampaignOrder) && config.offerCampaignOrder.length > 0 ? config.offerCampaignOrder : OFFER_CAMPAIGNS;
          const campaignsOrdered = [...orderCfg.filter(c => OFFER_CAMPAIGNS.includes(c)), ...OFFER_CAMPAIGNS.filter(c => !orderCfg.includes(c))];

          const sections = campaignsOrdered.map(camp => ({
            camp,
            list: (products || [])
              .filter(p => isOfferLive(p) && offerCampaign(p) === camp && (p.is_kit || (p.stock || 0) > 0))
              .sort((a, b) =>
                ((a.offer_order ?? 999) - (b.offer_order ?? 999)) ||
                ((offerEndsAt(a)?.getTime() || 0) - (offerEndsAt(b)?.getTime() || 0))
              ),
          })).filter(s => s.list.length > 0);
          if (sections.length === 0) return null;

          return sections.map(({ camp, list }, secIdx) => {
            const suffix = (CAMPAIGN_LABELS[camp] || 'Ofertas').replace(/^Ofertas\s*/i, '');
            return (
              <section
                key={camp}
                className="relative -mx-6 lg:mx-0 lg:rounded-3xl overflow-hidden animate-in"
                data-testid={`offers-section-${camp}`}
                style={{ background: 'radial-gradient(120% 80% at 50% 0%, rgba(245,158,11,0.08) 0%, rgba(9,9,11,0) 58%)' }}
              >
                <div className="absolute top-0 left-[12%] right-[12%] h-px bg-offer/35" aria-hidden="true" />
                <div className="px-6 pt-9 pb-5">
                  <div className="flex items-end justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 mb-2.5">
                        <Flame size={13} className="fill-amber-400 text-amber-400" />
                        <span className="text-[9px] font-black uppercase tracking-[0.4em]" style={{ color: '#fbbf24' }}>Por tempo limitado</span>
                        <span className="h-px w-6 bg-amber-400/40" />
                      </div>
                      <h2 className="font-black uppercase text-white leading-[0.88] tracking-tight" style={{ fontSize: '2.35rem' }}>
                        Ofertas<br/>
                        <span className="italic font-serif text-offer" style={{ fontWeight: 500 }}>{suffix}</span>
                      </h2>
                    </div>
                    <div className="flex flex-col items-end pb-1">
                      <span className="text-[8px] font-black uppercase tracking-[0.3em] text-white/35">Acaba à 00h</span>
                      <span className="text-[10px] font-black tabular-nums text-amber-300/80">
                        {String(list.length).padStart(2, '0')} <span className="text-white/30">{list.length === 1 ? 'peça' : 'peças'}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div
                  className="flex gap-3 overflow-x-auto overflow-y-hidden no-scrollbar snap-x snap-mandatory pb-9 px-6 carousel-scroll"
                  style={{ touchAction: 'pan-x pan-y' }}
                  data-testid={`offers-rail-${camp}`}
                >
                  {list.map((product, idx) => {
                    const pct = offerPercent(product);
                    const novo = offerPrice(product);
                    return (
                      <motion.div
                        key={product.id}
                        initial={prefersReducedMotion ? false : { opacity: 0, y: 16 }}
                        whileInView={{ opacity: 1, y: 0 }}
                        viewport={{ once: true, margin: '80px' }}
                        transition={{ duration: 0.5, delay: Math.min(idx, 6) * 0.06, ease: [0.16, 1, 0.3, 1] }}
                        className="shrink-0 w-[52%] max-w-[200px] snap-start touch-manipulation"
                        data-testid={`offer-card-${product.id}`}
                      >
                        <div className="rounded-2xl border border-offer/35 bg-[var(--flux-surface)]">
                          <button
                            type="button"
                            onClick={() => handleProductClick(product)}
                            className="block w-full text-left rounded-[15px] overflow-hidden bg-[var(--flux-void)] shadow-[0_5px_8px_rgba(0,0,0,0.34)]"
                          >
                            <div className="aspect-[4/5] relative overflow-hidden">
                              <ProductImage src={product.image} alt={displayName(product)} order={10 + secIdx * 40 + idx} sizes="(min-width: 385px) 200px, 52vw" />
                              <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/10 to-transparent pointer-events-none" />
                              <div className="absolute top-2 left-2 z-10 flex items-center gap-1 text-flux-ink text-[10px] font-black px-2 py-1 rounded-md bg-offer shadow-[0_2px_8px_rgba(245,158,11,0.28)]">
                                <Flame size={9} className="fill-flux-ink" /> -{pct}%
                              </div>
                              <div className="absolute bottom-2 left-2 right-2 z-10 flex justify-center">
                                <OfferCountdown target={offerEndsAt(product)} variant="compact" onExpire={bumpOffers} />
                              </div>
                            </div>
                            <div className="p-3">
                              {/* Nome no card de oferta — mesmo tratamento do catálogo (legível, 2 linhas reservadas) */}
                              <h3 className="uppercase line-clamp-2 mb-1.5" style={{ color: '#E4E4E7', fontSize: '11px', fontWeight: 600, letterSpacing: '0.04em', lineHeight: 1.35, minHeight: '2.7em' }}>{displayName(product)}</h3>
                              <div className="flex items-baseline gap-2">
                                <span style={{ color: 'var(--flux-offer)', fontSize: '14.5px', fontFamily: "'Archivo', sans-serif", fontWeight: 800, letterSpacing: '-0.02em' }}>{formatBRL(novo)}</span>
                                <span style={{ color: '#71717A', fontSize: '10px', fontWeight: 600, textDecoration: 'line-through' }}>{formatBRL(product.price || 0)}</span>
                              </div>
                            </div>
                          </button>
                        </div>
                      </motion.div>
                    );
                  })}
                  <div className="shrink-0 w-2" aria-hidden="true" />
                </div>
                <div className="h-px bg-gradient-to-r from-transparent via-amber-400/20 to-transparent mb-2" aria-hidden="true" />
              </section>
            );
          });
        })()}

        {/* DESTAQUES */}
        {(() => {
          const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && (currentPage === 1 || !isDesktopViewport) && !searchFocused;
          if (!isDefaultView) return null;
          const featured = (products || [])
            .filter(p => p.featured && !isHighlightExcluded(p) && (p.is_kit || (p.stock || 0) > 0))
            .sort((a, b) => (a.featured_order ?? 999) - (b.featured_order ?? 999));
          if (featured.length === 0) return null;
          return (
            <section
              className="relative -mx-6 lg:mx-0 lg:rounded-3xl overflow-hidden animate-in"
              data-testid="featured-section"
              style={{ background: 'radial-gradient(120% 80% at 50% 0%, rgba(228,228,231,0.06) 0%, rgba(9,9,11,0) 55%), linear-gradient(180deg, rgba(9,9,11,0) 0%, rgba(9,9,11,0) 100%)' }}
            >
              {/* Linha luminosa superior */}
              <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-white/25 to-transparent" aria-hidden="true" />

              {/* Carrossel — cada destaque é O MESMO bloco (N.º + Em Destaque + card), lado a lado */}
              <div
                className="flex gap-4 overflow-x-auto overflow-y-hidden no-scrollbar snap-x snap-mandatory px-6 lg:px-8 carousel-scroll"
                data-testid="featured-carousel"
              >
                {featured.map((product, idx) => {
                  const imgs = [product.image, ...((Array.isArray(product.gallery) ? product.gallery : []))].filter(Boolean);
                  return (
                    <div
                      key={product.id}
                      data-testid={`featured-slide-${product.id}`}
                      className="snap-center shrink-0 w-[88%] max-w-[480px] lg:w-[420px] lg:max-w-none"
                    >
                      {/* Cabeçalho editorial — idêntico ao original; N.º por produto */}
                      <div className="pt-10 pb-6">
                        <div className="flex items-end justify-between gap-4">
                          <div>
                            <div className="flex items-center gap-2 mb-3">
                              <span className="text-[9px] font-black uppercase tracking-[0.45em] text-white/40">N.º {String(idx + 1).padStart(2, '0')}</span>
                              <span className="h-px w-6 bg-white/25" />
                            </div>
                            <h2 className="font-black uppercase text-white leading-[0.88] tracking-tight" style={{ fontSize: '2.35rem' }}>
                              Em<br/>
                              <span className="italic font-serif text-white/85" style={{ fontWeight: 500 }}>Destaque</span>
                            </h2>
                          </div>
                          <div className="flex flex-col items-end pb-1">
                            <span className="text-[8px] font-black uppercase tracking-[0.3em] text-white/35">Seleção</span>
                            <span className="text-[10px] font-black tabular-nums text-white/70">
                              {String(featured.length).padStart(2, '0')} <span className="text-white/30">peças</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* HERO — card grande, presença de loja real */}
                      <div className="block w-full text-left touch-manipulation">
                        <div className="relative">
                          {/* Glow ambiente */}
                          <div className="absolute -inset-x-3 -top-2 -bottom-7 bg-gradient-to-b from-white/7 via-white/[0.015] to-transparent rounded-t-[14px] rounded-b-[36px] blur-2xl opacity-70 pointer-events-none" aria-hidden="true" />
                          {/* Borda platina */}
                          <div className="relative p-[1.5px] rounded-t-[12px] rounded-b-[28px] bg-gradient-to-b from-white/26 via-white/10 to-white/5">
                            <div className="rounded-t-[10.5px] rounded-b-[26.5px] overflow-hidden bg-zinc-950 shadow-[0_22px_32px_-18px_rgba(0,0,0,0.96),0_34px_48px_-28px_rgba(232,234,236,0.16)]">
                              <div className="aspect-[4/5] relative" onClick={() => handleProductClick(product)} style={{ cursor: 'pointer' }}>
                                <AutoScrollGallery auto startDelay={2000} count={imgs.length}>
                                  {imgs.map((imgSrc, i) => (
                                    <div key={i} style={{ scrollSnapAlign: 'start', scrollSnapStop: 'always', flexShrink: 0, width: '100%', height: '100%', position: 'relative' }}>
                                      <ProductImage src={imgSrc} alt={displayName(product)} priority={idx === 0 && i === 0} order={i === 0 ? 20 + idx : 1500 + idx * 10 + i} sizes="(min-width: 1024px) 420px, (min-width: 545px) 480px, 88vw" />
                                    </div>
                                  ))}
                                </AutoScrollGallery>
                                {/* Vinheta lateral premium */}
                                <div className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(120% 80% at 50% 35%, transparent 50%, rgba(0,0,0,0.45) 100%)' }} />
                                {/* Gradient inferior */}
                                <div className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-zinc-950 via-zinc-950/55 to-transparent pointer-events-none" />
                                {/* Conteúdo sobre a imagem */}
                                <div className="absolute inset-x-0 bottom-0 p-5 z-10">
                                  <div className="flex items-center gap-2 mb-2.5">
                                    <span className="text-[8px] font-black uppercase tracking-[0.35em] text-white/55">Em destaque</span>
                                    <span className="h-px flex-1 bg-white/15" />
                                  </div>
                                  {!product.is_kit && (
                                    <h3 className="font-black text-white text-[15px] uppercase leading-tight mb-3 line-clamp-2 drop-shadow-lg">{displayName(product)}</h3>
                                  )}
                                  <div className="flex items-end justify-between">
                                    <div className="flex flex-col">
                                      <span className="text-[8px] font-black uppercase tracking-[0.3em] text-white/45">A partir de</span>
                                      <span className="font-black text-white text-2xl leading-none mt-1 drop-shadow-lg">{formatBRL(product.price || 0)}</span>
                                    </div>
                                    <span className="flex items-center gap-2 bg-white text-zinc-950 px-4 py-2.5 rounded-full font-black text-[9px] uppercase tracking-[0.2em] shadow-[0_8px_30px_rgba(255,255,255,0.18)]">
                                      Ver peça <ArrowRight size={11} />
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div className="shrink-0 w-2" aria-hidden="true" />
              </div>

              {/* Linha luminosa inferior */}
              <div className="h-px bg-gradient-to-r from-transparent via-white/15 to-transparent mt-8 mb-2" aria-hidden="true" />
            </section>
          );
        })()}

        {/* SUB-BANNER (meio) — vídeo/faixa entre Destaques e Peças */}
        {(() => {
          const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && (currentPage === 1 || !isDesktopViewport) && !searchFocused;
          if (!isDefaultView || !midBanner) return null;
          // Destino do CTA = campanha atual do sub-banner (hoje: bermudas destroyed).
          const goToCampaign = () => navigateToSubcategory('BERMUDA', 'DESTROYED');
          return <div data-testid="subbanner-slot"><SubBanner banner={midBanner} whatsapp={config?.whatsapp} onCta={goToCampaign} /></div>;
        })()}

        {/* ── LETREIRO DE MARCA (marquee streetwear) — só na home limpa.
            (O spotlight "A mais pedida" foi removido em 2026-07-11: brigava
            com a seção "Em Destaque", que já faz o papel de vitrine premium.) */}
        {(() => {
          const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && (currentPage === 1 || !isDesktopViewport) && !searchFocused;
          if (!isDefaultView) return null;
          return (
            <div className="-mx-6 lg:mx-0 marquee-wrap" aria-hidden="true">
              {/* Só IDENTIDADE aqui — as promessas de compra (frete, cartão,
                  retire) já vivem na faixa do topo; repetir = redundância. */}
              <div className="marquee-track">
                {[0, 1].map(i => (
                  <span key={i} className="marquee-seg">
                    <span className="mq-solid">Fluxo Outlet</span><span className="mq-sep">✦</span>
                    <span className="mq-outline">Streetwear premium</span><span className="mq-sep">✦</span>
                    <span className="mq-solid">Uberaba</span><span className="mq-sep">✦</span>
                  </span>
                ))}
              </div>
            </div>
          );
        })()}

        {/* NOVIDADES — peças mais recentes (created_at/id) com estoque, só na
            home limpa. "Ver todas" ordena a grade por novidades. */}
        {(() => {
          const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && (currentPage === 1 || !isDesktopViewport) && !searchFocused;
          if (!isDefaultView || newestProducts.length === 0) return null;
          return (
            <section className="pt-1 animate-in" data-testid="novidades-section">
              <div className="flex items-center justify-between gap-3 mb-3">
                <p className="flux-section-title flex items-center gap-2.5">
                  <Zap size={12} className="text-flux" /> Novidades
                </p>
                <button
                  type="button"
                  onClick={() => { setSortMode('novidades'); setCurrentPage(1); document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
                  data-testid="novidades-ver-todas"
                  className="flux-chip flux-chip--ghost"
                >
                  Ver todas
                </button>
              </div>
              <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-5 px-5 lg:mx-0 lg:px-0" style={{ touchAction: 'pan-x pan-y' }} data-testid="novidades-rail">
                {newestProducts.map(p => {
                  const live = isOfferLive(p);
                  const eff = live ? offerPrice(p) : ((p.promotional_price > 0 && p.promotional_price < p.price) ? p.promotional_price : (p.price || 0));
                  return (
                    <button key={p.id} onClick={() => handleProductClick(p)} className="shrink-0 w-36 lg:w-44 text-left group" data-testid={`novidade-card-${p.id}`}>
                      <div className="flux-rail-card aspect-[4/5] relative mb-2.5">
                        <img src={optimizeImage(p.image, 400, 80)} loading="lazy" decoding="async" className="w-full h-full object-cover group-active:scale-105 transition-transform duration-300" alt={displayName(p)} />
                      </div>
                      <p className="flux-rail-name">{displayName(p)}</p>
                      <p className="flux-rail-price">{formatBRL(eff)}</p>
                      {!live && <p className="text-[9px] font-bold" style={{ color: '#32BCAD' }}>{formatBRL(eff * 0.95)} no Pix</p>}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })()}

        {/* KITS PRONTOS — carrossel na home (pedido da Vitoria 2026-12-16):
            a área de kits sozinha não é intuitiva pra leigo; aqui o kit
            aparece na jornada, tocar abre o modal com as peças vinculadas
            e "Ver tudo" leva à área de kits filtrada. Só na home limpa. */}
        {(() => {
          const isDefaultView = !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && (selectedSize === 'TODOS' || !selectedSize) && selectedColor === 'TODOS' && priceRange === 'TODOS' && !searchQuery.trim() && !activeCollectionFilter && !selectionSkus && (currentPage === 1 || !isDesktopViewport) && !searchFocused;
          const kits = (products || []).filter(p => p.is_kit && p.is_active !== false && p.image);
          if (!isDefaultView || kits.length === 0) return null;
          return (
            <section className="pt-1 animate-in" data-testid="kits-section">
              <div className="flex items-center justify-between gap-3 mb-3">
                <p className="flux-section-title flex items-center gap-2.5">
                  <Zap size={12} className="text-amber-300 fill-amber-300" /> Kits prontos
                </p>
                <button
                  type="button"
                  onClick={() => { setKitsOnly(true); setCurrentPage(1); document.getElementById('catalog-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
                  data-testid="kits-ver-tudo"
                  className="flux-chip flux-chip--ghost"
                >
                  Ver tudo
                </button>
              </div>
              <div className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-5 px-5 lg:mx-0 lg:px-0 pb-1" style={{ touchAction: 'pan-x pan-y', scrollPaddingLeft: '20px' }} data-testid="kits-rail">
                {kits.map(p => {
                  const live = isOfferLive(p);
                  const eff = live ? offerPrice(p) : ((p.promotional_price > 0 && p.promotional_price < p.price) ? p.promotional_price : (p.price || 0));
                  return (
                    <button key={p.id} onClick={() => handleProductClick(p)} className="shrink-0 w-44 lg:w-52 text-left group snap-start" data-testid={`kit-card-${p.id}`}>
                      <div className="flux-rail-card aspect-[4/5] relative mb-2.5">
                        <img src={optimizeImage(p.image, 500, 80)} loading="lazy" decoding="async" className="w-full h-full object-cover group-active:scale-105 transition-transform duration-300" alt={displayName(p)} />
                      </div>
                      <p className="flux-kit-name">{displayName(p)}</p>
                      <p className="flux-rail-price">{formatBRL(eff)}</p>
                      <p className="text-[9px] font-bold mt-0.5" style={{ color: '#32BCAD' }}>{formatBRL(eff * 0.95)} no Pix <span className="text-zinc-500 font-semibold">· {eff >= 50 ? 'até 2x no cartão' : '1x no cartão'}</span></p>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })()}

        {/* Vistos recentemente — trilha horizontal (só fora de busca, p/ não poluir) */}
        {recentlyViewedProducts.length > 0 && !searchActive && !searchFocused && (
          <div className="pt-1 animate-in" data-testid="recently-viewed">
            <p className="flux-section-title mb-4">Vistos recentemente</p>
            <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-5 px-5 lg:mx-0 lg:px-0" style={{ touchAction: 'pan-x pan-y' }}>
              {recentlyViewedProducts.filter(p => p.is_kit || (p.stock || 0) > 0).map(p => (
                <button key={p.id} onClick={() => handleProductClick(p)} className="shrink-0 w-24 lg:w-32 text-left group">
                  <div className="aspect-[3/4] rounded-xl overflow-hidden bg-zinc-900 border border-white/5 relative mb-1.5">
                    <img src={optimizeImage(p.image, 300, 78)} loading="lazy" decoding="async" className="w-full h-full object-cover group-active:scale-105 transition-transform duration-300" alt={displayName(p)} />
                    {p.is_kit && <span className="absolute top-1.5 left-1.5 z-10 flex items-center gap-1 bg-offer text-flux-ink text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-md"><Zap size={8} className="fill-flux-ink"/> Kit</span>}
                  </div>
                  <p className="text-[9px] font-black uppercase text-zinc-300 truncate">{displayName(p)}</p>
                  <p className="text-[10px] font-black text-flux">{formatBRL(p.promotional_price || p.price || 0)}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {(filteredProducts.length > 0 || searchMode) && (
          <div id="products-grid-anchor" className="flex items-end lg:items-center justify-between gap-3 pt-1 animate-in" style={{ scrollMarginTop: '88px' }}>
            <span className="flex flex-col lg:flex-row lg:items-center gap-1 lg:gap-2.5 min-w-0">
              <span className="flux-section-title shrink-0">{searchMode ? 'Produtos Disponíveis' : 'Peças Disponíveis'}</span>
              <span className="text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-300 flex items-center gap-1.5 shrink-0" data-testid="products-count">
                <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 animate-pulse"></span>
                {filteredProducts.length} {filteredProducts.length === 1 ? 'peça' : 'peças'}
              </span>
            </span>
            <div className="flex items-center gap-2.5 min-w-0 shrink-0">
              {!searchMode && <select
                value={sortMode}
                onChange={(e) => { setSortMode(e.target.value); setCurrentPage(1); }}
                aria-label="Ordenar"
                className="hidden lg:block bg-gunmetal border border-white/10 rounded-lg text-[10px] font-black uppercase tracking-wider text-zinc-200 px-2.5 py-1.5 outline-none focus:border-flux/60 cursor-pointer appearance-none w-[132px] lg:w-auto truncate"
                style={{ backgroundImage: 'none' }}
              >
                <option value="relevancia">Ordenar: Padrão da loja</option>
                <option value="novidades">Novidades</option>
                <option value="menor_preco">Menor preço</option>
                <option value="maior_preco">Maior preço</option>
              </select>}
            </div>
          </div>
        )}

        {!productsLoaded && (products || []).length === 0 ? (
           /* SKELETON — 1º acesso sem cache: nunca mostrar catálogo vazio nem produto demo */
           <div className="products-grid-container grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-2.5 lg:gap-4 -mx-5 lg:mx-0 px-1 lg:px-0 w-[calc(100%+40px)] lg:w-full" data-testid="products-skeleton">
             {Array.from({ length: 8 }).map((_, i) => (
               <div key={i} className="rounded-2xl overflow-hidden border flex flex-col" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                 <div className="aspect-[4/5] bg-zinc-800/50 animate-pulse" />
                 <div className="p-3 space-y-2">
                   <div className="h-2.5 w-3/4 bg-zinc-800/60 rounded animate-pulse" />
                   <div className="h-4 w-1/2 bg-zinc-800/60 rounded animate-pulse" />
                   <div className="h-8 w-full bg-zinc-800/40 rounded-md animate-pulse" />
                 </div>
               </div>
             ))}
           </div>
        ) : filteredProducts.length === 0 && !searchMode ? (
           renderEmptyState()
        ) : (
           <>
           {/* `relative`: popLayout tira o card que SAI do fluxo com position
               absolute — sem ancestral posicionado ele saltaria pro lugar errado. */}
           {editorialMobile ? (
             <>
               {renderBloco(editorialProducts.slice(0, BLOCO), 0, 'products-grid', '')}
               {editorialProducts.length > BLOCO && renderBloco(editorialProducts.slice(BLOCO, BLOCO * 2), BLOCO, 'products-grid-bloco2', 'editorial-bloco-2')}
             </>
           ) : renderBloco(gridProducts, 0, 'products-grid', '')}

           {/* No searchMode a grade fica montada mesmo zerada (os exits precisam
               rodar) — o aviso aparece ABAIXO dela, nunca no lugar dela. */}
           {searchMode && filteredProducts.length === 0 && renderEmptyState()}

           {!searchMode && totalPages > 1 && (
             <div className="flex items-center justify-center gap-1.5 pt-8 pb-2 animate-in flex-wrap" data-testid="pagination-controls">
               <button
                 onClick={() => { setCurrentPage(p => Math.max(1, p - 1)); requestAnimationFrame(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'auto', block: 'start' })); }}
                 disabled={currentPage <= 1}
                 className="w-11 h-11 rounded-xl text-base font-black border border-white/10 bg-zinc-900/60 text-white hover:bg-white hover:text-zinc-950 transition-all active:scale-95 disabled:opacity-25 disabled:cursor-not-allowed touch-manipulation flex items-center justify-center"
                 data-testid="pagination-prev" aria-label="Página anterior"
               >
                 ←
               </button>
               {(() => {
                 const pages = [];
                 const delta = 1;
                 const left = Math.max(2, currentPage - delta);
                 const right = Math.min(totalPages - 1, currentPage + delta);
                 pages.push(1);
                 if (left > 2) pages.push('...');
                 for (let i = left; i <= right; i++) pages.push(i);
                 if (right < totalPages - 1) pages.push('...');
                 if (totalPages > 1) pages.push(totalPages);
                 return pages.map((p, i) => {
                   if (p === '...') return <span key={`el-${i}`} className="text-zinc-600 font-black text-xs w-6 text-center select-none">···</span>;
                   return (
                     <button
                       key={p}
                       onClick={() => { setCurrentPage(p); requestAnimationFrame(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'auto', block: 'start' })); }}
                       data-testid={`pagination-page-${p}`} aria-label={`Página ${p}`} aria-current={currentPage === p ? 'page' : undefined}
                       className={`w-11 h-11 rounded-xl text-[11px] font-black border transition-all active:scale-95 touch-manipulation ${currentPage === p ? 'bg-white text-zinc-950 border-white shadow-[0_0_15px_rgba(255,255,255,0.2)]' : 'bg-zinc-900/60 text-zinc-400 border-white/10 hover:border-white/30 hover:text-white'}`}
                     >
                       {p}
                     </button>
                   );
                 });
               })()}
               <button
                 onClick={() => { setCurrentPage(p => Math.min(totalPages, p + 1)); requestAnimationFrame(() => document.getElementById('products-grid-anchor')?.scrollIntoView({ behavior: 'auto', block: 'start' })); }}
                 disabled={currentPage >= totalPages}
                 className="w-11 h-11 rounded-xl text-base font-black border border-white/10 bg-zinc-900/60 text-white hover:bg-white hover:text-zinc-950 transition-all active:scale-95 disabled:opacity-25 disabled:cursor-not-allowed touch-manipulation flex items-center justify-center"
                 data-testid="pagination-next" aria-label="Próxima página"
               >
                 →
               </button>
             </div>
           )}
           {!searchMode && totalPages > 1 && (
             <p data-testid="pagination-count" className="text-center pt-3 pb-2 text-[10px] font-black uppercase tracking-[0.25em] text-zinc-500">
               Página {currentPage} de {totalPages} · {filteredProducts.length} peças
             </p>
           )}
           </>
        )}
      </main>
  );
};

export default CatalogMain;
