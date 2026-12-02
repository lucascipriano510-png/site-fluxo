-- Evolução aditiva do CRM WhatsApp existente + correção do ciclo de elegibilidade Rewards.
-- Não cria outro CRM, estoque, ledger de rewards ou projeto Supabase.

ALTER TABLE public.whatsapp_crm_messages
  ALTER COLUMN meta_message_id DROP NOT NULL;

ALTER TABLE public.whatsapp_crm_messages
  DROP CONSTRAINT IF EXISTS whatsapp_crm_messages_direction_check;
ALTER TABLE public.whatsapp_crm_messages
  ADD CONSTRAINT whatsapp_crm_messages_direction_check
  CHECK (direction IN ('inbound', 'outbound'));

ALTER TABLE public.whatsapp_crm_messages
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS delivery_status text,
  ADD COLUMN IF NOT EXISTS delivery_status_at timestamptz,
  ADD COLUMN IF NOT EXISTS error_code text,
  ADD COLUMN IF NOT EXISTS error_detail text,
  ADD COLUMN IF NOT EXISTS template_name text,
  ADD COLUMN IF NOT EXISTS reward_id uuid REFERENCES public.loyalty_rewards(id) ON DELETE SET NULL;

ALTER TABLE public.whatsapp_crm_messages
  DROP CONSTRAINT IF EXISTS whatsapp_crm_messages_delivery_status_check;
ALTER TABLE public.whatsapp_crm_messages
  ADD CONSTRAINT whatsapp_crm_messages_delivery_status_check
  CHECK (delivery_status IS NULL OR delivery_status IN ('pending', 'sent', 'delivered', 'read', 'failed', 'unknown'));

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_crm_messages_idempotency_key_idx
  ON public.whatsapp_crm_messages (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_crm_one_live_reward_send_idx
  ON public.whatsapp_crm_messages (reward_id)
  WHERE reward_id IS NOT NULL
    AND direction = 'outbound'
    AND delivery_status IN ('pending', 'sent', 'delivered', 'read', 'unknown');

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_crm_one_pending_text_send_idx
  ON public.whatsapp_crm_messages (contact_id)
  WHERE direction = 'outbound'
    AND message_type = 'text'
    AND delivery_status = 'pending';

CREATE INDEX IF NOT EXISTS whatsapp_crm_messages_meta_id_idx
  ON public.whatsapp_crm_messages (meta_message_id)
  WHERE meta_message_id IS NOT NULL;

COMMENT ON TABLE public.whatsapp_crm_messages IS
  'WhatsApp Cloud API inbox: inbound/outbound messages, idempotency and delivery statuses. Inbound messages do not imply a sale.';

CREATE OR REPLACE FUNCTION public.whatsapp_crm_record_message_status(
  p_meta_message_id text,
  p_status text,
  p_status_at timestamptz,
  p_error_code text DEFAULT NULL,
  p_error_detail text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text := lower(trim(coalesce(p_status, '')));
  v_updated integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING errcode = '42501';
  END IF;
  IF nullif(trim(coalesce(p_meta_message_id, '')), '') IS NULL
     OR v_status NOT IN ('sent', 'delivered', 'read', 'failed') THEN
    RAISE EXCEPTION 'invalid_whatsapp_status' USING errcode = '22023';
  END IF;

  UPDATE public.whatsapp_crm_messages
  SET delivery_status = CASE
        WHEN delivery_status = 'read' THEN 'read'
        WHEN delivery_status = 'delivered' AND v_status IN ('sent', 'failed') THEN 'delivered'
        WHEN delivery_status = 'failed' THEN 'failed'
        WHEN v_status = 'failed' AND delivery_status IN ('sent', 'delivered', 'read') THEN delivery_status
        WHEN v_status = 'read' THEN 'read'
        WHEN v_status = 'delivered' THEN 'delivered'
        WHEN v_status = 'sent' THEN 'sent'
        ELSE delivery_status
      END,
      delivery_status_at = GREATEST(coalesce(delivery_status_at, '-infinity'::timestamptz), coalesce(p_status_at, now())),
      error_code = CASE WHEN v_status = 'failed' AND delivery_status NOT IN ('sent', 'delivered', 'read') THEN left(nullif(p_error_code, ''), 80) ELSE error_code END,
      error_detail = CASE WHEN v_status = 'failed' AND delivery_status NOT IN ('sent', 'delivered', 'read') THEN left(nullif(p_error_detail, ''), 500) ELSE error_detail END
  WHERE meta_message_id = p_meta_message_id
    AND direction = 'outbound';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_crm_record_message_status(text, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_crm_record_message_status(text, text, timestamptz, text, text) TO service_role;

-- A primeira emissão deve decorrer de uma recompra: o pedido de origem precisa ser
-- pelo menos a segunda compra concluída do mesmo telefone. Ciclos subsequentes
-- continuam avançando somente no resgate, como na função existente.
CREATE OR REPLACE FUNCTION public.loyalty_issue_reward(p_phone text, p_name text, p_origin_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_name text := trim(coalesce(p_name, ''));
  v_order public.orders%rowtype;
  v_stats public.loyalty_customer_stats%rowtype;
  v_settings public.loyalty_settings%rowtype;
  v_reward public.loyalty_rewards%rowtype;
  v_code text;
  v_cycle integer;
  v_completed_order_count integer := 0;
  n integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'admin_auth_required' USING errcode = '42501'; END IF;
  IF length(v_phone) < 10 OR length(v_phone) > 15 OR p_origin_order_id IS NULL THEN
    RAISE EXCEPTION 'customer_and_origin_order_required' USING errcode = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_origin_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'origin_order_not_found' USING errcode = 'P0002'; END IF;
  IF upper(trim(coalesce(v_order.status, ''))) NOT IN ('CONCLUÍDO', 'CONCLUIDO', 'CONFIRMED') THEN
    RAISE EXCEPTION 'origin_order_must_be_completed' USING errcode = '22023';
  END IF;
  IF regexp_replace(coalesce(v_order.phone, ''), '[^0-9]', '', 'g') <> v_phone THEN
    RAISE EXCEPTION 'order_customer_phone_mismatch' USING errcode = '22023';
  END IF;

  SELECT count(*)::integer INTO v_completed_order_count
  FROM public.orders o
  WHERE o.phone_digits = v_order.phone_digits
    AND upper(trim(coalesce(o.status, ''))) IN ('CONCLUÍDO', 'CONCLUIDO', 'CONFIRMED')
    AND (o.created_at, o.id) <= (v_order.created_at, v_order.id);
  IF coalesce(v_completed_order_count, 0) < 2 THEN
    RAISE EXCEPTION 'reward_requires_first_repurchase' USING errcode = '22023';
  END IF;

  -- Idempotência preservada: o mesmo pedido não cria um segundo reward.
  SELECT * INTO v_reward FROM public.loyalty_rewards WHERE origin_order_id = p_origin_order_id;
  IF FOUND THEN RETURN jsonb_build_object('reward', to_jsonb(v_reward), 'already_issued', true); END IF;

  IF v_name = '' THEN v_name := trim(coalesce(v_order.name, '')); END IF;
  INSERT INTO public.loyalty_customer_stats(phone, name)
  VALUES (v_phone, v_name)
  ON CONFLICT (phone) DO UPDATE
    SET name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE public.loyalty_customer_stats.name END,
        updated_at = now();

  SELECT * INTO v_stats FROM public.loyalty_customer_stats WHERE phone = v_phone FOR UPDATE;
  UPDATE public.loyalty_rewards
    SET status = 'EXPIRED'
    WHERE customer_phone = v_phone AND status = 'ACTIVE' AND expires_at <= now();
  IF EXISTS (
    SELECT 1 FROM public.loyalty_rewards
    WHERE customer_phone = v_phone AND status = 'ACTIVE' AND expires_at > now()
  ) THEN
    RAISE EXCEPTION 'active_reward_already_exists' USING errcode = '23505';
  END IF;

  SELECT * INTO v_settings FROM public.loyalty_settings WHERE singleton = true;
  v_cycle := v_stats.cycles_completed + 1;
  LOOP
    n := n + 1;
    v_code := 'FLX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 24));
    INSERT INTO public.loyalty_rewards(
      code, customer_phone, customer_name, origin_order_id, cycle_number,
      discount_percent, max_discount, expires_at, created_by
    )
    VALUES (
      v_code, v_phone, coalesce(nullif(v_name, ''), v_stats.name, 'Cliente'), p_origin_order_id, v_cycle,
      v_settings.discount_percent,
      CASE WHEN v_cycle >= v_settings.capped_from_cycle THEN v_settings.max_discount ELSE NULL END,
      now() + make_interval(days => v_settings.validity_days), auth.uid()
    )
    ON CONFLICT (code) DO NOTHING
    RETURNING * INTO v_reward;
    EXIT WHEN FOUND;
    IF n >= 5 THEN RAISE EXCEPTION 'reward_code_generation_failed'; END IF;
  END LOOP;

  RETURN jsonb_build_object('reward', to_jsonb(v_reward), 'already_issued', false, 'cycles_completed', v_stats.cycles_completed);
END;
$$;

REVOKE ALL ON FUNCTION public.loyalty_issue_reward(text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loyalty_issue_reward(text, text, bigint) TO authenticated;
