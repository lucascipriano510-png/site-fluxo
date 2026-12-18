-- ============================================================
-- CAPTURA DE SINAIS DE LEAD (o "cerco")
-- O SITE grava aqui cada interação relevante com DETALHE do produto.
-- O Fluxo Command lê read-only (mesmo Supabase) p/ classificar e gerar
-- a mensagem pronta. Roda no SQL Editor do Supabase. Idempotente.
-- ============================================================

create table if not exists public.site_lead_signals (
  id            uuid primary key default gen_random_uuid(),
  visitor_id    text not null,                 -- identidade anônima do navegador
  phone         text,                          -- preenchido quando o cliente informa
  name          text,
  event         text not null,                 -- produto_visto | whatsapp_produto | carrinho_add | checkout_aberto | telefone_informado
                                               -- + atenção (lib/attention.js): sessao | marco_sessao | exposicao_elemento | interacao_elemento
  product_id    text,
  product_sku   text,
  product_name  text,
  category      text,
  subcategory   text,
  color         text,
  size          text,
  brand         text,                          -- marca/modelo (product_type)
  material      text,
  price         numeric,
  qty           integer,
  cart_json     jsonb,                         -- snapshot do carrinho (checkout_aberto/telefone_informado)
  meta          jsonb,
  store_id      text,                          -- reservado p/ multi-loja (null = loja única do site)
  created_at    timestamptz not null default now()
);

-- Consultas do Fluxo Command: por telefone, por visitante e por recência.
create index if not exists idx_lead_signals_phone   on public.site_lead_signals (phone);
create index if not exists idx_lead_signals_visitor on public.site_lead_signals (visitor_id);
create index if not exists idx_lead_signals_created  on public.site_lead_signals (created_at);
create index if not exists idx_lead_signals_event    on public.site_lead_signals (event);
create index if not exists idx_lead_signals_product_views_recent
  on public.site_lead_signals (created_at desc, product_id)
  where event = 'produto_visto' and product_id is not null;

-- RLS: site insere com anon key; leitura só do admin (PII). Contagem agregada via funcao security definer.
alter table public.site_lead_signals enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename='site_lead_signals' and policyname='lead_signals_insert') then
    create policy lead_signals_insert on public.site_lead_signals for insert to anon, authenticated with check (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='site_lead_signals' and policyname='lead_signals_select') then
    create policy lead_signals_select on public.site_lead_signals for select to authenticated using (auth.uid() = '4a7db6e4-766d-4bd1-9db1-d0494a1b9f25'::uuid);
  end if;
end $$;

-- Contagem agregada usada apenas quando "Mais vistos" está ativo no catálogo.
create or replace function public.get_catalog_product_view_counts(p_days integer default 30)
returns table(product_id text, view_count bigint)
language sql stable security definer
set search_path = public
as $$
  select s.product_id, count(*)::bigint as view_count
  from public.site_lead_signals as s
  where s.event = 'produto_visto'
    and s.product_id is not null
    and s.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 90)))
  group by s.product_id;
$$;

revoke all on function public.get_catalog_product_view_counts(integer) from public;
grant execute on function public.get_catalog_product_view_counts(integer) to anon, authenticated;

-- Fechamento 2026-12-17: anon nao le PII.
revoke select, update, delete on public.site_lead_signals from anon;
revoke all on public.site_lead_signals from public;
grant insert on public.site_lead_signals to anon, authenticated;
grant select, update, delete on public.site_lead_signals to authenticated;
