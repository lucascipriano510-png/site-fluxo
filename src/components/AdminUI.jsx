// Sistema visual do admin Fluxo — tokens e primitivos reutilizáveis.
// Padrão (garimpo 17/12: shadcn-admin, Medusa, Saleor, Tremor):
// neutro calmo, um acento só, 13–14px de base, número tabular,
// raio 12, borda 1px, densidade de ferramenta — sem neon, sem
// uppercase gritando, sem relógio decorativo.
import React from 'react';

export const T = {
  bg: '#09090B',
  panel: '#101013',
  panel2: '#16161A',
  border: 'rgba(255,255,255,0.08)',
  borderSoft: 'rgba(255,255,255,0.05)',
  text: '#FAFAFA',
  muted: '#A1A1AA',
  faint: '#71717A',
  accent: '#34D399',
  accentDim: 'rgba(52,211,153,0.12)',
  warn: '#FBBF24',
  warnDim: 'rgba(251,191,36,0.10)',
  danger: '#F87171',
  dangerDim: 'rgba(248,113,113,0.10)',
  info: '#7DD3FC',
  infoDim: 'rgba(125,211,252,0.10)',
  radius: 12,
};

export const num = { fontVariantNumeric: 'tabular-nums' };

export function Panel({ title, action, children, className = '', pad = true }) {
  return (
    <section
      className={className}
      style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: T.radius }}
      aria-label={title || undefined}
    >
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-1">
          <h3 className="text-[13px] font-semibold" style={{ color: T.text }}>{title}</h3>
          {action}
        </header>
      )}
      <div className={pad ? 'px-4 pb-4 pt-2' : ''}>{children}</div>
    </section>
  );
}

export function Delta({ cur, prev, suffix = 'vs período anterior' }) {
  if (prev === undefined || prev === null || !(prev > 0)) {
    return <span className="text-[12px]" style={{ color: T.faint }}>sem base anterior</span>;
  }
  const d = Math.round(((cur - prev) / prev) * 100);
  const up = d >= 0;
  return (
    <span className="text-[12px]" style={{ color: T.faint }}>
      <span className="font-semibold" style={{ color: up ? T.accent : T.danger, ...num }}>
        {up ? '▲' : '▼'} {Math.abs(d)}%
      </span>{' '}
      {suffix}
    </span>
  );
}

export function Stat({ label, value, cur, prev, hint }) {
  return (
    <div
      className="px-4 py-3.5"
      style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: T.radius }}
    >
      <p className="text-[12px] font-medium" style={{ color: T.muted }}>{label}</p>
      <p className="mt-1 text-[24px] leading-7 font-semibold tracking-tight" style={{ color: T.text, ...num }}>
        {value}
      </p>
      <div className="mt-1">{hint || <Delta cur={cur} prev={prev} />}</div>
    </div>
  );
}

const PILL = {
  NOVO: [T.info, T.infoDim],
  'EM ATENDIMENTO': [T.warn, T.warnDim],
  'CONCLUÍDO': [T.accent, T.accentDim],
  CANCELADO: [T.danger, T.dangerDim],
};

export function StatusPill({ status }) {
  const [color, bg] = PILL[status] || [T.muted, 'rgba(255,255,255,0.06)'];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap"
      style={{ color, background: bg }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} aria-hidden="true" />
      {status}
    </span>
  );
}

export function EmptyState({ title, desc, action }) {
  return (
    <div className="py-8 text-center">
      <p className="text-[13px] font-medium" style={{ color: T.text }}>{title}</p>
      {desc && <p className="mt-1 text-[12px]" style={{ color: T.faint }}>{desc}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = '' }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse ${className}`}
      style={{ background: T.panel2, borderRadius: T.radius }}
    />
  );
}

export function ActionButton({ children, onClick, tone = 'neutral' }) {
  const tones = {
    neutral: { color: T.text, background: 'rgba(255,255,255,0.06)', border: `1px solid ${T.border}` },
    accent: { color: '#052E1B', background: T.accent, border: '1px solid transparent' },
    warn: { color: T.warn, background: T.warnDim, border: `1px solid rgba(251,191,36,0.25)` },
    danger: { color: T.danger, background: T.dangerDim, border: `1px solid rgba(248,113,113,0.25)` },
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-[36px] shrink-0 items-center rounded-lg px-3 text-[13px] font-medium transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2"
      style={tones[tone] || tones.neutral}
    >
      {children}
    </button>
  );
}
