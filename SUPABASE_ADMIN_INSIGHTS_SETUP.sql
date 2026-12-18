-- Snapshots datados dos agentes pro dashboard admin (demanda perdida, preço vivo).
-- Privada: só service_role (rota admin autenticada). Rodar no SQL Editor do Supabase.
create table if not exists public.admin_insights (
  key text primary key,
  payload jsonb not null,
  period_start date,
  period_end date,
  generated_at timestamptz not null default now(),
  source text
);
alter table public.admin_insights enable row level security;
revoke all on public.admin_insights from public, anon, authenticated;
grant all on public.admin_insights to service_role;
