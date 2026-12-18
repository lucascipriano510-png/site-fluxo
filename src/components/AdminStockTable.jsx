import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { upsertProduct } from '../lib/supabase';
import { T, num, Panel, EmptyState, ActionButton, DataTable } from './AdminUI';

// ============================================================
// TABELA ÚNICA + GRADE DE TAMANHOS EM LOTE (auditoria 17/12)
// Uma tabela só pra conferir e corrigir preço/estoque por tamanho
// de várias peças de uma vez, sem abrir produto por produto.
// Regras de carga:
// - nada salva sozinho: edição fica marcada (dirty) até "Salvar lote"
// - salvar pede confirmação com o resumo (peças, unidades +/-, preços)
// - grava peça a peça via upsertProduct e só limpa a marca do que o
//   banco confirmou; falha mantém a edição e diz qual peça falhou
// - kit fica fora (estoque do kit é derivado das peças)
// - tamanho que a peça não tem aparece "—": criar tamanho novo é no
//   formulário do produto, pra não nascer tamanho errado em lote
// ============================================================

const SIZE_ORDER = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'G1', 'G2', 'U', 'ÚNICO', 'PADRÃO'];
const sizeRank = (s) => {
  const up = String(s).toUpperCase();
  const i = SIZE_ORDER.indexOf(up);
  if (i >= 0) return [0, i, ''];
  const n = parseFloat(up.replace(',', '.'));
  if (Number.isFinite(n)) return [1, n, up];
  return [2, 0, up];
};
const compareSizes = (a, b) => {
  const ra = sizeRank(a); const rb = sizeRank(b);
  return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2]);
};
const normSizes = (p) => (Array.isArray(p.sizes) ? p.sizes : [])
  .map((s) => (typeof s === 'string' ? { size: s, stock: Number(p.stock || 0) } : { size: String(s.size || ''), stock: Number(s.stock || 0) }))
  .filter((s) => s.size);

export default function AdminStockTable({ products = [], setProducts, showToast }) {
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('TODOS');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  // dirty: { [productId]: { price?: number, sizes?: { [size]: qty } } }
  const [dirty, setDirty] = useState({});
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const categories = useMemo(() => {
    const set = new Set();
    (products || []).forEach((p) => { if (!p.is_kit && p.category) set.add(p.category); });
    return Array.from(set).sort();
  }, [products]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products || [])
      .filter((p) => !p.is_kit)
      .filter((p) => showInactive || p.is_active !== false)
      .filter((p) => catFilter === 'TODOS' || (p.category || '') === catFilter)
      .filter((p) => !onlyChanged || dirty[p.id])
      .filter((p) => !q || `${p.name || ''} ${p.sku || ''} ${p.category || ''}`.toLowerCase().includes(q))
      .sort((a, b) => String(a.sku || '').localeCompare(String(b.sku || ''), 'pt-BR', { numeric: true }));
  }, [products, search, catFilter, onlyChanged, showInactive, dirty]);

  const sizeColumns = useMemo(() => {
    const set = new Set();
    rows.forEach((p) => normSizes(p).forEach((s) => set.add(String(s.size).toUpperCase())));
    return Array.from(set).sort(compareSizes);
  }, [rows]);

  const changedIds = Object.keys(dirty);
  const summary = useMemo(() => {
    let unitsDelta = 0; let priceChanges = 0;
    changedIds.forEach((id) => {
      const p = (products || []).find((x) => x.id === id);
      const d = dirty[id];
      if (!p || !d) return;
      if (d.price != null && Number(d.price) !== Number(p.price)) priceChanges += 1;
      normSizes(p).forEach((s) => {
        const next = d.sizes?.[String(s.size).toUpperCase()];
        if (next != null) unitsDelta += Number(next) - Number(s.stock);
      });
    });
    return { pieces: changedIds.length, unitsDelta, priceChanges };
  }, [dirty, products, changedIds]);

  const setCell = (product, size, raw) => {
    const qty = raw === '' ? 0 : Math.max(0, parseInt(raw, 10) || 0);
    const original = normSizes(product).find((s) => String(s.size).toUpperCase() === size);
    setDirty((prev) => {
      const next = { ...prev };
      const entry = { ...(next[product.id] || {}), sizes: { ...(next[product.id]?.sizes || {}) } };
      if (original && qty === Number(original.stock)) delete entry.sizes[size];
      else entry.sizes[size] = qty;
      if (Object.keys(entry.sizes).length === 0) delete entry.sizes;
      if (!entry.sizes && entry.price == null) delete next[product.id];
      else next[product.id] = entry;
      return next;
    });
  };

  const setPrice = (product, raw) => {
    const price = raw === '' ? null : Number(String(raw).replace(',', '.'));
    setDirty((prev) => {
      const next = { ...prev };
      const entry = { ...(next[product.id] || {}) };
      if (price == null || !Number.isFinite(price) || price === Number(product.price)) delete entry.price;
      else entry.price = price;
      if (!entry.sizes && entry.price == null) delete next[product.id];
      else next[product.id] = entry;
      return next;
    });
  };

  const saveBatch = async () => {
    if (saving || changedIds.length === 0) return;
    // Preço inválido não vai pro banco.
    const badPrice = changedIds.find((id) => dirty[id]?.price != null && !(dirty[id].price > 0));
    if (badPrice) { showToast?.('Preço precisa ser maior que zero. Corrija a peça marcada.', 'error'); return; }
    setSaving(true);
    const saved = [];
    const failed = [];
    for (const id of changedIds) {
      const p = (products || []).find((x) => x.id === id);
      if (!p) continue;
      const d = dirty[id];
      const sizes = normSizes(p).map((s) => {
        const key = String(s.size).toUpperCase();
        return { size: s.size, stock: d.sizes?.[key] != null ? Number(d.sizes[key]) : Number(s.stock) };
      });
      const updated = {
        ...p,
        sizes,
        stock: sizes.length ? sizes.reduce((acc, s) => acc + s.stock, 0) : Number(p.stock || 0),
        ...(d.price != null ? { price: Number(d.price) } : {}),
      };
      try {
        await upsertProduct(updated);
        saved.push(updated);
      } catch (e) {
        failed.push({ sku: p.sku || p.name, message: e?.message || 'erro' });
      }
    }
    if (saved.length) {
      setProducts?.((prev) => prev.map((p) => saved.find((u) => u.id === p.id) || p));
      setDirty((prev) => {
        const next = { ...prev };
        saved.forEach((u) => delete next[u.id]);
        return next;
      });
    }
    setSaving(false);
    setConfirming(false);
    if (failed.length === 0) {
      showToast?.(`Lote salvo: ${saved.length} peça(s) confirmada(s) no banco.`, 'success');
    } else {
      showToast?.(
        `Salvou ${saved.length}; falhou ${failed.length} (${failed.map((f) => f.sku).join(', ')}). A edição que falhou continua marcada.`,
        'error',
      );
    }
  };

  const inputCls = 'w-[52px] rounded-md border px-1.5 py-1 text-center text-[13px] outline-none focus:border-emerald-400/60';
  const columns = [
    { key: 'peca', label: 'Peça' },
    { key: 'preco', label: 'Preço', align: 'right' },
    ...sizeColumns.map((s) => ({ key: `tam-${s}`, label: s, align: 'center' })),
    { key: 'total', label: 'Total', align: 'center' },
  ];

  return (
    <div className="p-4 lg:p-6">
      <Panel
        title="Tabela e tamanhos"
        pad={false}
        action={changedIds.length > 0 ? (
          <span className="text-[12px] font-medium" style={{ color: T.warn, ...num }}>
            {summary.pieces} peça(s) alterada(s) sem salvar
          </span>
        ) : null}
      >
        <div className="flex flex-wrap items-center gap-2 px-4 py-3" style={{ borderBottom: `1px solid ${T.borderSoft}` }}>
          <label className="relative min-w-[180px] flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: T.faint }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nome, SKU ou categoria"
              aria-label="Buscar peça"
              className="min-h-[40px] w-full rounded-lg border bg-transparent pl-8 pr-3 text-[13px] text-white outline-none focus:border-emerald-400/60"
              style={{ borderColor: T.border }}
            />
          </label>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            aria-label="Categoria"
            className="min-h-[40px] rounded-lg border bg-[#16161A] px-2.5 text-[13px] text-white outline-none"
            style={{ borderColor: T.border }}
          >
            <option value="TODOS">Todas as categorias</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <label className="flex min-h-[40px] items-center gap-1.5 text-[12px]" style={{ color: T.muted }}>
            <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} />
            Só alteradas
          </label>
          <label className="flex min-h-[40px] items-center gap-1.5 text-[12px]" style={{ color: T.muted }}>
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Inativas
          </label>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            title={onlyChanged ? 'Nenhuma peça alterada' : 'Nenhuma peça nesse filtro'}
            desc={onlyChanged ? 'Edite um tamanho ou preço e ela aparece aqui antes de salvar.' : 'Limpe a busca ou troque a categoria.'}
          />
        ) : (
          <DataTable columns={columns} minWidth={560 + sizeColumns.length * 64} label="Estoque por tamanho">
            {rows.map((p) => {
              const sizes = normSizes(p);
              const bySize = Object.fromEntries(sizes.map((s) => [String(s.size).toUpperCase(), s.stock]));
              const d = dirty[p.id];
              const total = sizes.reduce((acc, s) => {
                const key = String(s.size).toUpperCase();
                return acc + (d?.sizes?.[key] != null ? Number(d.sizes[key]) : Number(s.stock));
              }, 0);
              return (
                <tr key={p.id} style={{ borderTop: `1px solid ${T.borderSoft}`, background: d ? 'rgba(251,191,36,0.04)' : 'transparent' }}>
                  <td className="sticky left-0 z-[5] max-w-[220px] px-3 py-2" style={{ background: d ? '#17150f' : T.panel }}>
                    <p className="truncate text-[13px] font-medium" style={{ color: T.text }}>{p.name}</p>
                    <p className="text-[11px]" style={{ color: T.faint, ...num }}>
                      SKU {p.sku || '—'} · {p.category || '—'}{p.is_active === false ? ' · inativa' : ''}
                    </p>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <input
                      inputMode="decimal"
                      aria-label={`Preço de ${p.name}`}
                      defaultValue={Number(p.price || 0).toFixed(2).replace('.', ',')}
                      key={`${p.id}-${p.price}`}
                      onBlur={(e) => setPrice(p, e.target.value)}
                      className={`${inputCls} w-[76px] text-right`}
                      style={{
                        color: d?.price != null ? T.warn : T.text,
                        borderColor: d?.price != null ? 'rgba(251,191,36,0.45)' : T.border,
                        background: 'rgba(255,255,255,0.03)', ...num,
                      }}
                    />
                  </td>
                  {sizeColumns.map((size) => {
                    const has = size in bySize;
                    const changed = d?.sizes?.[size] != null;
                    return (
                      <td key={size} className="px-1.5 py-2 text-center">
                        {has ? (
                          <input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            aria-label={`${p.name} tamanho ${size}`}
                            value={changed ? d.sizes[size] : bySize[size]}
                            onChange={(e) => setCell(p, size, e.target.value)}
                            className={inputCls}
                            style={{
                              color: changed ? T.warn : (bySize[size] === 0 ? T.faint : T.text),
                              borderColor: changed ? 'rgba(251,191,36,0.45)' : T.border,
                              background: changed ? 'rgba(251,191,36,0.08)' : 'rgba(255,255,255,0.03)', ...num,
                            }}
                          />
                        ) : (
                          <span className="text-[13px]" style={{ color: T.faint }} aria-hidden="true">—</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 text-center text-[13px] font-semibold" style={{ color: total === 0 ? T.danger : T.text, ...num }}>
                    {total}
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}

        <div className="flex flex-wrap items-center gap-2 px-4 py-3" style={{ borderTop: `1px solid ${T.borderSoft}` }}>
          <p className="mr-auto text-[12px]" style={{ color: T.faint, ...num }}>
            {rows.length} peça(s) na tabela · kit fora (estoque derivado) · tamanho novo nasce no formulário do produto
          </p>
          {changedIds.length > 0 && !confirming && (
            <>
              <ActionButton onClick={() => setDirty({})}>Descartar alterações</ActionButton>
              <ActionButton tone="accent" onClick={() => setConfirming(true)}>
                Salvar lote ({summary.pieces})
              </ActionButton>
            </>
          )}
          {confirming && (
            <div className="flex flex-wrap items-center gap-2" role="alertdialog" aria-label="Confirmar salvamento em lote">
              <p className="text-[13px]" style={{ color: T.text, ...num }}>
                Salvar {summary.pieces} peça(s)
                {summary.unitsDelta !== 0 ? `, estoque ${summary.unitsDelta > 0 ? '+' : ''}${summary.unitsDelta} unidade(s)` : ''}
                {summary.priceChanges ? `, ${summary.priceChanges} preço(s)` : ''}?
              </p>
              <ActionButton onClick={() => setConfirming(false)}>Voltar</ActionButton>
              <ActionButton tone="accent" onClick={saveBatch}>
                {saving ? 'Salvando…' : 'Confirmar e salvar'}
              </ActionButton>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
