// Dashboard admin — painel de vendedor, sistema visual AdminUI.
// Ordem: decisão do dia → dinheiro → gráfico → o que trava → pedidos.
// Dado real: leads/produtos já carregados + tarefas e conversa quente do CRM.
import React, { useState, useMemo, useEffect } from 'react';
import { ChevronRight, ChevronLeft, CalendarDays, ArrowUpRight } from 'lucide-react';
import { fetchWhatsAppCrmTasks, fetchWhatsAppCrmWaiting, fetchAdminInsights } from '../lib/whatsappCrm';
import { T, num, Panel, Stat, StatusPill, EmptyState, Skeleton, ActionButton } from './AdminUI';
import { formatBRL } from '../lib/format';
const DashboardChart = React.lazy(() => import('./DashboardChart'));

const AdminDashboard = ({ leads, products, loading, setAdminTab }) => {
  const [period, setPeriod] = useState('7d');
  const [customDate, setCustomDate] = useState(null);
  const [showCal, setShowCal] = useState(false);
  const [calMonth, setCalMonth] = useState(() => new Date());
  const [crmTasks, setCrmTasks] = useState(null);
  const [waiting, setWaiting] = useState(null); // null=carregando, []=ninguém, 'erro'
  const [insights, setInsights] = useState(null);
  useEffect(() => {
    let alive = true;
    fetchWhatsAppCrmTasks({ status: 'pending', limit: 20 })
      .then(d => { if (alive) setCrmTasks(d?.tasks || []); })
      .catch(() => { if (alive) setCrmTasks([]); });
    fetchWhatsAppCrmWaiting()
      .then(d => { if (alive) setWaiting(d?.waiting || []); })
      .catch(() => { if (alive) setWaiting('erro'); });
    fetchAdminInsights()
      .then(d => { if (alive) setInsights(d?.insights || []); })
      .catch(() => { if (alive) setInsights([]); });
    return () => { alive = false; };
  }, []);

  const timeAgo = (raw) => {
    if (!raw) return '';
    const m = Math.floor((Date.now() - new Date(raw)) / 60000);
    if (m < 1) return 'agora';
    if (m < 60) return `há ${m} min`;
    const h = Math.floor(m / 60);
    if (h < 24) return `há ${h}h`;
    return `há ${Math.floor(h / 24)}d`;
  };

  const periodBounds = useMemo(() => {
    const now = new Date();
    const bod = new Date(now); bod.setHours(0, 0, 0, 0);
    switch (period) {
      case 'today': {
        const prev = new Date(bod); prev.setDate(prev.getDate() - 1);
        return { start: bod, end: now, prevStart: prev, prevEnd: new Date(bod) };
      }
      case '30d': {
        const start = new Date(bod); start.setDate(start.getDate() - 29);
        const pS = new Date(start); pS.setDate(pS.getDate() - 30);
        return { start, end: now, prevStart: pS, prevEnd: new Date(start) };
      }
      case 'month': {
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        const pS = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        return { start, end: now, prevStart: pS, prevEnd: new Date(start) };
      }
      case 'custom': {
        if (!customDate) return { start: bod, end: now, prevStart: null, prevEnd: null };
        const start = new Date(customDate); start.setHours(0, 0, 0, 0);
        const end = new Date(customDate); end.setHours(23, 59, 59, 999);
        const pS = new Date(start); pS.setDate(pS.getDate() - 1);
        return { start, end, prevStart: pS, prevEnd: new Date(start) };
      }
      default: {
        const start = new Date(bod); start.setDate(start.getDate() - 6);
        const pS = new Date(start); pS.setDate(pS.getDate() - 7);
        return { start, end: now, prevStart: pS, prevEnd: new Date(start) };
      }
    }
  }, [period, customDate]);

  const inRange = (l, s, e) => {
    const raw = l._raw?.created_at; if (!raw) return false;
    const d = new Date(raw); return d >= s && d <= e;
  };
  const periodLeads = useMemo(
    () => (leads || []).filter(l => inRange(l, periodBounds.start, periodBounds.end)),
    [leads, periodBounds]
  );
  const prevLeads = useMemo(
    () => periodBounds.prevStart
      ? (leads || []).filter(l => inRange(l, periodBounds.prevStart, periodBounds.prevEnd))
      : [],
    [leads, periodBounds]
  );
  const periodConcluded = periodLeads.filter(l => l.status === 'CONCLUÍDO');
  const prevConcluded = prevLeads.filter(l => l.status === 'CONCLUÍDO');
  const sumValue = (arr) => arr.reduce((a, l) => a + parseFloat(l.value || 0), 0);
  const itemsOf = (l) => (l.items || []).reduce((s, it) => s + (it.quantity || it.qty || 0), 0);
  const periodRevenue = sumValue(periodConcluded);
  const prevRevenue = sumValue(prevConcluded);
  const periodTicket = periodConcluded.length ? periodRevenue / periodConcluded.length : 0;
  const prevTicket = prevConcluded.length ? prevRevenue / prevConcluded.length : 0;
  const convRate = periodLeads.length ? Math.round(periodConcluded.length / periodLeads.length * 100) : 0;
  const prevConvRate = prevLeads.length ? Math.round(prevConcluded.length / prevLeads.length * 100) : 0;

  // ── Fila de decisão ──────────────────────────────────────────────────
  const activeProducts = (products || []).filter(p => p.is_active !== false);
  const newLeads = (leads || []).filter(l => l.status === 'NOVO');
  const newLeadsValue = sumValue(newLeads);
  const oldestNew = newLeads.reduce((old, l) => {
    const t = l._raw?.created_at ? new Date(l._raw.created_at).getTime() : null;
    return t && (!old || t < old) ? t : old;
  }, null);
  const stalledLeads = (leads || []).filter(l =>
    l.status === 'EM ATENDIMENTO' && l._raw?.created_at &&
    (Date.now() - new Date(l._raw.created_at).getTime()) > 24 * 3600000);
  const lateTasks = (crmTasks || []).filter(t => t.due_at && new Date(t.due_at) < new Date());
  const waitingList = Array.isArray(waiting) ? waiting : [];

  const pantsBySize = useMemo(() => {
    const map = {};
    activeProducts
      .filter(p => !p.is_kit && /cal/i.test(p.category || ''))
      .forEach(p => (p.sizes || []).forEach(sz => {
        const name = String(sz.size ?? sz.name ?? '').trim();
        if (/^\d{2}$/.test(name)) map[name] = (map[name] || 0) + Number(sz.stock || 0);
      }));
    return Object.entries(map).sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [products]);
  const pantsTotal = pantsBySize.reduce((a, [, n]) => a + n, 0);
  const pantsSmall = pantsBySize.filter(([sz]) => Number(sz) <= 40).reduce((a, [, n]) => a + n, 0);

  const stuckCapital = useMemo(() => activeProducts
    .filter(p => !p.is_kit && Number(p.stock || 0) >= 3 && Number(p.sales || 0) === 0)
    .map(p => ({ ...p, tied: Number(p.stock) * Number(p.promotional_price ?? p.price ?? 0) }))
    .sort((a, b) => b.tied - a.tied)
    .slice(0, 4), [products]);
  const stuckKits = useMemo(() => activeProducts
    .filter(p => p.is_kit && Number(p.price || 0) >= 429.6 && Number(p.sales || 0) === 0)
    .sort((a, b) => Number(b.price) - Number(a.price))
    .slice(0, 4), [products]);

  const queue = [
    waitingList.length > 0 && {
      tone: 'danger', title: waitingList.length === 1 ? '1 cliente esperando resposta no WhatsApp' : `${waitingList.length} clientes esperando resposta no WhatsApp`,
      desc: waitingList.slice(0, 3).map(w => `${(w.name || 'Cliente').split(' ')[0]} ${timeAgo(w.last_at)}`).join(' · '),
      action: 'Responder', tab: 'crm',
    },
    newLeads.length > 0 && {
      tone: 'warn', title: newLeads.length === 1 ? '1 pedido esperando atendimento' : `${newLeads.length} pedidos esperando atendimento`,
      desc: `${formatBRL(newLeadsValue)} na mesa${oldestNew ? ` · o mais antigo ${timeAgo(new Date(oldestNew).toISOString())}` : ''}`,
      action: 'Atender', tab: 'leads',
    },
    stalledLeads.length > 0 && {
      tone: 'danger', title: stalledLeads.length === 1 ? '1 atendimento parado há mais de 24h' : `${stalledLeads.length} atendimentos parados há mais de 24h`,
      desc: 'Cliente no meio do caminho esfria e some',
      action: 'Retomar', tab: 'leads',
    },
    lateTasks.length > 0 && {
      tone: 'warn', title: lateTasks.length === 1 ? '1 ação do CRM vencida' : `${lateTasks.length} ações do CRM vencidas`,
      desc: lateTasks[0]?.title || 'Follow-up agendado passou da hora',
      action: 'Abrir CRM', tab: 'crm',
    },
    pantsTotal >= 10 && pantsSmall <= Math.max(1, Math.round(pantsTotal * 0.1)) && {
      tone: 'neutral', title: `Buraco de tamanho: calça 36–40 só tem ${pantsSmall} de ${pantsTotal} unidades`,
      desc: pantsBySize.map(([sz, n]) => `${sz}: ${n}`).join(' · '),
      action: 'Ver estoque', tab: 'inventory',
    },
  ].filter(Boolean);

  // ── Gráfico ──────────────────────────────────────────────────────────
  const isHourly = period === 'today' || period === 'custom';
  const chartData = useMemo(() => {
    const mk = (key, label) => ({ key, label, valor: 0, pedidos: 0 });
    if (isHourly) {
      const hours = Array.from({ length: 24 }, (_, i) => mk(i, `${String(i).padStart(2, '0')}h`));
      periodConcluded.forEach(l => {
        const raw = l._raw?.created_at; if (!raw) return;
        const b = hours[new Date(raw).getHours()];
        b.valor += Number(l.value || 0); b.pedidos += 1;
      });
      return hours;
    }
    const days = [];
    const cur = new Date(periodBounds.start);
    while (cur <= periodBounds.end) {
      const key = cur.toISOString().slice(0, 10);
      const label = period === '7d'
        ? cur.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
        : String(cur.getDate());
      days.push(mk(key, label));
      cur.setDate(cur.getDate() + 1);
    }
    periodConcluded.forEach(l => {
      const raw = l._raw?.created_at; if (!raw) return;
      const d = days.find(x => x.key === new Date(raw).toISOString().slice(0, 10));
      if (d) { d.valor += Number(l.value || 0); d.pedidos += 1; }
    });
    return days;
  }, [period, isHourly, periodConcluded, periodBounds]);

  const topProducts = useMemo(() => {
    const map = {};
    periodConcluded.forEach(l => {
      (l.items || []).forEach(it => {
        const name = it.name || 'Produto';
        if (!map[name]) map[name] = { name, qty: 0, revenue: 0 };
        const q = it.quantity || it.qty || 1;
        map[name].qty += q;
        map[name].revenue += (it.price || 0) * q;
      });
    });
    return Object.values(map).sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  }, [periodConcluded]);

  const customLabel = customDate
    ? customDate.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
    : 'Dia';
  const periodLabel = { today: 'hoje', '7d': 'últimos 7 dias', '30d': 'últimos 30 dias', month: 'este mês', custom: customLabel }[period];
  const buildCalendarDays = (month) => {
    const y = month.getFullYear(), m = month.getMonth();
    const firstDow = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < firstDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(y, m, d));
    return cells;
  };

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-[1100px] space-y-3 px-4 py-5 pb-28 lg:px-6 lg:pb-10" aria-busy="true">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-28" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-[104px]" />)}
        </div>
        <Skeleton className="h-56" />
      </div>
    );
  }

  const periodBtn = (val, lbl) => (
    <button
      key={val}
      type="button"
      onClick={() => setPeriod(val)}
      aria-pressed={period === val}
      className="min-h-[36px] rounded-lg px-3 text-[13px] font-medium transition-colors focus-visible:outline-2"
      style={{
        background: period === val ? 'rgba(255,255,255,0.10)' : 'transparent',
        color: period === val ? T.text : T.faint,
      }}
    >
      {lbl}
    </button>
  );

  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 py-5 pb-28 lg:px-6 lg:pb-10">
      {/* Título + período */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] leading-6 font-semibold tracking-tight" style={{ color: T.text }}>Painel</h1>
          <p className="mt-0.5 text-[13px]" style={{ color: T.faint }}>
            Decisão do dia e dinheiro de {periodLabel}, só pedidos registrados no sistema.
          </p>
        </div>
        <div
          className="flex items-center gap-0.5 rounded-[10px] p-0.5"
          style={{ background: T.panel, border: `1px solid ${T.border}` }}
          role="group"
          aria-label="Período"
        >
          {periodBtn('today', 'Hoje')}
          {periodBtn('7d', '7 dias')}
          {periodBtn('30d', '30 dias')}
          {periodBtn('month', 'Mês')}
          <button
            type="button"
            onClick={() => setShowCal(v => !v)}
            aria-pressed={period === 'custom'}
            aria-label="Escolher um dia"
            className="flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium focus-visible:outline-2"
            style={{
              background: period === 'custom' ? 'rgba(255,255,255,0.10)' : 'transparent',
              color: period === 'custom' ? T.text : T.faint,
            }}
          >
            <CalendarDays size={15} />
            {period === 'custom' ? customLabel : ''}
          </button>
        </div>
      </div>

      {showCal && (
        <Panel className="mb-3" title={calMonth.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}
          action={(
            <div className="flex gap-1">
              <button type="button" aria-label="Mês anterior" className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/10" style={{ color: T.muted }}
                onClick={() => setCalMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))}><ChevronLeft size={16} /></button>
              <button type="button" aria-label="Próximo mês" className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/10" style={{ color: T.muted }}
                onClick={() => setCalMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))}><ChevronRight size={16} /></button>
            </div>
          )}>
          <div className="grid max-w-[320px] grid-cols-7 gap-1">
            {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((d, i) => (
              <div key={i} className="py-1 text-center text-[11px] font-medium" style={{ color: T.faint }}>{d}</div>
            ))}
            {buildCalendarDays(calMonth).map((d, i) => {
              if (!d) return <div key={i} />;
              const isFuture = d > new Date();
              const isSel = customDate && d.toDateString() === customDate.toDateString();
              return (
                <button key={i} type="button" disabled={isFuture}
                  onClick={() => { setCustomDate(d); setPeriod('custom'); setShowCal(false); }}
                  className="flex aspect-square items-center justify-center rounded-lg text-[13px] disabled:opacity-25"
                  style={{
                    background: isSel ? T.accent : 'transparent',
                    color: isSel ? '#052E1B' : T.text, ...num,
                  }}>
                  {d.getDate()}
                </button>
              );
            })}
          </div>
        </Panel>
      )}

      {/* Decisão do dia */}
      <Panel title="Precisa de você agora" className="mb-3" pad={false}>
        {queue.length === 0 ? (
          <p className="px-4 py-4 text-[13px]" style={{ color: T.muted }}>
            Nada esperando decisão. Fila limpa.
            {waiting === 'erro' && ' (Não consegui conferir o WhatsApp agora.)'}
          </p>
        ) : (
          <ul>
            {queue.map((q, i) => (
              <li key={i} className="flex items-center gap-3 px-4 py-3"
                style={{ borderTop: i ? `1px solid ${T.borderSoft}` : 'none' }}>
                <span className="h-2 w-2 shrink-0 rounded-full" aria-hidden="true"
                  style={{ background: q.tone === 'danger' ? T.danger : q.tone === 'warn' ? T.warn : T.info }} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium" style={{ color: T.text }}>{q.title}</p>
                  <p className="text-[12px]" style={{ color: T.faint }}>{q.desc}</p>
                </div>
                {setAdminTab && <ActionButton tone={q.tone} onClick={() => setAdminTab(q.tab)}>{q.action}</ActionButton>}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {/* Dinheiro */}
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`Faturamento · ${periodLabel}`} value={formatBRL(periodRevenue)} cur={periodRevenue} prev={prevRevenue} />
        <Stat label="Pedidos" value={periodLeads.length} cur={periodLeads.length} prev={prevLeads.length} />
        <Stat label="Ticket médio" value={formatBRL(periodTicket)} cur={periodTicket} prev={prevTicket} />
        <Stat label="Conversão" value={`${convRate}%`} cur={convRate} prev={prevConvRate}
          hint={<span className="text-[12px]" style={{ color: T.faint, ...num }}>{periodConcluded.length} de {periodLeads.length} pedidos concluídos</span>} />
      </div>

      <div className="grid gap-3 lg:grid-cols-5">
        {/* Gráfico */}
        <Panel className="lg:col-span-3" title={`Vendas · ${periodLabel}`}
          action={<span className="text-[13px] font-semibold" style={{ color: T.text, ...num }}>{formatBRL(periodRevenue)}</span>}>
          {periodRevenue === 0 ? (
            <EmptyState title="Sem venda concluída no período"
              desc="Quando fechar, o gráfico mostra o ritmo por dia." />
          ) : (
            <React.Suspense fallback={<Skeleton className="h-[160px]" />}>
              <DashboardChart data={chartData}
                interval={isHourly ? 3 : period === '30d' ? 4 : period === 'month' ? 5 : 0}
                highlightKey={isHourly ? new Date().getHours() : new Date().toISOString().slice(0, 10)} />
            </React.Suspense>
          )}
        </Panel>

        {/* Top produtos */}
        <Panel className="lg:col-span-2" title="O que mais vendeu" pad={false}>
          {topProducts.length === 0 ? (
            <EmptyState title="Nada vendido no período" />
          ) : (
            <table className="w-full text-left">
              <thead>
                <tr className="text-[11px]" style={{ color: T.faint }}>
                  <th className="px-4 py-2 font-medium">Produto</th>
                  <th className="px-2 py-2 text-right font-medium">Peças</th>
                  <th className="px-4 py-2 text-right font-medium">Receita</th>
                </tr>
              </thead>
              <tbody>
                {topProducts.map((p, i) => (
                  <tr key={i} style={{ borderTop: `1px solid ${T.borderSoft}` }}>
                    <td className="max-w-[180px] truncate px-4 py-2.5 text-[13px]" style={{ color: T.text }}>{p.name}</td>
                    <td className="px-2 py-2.5 text-right text-[13px]" style={{ color: T.muted, ...num }}>{p.qty}</td>
                    <td className="px-4 py-2.5 text-right text-[13px] font-medium" style={{ color: T.text, ...num }}>{formatBRL(p.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>

      {/* O que trava */}
      {(stuckCapital.length > 0 || stuckKits.length > 0) && (
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {stuckCapital.length > 0 && (
            <Panel title="Capital parado sem procura" pad={false}>
              <ul>
                {stuckCapital.map((p, i) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5"
                    style={{ borderTop: i ? `1px solid ${T.borderSoft}` : 'none' }}>
                    <div className="min-w-0">
                      <p className="truncate text-[13px]" style={{ color: T.text }}>{p.name}</p>
                      <p className="text-[12px]" style={{ color: T.faint }}>{p.stock} un. · nenhuma venda registrada</p>
                    </div>
                    <span className="shrink-0 text-[13px] font-medium" style={{ color: T.text, ...num }}>{formatBRL(p.tied)}</span>
                  </li>
                ))}
              </ul>
              <p className="px-4 py-3 text-[12px]" style={{ color: T.faint, borderTop: `1px solid ${T.borderSoft}` }}>
                Pilha parada é dinheiro dormindo. Peça única parada é curadoria e não entra aqui.
              </p>
            </Panel>
          )}
          {stuckKits.length > 0 && (
            <Panel title="Kit que trava por composição" pad={false}>
              <ul>
                {stuckKits.map((p, i) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5"
                    style={{ borderTop: i ? `1px solid ${T.borderSoft}` : 'none' }}>
                    <p className="truncate text-[13px]" style={{ color: T.text }}>{p.name}</p>
                    <span className="shrink-0 text-[13px] font-medium" style={{ color: T.text, ...num }}>{formatBRL(p.price)}</span>
                  </li>
                ))}
              </ul>
              <p className="px-4 py-3 text-[12px]" style={{ color: T.faint, borderTop: `1px solid ${T.borderSoft}` }}>
                Ticket alto sem venda trava na composição. Desmontar acessório vende; desconto em tabela, não.
              </p>
            </Panel>
          )}
        </div>
      )}


      {/* Demanda perdida + preço vivo — snapshot datado dos agentes */}
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {(() => {
          const demanda = (insights || []).find(i => i.key === 'demanda_perdida');
          const preco = (insights || []).find(i => i.key === 'preco_vivo');
          const fmtDate = (d) => d ? new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }) : '';
          const expired = (i) => i?.period_end && (Date.now() - new Date(i.period_end).getTime()) > 7 * 86400000;
          const renderInsight = (insight, title, seal) => (
            <Panel title={title} pad={false}>
              {!insight ? (
                <EmptyState title="Leitura ainda não publicada"
                  desc="O agente gera o relatório e publica aqui com período e data." />
              ) : expired(insight) ? (
                <EmptyState title="Leitura vencida"
                  desc={`Período até ${fmtDate(insight.period_end)}. Rodar nova leitura antes de decidir.`} />
              ) : (
                <>
                  <ul>
                    {(insight.payload?.items || []).slice(0, 5).map((it, i) => (
                      <li key={i} className="flex items-center justify-between gap-3 px-4 py-2.5"
                        style={{ borderTop: i ? `1px solid ${T.borderSoft}` : 'none' }}>
                        <div className="min-w-0">
                          <p className="truncate text-[13px]" style={{ color: T.text }}>{it.label}</p>
                          {it.note && <p className="truncate text-[12px]" style={{ color: T.faint }}>{it.note}</p>}
                        </div>
                        {it.value && <span className="shrink-0 text-[13px] font-medium" style={{ color: T.text, ...num }}>{it.value}</span>}
                      </li>
                    ))}
                  </ul>
                  <p className="px-4 py-3 text-[12px]" style={{ color: T.faint, borderTop: `1px solid ${T.borderSoft}` }}>
                    {seal} · {fmtDate(insight.period_start)}–{fmtDate(insight.period_end)} · gerado {fmtDate(insight.generated_at)}
                    {insight.payload?.total ? ` · total estimado ${insight.payload.total}` : ''}
                  </p>
                </>
              )}
            </Panel>
          );
          return (<>
            {renderInsight(demanda, 'Demanda perdida', 'Estimativa da leitura de conversas')}
            {renderInsight(preco, 'Preço vivo', 'Sugestão, margem não conferida')}
          </>);
        })()}
      </div>

      {/* Pedidos recentes */}
      <Panel className="mt-3" title="Pedidos recentes" pad={false}
        action={setAdminTab && (
          <button type="button" onClick={() => setAdminTab('leads')}
            className="flex items-center gap-1 text-[13px] font-medium hover:opacity-80" style={{ color: T.accent }}>
            Ver todos <ArrowUpRight size={14} />
          </button>
        )}>
        {(leads || []).length === 0 ? (
          <EmptyState title="Nenhum pedido ainda" desc="Pedido novo aparece aqui na hora." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left">
              <thead>
                <tr className="text-[11px]" style={{ color: T.faint }}>
                  <th className="px-4 py-2 font-medium">Cliente</th>
                  <th className="px-2 py-2 font-medium">Pedido</th>
                  <th className="px-2 py-2 font-medium">Quando</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Valor</th>
                </tr>
              </thead>
              <tbody>
                {(leads || []).slice(0, 6).map((l, i) => (
                  <tr key={i} onClick={() => setAdminTab?.('leads')}
                    className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                    style={{ borderTop: `1px solid ${T.borderSoft}` }}>
                    <td className="px-4 py-2.5 text-[13px] font-medium" style={{ color: T.text }}>
                      {(l.name || 'Desconhecido').split(' ')[0]}
                    </td>
                    <td className="px-2 py-2.5 text-[13px]" style={{ color: T.muted, ...num }}>#{l.orderNumber || '—'}</td>
                    <td className="px-2 py-2.5 text-[13px]" style={{ color: T.muted }}>{l._raw?.created_at ? timeAgo(l._raw.created_at) : '—'}</td>
                    <td className="px-2 py-2.5"><StatusPill status={l.status || 'NOVO'} /></td>
                    <td className="px-4 py-2.5 text-right text-[13px] font-medium" style={{ color: T.text, ...num }}>{formatBRL(l.value || 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};

export default AdminDashboard;
