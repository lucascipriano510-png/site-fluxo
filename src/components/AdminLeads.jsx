import { useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Box, Check, Clock, Columns3, Copy, Database, Edit3, List, Megaphone, MessageCircle, Plus, ShieldCheck, Store, Truck, Undo2, X } from 'lucide-react';
import { createMetaEventId, dispatchCAPIPurchase, dispatchCAPIRefund } from '../lib/capi';
import { getMetaCatalogId, getMetaCatalogVariantId } from '../lib/metaCatalogId';
import { formatBRL } from '../lib/format';
import { customerStages, effectiveFulfillmentStatus, fulfillmentLabel, isPaidOrder, stageIndex, FULFILLMENT_STAGES } from '../lib/fulfillment';
import { cancelOrder, cancelVerificationLink, confirmOrderSale, fetchVerificationLinks, generateVerificationLink, getOrderPurchaseEventId, markOrderPurchaseSent, updateOrderFulfillment, updateOrderPhone, updateOrderStatus, updateOrderValue } from '../lib/orders';
import { formatPhoneBR } from '../lib/phone';
import { fetchProducts } from '../lib/supabase';
import ManualSale from './ManualSale';

// =====================================================================
// Pedidos — Kanban (operação) + Lista (consulta/histórico)
//
// Kanban é a visão padrão: o trabalho do dia é mover pedido PAGO
// (recebido → separado → pronto/enviado → entregue). A lista continua
// pra tudo: cancelados, concluídos sem pagamento online, CSV, edição.
// Pagamento é fato do backend (paid_at/payment_status em lead._raw);
// etapa é fulfillment_status. Mover etapa NUNCA mexe em status/estoque
// — a baixa do pedido pago online já aconteceu na confirmação do
// pagamento, por isso pedido pago não pede "Concluir" de novo.
// =====================================================================

const rawOf = (lead) => lead?._raw || {};
const isPaid = (lead) => isPaidOrder(rawOf(lead));
const stageOf = (lead) => effectiveFulfillmentStatus(rawOf(lead)); // null = aguardando pagamento
const STAGE_DEF = Object.fromEntries(FULFILLMENT_STAGES.map((s) => [s.id, s]));
const FAILED_PAYMENT = ['expired', 'rejected', 'cancelled', 'canceled', 'failed'];

const paymentMethodLabel = (method) => {
  const v = String(method || '').toLowerCase();
  if (!v) return null;
  if (v.includes('pix')) return 'Pix';
  if (v.includes('debit')) return 'Cartão de débito';
  if (v.includes('card') || v.includes('credit') || v.includes('cart')) return 'Cartão';
  if (v.includes('boleto')) return 'Boleto';
  return v.charAt(0).toUpperCase() + v.slice(1);
};

// "14:32" hoje; "17/12 · 14:32" nos outros dias.
const paidAtLabel = (raw) => {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (d >= today) return time;
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} · ${time}`;
};

const waitingLabel = (raw) => {
  if (!raw) return null;
  const diffMin = Math.floor((Date.now() - new Date(raw).getTime()) / 60000);
  if (!Number.isFinite(diffMin) || diffMin < 1) return 'agora';
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `há ${diffH} h`;
  const diffD = Math.floor(diffH / 24);
  const restH = diffH % 24;
  return restH ? `há ${diffD} d ${restH} h` : `há ${diffD} d`;
};

// Quando o pedido entrou na etapa atual (fallback: etapa anterior).
const stageEnteredAt = (lead) => {
  const raw = rawOf(lead);
  const stage = stageOf(lead);
  if (!stage) return raw.created_at || null;
  const pos = stageIndex(stage);
  const byPositionDesc = [...FULFILLMENT_STAGES]
    .filter((s) => s.position <= pos)
    .sort((a, b) => b.position - a.position);
  for (const def of byPositionDesc) {
    if (raw[def.dateField]) return raw[def.dateField];
  }
  return raw.created_at || null;
};

// Coluna do kanban. Cancelado e concluído sem pagamento online ficam
// fora do quadro (vivem na lista) — kanban é fluxo de pedido vivo.
const columnKeyOf = (lead) => {
  const status = lead.status || 'NOVO';
  if (status === 'CANCELADO') return null;
  if (isPaid(lead)) {
    const stage = stageOf(lead) || 'recebido';
    return stage === 'pronto_retirada' || stage === 'enviado' ? 'pronto_enviado' : stage;
  }
  if (status === 'NOVO' || status === 'EM ATENDIMENTO') return 'aguardando';
  return null;
};

const backStageOf = (lead) => {
  const raw = rawOf(lead);
  switch (stageOf(lead)) {
    case 'separado': return 'recebido';
    case 'pronto_retirada':
    case 'enviado': return 'separado';
    case 'entregue': {
      if (raw.ready_at && (!raw.shipped_at || raw.ready_at >= raw.shipped_at)) return 'pronto_retirada';
      return 'enviado';
    }
    default: return null; // recebido não volta: pagamento não se desfaz aqui
  }
};

const advanceActionsOf = (lead) => {
  switch (stageOf(lead)) {
    case 'recebido':
      return [{ stage: 'separado', label: 'Marcar separado' }];
    case 'separado':
      return [
        { stage: 'pronto_retirada', label: 'Pronto pra retirada', icon: Store },
        { stage: 'enviado', label: 'Enviado', icon: Truck },
      ];
    case 'pronto_retirada':
      return [{ stage: 'entregue', label: 'Marcar retirado' }];
    case 'enviado':
      return [{ stage: 'entregue', label: 'Marcar entregue' }];
    default:
      return [];
  }
};

const stageShortLabel = (stage, lead) =>
  stage === 'entregue' ? fulfillmentLabel(stage, rawOf(lead)) : (STAGE_DEF[stage]?.label || stage);

const itemsSummary = (lead) => {
  const items = Array.isArray(lead.items) ? lead.items : [];
  if (!items.length) return 'Sem itens';
  const first = items[0];
  const qty = first.quantity || first.qty || 1;
  const head = `${qty}x ${first.name || 'Peça'}${first.size ? ` · ${first.size}` : ''}`;
  const rest = items.length - 1;
  return rest > 0 ? `${head}  +${rest} ${rest === 1 ? 'item' : 'itens'}` : head;
};

// Badge de pagamento: fato, sem inventar. Legado sem campo de
// pagamento e já concluído/cancelado não ganha badge.
const PaymentBadge = ({ lead }) => {
  const raw = rawOf(lead);
  const method = paymentMethodLabel(raw.payment_method);
  if (isPaid(lead)) {
    const amount = raw.payment_amount ?? lead.value ?? 0;
    const when = paidAtLabel(raw.paid_at);
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-[10px] font-black uppercase tracking-wide leading-tight">
        <Check size={11} strokeWidth={3} />
        Pago{method ? ` · ${method}` : ''} · {formatBRL(amount)}{when ? ` · ${when}` : ''}
      </span>
    );
  }
  const status = lead.status || 'NOVO';
  if (FAILED_PAYMENT.includes(String(raw.payment_status || '').toLowerCase())) {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-zinc-800 border border-white/5 text-zinc-400 text-[10px] font-black uppercase tracking-wide">
        Pagamento não concluído
      </span>
    );
  }
  if (status === 'NOVO' || status === 'EM ATENDIMENTO') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-400 text-[10px] font-black uppercase tracking-wide">
        <Clock size={11} />
        Aguardando pagamento{method ? ` · ${method}` : ''}
      </span>
    );
  }
  return null;
};

const STAGE_CHIP_COLORS = {
  recebido: 'text-blue-400 border-blue-500/25 bg-blue-500/10',
  separado: 'text-violet-400 border-violet-500/25 bg-violet-500/10',
  pronto_retirada: 'text-cyan-400 border-cyan-500/25 bg-cyan-500/10',
  enviado: 'text-cyan-400 border-cyan-500/25 bg-cyan-500/10',
  entregue: 'text-emerald-400 border-emerald-500/25 bg-emerald-500/10',
};

const StageChip = ({ lead }) => {
  if (!isPaid(lead) || lead.status === 'CANCELADO') return null;
  const stage = stageOf(lead) || 'recebido';
  return (
    <span className={`inline-flex items-center px-2.5 py-1 rounded-full border text-[10px] font-black uppercase tracking-wide ${STAGE_CHIP_COLORS[stage] || STAGE_CHIP_COLORS.recebido}`}>
      {fulfillmentLabel(stage, rawOf(lead))}
    </span>
  );
};

// Avançar (44px, primário) + voltar (discreto). Separado tem dois
// destinos: retirada na loja ou envio — quem opera escolhe.
const StageActions = ({ lead, busy, onMove }) => {
  const advances = advanceActionsOf(lead);
  const back = backStageOf(lead);
  if (!advances.length && !back) return null;
  if (!advances.length && back) {
    return (
      <button
        type="button"
        disabled={busy}
        onClick={(e) => { e.stopPropagation(); onMove(lead, back); }}
        data-testid={`back-${lead.orderNumber}`}
        className="w-full min-h-[44px] rounded-xl bg-zinc-800/70 border border-white/5 text-zinc-400 text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
      >
        <Undo2 size={12} /> Voltar pra {stageShortLabel(back, lead)}
      </button>
    );
  }
  const advanceButtons = advances.map((action) => {
    const Icon = action.icon;
    return (
      <button
        key={action.stage}
        type="button"
        disabled={busy}
        onClick={(e) => { e.stopPropagation(); onMove(lead, action.stage); }}
        data-testid={`advance-${lead.orderNumber}-${action.stage}`}
        className={`flex-1 min-w-0 min-h-[44px] px-2 rounded-xl bg-emerald-500 text-zinc-950 font-black uppercase leading-tight flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation ${advances.length > 1 ? 'text-[9px] tracking-normal' : 'text-[10px] tracking-wide'}`}
      >
        {Icon && <Icon size={13} className="shrink-0" />}
        <span className="min-w-0">{busy ? 'Movendo…' : action.label}</span>
      </button>
    );
  });
  // Dois destinos (Separado): botões lado a lado em largura cheia e o
  // voltar discreto embaixo — no card estreito do desktop não clipa.
  if (advances.length > 1) {
    return (
      <div className="space-y-2">
        <div className="flex gap-2">{advanceButtons}</div>
        {back && (
          <button
            type="button"
            disabled={busy}
            onClick={(e) => { e.stopPropagation(); onMove(lead, back); }}
            data-testid={`back-${lead.orderNumber}`}
            className="w-full min-h-[36px] rounded-xl text-zinc-500 text-[9px] font-black uppercase tracking-widest flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
          >
            <Undo2 size={11} /> Voltar pra {stageShortLabel(back, lead)}
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="flex gap-2">
      {back && (
        <button
          type="button"
          disabled={busy}
          onClick={(e) => { e.stopPropagation(); onMove(lead, back); }}
          data-testid={`back-${lead.orderNumber}`}
          aria-label={`Voltar pra ${stageShortLabel(back, lead)}`}
          title={`Voltar pra ${stageShortLabel(back, lead)}`}
          className="w-11 min-h-[44px] shrink-0 rounded-xl bg-zinc-800/70 border border-white/5 text-zinc-500 flex items-center justify-center active:scale-95 disabled:opacity-50 touch-manipulation"
        >
          <Undo2 size={14} />
        </button>
      )}
      {advanceButtons}
    </div>
  );
};

// Timeline das 4 posições visuais (pronto/enviado = mesma posição).
const FulfillmentTimeline = ({ lead }) => {
  const stages = customerStages(rawOf(lead));
  const current = stageIndex(stageOf(lead));
  return (
    <div className="relative pt-1">
      <div className="absolute top-[6px] left-[12.5%] right-[12.5%] h-px bg-zinc-800" />
      <div
        className="absolute top-[6px] left-[12.5%] h-px bg-emerald-500 transition-all"
        style={{ width: current > 0 ? `${(current / 3) * 75}%` : '0%' }}
      />
      <div className="relative grid grid-cols-4">
        {stages.map((stage) => (
          <div key={stage.position} className="flex flex-col items-center text-center px-1">
            <span className={`w-[13px] h-[13px] rounded-full border-2 shrink-0 ${
              stage.state === 'done'
                ? 'bg-emerald-500 border-emerald-500'
                : stage.state === 'current'
                  ? 'bg-zinc-950 border-emerald-400'
                  : 'bg-zinc-950 border-zinc-700'
            }`} />
            <span className={`mt-2 text-[9px] font-black uppercase tracking-wide leading-tight ${stage.state === 'upcoming' ? 'text-zinc-600' : 'text-zinc-200'}`}>
              {stage.label}
            </span>
            <span className="mt-0.5 text-[9px] font-semibold text-zinc-500">
              {stage.at ? paidAtLabel(stage.at) : '—'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

const KANBAN_COLUMNS = [
  { key: 'aguardando', label: 'Aguardando pagamento', hint: 'Pagou, cai em Recebido', dot: 'bg-amber-400' },
  { key: 'recebido', label: 'Recebido', hint: 'Pago, separar as peças', dot: 'bg-blue-400' },
  { key: 'separado', label: 'Separado', hint: 'Pronto pra retirar ou enviar', dot: 'bg-violet-400' },
  { key: 'pronto_enviado', label: 'Pronto / Enviado', hint: 'Aguardando retirada ou entrega', dot: 'bg-cyan-400' },
  { key: 'entregue', label: 'Entregue', hint: 'Pedido fechado', dot: 'bg-emerald-400' },
];
const KANBAN_RENDER_CAP = 30;
const VIEW_STORAGE_KEY = 'fluxo-admin-pedidos-view-v1';

// Confirmação manual de número: cliente pediu link (fora da janela de
// 24h da Meta) e espera a equipe mandar no WhatsApp dele. Só status
// vivo entra na fila; confirmado/cancelado/expirado some da seção.
const VERIFICATION_TERMINAL = ['verified', 'confirmed', 'used', 'cancelled', 'canceled', 'expired', 'rejected'];
const verificationStatusLabel = (status) => {
  const s = String(status || '').toLowerCase();
  if (['sent', 'link_sent', 'enviado'].includes(s)) return 'Link enviado';
  if (['pending', 'requested', 'aguardando', 'waiting'].includes(s)) return 'Aguardando envio';
  return status ? String(status) : 'Aguardando envio';
};

const AdminLeads = ({ leads, setLeads, products, setProducts, showToast, config, mapOrderRow , onOpenCrm }) => {
  const [showManualSale, setShowManualSale] = useState(false);
  const [expandedLead, setExpandedLead] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [updatingLeadId, setUpdatingLeadId] = useState(null); // P17: trava clique repetido por pedido
  const [editingPhoneId, setEditingPhoneId] = useState(null);
  const [editingPhoneValue, setEditingPhoneValue] = useState('');
  const [editingValueId, setEditingValueId] = useState(null);
  const [editingValueText, setEditingValueText] = useState('');
  // Filtro: 'NOVOS' = NOVO + EM ATENDIMENTO; 'CONCLUÍDOS' e 'CANCELADOS' ficam separados
  const [leadsFilter, setLeadsFilter] = useState('NOVOS');
  // Kanban primeiro: operação do dia é mover pedido pago. Lista é consulta.
  const [view, setView] = useState(() => {
    try { return localStorage.getItem(VIEW_STORAGE_KEY) === 'lista' ? 'lista' : 'kanban'; }
    catch { return 'kanban'; }
  });
  const [dragLeadId, setDragLeadId] = useState(null);
  const [dragOverCol, setDragOverCol] = useState(null);
  const [branchChoiceId, setBranchChoiceId] = useState(null);
  const [verificationLinks, setVerificationLinks] = useState([]);
  const [verificationBusyId, setVerificationBusyId] = useState(null);
  const [, setNowTick] = useState(0);
  const justDraggedRef = useRef(0);

  // "Tempo esperando" não pode congelar com o quadro aberto.
  useEffect(() => {
    const timer = setInterval(() => setNowTick((t) => t + 1), 60000);
    return () => clearInterval(timer);
  }, []);

  const changeView = (next) => {
    setView(next);
    try { localStorage.setItem(VIEW_STORAGE_KEY, next); } catch { /* sem persistência, sem drama */ }
  };

  // Fila de confirmações pendentes: busca ao montar + a cada 60s.
  // Falha (backend ainda subindo, rede) é silenciosa e mantém a fila
  // anterior — nada de toast a cada minuto nem seção piscando.
  const refreshVerificationLinks = async () => {
    try {
      const links = await fetchVerificationLinks();
      setVerificationLinks(links.filter((l) => !VERIFICATION_TERMINAL.includes(String(l?.status || '').toLowerCase())));
    } catch { /* mantém o que já está na tela */ }
  };
  useEffect(() => {
    refreshVerificationLinks();
    const timer = setInterval(refreshVerificationLinks, 60000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const verificationMessage = (name, link) => {
    const primeiroNome = String(name || '').trim().split(/\s+/)[0];
    return `${primeiroNome ? `Oi, ${primeiroNome}! ` : 'Oi! '}Aqui é da Fluxo Outlet. Pra confirmar seu número e liberar o pagamento online, abre este link e toca em confirmar: ${link}`;
  };

  const sendVerificationLink = async (item) => {
    if (verificationBusyId) return;
    // Abre a aba já no clique: window.open depois do await cai no
    // bloqueador de popup. Se gerar falhar, fecha a aba vazia.
    const win = window.open('', '_blank');
    setVerificationBusyId(item.id);
    try {
      const data = await generateVerificationLink(item.id);
      const link = String(data?.link || '');
      if (!link) throw new Error('O servidor não devolveu o link.');
      let digits = String(data?.phone || item.phone || '').replace(/\D/g, '');
      if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) digits = digits.slice(2);
      const url = `https://wa.me/55${digits}?text=${encodeURIComponent(verificationMessage(data?.name || item.name, link))}`;
      if (win) { win.opener = null; win.location.href = url; }
      else window.open(url, '_blank', 'noopener,noreferrer');
      showToast('Link gerado — é só enviar no WhatsApp.');
      refreshVerificationLinks();
    } catch (err) {
      try { win?.close(); } catch { /* aba já foi */ }
      showToast(err?.message || 'Erro ao gerar o link.', 'error');
    } finally {
      setVerificationBusyId(null);
    }
  };

  const copyVerificationLink = async (item) => {
    if (verificationBusyId) return;
    setVerificationBusyId(item.id);
    try {
      const data = await generateVerificationLink(item.id);
      const link = String(data?.link || '');
      if (!link) throw new Error('O servidor não devolveu o link.');
      try {
        await navigator.clipboard.writeText(link);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = link;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast('Link copiado!');
      refreshVerificationLinks();
    } catch (err) {
      showToast(err?.message || 'Erro ao gerar o link.', 'error');
    } finally {
      setVerificationBusyId(null);
    }
  };

  const cancelVerification = async (item) => {
    if (verificationBusyId) return;
    setVerificationBusyId(item.id);
    try {
      await cancelVerificationLink(item.id);
      setVerificationLinks((prev) => prev.filter((l) => l.id !== item.id));
      showToast('Pedido de confirmação cancelado.');
    } catch (err) {
      showToast(err?.message || 'Erro ao cancelar.', 'error');
    } finally {
      setVerificationBusyId(null);
    }
  };

  const openPhoneEditor = (lead) => {
    setEditingPhoneId(lead.id);
    setEditingPhoneValue(String(lead.phone || ''));
  };

  const savePhoneEdit = async () => {
    const lead = leads.find(l => l.id === editingPhoneId);
    if (!lead) { setEditingPhoneId(null); return; }
    const cleaned = editingPhoneValue.replace(/\D/g, '');
    if (cleaned.length < 10) { showToast('Telefone inválido (mín. 10 dígitos com DDD).', 'error'); return; }
    try {
      await updateOrderPhone(lead._raw?.id || lead.id, cleaned);
      setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, phone: cleaned } : l));
      showToast('Telefone atualizado!');
      setEditingPhoneId(null);
    } catch (err) {
      console.log('[PHONE_EDIT_ERROR]', err);
      showToast('Erro ao atualizar telefone.', 'error');
    }
  };

  const openValueEditor = (lead) => {
    setEditingValueId(lead.id);
    setEditingValueText(String(Number(lead.value || 0).toFixed(2)).replace('.', ','));
  };

  const saveValueEdit = async () => {
    const lead = leads.find(l => l.id === editingValueId);
    if (!lead) { setEditingValueId(null); return; }
    const parsed = Number(String(editingValueText).replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed < 0) { showToast('Valor inválido.', 'error'); return; }
    const original = Number(lead.value || 0);
    try {
      await updateOrderValue(lead._raw?.id || lead.id, parsed);
      setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, value: parsed } : l));
      const diff = parsed - original;
      const msg = diff === 0
        ? 'Valor atualizado.'
        : diff < 0
          ? `Desconto de ${formatBRL(Math.abs(diff))} aplicado.`
          : `Acréscimo de ${formatBRL(diff)} aplicado.`;
      showToast(msg);
      setEditingValueId(null);
    } catch (err) {
      console.log('[VALUE_EDIT_ERROR]', err);
      showToast('Erro ao atualizar valor.', 'error');
    }
  };

  const updateLeadStatus = async (id, newStatus) => {
    if (updatingLeadId === id) return; // P17: ignora clique repetido/rápido no mesmo pedido
    const leadToUpdate = leads.find(l => l.id === id);
    if (!leadToUpdate) return;
    const oldStatus = leadToUpdate.status || 'NOVO';
    setUpdatingLeadId(id);
    try {
      // Sistema 3.0: estoque só baixa quando admin confirma a venda (CONCLUÍDO)
      if (oldStatus !== 'CONCLUÍDO' && newStatus === 'CONCLUÍDO') {
        // monta order no formato esperado por confirmOrderSale
        const orderForSale = {
          id: leadToUpdate._raw?.id || leadToUpdate.id,
          items: (leadToUpdate.items || []).map(i => ({
            id: i.id, size: i.size, qty: i.qty || i.quantity || 1,
          })),
        };
        await confirmOrderSale(orderForSale);
        // Atualiza local: marca como concluído. O `value` é preservado pelo spread,
        // então o totalRevenue do Dashboard é recalculado em tempo real (useMemo).
        // A persistência no Supabase já foi feita por confirmOrderSale acima.
        setLeads(prev => prev.map(l => l.id === id ? { ...l, status: 'CONCLUÍDO' } : l));
        try { setProducts(await fetchProducts()); } catch (refreshErr) { console.warn('[STOCK_REFRESH]', refreshErr?.message); }
        showToast('Venda confirmada e estoque atualizado!');
        // 🔴 P17: Purchase idempotente — a trava vive no BANCO (orders.meta_purchase_event_id),
        // não no status em memória. Relê o pedido: se já tem event_id, NÃO dispara de novo
        // (cobre clique repetido e CANCELADO→CONCLUÍDO). Só grava a trava se a Meta aceitar.
        const purchaseOrderId = leadToUpdate._raw?.id || leadToUpdate.id;
        try {
          const alreadySent = await getOrderPurchaseEventId(purchaseOrderId);
          if (!alreadySent) {
            const purchaseEventId = createMetaEventId();
            // EMQ: usa os parâmetros do CLIENTE capturados no checkout (gravados no
            // pedido), não os do admin. Melhora o match do Purchase.
            const raw = leadToUpdate._raw || {};
            // CATÁLOGO: envia o SKU como grupo e o item do tamanho comprado —
            // permite atribuir a VENDA à variante no feed novo e ao SKU legado.
            const orderItems = Array.isArray(leadToUpdate.items) ? leadToUpdate.items : [];
            const metaItems = orderItems.map((item) => {
              const product = products.find((candidate) => String(candidate.id) === String(item.id)) || item;
              const groupId = item.meta_group_id || getMetaCatalogId(product, products);
              const variantId = getMetaCatalogVariantId(product, item.size, products);
              const contentId = variantId && variantId !== groupId
                ? variantId
                : (item.meta_content_id || variantId || groupId);
              return { ...item, meta_group_id: groupId, meta_content_id: contentId };
            });
            const contentIds = [...new Set(metaItems.flatMap((item) => [item.meta_group_id, item.meta_content_id]).filter(Boolean))];
            const res = await dispatchCAPIPurchase({
              phone: leadToUpdate.phone,
              value: leadToUpdate.value,
              name: leadToUpdate.name,
              event_id: purchaseEventId,
              fbp: raw.fbp || null,
              fbc: raw.fbc || null,
              event_source_url: raw.src_url || null,
              user_agent: raw.client_ua || null,
              content_ids: contentIds,
              contents: metaItems.map(i => ({ id: i.meta_content_id, quantity: Number(i.qty || i.quantity || 1), item_price: Number(i.price || 0) })),
            });
            if (res?.ok) await markOrderPurchaseSent(purchaseOrderId, purchaseEventId);
          }
        } catch (capiErr) {
          console.warn('[CAPI_PURCHASE]', capiErr?.message || capiErr);
        }
      } else if (newStatus === 'CANCELADO') {
        await cancelOrder(leadToUpdate._raw?.id || leadToUpdate.id);
        if (oldStatus === 'CONCLUÍDO') {
          try { setProducts(await fetchProducts()); } catch (refreshErr) { console.warn('[STOCK_REFRESH]', refreshErr?.message); }
          showToast('Pedido cancelado e estoque devolvido.');
        } else showToast('Pedido cancelado.');

        setLeads(prev => prev.map(l => l.id === id ? { ...l, status: 'CANCELADO' } : l));
        // 🔴 CAPI — fire-and-forget: dispara Refund para a Meta (com Advanced Matching)
        dispatchCAPIRefund({
          phone: leadToUpdate.phone,
          value: leadToUpdate.value,
          name: leadToUpdate.name,
        }).catch(() => {});
      } else {
        // Outros status (NOVO, EM ATENDIMENTO) — persiste no Supabase
        await updateOrderStatus(leadToUpdate._raw?.id || leadToUpdate.id, newStatus);
        setLeads(prev => prev.map(l => l.id === id ? { ...l, status: newStatus } : l));
        showToast('Status atualizado.');
      }
    } catch (err) {
      console.log('[CRM_ERROR]', err); // 5. CATCH
      showToast(/estoque insuficiente/i.test(err?.message || '')
        ? err.message
        : 'Erro ao atualizar status.', 'error');
    } finally {
      setIsProcessing(false); // 6. FINALLY
      setUpdatingLeadId(null);
    }
  };

  // Mover etapa do kanban: otimista com rollback. Não toca status nem
  // estoque — só fulfillment_status + timestamp da etapa no backend.
  const moveFulfillment = async (lead, stage) => {
    if (!lead || updatingLeadId === lead.id) return; // trava clique repetido
    if (!isPaid(lead)) {
      showToast('Esse pedido ainda não pagou — ele entra em Recebido quando o pagamento confirmar.', 'error');
      return;
    }
    const current = stageOf(lead) || 'recebido';
    if (current === stage) return;
    const prevRaw = lead._raw;
    const targetPos = stageIndex(stage);
    const currentPos = stageIndex(current);
    const optimisticRaw = { ...prevRaw, fulfillment_status: stage };
    for (const def of FULFILLMENT_STAGES) {
      if (def.id === 'recebido') continue; // paid_at nunca se apaga
      if (def.position > targetPos) optimisticRaw[def.dateField] = null;
      else if (def.position === targetPos && def.id !== stage) optimisticRaw[def.dateField] = null;
    }
    const targetDef = STAGE_DEF[stage];
    if (targetDef && stage !== 'recebido'
      && (targetPos >= currentPos || !optimisticRaw[targetDef.dateField])) {
      optimisticRaw[targetDef.dateField] = new Date().toISOString();
    }
    setUpdatingLeadId(lead.id);
    setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, _raw: optimisticRaw } : l));
    try {
      const result = await updateOrderFulfillment(prevRaw?.id || lead.id, stage);
      const serverOrder = result?.order || result?.data || null;
      if (serverOrder && typeof serverOrder === 'object') {
        setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, _raw: { ...optimisticRaw, ...serverOrder } } : l));
      }
      showToast(`Pedido #${lead.orderNumber} → ${fulfillmentLabel(stage, optimisticRaw)}`);
    } catch (err) {
      setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, _raw: prevRaw } : l));
      showToast(err?.message || 'Erro ao mover o pedido. Etapa restaurada.', 'error');
    } finally {
      setUpdatingLeadId(null);
      setBranchChoiceId(null);
    }
  };

  const handleDropOnColumn = (colKey) => {
    const lead = (leads || []).find(l => l.id === dragLeadId);
    setDragOverCol(null);
    setDragLeadId(null);
    if (!lead || columnKeyOf(lead) === colKey) return;
    if (colKey === 'aguardando') {
      showToast('Pagamento confirmado não volta pra aguardando. Pra desfazer, cancele o pedido na lista.', 'error');
      return;
    }
    if (!isPaid(lead)) {
      showToast('Esse pedido ainda não pagou — ele entra em Recebido quando o pagamento confirmar.', 'error');
      return;
    }
    if (colKey === 'pronto_enviado') {
      // Coluna tem dois destinos; arrastar não decide por quem opera.
      if (stageOf(lead) === 'entregue') moveFulfillment(lead, backStageOf(lead));
      else setBranchChoiceId(lead.id);
      return;
    }
    moveFulfillment(lead, colKey);
  };

  const openInList = (lead) => {
    if (Date.now() - justDraggedRef.current < 250) return; // clique pós-drag não abre
    const status = lead.status || 'NOVO';
    setLeadsFilter(status === 'CONCLUÍDO' ? 'CONCLUÍDOS' : status === 'CANCELADO' ? 'CANCELADOS' : 'NOVOS');
    setExpandedLead(lead.id);
    changeView('lista');
  };

  const statusColors = { 'NOVO': 'text-blue-500', 'EM ATENDIMENTO': 'text-amber-500', 'CONCLUÍDO': 'text-emerald-500', 'CANCELADO': 'text-red-500' };

  // Captura inteligente de data/hora do pedido
  const smartDate = (raw) => {
    if (!raw) return null;
    const d   = new Date(raw);
    const now  = new Date();
    const diffMs  = now - d;
    const diffMin = Math.floor(diffMs / 60000);
    const diffH   = Math.floor(diffMin / 60);
    const time    = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const today   = new Date(now); today.setHours(0,0,0,0);
    const yest    = new Date(today); yest.setDate(yest.getDate() - 1);

    if (diffMin < 1)   return { label: 'Agora mesmo',                      fresh: true  };
    if (diffMin < 60)  return { label: `Há ${diffMin}min · ${time}`,       fresh: true  };
    if (diffH   < 3)   return { label: `Há ${diffH}h · ${time}`,           fresh: false };
    if (d >= today)    return { label: `Hoje · ${time}`,                    fresh: false };
    if (d >= yest)     return { label: `Ontem · ${time}`,                   fresh: false };
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffDays < 7) {
      const wd = d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.','');
      return { label: `${wd.charAt(0).toUpperCase()}${wd.slice(1)} · ${time}`, fresh: false };
    }
    const ds = d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' });
    return { label: `${ds} · ${time}`, fresh: false };
  };

  // Data completa para exibição no painel expandido
  const fullDate = (raw) => {
    if (!raw) return '—';
    return new Date(raw).toLocaleString('pt-BR', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  };

  const exportCSV = () => {
    if (!leads || leads.length === 0) { showToast('Nenhum pedido para exportar.', 'error'); return; }
    const esc = (v) => {
      const s = String(v == null ? '' : v);
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g,'""')}"` : s;
    };
    const header = ['Pedido','Data','Cliente','WhatsApp','Status','Pagamento','Etapa','Total (R$)','Itens'];
    const rows = leads.map(l => {
      const raw = rawOf(l);
      const pagamento = isPaid(l)
        ? `Pago${paymentMethodLabel(raw.payment_method) ? ` ${paymentMethodLabel(raw.payment_method)}` : ''} ${Number(raw.payment_amount ?? l.value ?? 0).toFixed(2).replace('.', ',')}${raw.paid_at ? ` em ${new Date(raw.paid_at).toLocaleString('pt-BR')}` : ''}`
        : (l.status === 'NOVO' || l.status === 'EM ATENDIMENTO') ? 'Aguardando pagamento' : '';
      return [
        l.orderNumber,
        l.date,
        l.name,
        l.phone,
        l.status || 'NOVO',
        pagamento,
        isPaid(l) ? fulfillmentLabel(stageOf(l) || 'recebido', raw) : '',
        Number(l.value || 0).toFixed(2).replace('.', ','),
        (l.items || []).map(i => `${i.quantity || i.qty || 1}x ${i.name} (${i.size || 'U'})`).join(' | '),
      ];
    });
    const csv = '\uFEFF' + [header, ...rows].map(r => r.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pedidos-${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('CSV exportado!');
  };

  const novosCount = (leads || []).filter(l => (l.status || 'NOVO') === 'NOVO' || l.status === 'EM ATENDIMENTO').length;
  const concluidosCount = (leads || []).filter(l => l.status === 'CONCLUÍDO').length;
  const canceladosCount = (leads || []).filter(l => l.status === 'CANCELADO').length;
  const concluidosSemPagamentoCount = (leads || []).filter(l => l.status === 'CONCLUÍDO' && !isPaid(l)).length;
  const aguardandoCount = (leads || []).filter(l => columnKeyOf(l) === 'aguardando').length;
  const pagosEmAndamentoCount = (leads || []).filter(l => isPaid(l) && l.status !== 'CANCELADO' && stageOf(l) !== 'entregue').length;

  const visibleLeads = (leads || []).filter(l => {
    const st = l.status || 'NOVO';
    if (leadsFilter === 'NOVOS') return st === 'NOVO' || st === 'EM ATENDIMENTO';
    if (leadsFilter === 'CONCLUÍDOS') return st === 'CONCLUÍDO';
    if (leadsFilter === 'CANCELADOS') return st === 'CANCELADO';
    return true;
  });

  // Colunas do quadro: quem espera há mais tempo primeiro nas etapas
  // pagas (separar na ordem que pagou); aguardando e entregue, o mais
  // recente primeiro (reserva viva e fechamento recente são o acionável).
  const kanbanColumns = useMemo(() => KANBAN_COLUMNS.map((col) => {
    const items = (leads || []).filter(l => columnKeyOf(l) === col.key);
    const enteredMs = (l) => new Date(stageEnteredAt(l) || 0).getTime() || 0;
    const sorted = [...items].sort((a, b) => (
      col.key === 'aguardando' || col.key === 'entregue'
        ? enteredMs(b) - enteredMs(a)
        : enteredMs(a) - enteredMs(b)
    ));
    return { ...col, items: sorted, total: sorted.reduce((sum, l) => sum + Number(l.value || 0), 0) };
  }), [leads]);

  const branchChoiceLead = branchChoiceId ? (leads || []).find(l => l.id === branchChoiceId) : null;

  const renderKanbanCard = (lead) => {
    const busy = updatingLeadId === lead.id;
    const paid = isPaid(lead);
    const stage = stageOf(lead);
    const enteredAt = stageEnteredAt(lead);
    const waitingMs = enteredAt ? Date.now() - new Date(enteredAt).getTime() : 0;
    const waitingColor = stage === 'entregue'
      ? 'text-zinc-500'
      : waitingMs >= 72 * 3600000 ? 'text-red-400'
      : waitingMs >= 24 * 3600000 ? 'text-amber-400'
      : !paid && waitingMs >= 2 * 3600000 ? 'text-amber-400'
      : 'text-zinc-500';
    return (
      <article
        key={lead.id}
        draggable
        onDragStart={(e) => {
          setDragLeadId(lead.id);
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', String(lead.id)); } catch { /* Safari antigo */ }
        }}
        onDragEnd={() => { justDraggedRef.current = Date.now(); setDragLeadId(null); setDragOverCol(null); }}
        onClick={() => openInList(lead)}
        data-testid={`kanban-card-${lead.orderNumber}`}
        className={`rounded-2xl border bg-zinc-900 p-4 space-y-3 cursor-grab active:cursor-grabbing transition-colors hover:border-white/15 ${dragLeadId === lead.id ? 'opacity-50 border-emerald-500/40' : 'border-white/[0.06]'}`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-black text-zinc-500 tracking-widest">#{lead.orderNumber}</p>
            <h4 className="font-black text-white text-[13px] uppercase truncate">{lead.name || 'Cliente'}</h4>
          </div>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenCrm?.(lead.phone); }}
            aria-label={`Abrir conversa com ${lead.name || 'cliente'}`}
            title="Abrir conversa"
            className="w-9 h-9 shrink-0 rounded-xl bg-zinc-800 border border-white/5 text-emerald-400 flex items-center justify-center active:scale-95 touch-manipulation"
          >
            <MessageCircle size={15} />
          </button>
        </div>
        <p className="text-[11px] font-semibold text-zinc-400 leading-snug line-clamp-2">{itemsSummary(lead)}</p>
        <div className="flex items-center justify-between gap-2">
          <span className="text-emerald-400 font-black text-sm">{formatBRL(lead.value || 0)}</span>
          {enteredAt && (
            <span className={`inline-flex items-center gap-1 text-[9px] font-bold whitespace-nowrap ${waitingColor}`} title={`${paid && stage !== 'entregue' ? 'Nesta etapa desde ' : 'Desde '}${fullDate(enteredAt)}`}>
              <Clock size={10} />
              {waitingLabel(enteredAt)}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <PaymentBadge lead={lead} />
          {(stage === 'pronto_retirada' || stage === 'enviado') && <StageChip lead={lead} />}
          {!paid && lead.status === 'EM ATENDIMENTO' && (
            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-zinc-800 border border-white/5 text-amber-400 text-[10px] font-black uppercase tracking-wide">
              Em atendimento
            </span>
          )}
        </div>
        {paid ? (
          <StageActions lead={lead} busy={busy} onMove={moveFulfillment} />
        ) : (
          <div className="flex gap-2">
            {lead.status !== 'EM ATENDIMENTO' && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => { e.stopPropagation(); updateLeadStatus(lead.id, 'EM ATENDIMENTO'); }}
                className="flex-1 min-h-[44px] rounded-xl bg-zinc-800 border border-white/5 text-white text-[10px] font-black uppercase tracking-widest active:scale-[0.98] disabled:opacity-50 touch-manipulation"
              >
                Atender
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={(e) => { e.stopPropagation(); updateLeadStatus(lead.id, 'CONCLUÍDO'); }}
              className="flex-1 min-h-[44px] rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-[10px] font-black uppercase tracking-widest active:scale-[0.98] disabled:opacity-50 touch-manipulation"
            >
              {busy ? 'Processando…' : 'Concluir venda'}
            </button>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="p-6 animate-in space-y-4 pb-32">
      <div className="flex justify-between items-center mb-2 gap-2">
        <h3 className="font-black italic uppercase text-white tracking-widest text-lg">Pedidos</h3>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowManualSale(true)} className="px-4 py-2.5 bg-emerald-500 text-zinc-950 rounded-xl font-black text-[10px] uppercase tracking-widest flex items-center gap-1.5 active:scale-95 shadow-lg">
            <Plus size={13}/> Venda manual
          </button>
          <button onClick={exportCSV} data-testid="btn-export-csv" className="px-4 py-2.5 bg-zinc-800 border border-white/5 text-white rounded-xl font-black text-[10px] uppercase tracking-widest flex items-center gap-2 active:scale-95 hover:border-emerald-500/30">
            <Database size={12} className="text-emerald-500"/> CSV
          </button>
        </div>
      </div>
      {showManualSale && (
        <ManualSale
          products={products}
          setProducts={setProducts}
          setLeads={setLeads}
          mapOrderRow={mapOrderRow}
          showToast={showToast}
          onClose={() => setShowManualSale(false)}
        />
      )}
      {verificationLinks.length > 0 && (
        <section className="rounded-[24px] border border-amber-500/25 bg-amber-500/[0.05] p-4 space-y-3" data-testid="verification-links">
          <div className="flex items-center gap-2 flex-wrap">
            <ShieldCheck size={15} className="text-amber-400 shrink-0" />
            <h4 className="font-black text-white text-[11px] uppercase tracking-widest">Confirmações pendentes</h4>
            <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/25 text-amber-300 text-[10px] font-black">
              {verificationLinks.length}
            </span>
            <p className="w-full text-[11px] font-semibold text-zinc-400">
              Cliente pediu link pra confirmar o número e pagar online. Gera o link e manda no WhatsApp dele.
            </p>
          </div>
          <div className="space-y-2">
            {verificationLinks.map((item) => {
              const busy = verificationBusyId === item.id;
              return (
                <article
                  key={item.id}
                  data-testid={`verification-link-${item.id}`}
                  className="rounded-2xl border border-white/[0.06] bg-zinc-900 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="min-w-0">
                      <h5 className="font-black text-white text-[13px] uppercase truncate">{item.name || 'Cliente'}</h5>
                      <p className="text-[11px] font-semibold text-zinc-400">
                        {formatPhoneBR(item.phone)}
                        {item.requested_at ? ` · pediu ${waitingLabel(item.requested_at)}` : ''}
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-400 text-[10px] font-black uppercase tracking-wide shrink-0">
                      <Clock size={11} />
                      {verificationStatusLabel(item.status)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => sendVerificationLink(item)}
                      data-testid={`verification-send-${item.id}`}
                      className="flex-1 min-w-[180px] min-h-[44px] px-3 rounded-xl bg-emerald-500 text-zinc-950 text-[10px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
                    >
                      <MessageCircle size={13} className="shrink-0" />
                      {busy ? 'Gerando…' : 'Enviar link no WhatsApp'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => copyVerificationLink(item)}
                      data-testid={`verification-copy-${item.id}`}
                      className="min-h-[44px] px-4 rounded-xl bg-zinc-800 border border-white/5 text-zinc-200 text-[10px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
                    >
                      <Copy size={13} /> Copiar link
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => cancelVerification(item)}
                      data-testid={`verification-cancel-${item.id}`}
                      className="min-h-[44px] px-4 rounded-xl bg-zinc-800/70 border border-white/5 text-zinc-400 text-[10px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
                    >
                      <X size={13} /> Cancelar
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <div className="flex items-center justify-between gap-3">
        <div className="grid grid-cols-2 gap-1 p-1 bg-zinc-900 rounded-2xl border border-white/5 w-[240px]">
          <button
            type="button"
            onClick={() => changeView('kanban')}
            data-testid="view-kanban"
            aria-pressed={view === 'kanban'}
            className={`min-h-[40px] rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-1.5 transition-all touch-manipulation ${view === 'kanban' ? 'bg-white text-zinc-950 shadow-lg' : 'bg-transparent text-zinc-500'}`}
          >
            <Columns3 size={13} /> Kanban
          </button>
          <button
            type="button"
            onClick={() => changeView('lista')}
            data-testid="view-lista"
            aria-pressed={view === 'lista'}
            className={`min-h-[40px] rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-1.5 transition-all touch-manipulation ${view === 'lista' ? 'bg-white text-zinc-950 shadow-lg' : 'bg-transparent text-zinc-500'}`}
          >
            <List size={13} /> Lista
          </button>
        </div>
        <p className="hidden md:block text-[11px] font-bold text-zinc-500 text-right">
          {aguardandoCount} aguardando pagamento · {pagosEmAndamentoCount} {pagosEmAndamentoCount === 1 ? 'pago em andamento' : 'pagos em andamento'}
        </p>
      </div>

      {view === 'kanban' ? (
        <>
          {branchChoiceLead && (
            <div className="rounded-2xl border border-cyan-500/25 bg-cyan-500/10 p-4 space-y-3" data-testid="branch-choice">
              <p className="text-[12px] font-bold text-white">
                Pedido #{branchChoiceLead.orderNumber} ({branchChoiceLead.name || 'cliente'}): pronto pra retirada ou enviado?
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={updatingLeadId === branchChoiceLead.id}
                  onClick={() => moveFulfillment(branchChoiceLead, 'pronto_retirada')}
                  className="flex-1 min-h-[44px] rounded-xl bg-emerald-500 text-zinc-950 text-[10px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
                >
                  <Store size={13} /> Pronto pra retirada
                </button>
                <button
                  type="button"
                  disabled={updatingLeadId === branchChoiceLead.id}
                  onClick={() => moveFulfillment(branchChoiceLead, 'enviado')}
                  className="flex-1 min-h-[44px] rounded-xl bg-emerald-500 text-zinc-950 text-[10px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 touch-manipulation"
                >
                  <Truck size={13} /> Enviado
                </button>
                <button
                  type="button"
                  onClick={() => setBranchChoiceId(null)}
                  className="min-h-[44px] px-4 rounded-xl bg-zinc-800 border border-white/5 text-zinc-400 text-[10px] font-black uppercase tracking-widest active:scale-[0.98] touch-manipulation"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
          <div
            className="-mx-6 px-6 flex items-start gap-3 overflow-x-auto pb-4 snap-x snap-mandatory sm:snap-none scroll-px-6"
            data-testid="kanban-board"
          >
            {kanbanColumns.map((col) => (
              <section
                key={col.key}
                data-testid={`kanban-col-${col.key}`}
                onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOverCol(col.key); }}
                onDragLeave={() => setDragOverCol((current) => current === col.key ? null : current)}
                onDrop={(e) => { e.preventDefault(); handleDropOnColumn(col.key); }}
                className={`snap-start flex-none w-[84vw] max-w-[320px] sm:w-[300px] xl:flex-1 xl:w-auto xl:min-w-[218px] rounded-[24px] border transition-colors ${dragOverCol === col.key ? 'border-emerald-500/50 bg-emerald-500/[0.04]' : 'border-white/5 bg-white/[0.02]'}`}
              >
                <header className="p-4 pb-3">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${col.dot}`} />
                    <h4 className="font-black text-white text-[11px] uppercase tracking-widest leading-tight">{col.label}</h4>
                    <span className="ml-auto px-2 py-0.5 rounded-full bg-zinc-800 border border-white/5 text-zinc-300 text-[10px] font-black shrink-0">
                      {col.items.length}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[10px] font-semibold text-zinc-500">
                    {col.hint}{col.items.length > 0 ? ` · ${formatBRL(col.total)}` : ''}
                  </p>
                </header>
                <div className="px-3 pb-3 space-y-3 lg:max-h-[calc(100vh-360px)] lg:overflow-y-auto">
                  {col.items.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-white/10 py-8 px-4 text-center">
                      <p className="text-[11px] font-bold text-zinc-500">Nenhum pedido aqui</p>
                      <p className="mt-1 text-[10px] font-semibold text-zinc-600">{col.hint}</p>
                    </div>
                  ) : (
                    <>
                      {col.items.slice(0, KANBAN_RENDER_CAP).map(renderKanbanCard)}
                      {col.items.length > KANBAN_RENDER_CAP && (
                        <button
                          type="button"
                          onClick={() => changeView('lista')}
                          className="w-full min-h-[44px] rounded-xl bg-zinc-800/70 border border-white/5 text-zinc-400 text-[10px] font-black uppercase tracking-widest active:scale-[0.98] touch-manipulation"
                        >
                          +{col.items.length - KANBAN_RENDER_CAP} pedidos — ver na lista
                        </button>
                      )}
                    </>
                  )}
                </div>
              </section>
            ))}
          </div>
          {(canceladosCount > 0 || concluidosSemPagamentoCount > 0) && (
            <p className="text-[11px] font-semibold text-zinc-500">
              Fora do quadro:{' '}
              {concluidosSemPagamentoCount > 0 && (
                <button type="button" onClick={() => { setLeadsFilter('CONCLUÍDOS'); changeView('lista'); }} className="text-zinc-300 font-bold underline underline-offset-2">
                  {concluidosSemPagamentoCount} concluído{concluidosSemPagamentoCount === 1 ? '' : 's'} sem pagamento online
                </button>
              )}
              {concluidosSemPagamentoCount > 0 && canceladosCount > 0 ? ' · ' : ''}
              {canceladosCount > 0 && (
                <button type="button" onClick={() => { setLeadsFilter('CANCELADOS'); changeView('lista'); }} className="text-zinc-300 font-bold underline underline-offset-2">
                  {canceladosCount} cancelado{canceladosCount === 1 ? '' : 's'}
                </button>
              )}
              {' '}— na lista.
            </p>
          )}
        </>
      ) : (
        <>
      <div className="grid grid-cols-3 gap-1 p-1 bg-zinc-900 rounded-2xl border border-white/5">
        <button
          type="button"
          onClick={() => setLeadsFilter('NOVOS')}
          className={`py-3 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all ${leadsFilter === 'NOVOS' ? 'bg-white text-zinc-950 shadow-lg' : 'bg-transparent text-zinc-500'}`}
        >
          Novos <span className="ml-1 opacity-70">({novosCount})</span>
        </button>
        <button
          type="button"
          onClick={() => setLeadsFilter('CONCLUÍDOS')}
          className={`py-3 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all ${leadsFilter === 'CONCLUÍDOS' ? 'bg-emerald-500 text-zinc-950 shadow-lg' : 'bg-transparent text-zinc-500'}`}
        >
          Concluídos <span className="ml-1 opacity-70">({concluidosCount})</span>
        </button>
        <button
          type="button"
          onClick={() => setLeadsFilter('CANCELADOS')}
          className={`py-3 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all ${leadsFilter === 'CANCELADOS' ? 'bg-red-500 text-zinc-950 shadow-lg' : 'bg-transparent text-zinc-500'}`}
        >
          Cancelados <span className="ml-1 opacity-70">({canceladosCount})</span>
        </button>
      </div>
      {(!visibleLeads || visibleLeads.length === 0) ? (
        <div className="text-center py-20 bg-zinc-900 rounded-[40px] border border-white/5 text-zinc-700">
          Nenhum pedido nesta aba.
        </div>
      ) : visibleLeads.map(lead => (
        <div key={lead.id} className={`bg-zinc-900 rounded-[32px] border overflow-hidden ${expandedLead === lead.id ? 'border-white/20' : 'border-white/5'}`}>
          <div className="p-6 cursor-pointer" onClick={() => setExpandedLead(expandedLead === lead.id ? null : lead.id)}>
            <div className="flex justify-between items-start mb-1.5">
              <h4 className="font-black text-white text-sm uppercase">{lead.name} <span className="text-[10px] text-zinc-600">#{lead.orderNumber}</span></h4>
              {isPaid(lead) && lead.status !== 'CANCELADO' ? (
                <span className={`text-[8px] font-black uppercase ${STAGE_CHIP_COLORS[stageOf(lead) || 'recebido'].split(' ')[0]}`}>
                  {fulfillmentLabel(stageOf(lead) || 'recebido', rawOf(lead))}
                </span>
              ) : (
                <span className={`text-[8px] font-black uppercase ${statusColors[lead.status || 'NOVO']}`}>{lead.status || 'NOVO'}</span>
              )}
            </div>
            {/* Data/hora inteligente */}
            {(() => {
              const sd = smartDate(lead._raw?.created_at);
              if (!sd) return null;
              return (
                <div className="flex items-center gap-1.5 mb-2">
                  {sd.fresh && (
                    <span className="relative flex h-1.5 w-1.5 shrink-0">
                      <span className="animate-ping absolute inset-0 rounded-full bg-blue-500 opacity-75" />
                      <span className="relative rounded-full h-1.5 w-1.5 bg-blue-500" />
                    </span>
                  )}
                  <Clock size={9} className={sd.fresh ? 'text-blue-400' : 'text-zinc-600'} />
                  <span className={`text-[10px] font-semibold ${sd.fresh ? 'text-blue-400' : 'text-zinc-500'}`}>
                    {sd.label}
                  </span>
                </div>
              );
            })()}
            {/* Origem do anúncio (orders.utm, last-touch) — mostra qual campanha/criativo vendeu */}
            {(() => {
              const u = lead._raw?.utm;
              if (!u) return null;
              const label = [u.utm_campaign, u.utm_content].filter(Boolean).join(' › ') || u.utm_source;
              if (!label) return null;
              return (
                <div className="flex items-center gap-1.5 mb-2" title={`${u.utm_source || ''} ${u.utm_medium || ''} — ${u.landing || ''}`}>
                  <Megaphone size={9} className="text-violet-400 shrink-0" />
                  <span className="text-[10px] font-semibold text-violet-400 truncate">{label}</span>
                </div>
              );
            })()}
            {/* Pagamento constando no pedido, sem precisar expandir */}
            <div className="flex flex-wrap gap-1.5 mb-2.5 empty:hidden">
              <PaymentBadge lead={lead} />
            </div>
            <div className="flex justify-between items-center text-[11px] font-bold text-zinc-400">
              {editingPhoneId === lead.id ? (
                <div className="flex items-center gap-1.5 flex-1 mr-2" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="tel"
                    autoFocus
                    value={editingPhoneValue}
                    onChange={(e) => setEditingPhoneValue(e.target.value.replace(/\D/g, ''))}
                    placeholder="DDD + número"
                    className="flex-1 min-w-0 px-2 py-1 bg-zinc-950 border border-emerald-500/30 rounded-md text-[11px] font-bold text-white outline-none focus:border-emerald-500"
                  />
                  <button
                    onClick={savePhoneEdit}
                    className="px-2 py-1 bg-emerald-500 text-zinc-950 rounded-md text-[9px] font-black uppercase active:scale-95"
                  >OK</button>
                  <button
                    onClick={() => setEditingPhoneId(null)}
                    className="px-2 py-1 bg-zinc-800 text-zinc-400 rounded-md text-[9px] font-black uppercase active:scale-95"
                  >X</button>
                </div>
              ) : (
                <span className="flex items-center gap-1.5">
                  <span>{lead.phone}</span>
                  <button
                    onClick={(e) => { e.stopPropagation(); openPhoneEditor(lead); }}
                    className="p-1 text-zinc-500 hover:text-emerald-500 active:scale-90 transition-colors"
                    title="Editar telefone"
                  >
                    <Edit3 size={11}/>
                  </button>
                </span>
              )}
              {editingValueId === lead.id ? (
                <span className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  <span className="text-emerald-500 text-[10px]">R$</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    autoFocus
                    value={editingValueText}
                    onChange={(e) => setEditingValueText(e.target.value.replace(/[^0-9.,]/g, ''))}
                    className="w-20 px-2 py-1 bg-zinc-950 border border-emerald-500/30 rounded-md text-[11px] font-bold text-emerald-500 outline-none focus:border-emerald-500 text-right"
                  />
                  <button onClick={saveValueEdit} className="px-2 py-1 bg-emerald-500 text-zinc-950 rounded-md text-[9px] font-black uppercase active:scale-95">OK</button>
                  <button onClick={() => setEditingValueId(null)} className="px-2 py-1 bg-zinc-800 text-zinc-400 rounded-md text-[9px] font-black uppercase active:scale-95">X</button>
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <span className="text-emerald-500">{formatBRL(lead.value || 0)}</span>
                  <button
                    onClick={(e) => { e.stopPropagation(); openValueEditor(lead); }}
                    className="p-1 text-zinc-500 hover:text-emerald-500 active:scale-90 transition-colors"
                    title="Editar valor (desconto/acréscimo)"
                  >
                    <Edit3 size={11}/>
                  </button>
                </span>
              )}
            </div>

          </div>
          {expandedLead === lead.id && (
            <div className="bg-zinc-950/50 p-6 border-t border-white/5 animate-slide-down space-y-4">
              {/* Data e hora completas do pedido */}
              <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <Clock size={12} className="text-zinc-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-[9px] font-bold text-zinc-600 uppercase tracking-widest mb-0.5">Pedido realizado em</p>
                  <p className="text-[11px] font-semibold text-zinc-300 capitalize">{fullDate(lead._raw?.created_at)}</p>
                </div>
              </div>
              {/* Pagamento + etapa: o que a loja precisa operar */}
              {(() => {
                const raw = rawOf(lead);
                const method = paymentMethodLabel(raw.payment_method);
                if (isPaid(lead)) {
                  return (
                    <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-4 space-y-4">
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-widest">Pagamento</p>
                          <p className="text-[12px] font-black text-emerald-400 mt-0.5">Pago{method ? ` · ${method}` : ''}</p>
                        </div>
                        <div>
                          <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-widest">Valor pago</p>
                          <p className="text-[12px] font-black text-white mt-0.5">{formatBRL(raw.payment_amount ?? lead.value ?? 0)}</p>
                        </div>
                        <div>
                          <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-widest">Pago em</p>
                          <p className="text-[12px] font-black text-white mt-0.5">{raw.paid_at ? new Date(raw.paid_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</p>
                        </div>
                      </div>
                      {lead.status !== 'CANCELADO' && (
                        <>
                          <FulfillmentTimeline lead={lead} />
                          <StageActions lead={lead} busy={updatingLeadId === lead.id} onMove={moveFulfillment} />
                        </>
                      )}
                    </div>
                  );
                }
                if (lead.status === 'NOVO' || lead.status === 'EM ATENDIMENTO') {
                  const failed = FAILED_PAYMENT.includes(String(raw.payment_status || '').toLowerCase());
                  return (
                    <div className={`rounded-2xl border p-4 ${failed ? 'border-white/10 bg-white/[0.02]' : 'border-amber-500/20 bg-amber-500/[0.04]'}`}>
                      <p className={`text-[12px] font-black ${failed ? 'text-zinc-300' : 'text-amber-400'}`}>
                        {failed ? 'Pagamento online não concluído' : 'Aguardando pagamento'}{method ? ` · ${method}` : ''}
                      </p>
                      <p className="text-[11px] font-semibold text-zinc-500 mt-1">
                        {failed
                          ? 'O cliente não finalizou o pagamento online. Feche pelo atendimento ou cancele o pedido.'
                          : 'Assim que o pagamento confirmar, o pedido entra em Recebido no kanban e o estoque baixa sozinho.'}
                      </p>
                    </div>
                  );
                }
                return null;
              })()}
              {(lead.items || []).map((item, idx) => (
                <div key={idx} className="flex gap-4 bg-zinc-900 p-4 rounded-2xl items-center border border-white/5 shadow-inner">
                  <div className="w-16 h-20 bg-zinc-950 rounded-xl overflow-hidden shrink-0 border border-white/10 shadow-2xl">
                    <img src={item.image || 'https://images.unsplash.com/photo-1558769132-cb1fac08c04b?w=200'} className="w-full h-full object-cover" alt="Thumb" />
                  </div>
                  <div className="flex-1 flex flex-col gap-1.5 min-w-0">
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-[12px] font-black text-white uppercase truncate tracking-tight">{item.name}</span>
                      <span className="text-emerald-500 font-black text-[11px] shrink-0 bg-emerald-500/10 px-2 py-0.5 rounded-md border border-emerald-500/20">{item.quantity || item.qty}x</span>
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                      <div className="flex items-center gap-1 bg-zinc-950 px-2.5 py-1 rounded-lg border border-white/5">
                        <Barcode size={10} className="text-zinc-500"/>
                        <span className="text-[9px] font-black text-zinc-400 uppercase tracking-widest">{item.sku || 'N/A'}</span>
                      </div>
                      <div className="flex items-center gap-1 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/10">
                        <Box size={10} className="text-emerald-500"/>
                        <span className="text-[9px] font-black text-emerald-500 uppercase">TAM: {item.size || 'U'}</span>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              {isPaid(lead) && lead.status !== 'CANCELADO' ? (
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold text-zinc-500">
                    Pagamento confirmado — estoque já baixado automaticamente. Não precisa concluir de novo: avance a etapa conforme separar e entregar.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button onClick={() => updateLeadStatus(lead.id, 'CANCELADO')} disabled={updatingLeadId === lead.id} className="py-3 bg-red-500/10 rounded-xl text-[9px] font-black uppercase text-red-500 disabled:opacity-50 disabled:cursor-not-allowed">Cancelar pedido</button>
                    <button onClick={() => onOpenCrm?.(lead.phone)} className="py-3 bg-emerald-500 rounded-xl text-[11px] font-semibold text-zinc-950 flex items-center justify-center gap-1"><MessageCircle size={12}/> Abrir conversa</button>
                  </div>
                </div>
              ) : isPaid(lead) && lead.status === 'CANCELADO' ? (
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => updateLeadStatus(lead.id, 'EM ATENDIMENTO')} disabled={updatingLeadId === lead.id} className="py-3 bg-zinc-800 rounded-xl text-[9px] font-black uppercase text-white disabled:opacity-50 disabled:cursor-not-allowed">Reabrir pedido</button>
                  <button onClick={() => onOpenCrm?.(lead.phone)} className="py-3 bg-emerald-500 rounded-xl text-[11px] font-semibold text-zinc-950 flex items-center justify-center gap-1"><MessageCircle size={12}/> Abrir conversa</button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => updateLeadStatus(lead.id, 'EM ATENDIMENTO')} disabled={updatingLeadId === lead.id} className="py-3 bg-zinc-800 rounded-xl text-[9px] font-black uppercase text-white disabled:opacity-50 disabled:cursor-not-allowed">Atender</button>
                  <button onClick={() => updateLeadStatus(lead.id, 'CONCLUÍDO')} disabled={updatingLeadId === lead.id} className="py-3 bg-emerald-500/10 rounded-xl text-[9px] font-black uppercase text-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed">{updatingLeadId === lead.id ? 'Processando...' : 'Concluir'}</button>
                  <button onClick={() => updateLeadStatus(lead.id, 'CANCELADO')} disabled={updatingLeadId === lead.id} className="py-3 bg-red-500/10 rounded-xl text-[9px] font-black uppercase text-red-500 disabled:opacity-50 disabled:cursor-not-allowed">Cancelar</button>
                  <button onClick={() => onOpenCrm?.(lead.phone)} className="py-3 bg-emerald-500 rounded-xl text-[11px] font-semibold text-zinc-950 flex items-center justify-center gap-1"><MessageCircle size={12}/> Abrir conversa</button>
                </div>
              )}
            </div>
          )}
        </div>
      ))}
        </>
      )}
    </div>
  );
};

export default AdminLeads;
