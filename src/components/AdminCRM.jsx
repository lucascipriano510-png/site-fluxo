import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, CheckCheck, ChevronLeft, Clock, Copy, Gift, MessageCircle, Phone, Plus, RefreshCcw, Search, Send, ShoppingBag, UserRound } from 'lucide-react';
import { checkWhatsAppCrmRewards, createWhatsAppCrmTask, fetchWhatsAppCrmContacts, fetchWhatsAppCrmHistory, fetchWhatsAppCrmMetrics, fetchWhatsAppCrmTasks, prepareWhatsAppCrmReward, sendWhatsAppCrmRewards, sendWhatsAppCrmText, setWhatsAppCrmMarketingConsent, updateWhatsAppCrmTask } from '../lib/whatsappCrm';
import { rewardsTemplateDisplayContent } from '../lib/rewardsTemplateView';
import ManualSale from './ManualSale';

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateTime = (value) => value ? new Date(value).toLocaleString('pt-BR') : '—';
const localInputDate = (date) => {
  const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};
const SEGMENTS = [
  ['all', 'Todos'], ['no_purchase', 'Conversou, sem compra'], ['single_purchase', 'Uma compra'],
  ['repeat', 'Recorrentes'], ['reorder_due', 'Recompra no prazo'],
];

function timelineFor(history) {
  return [
    ...(history?.messages || []).map((item) => ({ kind: 'message', at: item.message_at, item })),
    ...(history?.site_events || []).map((item) => ({ kind: 'site', at: item.created_at, item })),
    ...(history?.orders || []).map((item) => ({ kind: 'order', at: item.created_at, item })),
  ].sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0));
}

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 3) | 8).toString(16);
  });
}

function DeliveryIndicator({ status }) {
  if (status === 'failed') return <AlertCircle size={12} className="text-rose-400" aria-label="Falhou" />;
  if (status === 'read' || status === 'delivered') return <CheckCheck size={12} className="text-sky-300" aria-label={status === 'read' ? 'Lida' : 'Entregue'} />;
  if (status === 'sent') return <Check size={12} className="text-zinc-400" aria-label="Aceita pela Meta" />;
  if (status === 'pending') return <Clock size={12} className="text-amber-300" aria-label="Aguardando envio" />;
  return <MessageCircle size={12} className="text-zinc-500" aria-label="Status não confirmado" />;
}

const REWARD_STATUS = { ACTIVE: 'Ativo', REDEEMED: 'Utilizado', EXPIRED: 'Expirado', CANCELLED: 'Cancelado' };

export default function AdminCRM({ showToast, products, setProducts, setLeads, mapOrderRow }) {
  const [contacts, setContacts] = useState([]);
  const [query, setQuery] = useState('');
  const [segment, setSegment] = useState('all');
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [metrics, setMetrics] = useState({ customers: 0, messages: 0, orders: 0 });
  const [tasks, setTasks] = useState([]);
  const [tab, setTab] = useState('customers');
  const [saleContact, setSaleContact] = useState(null);
  const [saleModalOpen, setSaleModalOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskReason, setTaskReason] = useState('retorno');
  const [taskNote, setTaskNote] = useState('');
  const [taskDue, setTaskDue] = useState(() => localInputDate(new Date(Date.now() + 24 * 60 * 60 * 1000)));
  const [savingTask, setSavingTask] = useState(false);
  const [messageDraft, setMessageDraft] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [preparingReward, setPreparingReward] = useState(false);
  const [sendingReward, setSendingReward] = useState(false);
  const [rewardDraft, setRewardDraft] = useState(null);
  const [rewardDraftText, setRewardDraftText] = useState('');
  const [savingConsent, setSavingConsent] = useState(false);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [checkingReward, setCheckingReward] = useState(false);
  const [rewardPreflight, setRewardPreflight] = useState(null);
  const conversationScrollRef = useRef(null);
  const followConversationRef = useRef(true);

  const load = useCallback(async ({ reset = false } = {}) => {
    setLoading(true);
    try {
      const nextOffset = reset ? 0 : offset;
      const data = await fetchWhatsAppCrmContacts({ q: query, segment, limit: 50, offset: nextOffset });
      setContacts((prev) => reset ? (data.contacts || []) : [...prev, ...(data.contacts || [])]);
      setOffset(data.next_offset ?? nextOffset);
      setHasMore(Boolean(data.has_more));
    } catch (error) {
      showToast(error?.message || 'Erro ao carregar clientes do CRM.', 'error');
    } finally { setLoading(false); }
  }, [offset, query, segment, showToast]);

  const refreshOverview = useCallback(async () => {
    try {
      const [summary, taskData] = await Promise.all([fetchWhatsAppCrmMetrics(), fetchWhatsAppCrmTasks({ status: 'pending' })]);
      setMetrics(summary);
      setTasks(taskData.tasks || []);
    } catch (error) { showToast(error?.message || 'Erro ao atualizar o CRM.', 'error'); }
  }, [showToast]);

  useEffect(() => {
    const timer = setTimeout(() => { setOffset(0); load({ reset: true }); }, 220);
    return () => clearTimeout(timer);
  }, [query, segment]);
  useEffect(() => { refreshOverview(); }, []);
  useEffect(() => {
    if (!selected?.phone_digits) return undefined;
    let active = true;
    const refreshConversation = async () => {
      try {
        const next = await fetchWhatsAppCrmHistory(selected);
        if (!active) return;
        setHistory(next);
        if (next.contact) setSelected((current) => current?.phone_digits === selected.phone_digits ? { ...current, ...next.contact } : current);
      } catch {
        // Polling é silencioso para não interromper o uso do CRM por uma falha transitória.
      }
    };
    const timer = window.setInterval(refreshConversation, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [selected?.phone_digits, selected?.contact_id]);
  useEffect(() => { setConsentConfirmed(false); setMessageDraft(''); setRewardDraft(null); setRewardDraftText(''); setRewardPreflight(null); }, [selected?.phone_digits]);
  useEffect(() => {
    const panel = conversationScrollRef.current;
    if (panel && followConversationRef.current) panel.scrollTop = panel.scrollHeight;
  }, [selected?.phone_digits, history?.messages?.length, historyLoading]);

  const openContact = async (contact) => {
    followConversationRef.current = true;
    setSelected(contact); setHistory(null); setHistoryLoading(true); setRewardPreflight(null);
    try { setHistory(await fetchWhatsAppCrmHistory(contact)); }
    catch (error) { showToast(error?.message || 'Erro ao carregar histórico.', 'error'); }
    finally { setHistoryLoading(false); }
  };

  const afterSale = () => {
    setSaleModalOpen(false); setSaleContact(null); setSelected(null); setHistory(null);
    load({ reset: true }); refreshOverview();
  };

  const submitTask = async (event) => {
    event.preventDefault();
    if (!selected || !taskTitle.trim() || !taskDue) return;
    setSavingTask(true);
    try {
      const due = new Date(taskDue);
      await createWhatsAppCrmTask({
        contact_id: selected.contact_id || null, phone: selected.phone_digits,
        display_name: selected.display_name || '', title: taskTitle.trim(), reason: taskReason,
        note: taskNote.trim(), due_at: due.toISOString(),
      });
      setTaskTitle(''); setTaskNote('');
      setTaskDue(localInputDate(new Date(Date.now() + 24 * 60 * 60 * 1000)));
      const [nextHistory, taskData] = await Promise.all([fetchWhatsAppCrmHistory(selected), fetchWhatsAppCrmTasks({ status: 'pending' })]);
      if (nextHistory.contact) setSelected(nextHistory.contact);
      setHistory(nextHistory); setTasks(taskData.tasks || []);
      showToast('Próxima ação adicionada.');
    } catch (error) { showToast(error?.message || 'Não foi possível salvar a ação.', 'error'); }
    finally { setSavingTask(false); }
  };

  const completeTask = async (task) => {
    try {
      await updateWhatsAppCrmTask({ id: task.id, status: 'completed' });
      const data = await fetchWhatsAppCrmTasks({ status: 'pending' });
      setTasks(data.tasks || []);
      if (selected) setHistory(await fetchWhatsAppCrmHistory(selected));
      showToast('Ação concluída.');
    } catch (error) { showToast(error?.message || 'Não foi possível concluir a ação.', 'error'); }
  };

  const refreshSelectedHistory = async () => {
    if (!selected) return null;
    const next = await fetchWhatsAppCrmHistory(selected);
    setHistory(next);
    if (next.contact) setSelected((current) => current?.phone_digits === selected.phone_digits ? { ...current, ...next.contact } : current);
    return next;
  };

  const submitMessage = async (event) => {
    event.preventDefault();
    if (!selected || !messageDraft.trim() || !canReplyWithin24h) return;
    setSendingText(true);
    try {
      const result = await sendWhatsAppCrmText({ phone: selected.phone_digits, text: messageDraft.trim(), request_id: newRequestId() });
      setMessageDraft('');
      await refreshSelectedHistory();
      showToast(result.duplicate ? 'Esta solicitação já estava registrada no CRM.' : 'Mensagem aceita pela Meta; aguardando confirmação de entrega.');
    } catch (error) { showToast(error?.message || 'Não foi possível enviar a mensagem.', 'error'); }
    finally { setSendingText(false); }
  };

  const copyRewardCode = async (code) => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Código do cupom copiado.', 'success');
    } catch {
      showToast('Não foi possível copiar o código neste navegador.', 'error');
    }
  };

  const prepareReward = async () => {
    if (!selected || preparingReward || sendingReward) return;
    setPreparingReward(true);
    try {
      const result = await prepareWhatsAppCrmReward({ phone: selected.phone_digits, name: selected.display_name || '', request_id: newRequestId() });
      setRewardDraft(result);
      setRewardDraftText(result.template_text || '');
      showToast(`Cupom ${result.reward?.code || ''} preparado. Nenhuma mensagem foi enviada.`, 'success');
    } catch (error) { showToast(error?.message || 'Não foi possível preparar o FLUXO Rewards.', 'error'); }
    finally { setPreparingReward(false); }
  };

  const sendRewardDraft = async () => {
    if (!selected || !rewardDraft?.reward?.id || !selected.marketing_opt_in || selected.marketing_opt_out_at || sendingReward || !rewardDraftText.trim()) return;
    setSendingReward(true);
    const edited = Boolean(rewardDraft.requires_custom_send) || rewardDraftText.trim() !== String(rewardDraft.template_text || '').trim();
    try {
      const result = edited
        ? await sendWhatsAppCrmText({ phone: selected.phone_digits, text: rewardDraftText.trim(), request_id: newRequestId(), reward_id: rewardDraft.reward.id })
        : await sendWhatsAppCrmRewards({ phone: selected.phone_digits, name: selected.display_name || '', request_id: newRequestId(), reward_id: rewardDraft.reward.id });
      setRewardDraft(null);
      setRewardDraftText('');
      await refreshSelectedHistory();
      showToast(edited ? 'Texto revisado aceito pela Meta; código do benefício incluído. Aguardando entrega.' : `Template aprovado aceito pela Meta; cupom ${result.reward?.code || rewardDraft.reward.code} vinculado ao histórico. Aguardando entrega.`);
    } catch (error) { showToast(error?.message || 'Não foi possível enviar o FLUXO Rewards.', 'error'); }
    finally { setSendingReward(false); }
  };

  const checkRewards = async () => {
    if (!selected || checkingReward) return;
    setCheckingReward(true);
    try {
      const result = await checkWhatsAppCrmRewards(selected.phone_digits);
      setRewardPreflight(result);
      showToast(result.can_send ? 'Pré-checagem aprovada; nenhuma mensagem foi enviada.' : `Pré-checagem concluída: ${result.blockers?.[0] || 'há requisitos pendentes.'}`, result.can_send ? 'success' : 'error');
    } catch (error) {
      showToast(error?.message || 'Não foi possível verificar o FLUXO Rewards.', 'error');
    } finally { setCheckingReward(false); }
  };

  const saveMarketingConsent = async (enable) => {
    if (!selected || savingConsent || (enable && !consentConfirmed)) return;
    setSavingConsent(true);
    try {
      const result = await setWhatsAppCrmMarketingConsent({
        phone: selected.phone_digits,
        name: selected.display_name || '',
        marketing_opt_in: enable,
        consent_confirmed: enable,
      });
      setSelected((current) => current?.phone_digits === selected.phone_digits ? { ...current, ...result.contact } : current);
      setConsentConfirmed(false);
      await refreshSelectedHistory();
      showToast(enable ? 'Opt-in promocional registrado no contato.' : 'Preferência promocional desativada.');
    } catch (error) { showToast(error?.message || 'Não foi possível salvar o consentimento.', 'error'); }
    finally { setSavingConsent(false); }
  };

  const timeline = useMemo(() => timelineFor(history), [history]);
  const messages = history?.messages || [];
  const activityTimeline = useMemo(() => timeline.filter((event) => event.kind !== 'message'), [timeline]);
  const lastInbound = messages.slice().reverse().find((message) => message.direction === 'inbound');
  const lastInboundAt = lastInbound?.message_at ? Date.parse(lastInbound.message_at) : NaN;
  const replyWindowUntil = Number.isFinite(lastInboundAt) ? lastInboundAt + 24 * 60 * 60 * 1000 : NaN;
  const canReplyWithin24h = Number.isFinite(lastInboundAt) && lastInboundAt <= Date.now() && Date.now() < replyWindowUntil;

  return (
    <section className="p-5 sm:p-6 pb-32 space-y-4 animate-in">
      <header className="flex items-center justify-between gap-3">
        <div><h2 className="text-lg font-black italic uppercase tracking-widest text-white">CRM WhatsApp</h2><p className="mt-1 text-[10px] text-zinc-500">Clientes, conversas recebidas, vendas e próximos retornos.</p></div>
        <button type="button" onClick={() => { load({ reset: true }); refreshOverview(); }} className="p-2 text-zinc-400 hover:text-emerald-400" title="Atualizar"><RefreshCcw size={17} /></button>
      </header>

      <nav className="flex gap-2" aria-label="Seções do CRM">
        <button type="button" onClick={() => setTab('customers')} className={`rounded-xl px-4 py-2 text-[10px] font-black uppercase ${tab === 'customers' ? 'bg-emerald-500 text-zinc-950' : 'bg-zinc-900 text-zinc-400'}`}>Clientes</button>
        <button type="button" onClick={() => setTab('actions')} className={`rounded-xl px-4 py-2 text-[10px] font-black uppercase ${tab === 'actions' ? 'bg-emerald-500 text-zinc-950' : 'bg-zinc-900 text-zinc-400'}`}>Próximas ações <span className="ml-1">{tasks.length}</span></button>
      </nav>

      {tab === 'actions' ? (
        <div className="space-y-2">
          {!tasks.length ? <div className="rounded-3xl border border-white/5 bg-zinc-900 py-12 text-center"><Clock className="mx-auto mb-2 text-zinc-600" size={22} /><p className="text-xs text-zinc-500">Nenhuma ação pendente.</p></div> : tasks.map((task) => {
            const late = new Date(task.due_at) < new Date();
            const person = task.whatsapp_crm_contacts || {};
            return <article key={task.id} className="flex items-start gap-3 rounded-2xl border border-white/5 bg-zinc-900 p-4">
              <button type="button" onClick={() => completeTask(task)} className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/15 text-zinc-500 hover:border-emerald-400 hover:text-emerald-400" title="Concluir ação"><Check size={14} /></button>
              <div className="min-w-0 flex-1"><p className="text-sm font-bold text-white">{task.title}</p><p className="mt-1 text-[10px] text-zinc-400">{person.display_name || 'Cliente'} · {person.phone_digits || ''} · {task.reason.replace('_', ' ')}</p><p className={`mt-1 text-[10px] font-bold ${late ? 'text-amber-400' : 'text-zinc-500'}`}>{late ? 'Vencida · ' : 'Agendada · '}{dateTime(task.due_at)}</p>{task.note && <p className="mt-2 whitespace-pre-wrap text-[11px] text-zinc-400">{task.note}</p>}</div>
              {person.phone_digits && <a href={`https://wa.me/${person.phone_digits}`} target="_blank" rel="noreferrer" className="rounded-lg border border-emerald-500/30 px-2 py-1 text-[9px] font-black uppercase text-emerald-400">WhatsApp</a>}
            </article>;
          })}
        </div>
      ) : selected ? (
        <div className="space-y-4">
          <button type="button" onClick={() => { followConversationRef.current = true; setSelected(null); setHistory(null); setRewardPreflight(null); }} className="flex items-center gap-1 text-[10px] font-black uppercase text-zinc-400"><ChevronLeft size={15} /> Clientes</button>
          <div className="rounded-3xl border border-white/10 bg-zinc-900 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3"><div>
              <h3 className="font-black uppercase text-white">{selected.display_name || 'Cliente sem nome'}</h3>
              <a className="mt-2 flex items-center gap-2 text-sm text-zinc-400" href={`https://wa.me/${selected.phone_digits}`} target="_blank" rel="noreferrer"><Phone size={14} /> {selected.phone_digits}</a>
              <p className="mt-2 text-[10px] text-zinc-500">Origem: {selected.origin || 'Não identificada'} · Última compra: {dateTime(selected.last_purchase_at)} · Compras concluídas: {selected.purchase_count || 0}</p>
              <p className="mt-1 text-[10px] text-zinc-500">Frequência média: {selected.avg_days_between_purchases == null ? '—' : `${selected.avg_days_between_purchases} dias`} · Total: {BRL.format(Number(selected.total_spent || 0))}</p>
              {selected.next_repurchase_due_at && <p className="mt-1 text-[10px] text-emerald-400">Próxima recompra estimada: {dateTime(selected.next_repurchase_due_at)}</p>}
            </div><button type="button" onClick={() => { setSaleContact(selected); setSaleModalOpen(true); }} className="rounded-xl bg-emerald-500 px-4 py-3 text-[9px] font-black uppercase text-zinc-950">Registrar venda WhatsApp</button></div>
          </div>

          <section className="overflow-hidden rounded-3xl border border-white/10 bg-[#0b141a] shadow-xl shadow-black/20">
            <header className="flex items-center gap-3 border-b border-white/5 bg-[#202c33] px-4 py-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#00a884]/20 text-sm font-black uppercase text-[#6de1c0]">{String(selected.display_name || selected.phone_digits || '?').trim().slice(0, 1)}</div>
              <div className="min-w-0 flex-1"><h4 className="truncate text-sm font-bold text-white">{selected.display_name || selected.phone_digits || 'Conversa'}</h4><p className="mt-0.5 truncate text-[10px] text-[#aebac1]">{selected.phone_digits} · mensagens sincronizadas a cada 5 s</p></div>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#00a884]/10 px-2 py-1 text-[8px] font-bold uppercase text-[#6de1c0]"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#00a884]" /> Ao vivo</span>
            </header>
            <div ref={conversationScrollRef} onScroll={(event) => { const panel = event.currentTarget; followConversationRef.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 96; }} className="max-h-[62vh] min-h-[240px] space-y-3 overflow-y-auto px-3 py-4 sm:px-5" style={{ backgroundColor: '#0b141a', backgroundImage: 'radial-gradient(rgba(255,255,255,.025) 1px, transparent 1px)', backgroundSize: '18px 18px' }}>
              {historyLoading ? <p className="py-12 text-center text-xs text-zinc-500">Carregando conversa…</p> : messages.length === 0 ? <div className="py-12 text-center"><MessageCircle className="mx-auto mb-2 text-zinc-700" size={22} /><p className="text-xs text-zinc-500">Ainda não há mensagens nesta conversa.</p><p className="mt-1 text-[10px] text-zinc-600">Mensagens recebidas e respostas oficiais aparecerão aqui.</p></div> : messages.map((message) => {
                const outbound = message.direction === 'outbound';
                const reward = message.reward;
                const rewardTemplate = message.message_type === 'template' && reward;
                const displayContent = rewardTemplate
                  ? rewardsTemplateDisplayContent(message.content, selected.display_name)
                  : message.content;
                const state = message.delivery_status;
                return <div key={`chat-${message.id}`} className={`flex flex-col ${outbound ? 'items-end' : 'items-start'}`}>
                  <article className={`max-w-[88%] rounded-2xl px-3 py-2 sm:max-w-[78%] ${outbound ? 'rounded-tr-sm bg-[#005c4b] text-white' : 'rounded-tl-sm bg-[#202c33] text-[#e9edef]'}`}>
                    <div className="mb-1 flex items-center justify-between gap-4 text-[9px] text-white/65"><span className="font-semibold">{outbound ? (message.idempotency_key ? 'Fluxo Outlet' : 'WhatsApp Business App') : selected.display_name || 'Cliente'}{rewardTemplate ? ' · FLUXO Rewards' : outbound && message.message_type === 'template' ? ' · template' : ''}</span><time className="shrink-0" title={dateTime(message.message_at)}>{message.message_at ? new Date(message.message_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—'}</time></div>
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">{displayContent || `[Conteúdo ${message.message_type || 'não textual'}]`}</p>
                    {rewardTemplate && <button type="button" onClick={() => copyRewardCode(reward.code)} className="mt-3 flex w-full items-center justify-center gap-2 border-t border-white/15 pt-2.5 text-[11px] font-semibold text-white/90 transition hover:text-white"><Copy size={13} /> Copiar código da oferta</button>}
                    {message.referral?.source_type && <p className="mt-2 text-[9px] text-emerald-300">Origem: {message.referral.source_type}{message.referral.ctwa_clid ? ' · anúncio Click-to-WhatsApp' : ''}</p>}
                    {outbound && state !== 'failed' && <div className="mt-1 flex items-center justify-end gap-1 text-[9px] text-white/55"><DeliveryIndicator status={state} /><span>{state === 'read' ? 'Lida' : state === 'delivered' ? 'Entregue' : state === 'sent' ? 'Enviada' : state === 'pending' ? 'Aguardando' : state === 'unknown' ? 'Status incerto' : 'Registrada'}</span></div>}
                  </article>
                  {outbound && state === 'failed' && <div className="mt-1 max-w-[88%] text-right text-[9px] text-rose-300 sm:max-w-[78%]"><span className="inline-flex items-center gap-1"><DeliveryIndicator status={state} /> Falhou</span>{message.error_detail && <p className="mt-1 break-words">{message.error_detail}</p>}</div>}
                  {rewardTemplate && <aside className="mt-1 max-w-[88%] rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-[9px] text-zinc-400 sm:max-w-[78%]">
                    <div className="mb-1 flex items-center justify-between gap-2"><span className="font-bold uppercase tracking-wide text-zinc-300">Metadados do benefício · fora do template Meta</span><span className="rounded-full bg-white/5 px-2 py-1 text-[8px] text-zinc-300">{REWARD_STATUS[reward.status] || reward.status}</span></div>
                    <p className="font-mono text-[10px] text-zinc-200">{reward.code}</p>
                    <p className="mt-1 text-zinc-400">{Number(reward.discount_percent)}% OFF{reward.max_discount == null ? ' · sem teto' : ` · até ${BRL.format(Number(reward.max_discount))}`}</p>
                    <p className="mt-1 leading-relaxed">Emitido: {dateTime(reward.issued_at)} · Válido até: {dateTime(reward.expires_at)}<br />Pedido de origem: #{reward.origin_order_id}{reward.redeemed_at ? ` · Usado em ${dateTime(reward.redeemed_at)}${reward.redeemed_order_id ? ` · pedido #${reward.redeemed_order_id}` : ''}` : ''}</p>
                  </aside>}
                </div>;
              })}
            </div>
            <form onSubmit={submitMessage} className="border-t border-white/5 bg-[#202c33] p-3">
              <div className="mb-2 flex items-center justify-between gap-2 text-[9px] text-zinc-500"><span>{canReplyWithin24h ? 'Janela de resposta aberta' : 'Janela de resposta de 24h fechada'}</span>{canReplyWithin24h && <span>até {new Date(replyWindowUntil).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>}</div>
              <div className="flex items-end gap-2"><textarea value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} disabled={!canReplyWithin24h || sendingText} maxLength={4096} rows={2} placeholder={canReplyWithin24h ? 'Escreva uma resposta…' : 'Respostas livres disponíveis por 24h após a última mensagem do cliente'} className="min-h-11 flex-1 resize-y rounded-2xl border border-white/10 bg-[#2a3942] p-3 text-xs text-white outline-none placeholder:text-[#8696a0] focus:border-[#00a884]/60 disabled:opacity-50" /><button type="submit" disabled={!canReplyWithin24h || !messageDraft.trim() || sendingText} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#00a884] text-white transition hover:bg-[#06cf9a] disabled:cursor-not-allowed disabled:opacity-40" aria-label="Enviar mensagem">{sendingText ? <RefreshCcw size={15} className="animate-spin" /> : <Send size={15} />}</button></div>
              {!canReplyWithin24h && <p className="mt-2 text-[9px] text-zinc-600">A Meta só permite mensagem de texto livre dentro de 24 horas da mensagem recebida. Use um template aprovado para iniciar fora desse prazo.</p>}
            </form>
          </section>

          <section className="space-y-3 rounded-3xl border border-white/10 bg-zinc-900 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-white"><Gift size={14} className="text-amber-300" /> FLUXO Rewards · envio manual</h4>{selected.marketing_opt_in && <span className="rounded-full border border-emerald-500/20 px-2 py-1 text-[8px] font-bold uppercase text-emerald-300">Opt-in registrado</span>}</div>
            {!selected.marketing_opt_in ? <div className="space-y-2 rounded-2xl border border-white/5 bg-zinc-950 p-3"><p className="text-[10px] leading-relaxed text-zinc-400">Para enviar uma mensagem promocional, registre primeiro o consentimento explícito do cliente.</p><label className="flex items-start gap-2 text-[10px] leading-relaxed text-zinc-300"><input type="checkbox" checked={consentConfirmed} onChange={(event) => setConsentConfirmed(event.target.checked)} className="mt-0.5 accent-amber-300" />Confirmo que este cliente aceitou receber mensagens promocionais da Fluxo Outlet.</label><button type="button" onClick={() => saveMarketingConsent(true)} disabled={!consentConfirmed || savingConsent} className="rounded-xl border border-white/10 px-3 py-2 text-[9px] font-black uppercase text-zinc-200 disabled:opacity-40">{savingConsent ? 'Salvando…' : 'Registrar consentimento'}</button></div> : <button type="button" onClick={() => saveMarketingConsent(false)} disabled={savingConsent} className="text-[9px] text-zinc-500 underline decoration-zinc-700 underline-offset-2 disabled:opacity-40">Desativar consentimento promocional</button>}
            <button type="button" onClick={prepareReward} disabled={preparingReward || sendingReward} className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-300/30 px-4 py-3 text-[10px] font-black uppercase tracking-wider text-amber-100 transition hover:bg-amber-300/5 disabled:cursor-not-allowed disabled:opacity-40">{preparingReward ? <RefreshCcw size={14} className="animate-spin" /> : <Gift size={14} />}{preparingReward ? 'Preparando cupom…' : rewardDraft ? 'Gerar / atualizar prévia do cupom' : 'Gerar cupom e preparar mensagem'}</button>
            {rewardDraft?.reward && <div className="space-y-3 rounded-2xl border border-amber-300/15 bg-zinc-950 p-3">
              <div className="flex items-center justify-between gap-2"><div><p className="text-[9px] font-bold uppercase tracking-wider text-zinc-400">Cupom preparado · ainda não enviado</p><p className="mt-1 font-mono text-sm font-black text-amber-200">{rewardDraft.reward.code}</p></div><button type="button" onClick={() => copyRewardCode(rewardDraft.reward.code)} className="rounded-lg border border-white/10 p-2 text-zinc-300" aria-label="Copiar cupom"><Copy size={14} /></button></div>
              <label className="block text-[9px] font-bold uppercase tracking-wider text-zinc-500">Prévia do template · revise antes de enviar<textarea value={rewardDraftText} onChange={(event) => setRewardDraftText(event.target.value)} rows={8} maxLength={4096} className="mt-2 w-full resize-y rounded-xl border border-white/10 bg-black/40 p-3 text-xs leading-relaxed text-white outline-none focus:border-amber-300/40" /></label>
              {rewardDraft.requires_custom_send && <p className="text-[9px] leading-relaxed text-amber-200">A prévia removeu `}}` que estava sobrando no template. Para evitar enviar o texto defeituoso da Meta, esta mensagem será enviada como texto livre com o código do cupom incluído; isso só é permitido enquanto a janela de 24h estiver aberta. {canReplyWithin24h ? 'Janela aberta.' : 'Janela fechada: corrija e aprove o template na Meta antes de enviar.'}</p>}
              {!rewardDraft.requires_custom_send && rewardDraftText.trim() !== String(rewardDraft.template_text || '').trim() ? <p className="text-[9px] leading-relaxed text-amber-200">Texto editado: será enviado como mensagem de texto livre, com o código do cupom incluído. Isso só é permitido pela Meta enquanto a janela de 24h estiver aberta. {canReplyWithin24h ? 'Janela aberta.' : 'Janela fechada; para enviar esta alteração, atualize e aprove um novo template na Meta.'}</p> : !rewardDraft.requires_custom_send ? <p className="text-[9px] leading-relaxed text-zinc-500">Sem alterações: será enviado o template aprovado pela Meta com o cupom no botão “Copiar código”.</p> : null}
              {!selected.marketing_opt_in || selected.marketing_opt_out_at ? <p className="text-[9px] text-amber-200">Registre o opt-in promocional deste cliente antes de enviar.</p> : null}
              <button type="button" onClick={sendRewardDraft} disabled={!selected.marketing_opt_in || Boolean(selected.marketing_opt_out_at) || !rewardDraftText.trim() || sendingReward || ((rewardDraft.requires_custom_send || rewardDraftText.trim() !== String(rewardDraft.template_text || '').trim()) && !canReplyWithin24h)} className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-300 px-4 py-3 text-[10px] font-black uppercase tracking-wider text-zinc-950 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-40">{sendingReward ? <RefreshCcw size={14} className="animate-spin" /> : <Send size={14} />}{sendingReward ? 'Enviando pela API…' : 'Enviar mensagem pela API'}</button>
            </div>}
            <button type="button" onClick={checkRewards} disabled={checkingReward} className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-300/25 px-4 py-2.5 text-[9px] font-black uppercase tracking-wider text-amber-100 transition hover:bg-amber-300/5 disabled:opacity-50">{checkingReward ? <RefreshCcw size={13} className="animate-spin" /> : <Check size={13} />}{checkingReward ? 'Verificando…' : 'Verificar por que não envia (não dispara mensagem)'}</button>
            {rewardPreflight && <div className={`rounded-xl border p-3 ${rewardPreflight.can_send ? 'border-emerald-500/20 bg-emerald-950/20' : 'border-amber-500/20 bg-amber-950/15'}`}>
              <p className={`text-[10px] font-bold ${rewardPreflight.can_send ? 'text-emerald-300' : 'text-amber-200'}`}>{rewardPreflight.can_send ? 'Pré-checagem aprovada; nenhum cupom foi enviado.' : 'Pré-checagem encontrou bloqueios:'}</p>
              {rewardPreflight.blockers?.length > 0 ? <ul className="mt-2 list-disc space-y-1 pl-4 text-[9px] leading-relaxed text-zinc-300">{rewardPreflight.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul> : <p className="mt-1 text-[9px] text-zinc-400">Opt-in promocional, deduplicação e template aprovados para tentativa de envio.</p>}
              <p className="mt-2 text-[8px] text-zinc-500">Compras concluídas (informativo): {rewardPreflight.checks?.completed_purchases ?? 0} · Template aprovado: {rewardPreflight.checks?.approved_template ? 'sim' : 'não'}</p>
              {rewardPreflight.template_diagnostics && <details className="mt-2 rounded-lg border border-white/5 bg-black/20 p-2">
                <summary className="cursor-pointer text-[8px] font-bold text-zinc-400">Diagnóstico técnico (somente leitura)</summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[8px] leading-relaxed text-zinc-500">{JSON.stringify(rewardPreflight.template_diagnostics, null, 2)}</pre>
              </details>}
            </div>}
            <p className="text-[9px] leading-relaxed text-zinc-600">O servidor exige opt-in promocional ativo e template aprovado. Um envio confirmado pode ser repetido; só tentativas pendentes ou sem confirmação ficam bloqueadas até conferir o histórico. A pré-checagem não cria cupom nem envia mensagem.</p>
          </section>

          <form onSubmit={submitTask} className="space-y-3 rounded-3xl border border-white/10 bg-zinc-900 p-4">
            <h4 className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-white"><Plus size={14} className="text-emerald-400" /> Próxima ação</h4>
            <input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} maxLength={120} required placeholder="Ex.: Retomar conversa sobre calça" className="w-full rounded-xl border border-white/10 bg-zinc-950 p-3 text-xs text-white outline-none focus:border-emerald-500/40" />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <select value={taskReason} onChange={(event) => setTaskReason(event.target.value)} className="rounded-xl border border-white/10 bg-zinc-950 p-3 text-xs text-white"><option value="retorno">Retorno</option><option value="pos_venda">Pós-venda</option><option value="recompra">Recompra</option><option value="outro">Outro</option></select>
              <input type="datetime-local" value={taskDue} onChange={(event) => setTaskDue(event.target.value)} required className="rounded-xl border border-white/10 bg-zinc-950 p-3 text-xs text-white" />
            </div>
            <textarea value={taskNote} onChange={(event) => setTaskNote(event.target.value)} maxLength={1000} rows={2} placeholder="Observação interna (opcional)" className="w-full rounded-xl border border-white/10 bg-zinc-950 p-3 text-xs text-white outline-none focus:border-emerald-500/40" />
            <button disabled={savingTask || !taskTitle.trim()} className="rounded-xl bg-emerald-500 px-4 py-3 text-[9px] font-black uppercase text-zinc-950 disabled:opacity-50">{savingTask ? 'Salvando…' : 'Salvar próxima ação'}</button>
          </form>

          <div className="rounded-3xl border border-white/10 bg-zinc-900 p-4">
            <h4 className="mb-3 flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-white"><Clock size={14} className="text-zinc-400" /> Compras e atividade ({activityTimeline.length})</h4>
            {historyLoading ? <p className="py-5 text-center text-xs text-zinc-500">Carregando histórico…</p> : !activityTimeline.length ? <p className="py-5 text-center text-xs text-zinc-500">Ainda não há compras ou atividade de site associada a este cliente.</p> : <div className="max-h-[55vh] space-y-2 overflow-y-auto">
              {activityTimeline.map((event) => {
                if (event.kind === 'site') {
                  const item = event.item;
                  return <article key={`s-${item.id}`} className="rounded-2xl border border-sky-500/10 bg-sky-950/20 p-3"><div className="mb-1 flex justify-between gap-2 text-[9px] text-zinc-500"><span>Atividade no site · {item.event}</span><time>{dateTime(item.created_at)}</time></div><p className="text-xs text-zinc-200">{item.product_name || item.product_sku || item.category || 'Navegação registrada'}{item.size ? ` · Tam. ${item.size}` : ''}{Number(item.qty) > 0 ? ` · ${item.qty} un.` : ''}</p></article>;
                }
                const order = event.item;
                let items = order.items;
                if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
                return <article key={`o-${order.id}`} className="rounded-2xl border border-white/5 bg-zinc-950 p-3"><div className="flex items-center justify-between gap-2"><strong className="flex items-center gap-1 text-xs text-white"><ShoppingBag size={12} /> Pedido #{order.order_number || order.id}</strong><span className="text-xs font-black text-zinc-200">{BRL.format(Number(order.value || 0))}</span></div><p className="mt-1 text-[10px] text-zinc-500">{dateTime(order.created_at)} · {order.status || '—'} · {order.sales_channel === 'whatsapp' ? 'WhatsApp' : order.sales_channel === 'website' ? 'Site' : 'Origem não marcada'}</p><p className="mt-2 text-[10px] text-zinc-300">{(Array.isArray(items) ? items : []).map((item) => `${item.name || 'Produto'} (${item.qty ?? item.quantity ?? 1}×${item.size ? `, ${item.size}` : ''})`).join(' · ') || 'Itens não disponíveis'}</p></article>;
              })}
            </div>}
          </div>
          {tasks.filter((task) => task.contact_id === selected.contact_id).length > 0 && <div className="rounded-3xl border border-white/10 bg-zinc-900 p-4"><h4 className="mb-3 text-[11px] font-black uppercase text-white">Ações pendentes deste cliente</h4>{tasks.filter((task) => task.contact_id === selected.contact_id).map((task) => <div key={task.id} className="flex items-center justify-between gap-3 border-t border-white/5 py-2"><div><p className="text-xs text-white">{task.title}</p><p className="text-[9px] text-zinc-500">{dateTime(task.due_at)}</p></div><button type="button" onClick={() => completeTask(task)} className="rounded-lg border border-white/10 p-2 text-emerald-400" title="Concluir"><Check size={14} /></button></div>)}</div>}
        </div>
      ) : (
        <>
          <button type="button" onClick={() => { setSaleContact(null); setSaleModalOpen(true); }} className="w-full rounded-2xl bg-emerald-500 py-3 text-[10px] font-black uppercase tracking-widest text-zinc-950">+ Registrar venda WhatsApp</button>
          <div className="grid grid-cols-3 gap-2"><div className="rounded-2xl bg-zinc-900 p-3"><p className="text-[8px] uppercase text-zinc-500">Clientes</p><p className="text-lg font-black text-white">{metrics.customers}</p></div><div className="rounded-2xl bg-zinc-900 p-3"><p className="text-[8px] uppercase text-zinc-500">Mensagens</p><p className="text-lg font-black text-white">{metrics.messages}</p></div><div className="rounded-2xl bg-zinc-900 p-3"><p className="text-[8px] uppercase text-zinc-500">Pedidos</p><p className="text-lg font-black text-white">{metrics.orders}</p></div></div>
          <label className="relative block"><Search className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500" size={15} /><input value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} placeholder="Buscar por nome ou telefone" className="w-full rounded-2xl border border-white/10 bg-zinc-900 py-3 pl-11 pr-4 text-sm text-white outline-none focus:border-emerald-500/40" /></label>
          <select value={segment} onChange={(event) => { setSegment(event.target.value); setOffset(0); }} className="w-full rounded-2xl border border-white/10 bg-zinc-900 p-3 text-xs text-white">{SEGMENTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          {loading && !contacts.length ? <p className="py-12 text-center text-xs text-zinc-500">Carregando clientes…</p> : contacts.length === 0 ? <div className="rounded-3xl border border-white/5 bg-zinc-900 py-12 text-center"><UserRound className="mx-auto mb-2 text-zinc-600" size={22} /><p className="text-xs text-zinc-500">Nenhum cliente encontrado para este filtro.</p></div> : <div className="space-y-2">{contacts.map((contact) => <button key={contact.contact_key} type="button" onClick={() => openContact(contact)} className="w-full rounded-2xl border border-white/5 bg-zinc-900 p-4 text-left hover:border-emerald-500/30"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate text-sm font-black uppercase text-white">{contact.display_name || 'Cliente sem nome'}</p><p className="mt-1 text-xs text-zinc-400">{contact.phone_digits}</p><p className="mt-2 truncate text-[10px] text-zinc-500">{contact.last_message_preview || (contact.purchase_count ? 'Cliente com compra registrada' : 'Sem mensagem disponível')} · {contact.origin || 'Origem não identificada'}</p></div><span className="shrink-0 text-right text-[9px] text-zinc-500"><span className="block font-bold text-emerald-400">{contact.purchase_count || 0} compra(s)</span><span className="mt-1 flex items-center justify-end gap-1"><Clock size={10} />{dateTime(contact.last_activity_at)}</span></span></div></button>)}</div>}
          {hasMore && <button type="button" disabled={loading} onClick={() => load()} className="w-full rounded-xl border border-white/10 py-3 text-[9px] font-black uppercase text-zinc-300 disabled:opacity-50">Carregar mais</button>}
        </>
      )}

      {saleModalOpen && <ManualSale products={products} setProducts={setProducts} setLeads={setLeads} mapOrderRow={mapOrderRow} showToast={showToast} initialPhone={saleContact?.phone_digits || ''} initialName={saleContact?.display_name || ''} onClose={afterSale} />}
    </section>
  );
}
