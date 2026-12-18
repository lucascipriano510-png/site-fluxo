-- =====================================================================
-- FLUXO OUTLET — Pós-pagamento: kanban de separação + notificações
-- 2026-12-18
--
-- Contrato (UI em paralelo lê exatamente estes nomes):
--   orders.fulfillment_status ∈ recebido | separado | pronto_retirada
--                               | enviado | entregue
--   NULL = aguardando pagamento / pedido legado (fora do kanban).
--   Timestamps: separated_at, ready_at, shipped_at, delivered_at,
--               fulfillment_updated_at.
--
-- Fluxo:
--   * paid_at NULL -> NOT NULL (fluxo_mp_apply_payment, webhook ou
--     reconciliação) dispara trigger: fulfillment vira 'recebido' (se
--     estava NULL), grava evento de auditoria e ENFILEIRA notificação
--     pra loja e pro cliente. A trigger roda na mesma transação do
--     pagamento: ou entra tudo, ou não entra nada — e NÃO toca em
--     estoque/baixa (isso continua só no fluxo_confirm_order_sale).
--   * A fila (order_notifications) é idempotente por dedupe_key:
--     pagamento notifica uma vez por pedido+kind; etapa do kanban
--     notifica o cliente uma vez por pedido+etapa (primeira vez).
--     Quem envia é o dispatcher Node (server/orderNotifications.js),
--     texto livre SOMENTE dentro da janela de 24h da Meta; fora dela
--     a linha vira skipped_window e nada é enviado (sem template novo).
--   * Admin move o kanban via RPC fluxo_set_fulfillment (service_role):
--     só pedido PAGO avança além de 'recebido'.
--
-- Segurança: tabelas novas service_role only, RLS ligada sem policy
-- pública. Idempotente: pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Colunas do kanban em orders
-- ---------------------------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS fulfillment_status text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS separated_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS ready_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS shipped_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS fulfillment_updated_at timestamptz;

DO $$
BEGIN
  BEGIN
    ALTER TABLE public.orders ADD CONSTRAINT orders_fulfillment_status_check
      CHECK (fulfillment_status IS NULL OR fulfillment_status IN (
        'recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue'
      ));
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;

-- Leitura do kanban: pedidos pagos por etapa, mais recentes primeiro.
CREATE INDEX IF NOT EXISTS orders_fulfillment_idx
  ON public.orders (fulfillment_status, paid_at DESC)
  WHERE fulfillment_status IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. order_status_events — auditoria de cada mudança de etapa
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  from_status text,                    -- NULL = entrou no kanban agora
  to_status text NOT NULL,
  source text NOT NULL DEFAULT 'system'
    CHECK (source IN ('payment', 'admin', 'backfill', 'system')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_status_events_to_status_check
    CHECK (to_status IN ('recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue')),
  CONSTRAINT order_status_events_from_status_check
    CHECK (from_status IS NULL OR from_status IN (
      'recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue'
    ))
);
CREATE INDEX IF NOT EXISTS order_status_events_order_idx
  ON public.order_status_events (order_id, created_at DESC);

ALTER TABLE public.order_status_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.order_status_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.order_status_events TO service_role;
-- Sem policies: anon/authenticated não leem nem escrevem (RLS + revoke).

-- ---------------------------------------------------------------------
-- 3. order_notifications — fila idempotente de notificações
--    status: queued -> sent | skipped_window | failed (terminais).
--    channel 'email' existe no check como gancho futuro, mas NADA
--    enfileira e-mail hoje (sem provedor configurado, sem inventar).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  kind text NOT NULL
    CHECK (kind IN ('store_payment', 'customer_payment', 'customer_fulfillment')),
  stage text
    CHECK (stage IS NULL OR stage IN (
      'recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue'
    )),
  channel text NOT NULL DEFAULT 'whatsapp'
    CHECK (channel IN ('whatsapp', 'email')),
  dedupe_key text NOT NULL,            -- order:<id>:<kind>[:<stage>]
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'skipped_window', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS order_notifications_dedupe_uidx
  ON public.order_notifications (dedupe_key);
CREATE INDEX IF NOT EXISTS order_notifications_order_status_idx
  ON public.order_notifications (order_id, status, created_at);
CREATE INDEX IF NOT EXISTS order_notifications_queued_idx
  ON public.order_notifications (created_at)
  WHERE status = 'queued';

ALTER TABLE public.order_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.order_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.order_notifications TO service_role;
-- Sem policies: anon/authenticated não leem nem escrevem (RLS + revoke).

-- ---------------------------------------------------------------------
-- 4. Enfileirar (interno): dedupe por pedido+kind[+etapa]. Retorna
--    true só quando a linha nasceu agora (primeira vez).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_enqueue_order_notification(
  p_order_id bigint,
  p_kind text,
  p_stage text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dedupe text := 'order:' || p_order_id::text || ':' || p_kind
                   || CASE WHEN p_stage IS NULL THEN '' ELSE ':' || p_stage END;
BEGIN
  INSERT INTO public.order_notifications (order_id, kind, stage, dedupe_key)
  VALUES (p_order_id, p_kind, p_stage, v_dedupe)
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------
-- 5. Trigger do pagamento: paid_at NULL -> NOT NULL
--    BEFORE UPDATE pra carimbar fulfillment na MESMA linha/transação
--    (sem UPDATE recursivo). Evento + fila entram na mesma transação:
--    se algo aqui falhar, o pagamento inteiro volta atrás e o webhook
--    do MP tenta de novo — nunca fica pago sem kanban/notificação.
--    Não mexe em status/estoque: baixa continua no fluxo_mp_apply_payment.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_orders_paid_fulfillment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.fulfillment_status IS NULL THEN
    NEW.fulfillment_status := 'recebido';
    NEW.fulfillment_updated_at := now();
    INSERT INTO public.order_status_events (order_id, from_status, to_status, source)
    VALUES (NEW.id, OLD.fulfillment_status, 'recebido', 'payment');
  END IF;
  -- Pagamento avisa loja e cliente uma única vez (dedupe na fila),
  -- mesmo se o fulfillment já tinha sido mexido manualmente antes.
  PERFORM public.fluxo_enqueue_order_notification(NEW.id, 'store_payment');
  PERFORM public.fluxo_enqueue_order_notification(NEW.id, 'customer_payment');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_paid_fulfillment ON public.orders;
CREATE TRIGGER orders_paid_fulfillment
  BEFORE UPDATE OF paid_at ON public.orders
  FOR EACH ROW
  WHEN (OLD.paid_at IS NULL AND NEW.paid_at IS NOT NULL)
  EXECUTE FUNCTION public.fluxo_orders_paid_fulfillment();

-- Checkout público (anon/authenticated) insere pedido, mas NÃO nasce
-- no kanban: etapa/timestamps são só do servidor. Sem isso, um INSERT
-- adulterado poderia nascer 'entregue' e poluir o painel.
-- Sem SECURITY DEFINER de propósito: current_user precisa ser o papel
-- de quem inseriu (anon/authenticated via PostgREST), não o dono.
CREATE OR REPLACE FUNCTION public.fluxo_orders_fulfillment_insert_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    NEW.fulfillment_status := NULL;
    NEW.separated_at := NULL;
    NEW.ready_at := NULL;
    NEW.shipped_at := NULL;
    NEW.delivered_at := NULL;
    NEW.fulfillment_updated_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_fulfillment_insert_guard ON public.orders;
CREATE TRIGGER orders_fulfillment_insert_guard
  BEFORE INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.fluxo_orders_fulfillment_insert_guard();

-- ---------------------------------------------------------------------
-- 6. Backfill: pedido já pago entra no kanban como 'recebido'.
--    SEM enfileirar notificação retroativa (pagamento antigo não vira
--    alerta novo; o cliente vê o estado em Meus Pedidos). Rodar de
--    novo não duplica: só pega quem ainda está NULL.
-- ---------------------------------------------------------------------
WITH backfilled AS (
  UPDATE public.orders
     SET fulfillment_status = 'recebido',
         fulfillment_updated_at = COALESCE(fulfillment_updated_at, paid_at, now())
   WHERE paid_at IS NOT NULL
     AND fulfillment_status IS NULL
  RETURNING id
)
INSERT INTO public.order_status_events (order_id, from_status, to_status, source)
SELECT id, NULL, 'recebido', 'backfill' FROM backfilled;

-- ---------------------------------------------------------------------
-- 7. RPC do kanban (admin, service_role only)
--    * stage inválida / pedido inexistente -> exceção nomeada.
--    * além de 'recebido' só com paid_at (pedido não pago não separa).
--    * mesma etapa = no-op idempotente (arrastar e soltar no mesmo
--      lugar não gera evento nem notificação).
--    * voltar etapa é permitido (correção da equipe); timestamps
--      guardam a PRIMEIRA vez que a etapa foi alcançada e o evento
--      registra a volta. Pulo de etapa carimba o que ela implica
--      (pronto/enviado implicam separado; entregue NÃO inventa envio,
--      porque retirada na loja também termina em entregue).
--    * cliente é notificado uma vez por etapa (dedupe na fila).
--    Retorna a linha inteira como jsonb.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_set_fulfillment(
  p_order_id bigint,
  p_stage text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_from text;
BEGIN
  IF p_stage IS NULL OR p_stage NOT IN (
    'recebido', 'separado', 'pronto_retirada', 'enviado', 'entregue'
  ) THEN
    RAISE EXCEPTION 'invalid_fulfillment_stage: etapa desconhecida: %', p_stage;
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found: pedido não encontrado'; END IF;

  IF p_stage <> 'recebido' AND v_order.paid_at IS NULL THEN
    RAISE EXCEPTION 'order_not_paid: só pedido pago avança além de recebido';
  END IF;

  v_from := v_order.fulfillment_status;
  IF v_from IS NOT DISTINCT FROM p_stage THEN
    RETURN to_jsonb(v_order);
  END IF;

  UPDATE public.orders
     SET fulfillment_status = p_stage,
         separated_at = CASE
           WHEN p_stage IN ('separado', 'pronto_retirada', 'enviado')
           THEN COALESCE(separated_at, now()) ELSE separated_at END,
         ready_at = CASE
           WHEN p_stage = 'pronto_retirada'
           THEN COALESCE(ready_at, now()) ELSE ready_at END,
         shipped_at = CASE
           WHEN p_stage = 'enviado'
           THEN COALESCE(shipped_at, now()) ELSE shipped_at END,
         delivered_at = CASE
           WHEN p_stage = 'entregue'
           THEN COALESCE(delivered_at, now()) ELSE delivered_at END,
         fulfillment_updated_at = now(),
         updated_at = now()
   WHERE id = p_order_id
  RETURNING * INTO v_order;

  INSERT INTO public.order_status_events (order_id, from_status, to_status, source)
  VALUES (p_order_id, v_from, p_stage, 'admin');

  PERFORM public.fluxo_enqueue_order_notification(
    p_order_id, 'customer_fulfillment', p_stage);

  RETURN to_jsonb(v_order);
END;
$$;

-- ---------------------------------------------------------------------
-- 8. Permissões: somente service_role executa a RPC do kanban.
--    Helpers/trigger não são chamáveis por ninguém via API.
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fluxo_enqueue_order_notification(bigint, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_orders_paid_fulfillment()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_orders_fulfillment_insert_guard()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fluxo_set_fulfillment(bigint, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fluxo_set_fulfillment(bigint, text) TO service_role;
