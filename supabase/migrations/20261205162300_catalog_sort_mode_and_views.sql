-- Preferência global para a ordem padrão da vitrine; mantém o algoritmo atual como default.
ALTER TABLE public.site_config
  ADD COLUMN IF NOT EXISTS catalog_sort_mode text NOT NULL DEFAULT 'inteligente';

-- Índice parcial para limitar o custo da contagem a aberturas de produtos recentes.
CREATE INDEX IF NOT EXISTS idx_lead_signals_product_views_recent
  ON public.site_lead_signals (created_at DESC, product_id)
  WHERE event = 'produto_visto' AND product_id IS NOT NULL;

-- Agrega somente contagens por produto, sem expor linhas de eventos ao storefront.
-- A janela é limitada entre 1 e 90 dias e o endpoint será chamado apenas no modo "mais vistos".
CREATE OR REPLACE FUNCTION public.get_catalog_product_view_counts(p_days integer DEFAULT 30)
RETURNS TABLE(product_id text, view_count bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT s.product_id, count(*)::bigint AS view_count
  FROM public.site_lead_signals AS s
  WHERE s.event = 'produto_visto'
    AND s.product_id IS NOT NULL
    AND s.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 90)))
  GROUP BY s.product_id;
$$;

REVOKE ALL ON FUNCTION public.get_catalog_product_view_counts(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_catalog_product_view_counts(integer) TO anon, authenticated;
