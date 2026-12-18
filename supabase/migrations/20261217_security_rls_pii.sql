-- Seguranca 2026-12-17: fechar leitura anon de PII (site_lead_signals,
-- stock_notifications). Anon so insere; leitura/alteracao so do admin.
-- Rodar no SQL Editor do Supabase (projeto tapgnlrjhrhewqlpahvg) ou via
-- migration. Idempotente.

alter table public.site_lead_signals enable row level security;
alter table public.stock_notifications enable row level security;

drop policy if exists lead_signals_select on public.site_lead_signals;
create policy lead_signals_select on public.site_lead_signals
  for select to authenticated using (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid);

drop policy if exists stock_notif_select on public.stock_notifications;
create policy stock_notif_select on public.stock_notifications
  for select to authenticated using (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid);

drop policy if exists stock_notif_update on public.stock_notifications;
create policy stock_notif_update on public.stock_notifications
  for update to authenticated
  using (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid)
  with check (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid);

revoke select, update, delete on public.site_lead_signals from anon;
revoke select, update, delete on public.stock_notifications from anon;
revoke all on public.site_lead_signals from public;
revoke all on public.stock_notifications from public;
grant insert on public.site_lead_signals to anon, authenticated;
grant insert on public.stock_notifications to anon, authenticated;
grant select, update, delete on public.site_lead_signals to authenticated;
grant select, update, delete on public.stock_notifications to authenticated;

-- Contagem agregada publica sem expor linhas.
create or replace function public.get_catalog_product_view_counts(p_days integer default 30)
returns table(product_id text, view_count bigint)
language sql stable security definer
set search_path = public
as $fn$
  select s.product_id, count(*)::bigint as view_count
  from public.site_lead_signals as s
  where s.event = 'produto_visto'
    and s.product_id is not null
    and s.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 90)))
  group by s.product_id;
$fn$;
revoke all on function public.get_catalog_product_view_counts(integer) from public;
grant execute on function public.get_catalog_product_view_counts(integer) to anon, authenticated;
