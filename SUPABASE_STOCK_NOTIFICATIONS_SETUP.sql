-- =====================================================================
-- FLUXO OUTLET — "Avise-me quando voltar" (estoque esgotado -> lead)
-- Cliente deixa o telefone num tamanho/produto esgotado. O dono ve os
-- pedidos numa aba do admin e avisa pelo WhatsApp quando repor.
-- Ja aplicado via MCP (migrations add_stock_notifications e
-- stock_notifications_customer_name). Idempotente.
-- =====================================================================

create table if not exists public.stock_notifications (
  id bigint generated always as identity primary key,
  product_id bigint,
  sku text,
  product_name text,
  size text,
  phone text not null,
  customer_name text,
  notified boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.stock_notifications add column if not exists customer_name text;

create index if not exists idx_stock_notifications_pending
  on public.stock_notifications (notified, created_at desc);

alter table public.stock_notifications enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='stock_notifications' and policyname='stock_notif_insert') then
    create policy stock_notif_insert on public.stock_notifications for insert to anon, authenticated with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='stock_notifications' and policyname='stock_notif_select') then
    create policy stock_notif_select on public.stock_notifications for select to authenticated using (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='stock_notifications' and policyname='stock_notif_update') then
    create policy stock_notif_update on public.stock_notifications for update to authenticated using (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid) with check (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid);
  end if;
end $$;

-- Fechamento 2026-12-17: anon nao le/altera PII; so insere pedido de aviso.
revoke select, update, delete on public.stock_notifications from anon;
revoke all on public.stock_notifications from public;
grant insert on public.stock_notifications to anon, authenticated;
grant select, update, delete on public.stock_notifications to authenticated;
