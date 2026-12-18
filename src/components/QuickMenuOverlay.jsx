import { AnimatePresence, motion } from 'framer-motion';
import { useDialogLayer } from '../hooks/useDialogLayer';
import { Check, ChevronDown, ChevronRight, Clock, Flame, MapPin, MessageCircle, Package, Search, Star, X, Zap } from 'lucide-react';
import { brandOf } from '../lib/catalogUi';
import { optimizeImage } from '../lib/images';

// Extraído do App.jsx (verbatim) — recebe estado/handlers do App por props.
const QuickMenuOverlay = ({
  resetCatalog,
  categories,
  categorySizesMap,
  config,
  expandedSizeCategory,
  handleOpenUserDrawer,
  kitsOnly,
  noveltyMode,
  products,
  searchQuery,
  selectedBrand,
  selectedCategory,
  selectedSize,
  setExpandedSizeCategory,
  setKitsOnly,
  setNoveltyMode,
  setSearchQuery,
  setSelectedBrand,
  setSelectedCategory,
  setSelectedSize,
  setSelectedSubcategory,
  setShowQuickMenu,
  setShowSizeFilter,
  showQuickMenu,
  showSizeFilter,
}) => {
  // Marcas com contagem REAL (peças ativas, com estoque, fora kits): o desejo
  // mora na marca; tocar filtra a grade. Contagem global, não da categoria
  // atual, pra não mentir quando o cliente troca de categoria.
  const menuBrands = (() => {
    const counts = new Map();
    (products || []).forEach(p => {
      if (!p || p.is_kit || p.is_active === false || (p.stock || 0) <= 0) return;
      const b = brandOf(p);
      if (b) counts.set(b, (counts.get(b) || 0) + 1);
    });
    return [...counts.entries()].map(([brand, count]) => ({ brand, count }))
      .sort((a, b) => b.count - a.count || a.brand.localeCompare(b.brand)).slice(0, 8);
  })();
  // Foto + contagem por categoria: primeira peça COM estoque (foto real, leve).
  const catInfo = {};
  (products || []).forEach(p => {
    if (!p || p.is_kit || p.is_active === false || (p.stock || 0) <= 0 || !p.category) return;
    const cur = catInfo[p.category] || (catInfo[p.category] = { count: 0, image: null });
    cur.count += 1;
    if (!cur.image && p.image) cur.image = p.image;
  });
  // Camada de app: foco entra no fechar (não na busca — sem subir o
  // teclado), preso dentro e devolvido ao hambúrguer. Esc/voltar fecham
  // pelo App; backdrop e arrastar pra esquerda já fechavam.
  useDialogLayer('menu', showQuickMenu, '[data-testid="btn-header-menu"]');
  const goCatalog = () => { setShowQuickMenu(false); setTimeout(() => (document.getElementById('products-grid-anchor') || document.getElementById('catalog-section'))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); };
  return (
<AnimatePresence>
        {showQuickMenu && (
          <motion.div
            key="quick-menu-overlay"
            className="fixed inset-0 z-[200] flex" role="dialog" aria-modal="true" aria-label="Menu da loja" data-dialog-layer="menu" data-testid="quick-menu"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" data-testid="menu-backdrop" onClick={() => setShowQuickMenu(false)} />
            <motion.div
              className="relative bg-zinc-950 border-r border-white/10 rounded-r-[28px] shadow-2xl overflow-y-auto flex flex-col"
              style={{ width: '82vw', maxWidth: '340px', height: '100dvh', paddingTop: 'env(safe-area-inset-top)', touchAction: 'pan-y' }}
              drag="x" dragDirectionLock dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: 0.6, right: 0.05 }}
              onDragEnd={(e, info) => { if (info.offset.x < -70 || info.velocity.x < -500) setShowQuickMenu(false); }}
              initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }}
              transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-5 pt-6 pb-4 border-b border-white/5 shrink-0">
                <span className="text-[9px] font-black uppercase tracking-widest text-zinc-500">Peça escolhida a dedo · Uberaba</span>
                <button type="button" onClick={() => setShowQuickMenu(false)} aria-label="Fechar menu" data-dialog-autofocus data-testid="btn-close-menu" className="text-zinc-400 hover:text-white touch-manipulation w-11 h-11 -mr-2 flex items-center justify-center rounded-full active:bg-white/10"><X size={20} /></button>
              </div>
              <div className="px-5 space-y-5 py-4 flex-1 overflow-y-auto" style={{ paddingBottom: 'max(40px, env(safe-area-inset-bottom))' }}>

                {/* Bloco A — Busca */}
                <div className="relative">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none" size={18} />
                  <input
                    type="text"
                    placeholder="Peça ou marca" aria-label="Buscar peça, marca ou tamanho"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') goCatalog(); }}
                    className="w-full bg-gunmetal border border-white/10 rounded-2xl py-4 pl-12 pr-10 text-[16px] font-bold text-white outline-none focus:border-flux/40"
                  />
                  {searchQuery && (
                    <button type="button" onClick={() => setSearchQuery('')} className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white touch-manipulation">
                      <X size={16} />
                    </button>
                  )}
                </div>

                {/* Bloco B — Atalhos de descoberta */}
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { Icon: Flame, label: 'Novidades', active: noveltyMode, action: () => { setNoveltyMode(true); setSelectedCategory('TODOS'); setSelectedBrand('TODOS'); setSelectedSubcategory('TODOS'); setSelectedSize('TODOS'); setKitsOnly(false); setSearchQuery(''); goCatalog(); } },
                    { Icon: Star, label: 'Ver tudo', active: !noveltyMode && !kitsOnly && selectedCategory === 'TODOS' && selectedBrand === 'TODOS' && selectedSize === 'TODOS' && !searchQuery, action: () => { resetCatalog({ scrollTop: false }); goCatalog(); } },
                    { Icon: Zap, label: 'Kits', active: kitsOnly, action: () => { setKitsOnly(true); setNoveltyMode(false); setSelectedCategory('TODOS'); setSelectedBrand('TODOS'); setSelectedSubcategory('TODOS'); setSelectedSize('TODOS'); setSearchQuery(''); goCatalog(); } },
                  ].map(({ Icon, label, active, action }) => (
                    <button key={label} type="button" onClick={action} className={`bg-gunmetal border rounded-2xl py-3 flex flex-col items-center gap-1.5 touch-manipulation active:scale-95 transition-transform ${active ? 'border-flux/50' : 'border-white/10'}`}>
                      <Icon size={18} className={active ? 'text-flux' : 'text-zinc-400'} strokeWidth={2.2} />
                      <span className={`text-[9px] font-black uppercase tracking-widest ${active ? 'text-flux' : 'text-zinc-400'}`}>{label}</span>
                    </button>
                  ))}
                </div>

                <div className="h-px bg-white/5" />

                {/* Marcas — o desejo mora aqui; contagem real, toque filtra */}
                {menuBrands.length > 0 && (
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-zinc-500 mb-3">Marcas</p>
                    <div className="flex flex-wrap gap-2">
                      {menuBrands.map(({ brand, count }) => (
                        <button
                          key={brand}
                          type="button"
                          onClick={() => { setSelectedBrand(selectedBrand === brand ? 'TODOS' : brand); setSelectedCategory('TODOS'); setSelectedSubcategory('TODOS'); setSelectedSize('TODOS'); setKitsOnly(false); setNoveltyMode(false); setSearchQuery(''); goCatalog(); }}
                          data-testid={`menu-brand-${brand}`}
                          className={`min-h-[44px] px-3.5 rounded-full border touch-manipulation active:scale-95 transition-transform flex items-center gap-1.5 ${selectedBrand === brand ? 'bg-white border-white' : 'bg-gunmetal border-white/10'}`}
                        >
                          <span className={`text-[11px] font-black uppercase tracking-wide ${selectedBrand === brand ? 'text-zinc-950' : 'text-white'}`}>{brand}</span>
                          <span className={`text-[9px] font-bold ${selectedBrand === brand ? 'text-zinc-500' : 'text-zinc-500'}`}>{count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="h-px bg-white/5" />

                {/* Tamanhos — accordion por categoria */}
                {Object.keys(categorySizesMap).length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowSizeFilter(v => !v)}
                      className="flex items-center justify-between w-full min-h-[44px] touch-manipulation" aria-expanded={showSizeFilter}
                    >
                      <p className="text-[9px] font-black uppercase tracking-widest text-zinc-500">Filtrar por tamanho</p>
                      <ChevronDown size={14} className={`text-zinc-500 transition-transform duration-200 ${showSizeFilter ? 'rotate-180' : ''}`} />
                    </button>
                    {showSizeFilter && (
                      <div className="mt-3 space-y-1.5">
                        {Object.entries(categorySizesMap).map(([cat, sizes]) => (
                          <div key={cat}>
                            <button
                              type="button"
                              onClick={() => setExpandedSizeCategory(v => v === cat ? null : cat)}
                              className="flex items-center justify-between w-full px-3 py-2.5 rounded-xl bg-zinc-900 border border-white/5 touch-manipulation active:scale-[0.98] transition-transform"
                            >
                              <span className="text-[11px] font-bold text-zinc-300 uppercase tracking-wide">{cat}</span>
                              <ChevronRight size={13} className={`text-zinc-500 transition-transform duration-200 ${expandedSizeCategory === cat ? 'rotate-90' : ''}`} />
                            </button>
                            {expandedSizeCategory === cat && (
                              <div className="flex flex-wrap gap-2 pt-2 pb-1 px-1">
                                {sizes.map(sz => (
                                  <button
                                    key={sz}
                                    type="button"
                                    onClick={() => { setSelectedCategory(cat); setSelectedSize(sz); setSelectedBrand('TODOS'); setSelectedSubcategory('TODOS'); setKitsOnly(false); setNoveltyMode(false); setSearchQuery(''); goCatalog(); }}
                                    className={`px-3 py-1.5 rounded-lg text-[11px] font-black border touch-manipulation transition-all ${selectedSize === sz && selectedCategory === cat ? 'bg-white text-zinc-950 border-white' : 'bg-zinc-800 border-white/10 text-zinc-400'}`}
                                  >
                                    {sz}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="h-px bg-white/5" />

                {/* Bloco C — Categorias */}
                <div>
                  <p className="text-[9px] font-black uppercase tracking-widest text-zinc-500 mb-3">Categorias</p>
                  <div className="space-y-1.5">
                    {[...categories].filter(c => c !== 'TODOS').sort((a,b) => { const ordem=['CAMISA','CALÇA','BERMUDA','CONJUNTO','TÊNIS','BONÉ','ÓCULOS','CHINELO','BAG/BOLSA','CINTO','RELÓGIO']; const ia=ordem.indexOf(a), ib=ordem.indexOf(b); return (ia<0?99:ia)-(ib<0?99:ib); }).map(cat => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => { setSelectedCategory(cat); setSelectedBrand('TODOS'); setSelectedSubcategory('TODOS'); setSelectedSize('TODOS'); setNoveltyMode(false); setKitsOnly(false); setSearchQuery(''); goCatalog(); }}
                        className={`w-full flex items-center gap-3 bg-gunmetal/50 rounded-2xl pl-2 pr-4 py-2 touch-manipulation active:scale-[0.98] transition-transform border ${selectedCategory === cat ? 'border-flux/30' : 'border-transparent'}`}
                      >
                        {catInfo[cat]?.image ? (
                          <img src={optimizeImage(catInfo[cat].image, 120, 75)} alt="" loading="lazy" decoding="async" onError={e => { if (e.currentTarget.src !== catInfo[cat].image) e.currentTarget.src = catInfo[cat].image; }} className="w-11 h-11 rounded-xl object-cover shrink-0 bg-zinc-900" />
                        ) : (
                          <span className="w-11 h-11 rounded-xl bg-zinc-900 shrink-0 flex items-center justify-center text-zinc-600 font-black">{cat.charAt(0)}</span>
                        )}
                        <span className="flex-1 text-left">
                          <span className={`block font-black text-[12px] uppercase ${selectedCategory === cat ? 'text-flux' : 'text-white'}`}>{cat}</span>
                          {catInfo[cat]?.count > 0 && <span className="block text-[9px] font-bold text-zinc-500">{catInfo[cat].count} {catInfo[cat].count === 1 ? 'peça' : 'peças'}</span>}
                        </span>
                        {selectedCategory === cat ? <Check size={14} className="text-flux shrink-0" /> : <ChevronRight size={14} className="text-zinc-600 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>

              </div>
              {/* Rodapé fixo — WhatsApp sempre visível, sem rolar 11 categorias */}
              <div className="shrink-0 border-t border-white/10 px-5 pt-3" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
                <a href="https://www.google.com/maps/search/?api=1&query=Orlando+Rodrigues+da+Cunha+2396+Abadia+Uberaba+MG" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 pb-1.5 touch-manipulation">
                  <MapPin size={13} className="text-zinc-500 shrink-0" />
                  <span className="text-[10px] font-bold text-zinc-400">Orlando Rodrigues da Cunha, 2396 — Abadia, Uberaba/MG</span>
                </a>
                {/* Horário de fim de ano (Vitoria, 2026-12-18) — sem dias da
                    semana: ela passou só o horário. */}
                <div className="flex items-center gap-2 pb-3">
                  <Clock size={13} className="text-zinc-500 shrink-0" />
                  <span className="text-[10px] font-bold text-zinc-400">Fim de ano: 10h às 20h</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <a
                    href={`https://wa.me/${config.whatsapp}?text=${encodeURIComponent('Oi! Tô no site da Fluxo com uma dúvida antes de comprar.')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 bg-whatsapp/5 border border-whatsapp/30 rounded-2xl px-4 py-3.5 touch-manipulation active:scale-[0.98] transition-transform"
                  >
                    <MessageCircle size={16} className="text-whatsapp shrink-0" />
                    <div>
                      <p className="font-black text-[11px] uppercase text-white">WhatsApp</p>
                      <p className="text-[9px] text-zinc-500">Dúvida? Chama aqui</p>
                    </div>
                  </a>
                  <button
                    type="button"
                    onClick={() => { handleOpenUserDrawer(); setShowQuickMenu(false); }}
                    className="w-full flex items-center gap-3 bg-zinc-900 border border-white/10 rounded-2xl px-4 py-3.5 touch-manipulation active:scale-[0.98] transition-transform"
                  >
                    <Package size={16} className="text-zinc-400 shrink-0" />
                    <div className="text-left">
                      <p className="font-black text-[11px] uppercase text-white">Meus Pedidos</p>
                      <p className="text-[9px] text-zinc-500">Seu histórico</p>
                    </div>
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
  );
};

export default QuickMenuOverlay;
