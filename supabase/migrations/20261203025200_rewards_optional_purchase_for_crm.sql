-- The CRM Preview may issue a Rewards coupon to an opted-in contact without a prior order.
-- The existing 3-argument RPC remains a compatibility wrapper with the original two-order rule;
-- the Preview CRM calls the 4-argument overload with p_allow_without_purchase = true.
ALTER TABLE public.loyalty_rewards
  ALTER COLUMN origin_order_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.loyalty_issue_reward(
  p_phone text,
  p_name text,
  p_origin_order_id bigint,
  p_allow_without_purchase boolean
)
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
  IF length(v_phone) < 10 OR length(v_phone) > 15
     OR (p_origin_order_id IS NULL AND NOT coalesce(p_allow_without_purchase, false)) THEN
    RAISE EXCEPTION 'customer_and_origin_order_required' USING errcode = '22023';
  END IF;

  IF p_origin_order_id IS NOT NULL THEN
    SELECT * INTO v_order FROM public.orders WHERE id = p_origin_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'origin_order_not_found' USING errcode = 'P0002'; END IF;
    IF upper(trim(coalesce(v_order.status, ''))) NOT IN ('CONCLUÍDO', 'CONCLUIDO', 'CONFIRMED') THEN
      RAISE EXCEPTION 'origin_order_must_be_completed' USING errcode = '22023';
    END IF;
    IF regexp_replace(coalesce(v_order.phone, ''), '[^0-9]', '', 'g') <> v_phone THEN
      RAISE EXCEPTION 'order_customer_phone_mismatch' USING errcode = '22023';
    END IF;

    IF NOT coalesce(p_allow_without_purchase, false) THEN
      SELECT count(*)::integer INTO v_completed_order_count
      FROM public.orders o
      WHERE o.phone_digits = v_order.phone_digits
        AND upper(trim(coalesce(o.status, ''))) IN ('CONCLUÍDO', 'CONCLUIDO', 'CONFIRMED')
        AND (o.created_at, o.id) <= (v_order.created_at, v_order.id);
      IF coalesce(v_completed_order_count, 0) < 2 THEN
        RAISE EXCEPTION 'reward_requires_first_repurchase' USING errcode = '22023';
      END IF;
    END IF;

    -- Idempotency by origin order remains for the original purchase-linked flow.
    SELECT * INTO v_reward FROM public.loyalty_rewards WHERE origin_order_id = p_origin_order_id;
    IF FOUND THEN RETURN jsonb_build_object('reward', to_jsonb(v_reward), 'already_issued', true); END IF;
  END IF;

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

-- Keep all existing 3-argument callers on the original purchase-gated behavior.
CREATE OR REPLACE FUNCTION public.loyalty_issue_reward(p_phone text, p_name text, p_origin_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RETURN public.loyalty_issue_reward(p_phone, p_name, p_origin_order_id, false);
END;
$$;

REVOKE ALL ON FUNCTION public.loyalty_issue_reward(text, text, bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loyalty_issue_reward(text, text, bigint, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.loyalty_issue_reward(text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loyalty_issue_reward(text, text, bigint) TO authenticated;
NOTIFY pgrst, 'reload schema';
