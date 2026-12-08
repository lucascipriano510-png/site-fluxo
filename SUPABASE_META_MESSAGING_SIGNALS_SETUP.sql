-- =====================================================================
-- FLUXO OUTLET — Sinais de volta do WhatsApp para a Meta
-- Tabela de recibos/dedup da Edge Function meta-messaging-signals.
-- Um sinal por (contato, tipo): event_id unico impede reenvio mesmo se a
-- funcao rodar varias vezes sobre a mesma conversa.
-- =====================================================================

create table if not exists public.meta_messaging_signals (
  id                   uuid primary key default gen_random_uuid(),
  contact_id           uuid,
  phone_digits         text not null,
  signal               text not null check (signal in ('comprador', 'interessado')),
  event_name           text not null, -- Purchase | Lead
  event_id             text not null unique,
  order_id             text,
  value                numeric(10,2) not null default 0,
  status               text not null default 'pendente', -- enviado | erro
  meta_events_received integer,
  error                text,
  created_at           timestamptz not null default now(),
  sent_at              timestamptz
);

create index if not exists idx_meta_messaging_signals_contact
  on public.meta_messaging_signals (contact_id);
create index if not exists idx_meta_messaging_signals_phone
  on public.meta_messaging_signals (phone_digits);
