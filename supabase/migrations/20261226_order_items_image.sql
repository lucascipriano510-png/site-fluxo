-- Pedido WhatsApp/manual sem foto no item (apontado em 2026-12-26):
-- a RPC gravava p_items como vinha e o admin caia na foto generica.
-- Enriquece image/sku/name a partir de products quando faltarem.
-- Aplicar no Supabase; os chamadores (registrar-venda.py e
-- api/admin/orders.js) ja completam a foto desde 2026-12-26, isto e a
-- trava definitiva no banco.
CREATE OR REPLACE FUNCTION public.fluxo_create_whatsapp_sale(
  p_request_id uuid, p_name text, p_phone text, p_items jsonb, p_value numeric,
  p_order_number text, p_decrement_stock boolean DEFAULT true
)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_phone text := regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
  v_items jsonb;
BEGIN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Chave idempotente ausente'; END IF;
  SELECT * INTO v_order FROM public.orders WHERE crm_sale_request_id = p_request_id FOR UPDATE;
  IF FOUND THEN RETURN NEXT v_order; RETURN; END IF;
  IF char_length(v_phone) < 10 OR char_length(v_phone) > 15 THEN RAISE EXCEPTION 'Telefone invalido'; END IF;
  IF COALESCE(p_value, 0) <= 0 OR p_value > 10000000 THEN RAISE EXCEPTION 'Valor de venda invalido'; END IF;
  IF COALESCE(p_name, '') = '' OR char_length(p_name) > 200 THEN RAISE EXCEPTION 'Nome invalido'; END IF;
  IF COALESCE(p_order_number, '') = '' OR char_length(p_order_number) > 40 THEN RAISE EXCEPTION 'Numero do pedido invalido'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN RAISE EXCEPTION 'Itens de venda invalidos'; END IF;
  IF jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'Itens de venda invalidos';
  END IF;

  SELECT jsonb_agg(
    item || jsonb_build_object(
      'image', COALESCE(NULLIF(item->>'image', ''), pr.image, ''),
      'sku', COALESCE(NULLIF(item->>'sku', ''), pr.sku, ''),
      'name', COALESCE(NULLIF(item->>'name', ''), pr.name, 'Produto')
    ) ORDER BY ord
  ) INTO v_items
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  LEFT JOIN public.products pr ON pr.id = (item->>'id')::bigint;

  INSERT INTO public.orders (order_number, name, phone, items, value, status, sales_channel, crm_sale_request_id)
  VALUES (p_order_number, left(btrim(p_name), 200), v_phone, v_items, p_value, 'CONCLUÍDO', 'whatsapp', p_request_id)
  ON CONFLICT (crm_sale_request_id) WHERE crm_sale_request_id IS NOT NULL DO NOTHING
  RETURNING * INTO v_order;
  IF NOT FOUND THEN
    SELECT * INTO v_order FROM public.orders WHERE crm_sale_request_id = p_request_id FOR UPDATE;
    RETURN NEXT v_order; RETURN;
  END IF;

  INSERT INTO public.whatsapp_crm_contacts (phone_digits, display_name)
  VALUES (CASE WHEN char_length(v_phone) IN (10, 11) THEN '55' || v_phone ELSE v_phone END, left(btrim(p_name), 200))
  ON CONFLICT (phone_digits) DO UPDATE
    SET display_name = COALESCE(NULLIF(btrim(public.whatsapp_crm_contacts.display_name), ''), EXCLUDED.display_name),
        updated_at = now();

  IF COALESCE(p_decrement_stock, true) THEN
    PERFORM public.fluxo_apply_order_stock(v_items, -1);
  END IF;
  RETURN NEXT v_order;
END;
$$;
