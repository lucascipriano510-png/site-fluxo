-- =====================================================================
-- FLUXO OUTLET — Fundação de pagamento online (Mercado Pago Checkout Pro)
-- 2026-12-18
--
-- Modelo:
--   * Pedido nasce NOVO (checkout do site), sem baixa de estoque.
--   * Ao gerar a preferência de pagamento, o pedido RESERVA as peças por
--     ~30 min (payment_reserved_until). Reserva NÃO baixa estoque: ela só
--     impede que outro pedido online reserve a mesma última peça.
--   * A baixa acontece SOMENTE quando o webhook do Mercado Pago confirma
--     status = approved (reconsultado na API do MP pela Edge Function),
--     via fluxo_confirm_order_sale(bigint), que já é idempotente.
--   * Rejected/cancelled libera a reserva; pending/in_process mantém.
--   * Retirada na loja: nada aqui trata frete/entrega.
--
-- Segurança: tudo service_role. Nenhuma RPC executável por anon/authenticated.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Colunas de pagamento em orders
-- ---------------------------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_provider text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_method text;        -- pix | card
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_status text;        -- status MP normalizado
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_preference_id text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_init_point text;    -- URL do Checkout Pro (reuso)
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_id text;            -- id do pagamento no MP
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_amount numeric(12,2);
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_reserved_until timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_updated_at timestamptz;

DO $$
BEGIN
  BEGIN
    ALTER TABLE public.orders ADD CONSTRAINT orders_payment_provider_check
      CHECK (payment_provider IS NULL OR payment_provider = 'mercado_pago');
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER TABLE public.orders ADD CONSTRAINT orders_payment_method_check
      CHECK (payment_method IS NULL OR payment_method IN ('pix', 'card'));
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER TABLE public.orders ADD CONSTRAINT orders_payment_status_check
      CHECK (payment_status IS NULL OR payment_status IN (
        'pending', 'in_process', 'in_mediation', 'approved',
        'rejected', 'cancelled', 'expired', 'refunded', 'charged_back'
      ));
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER TABLE public.orders ADD CONSTRAINT orders_payment_amount_check
      CHECK (payment_amount IS NULL OR payment_amount > 0);
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;

CREATE INDEX IF NOT EXISTS orders_payment_preference_id_idx
  ON public.orders (payment_preference_id) WHERE payment_preference_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_payment_id_uidx
  ON public.orders (payment_id) WHERE payment_id IS NOT NULL;
-- Varredura de reservas ativas/vencidas (expire + cálculo de disponibilidade).
CREATE INDEX IF NOT EXISTS orders_payment_reservation_idx
  ON public.orders (payment_reserved_until)
  WHERE payment_status IN ('pending', 'in_process') AND paid_at IS NULL;

-- ---------------------------------------------------------------------
-- 2. payment_events — trilha de auditoria dos webhooks aplicados
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint REFERENCES public.orders(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'mercado_pago',
  event_type text NOT NULL,             -- payment | webhook_unmatched | amount_mismatch | ...
  mp_payment_id text,
  mp_preference_id text,
  status text,                          -- status MP no momento do evento
  amount numeric(12,2),
  dedupe_key text,                      -- ex.: mp:<payment_id>:<status>
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,  -- resumo enxuto, sem PII do pagador
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_events_dedupe_uidx
  ON public.payment_events (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_events_order_idx
  ON public.payment_events (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_events_mp_payment_idx
  ON public.payment_events (mp_payment_id) WHERE mp_payment_id IS NOT NULL;

ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_events TO service_role;
-- Sem policies: anon/authenticated não leem nem escrevem (RLS + revoke).

-- ---------------------------------------------------------------------
-- 3. Parser de itens do pedido (mesmo formato de fluxo_apply_order_stock)
--    p_strict=true  -> item inválido levanta exceção (pedido próprio)
--    p_strict=false -> item inválido é ignorado (pedidos de terceiros não
--                      podem travar a reserva de outro cliente)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_mp_order_items(p_items jsonb, p_strict boolean DEFAULT true)
RETURNS TABLE (product_id bigint, size text, qty integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item jsonb;
  v_product_id bigint;
  v_qty integer;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    IF p_strict THEN RAISE EXCEPTION 'invalid_items: pedido sem itens válidos'; END IF;
    RETURN;
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_product_id := (v_item->>'id')::bigint;
      v_qty := COALESCE(NULLIF(v_item->>'qty', '')::integer,
                        NULLIF(v_item->>'quantity', '')::integer, 1);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      IF p_strict THEN RAISE EXCEPTION 'invalid_items: produto ou quantidade inválidos'; END IF;
      CONTINUE;
    END;
    IF v_product_id IS NULL OR v_product_id <= 0 OR v_qty <= 0 OR v_qty > 1000 THEN
      IF p_strict THEN RAISE EXCEPTION 'invalid_items: produto ou quantidade fora dos limites'; END IF;
      CONTINUE;
    END IF;
    product_id := v_product_id;
    size := upper(COALESCE(NULLIF(btrim(v_item->>'size'), ''), 'U'));
    qty := v_qty;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- 4. Reservar pedido para pagamento online (~30 min)
--    Valida: pedido NOVO e não pago; valor coerente com orders.value
--    (Pix = 95% e cartão = 100%, logo amount ∈ [90%, 100%] do value);
--    estoque físico menos reservas ativas de OUTROS pedidos, por
--    produto+tamanho e no agregado do produto (espelha as duas travas
--    de fluxo_apply_order_stock).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_mp_reserve_order(
  p_order_id bigint,
  p_method text,
  p_amount numeric,
  p_minutes integer DEFAULT 30
)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_minutes integer := LEAST(GREATEST(COALESCE(p_minutes, 30), 5), 120);
  v_missing bigint;
  v_violation text;
BEGIN
  IF p_method NOT IN ('pix', 'card') THEN
    RAISE EXCEPTION 'invalid_method: método deve ser pix ou card';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount: valor de pagamento inválido';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found: pedido não encontrado'; END IF;
  IF v_order.paid_at IS NOT NULL OR v_order.payment_status = 'approved' THEN
    RAISE EXCEPTION 'already_paid: pedido já pago';
  END IF;
  IF upper(COALESCE(v_order.status, '')) <> 'NOVO' THEN
    RAISE EXCEPTION 'order_not_payable: pedido % não está NOVO', v_order.status;
  END IF;
  -- Trava de sanidade: nunca cobrar acima do valor do pedido, nem muito
  -- abaixo (Pix com 5% off é o menor valor legítimo = 95% do value).
  IF p_amount > v_order.value + 0.01 OR p_amount < round(v_order.value * 0.90, 2) - 0.01 THEN
    RAISE EXCEPTION 'amount_out_of_range: valor % incompatível com o pedido (%)',
      p_amount, v_order.value;
  END IF;

  -- Trava as linhas dos produtos em ordem de id (evita deadlock entre
  -- reservas simultâneas) antes de conferir disponibilidade.
  PERFORM 1
     FROM public.products p
    WHERE p.id IN (SELECT product_id FROM public.fluxo_mp_order_items(v_order.items, true))
    ORDER BY p.id
      FOR UPDATE;

  SELECT i.product_id INTO v_missing
    FROM (SELECT DISTINCT product_id FROM public.fluxo_mp_order_items(v_order.items, true)) i
    LEFT JOIN public.products p ON p.id = i.product_id
   WHERE p.id IS NULL
   LIMIT 1;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'product_not_found: produto % não existe mais', v_missing;
  END IF;

  WITH own AS (
    SELECT product_id, size, sum(qty)::integer AS qty
      FROM public.fluxo_mp_order_items(v_order.items, true)
     GROUP BY product_id, size
  ),
  own_total AS (
    SELECT product_id, sum(qty)::integer AS qty FROM own GROUP BY product_id
  ),
  others AS (
    SELECT i.product_id, i.size, sum(i.qty)::integer AS qty
      FROM public.orders o
      CROSS JOIN LATERAL public.fluxo_mp_order_items(o.items, false) i
     WHERE o.id <> p_order_id
       AND o.payment_status IN ('pending', 'in_process')
       AND o.payment_reserved_until > now()
       AND o.paid_at IS NULL
       AND upper(COALESCE(o.status, '')) = 'NOVO'
     GROUP BY i.product_id, i.size
  ),
  others_total AS (
    SELECT product_id, sum(qty)::integer AS qty FROM others GROUP BY product_id
  ),
  checked AS (
    SELECT own.product_id,
           own.size,
           own.qty,
           p.name AS product_name,
           -- Estoque do tamanho quando sizes é array de objetos {size, stock};
           -- NULL quando sizes é legado (strings) e só vale o agregado.
           CASE
             WHEN jsonb_typeof(COALESCE(p.sizes, '[]'::jsonb)) = 'array'
              AND jsonb_array_length(COALESCE(p.sizes, '[]'::jsonb)) > 0
              AND jsonb_typeof(p.sizes->0) = 'object'
             THEN (SELECT COALESCE(NULLIF(e.value->>'stock', '')::numeric, 0)
                     FROM jsonb_array_elements(p.sizes) AS e(value)
                    WHERE upper(btrim(COALESCE(e.value->>'size', ''))) = own.size
                    LIMIT 1)
             ELSE NULL
           END AS size_stock,
           (jsonb_typeof(COALESCE(p.sizes, '[]'::jsonb)) = 'array'
            AND jsonb_array_length(COALESCE(p.sizes, '[]'::jsonb)) > 0
            AND jsonb_typeof(p.sizes->0) = 'object') AS has_object_sizes,
           COALESCE(others.qty, 0) AS others_size_qty,
           own_total.qty AS own_total_qty,
           COALESCE(p.stock, 0) AS product_stock,
           COALESCE(others_total.qty, 0) AS others_total_qty
      FROM own
      JOIN public.products p ON p.id = own.product_id
      JOIN own_total ON own_total.product_id = own.product_id
      LEFT JOIN others ON others.product_id = own.product_id AND others.size = own.size
      LEFT JOIN others_total ON others_total.product_id = own.product_id
  )
  SELECT CASE
           WHEN has_object_sizes AND size_stock IS NULL
             THEN format('size_not_found: tamanho %s não existe no produto %s', size, product_id)
           WHEN size_stock IS NOT NULL AND qty > size_stock - others_size_qty
             THEN format('insufficient_stock: %s tamanho %s sem estoque livre (pedido %s, livre %s)',
                         COALESCE(product_name, product_id::text), size, qty,
                         GREATEST(size_stock - others_size_qty, 0))
           WHEN own_total_qty > product_stock - others_total_qty
             THEN format('insufficient_stock: %s sem estoque livre (pedido %s, livre %s)',
                         COALESCE(product_name, product_id::text), own_total_qty,
                         GREATEST(product_stock - others_total_qty, 0))
         END
    INTO v_violation
    FROM checked
   WHERE (has_object_sizes AND size_stock IS NULL)
      OR (size_stock IS NOT NULL AND qty > size_stock - others_size_qty)
      OR own_total_qty > product_stock - others_total_qty
   LIMIT 1;

  IF v_violation IS NOT NULL THEN
    RAISE EXCEPTION '%', v_violation;
  END IF;

  UPDATE public.orders
     SET payment_provider = 'mercado_pago',
         payment_method = p_method,
         payment_status = 'pending',
         payment_amount = round(p_amount, 2),
         payment_reserved_until = now() + make_interval(mins => v_minutes),
         payment_updated_at = now(),
         updated_at = now()
   WHERE id = p_order_id
  RETURNING * INTO v_order;
  RETURN NEXT v_order;
END;
$$;

-- ---------------------------------------------------------------------
-- 5. Anexar a preferência criada no MP (preference_id + init_point)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_mp_attach_preference(
  p_order_id bigint,
  p_preference_id text,
  p_init_point text,
  p_amount numeric
)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  IF COALESCE(btrim(p_preference_id), '') = '' OR COALESCE(btrim(p_init_point), '') = '' THEN
    RAISE EXCEPTION 'invalid_preference: preferência incompleta';
  END IF;
  UPDATE public.orders
     SET payment_preference_id = p_preference_id,
         payment_init_point = p_init_point,
         payment_amount = round(p_amount, 2),
         payment_updated_at = now(),
         updated_at = now()
   WHERE id = p_order_id
     AND paid_at IS NULL
     AND payment_status IN ('pending', 'in_process')
  RETURNING * INTO v_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_reserved: pedido sem reserva ativa para anexar preferência';
  END IF;
  RETURN NEXT v_order;
END;
$$;

-- ---------------------------------------------------------------------
-- 6. Liberar reserva (ex.: MP recusou a criação da preferência)
--    Não mexe em pedido pago. Se p_preference_id for informado, só
--    libera se for a preferência corrente (não apaga tentativa nova).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_mp_release_reservation(
  p_order_id bigint,
  p_preference_id text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.orders
     SET payment_status = NULL,
         payment_preference_id = NULL,
         payment_init_point = NULL,
         payment_reserved_until = NULL,
         payment_updated_at = now(),
         updated_at = now()
   WHERE id = p_order_id
     AND paid_at IS NULL
     AND payment_status IN ('pending', 'in_process')
     AND (p_preference_id IS NULL
          OR payment_preference_id IS NULL
          OR payment_preference_id = p_preference_id);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

-- ---------------------------------------------------------------------
-- 7. Aplicar resultado de pagamento vindo do webhook (idempotente)
--    approved            -> paid_at + fluxo_confirm_order_sale (baixa)
--    pending/in_process  -> mantém/estende a reserva
--    rejected/cancelled  -> libera a reserva (pedido continua NOVO)
--    refunded/chargeback -> registra e sinaliza atenção (sem estorno
--                           automático de estoque: decisão manual)
--    Webhook fora de ordem nunca rebaixa um approved.
--    Retorna jsonb {order_id, payment_status, order_status, applied,
--    duplicate, needs_attention, attention_reason}.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_mp_apply_payment(
  p_order_id bigint,
  p_mp_payment_id text,
  p_status text,
  p_amount numeric,
  p_method text DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_status text := lower(btrim(COALESCE(p_status, '')));
  v_applied boolean := false;
  v_duplicate boolean := false;
  v_needs_attention boolean := false;
  v_attention_reason text := NULL;
  v_event_inserted boolean := false;
BEGIN
  IF v_status NOT IN ('pending', 'in_process', 'in_mediation', 'approved',
                      'rejected', 'cancelled', 'refunded', 'charged_back') THEN
    RAISE EXCEPTION 'invalid_status: status MP desconhecido: %', p_status;
  END IF;
  IF COALESCE(btrim(p_mp_payment_id), '') = '' THEN
    RAISE EXCEPTION 'invalid_payment: id do pagamento ausente';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found: pedido não encontrado'; END IF;

  IF EXISTS (SELECT 1 FROM public.orders
              WHERE payment_id = p_mp_payment_id AND id <> p_order_id) THEN
    RAISE EXCEPTION 'payment_already_used: pagamento já vinculado a outro pedido';
  END IF;

  -- Valor: tem que ser um dos valores legítimos do pedido
  -- (cartão = value, Pix = 95% do value), com tolerância de centavo.
  IF p_amount IS NOT NULL AND v_order.value > 0
     AND abs(p_amount - v_order.value) > 0.01
     AND abs(p_amount - round(v_order.value * 0.95, 2)) > 0.01 THEN
    RAISE EXCEPTION 'amount_mismatch: pago % não confere com o pedido (%)',
      p_amount, v_order.value;
  END IF;

  -- Evento de auditoria (dedupe por pagamento+status). Mesmo duplicado
  -- continua para a lógica de estado, que é idempotente por si.
  INSERT INTO public.payment_events (
    order_id, provider, event_type, mp_payment_id, mp_preference_id,
    status, amount, dedupe_key, payload
  ) VALUES (
    p_order_id, 'mercado_pago', 'payment', p_mp_payment_id,
    v_order.payment_preference_id, v_status, p_amount,
    'mp:' || p_mp_payment_id || ':' || v_status,
    COALESCE(p_payload, '{}'::jsonb)
  )
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  v_event_inserted := FOUND;
  v_duplicate := NOT v_event_inserted;

  -- Já aprovado: nada rebaixa. Approved repetido = duplicado idempotente.
  IF v_order.paid_at IS NOT NULL OR v_order.payment_status = 'approved' THEN
    IF v_status IN ('refunded', 'charged_back') THEN
      UPDATE public.orders
         SET payment_status = v_status,
             payment_reserved_until = NULL,
             payment_updated_at = now(),
             updated_at = now()
       WHERE id = p_order_id
      RETURNING * INTO v_order;
      v_applied := true;
      v_needs_attention := true;
      v_attention_reason := 'pagamento ' || v_status || ' após aprovação: conferir estorno/estoque manualmente';
    ELSE
      v_duplicate := true;
    END IF;
    RETURN jsonb_build_object(
      'order_id', v_order.id,
      'payment_status', v_order.payment_status,
      'order_status', v_order.status,
      'applied', v_applied,
      'duplicate', v_duplicate,
      'needs_attention', v_needs_attention,
      'attention_reason', v_attention_reason
    );
  END IF;

  IF v_status = 'approved' THEN
    UPDATE public.orders
       SET payment_provider = 'mercado_pago',
           payment_method = COALESCE(NULLIF(p_method, ''), payment_method),
           payment_status = 'approved',
           payment_id = p_mp_payment_id,
           payment_amount = COALESCE(p_amount, payment_amount),
           payment_reserved_until = NULL,
           paid_at = now(),
           payment_updated_at = now(),
           updated_at = now()
     WHERE id = p_order_id
    RETURNING * INTO v_order;
    v_applied := true;

    IF upper(COALESCE(v_order.status, '')) = 'CANCELADO' THEN
      -- Pagou um pedido cancelado: o dinheiro entrou, a baixa não pode
      -- acontecer. Fica pago + NOVO? Não: fica CANCELADO e pago, para a
      -- loja estornar ou reativar manualmente. Nunca some silencioso.
      v_needs_attention := true;
      v_attention_reason := 'pagamento aprovado em pedido CANCELADO: estornar ou reativar manualmente';
    ELSIF upper(COALESCE(v_order.status, '')) <> 'CONCLUÍDO' THEN
      BEGIN
        PERFORM public.fluxo_confirm_order_sale(p_order_id);
        SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
      EXCEPTION WHEN OTHERS THEN
        -- Ex.: reserva venceu e a peça vendeu no balcão antes do Pix cair.
        -- O pagamento é fato: mantém paid_at, pedido segue NOVO e a loja
        -- resolve (separar outra peça ou estornar). Não derruba o webhook.
        v_needs_attention := true;
        v_attention_reason := 'pago, mas baixa de estoque falhou: ' || SQLERRM;
      END;
    END IF;

  ELSIF v_status IN ('pending', 'in_process', 'in_mediation') THEN
    UPDATE public.orders
       SET payment_provider = 'mercado_pago',
           payment_method = COALESCE(NULLIF(p_method, ''), payment_method),
           payment_status = v_status,
           payment_id = p_mp_payment_id,
           payment_amount = COALESCE(p_amount, payment_amount),
           -- Mantém a reserva; se ela já venceu/está vencendo, estende
           -- 30 min a partir do aviso (Pix gerado ainda pode cair).
           payment_reserved_until = CASE
             WHEN payment_reserved_until IS NULL
               OR payment_reserved_until < now() + interval '5 minutes'
             THEN now() + interval '30 minutes'
             ELSE payment_reserved_until
           END,
           payment_updated_at = now(),
           updated_at = now()
     WHERE id = p_order_id
    RETURNING * INTO v_order;
    v_applied := true;

  ELSIF v_status IN ('rejected', 'cancelled') THEN
    UPDATE public.orders
       SET payment_provider = 'mercado_pago',
           payment_method = COALESCE(NULLIF(p_method, ''), payment_method),
           payment_status = v_status,
           payment_id = p_mp_payment_id,
           payment_preference_id = NULL,
           payment_init_point = NULL,
           payment_reserved_until = NULL,
           payment_updated_at = now(),
           updated_at = now()
     WHERE id = p_order_id
    RETURNING * INTO v_order;
    v_applied := true;

  ELSE  -- refunded / charged_back sem aprovação prévia registrada
    UPDATE public.orders
       SET payment_status = v_status,
           payment_id = p_mp_payment_id,
           payment_reserved_until = NULL,
           payment_updated_at = now(),
           updated_at = now()
     WHERE id = p_order_id
    RETURNING * INTO v_order;
    v_applied := true;
    v_needs_attention := true;
    v_attention_reason := 'pagamento ' || v_status || ' sem aprovação prévia registrada';
  END IF;

  RETURN jsonb_build_object(
    'order_id', v_order.id,
    'payment_status', v_order.payment_status,
    'order_status', v_order.status,
    'applied', v_applied,
    'duplicate', v_duplicate,
    'needs_attention', v_needs_attention,
    'attention_reason', v_attention_reason
  );
END;
$$;

-- ---------------------------------------------------------------------
-- 8. Expirar reservas vencidas (housekeeping; a disponibilidade já
--    ignora reserva vencida, isto só limpa o estado para a loja ver)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_mp_expire_reservations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.orders
     SET payment_status = 'expired',
         payment_preference_id = NULL,
         payment_init_point = NULL,
         payment_reserved_until = NULL,
         payment_updated_at = now(),
         updated_at = now()
   WHERE payment_status IN ('pending', 'in_process')
     AND payment_reserved_until < now()
     AND paid_at IS NULL
     AND upper(COALESCE(status, '')) = 'NOVO';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

-- ---------------------------------------------------------------------
-- 9. Permissões: somente service_role executa
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fluxo_mp_order_items(jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_mp_reserve_order(bigint, text, numeric, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_mp_attach_preference(bigint, text, text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_mp_release_reservation(bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_mp_apply_payment(bigint, text, text, numeric, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_mp_expire_reservations() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fluxo_mp_reserve_order(bigint, text, numeric, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fluxo_mp_attach_preference(bigint, text, text, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.fluxo_mp_release_reservation(bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fluxo_mp_apply_payment(bigint, text, text, numeric, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fluxo_mp_expire_reservations() TO service_role;
