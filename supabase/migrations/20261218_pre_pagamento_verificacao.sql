-- =====================================================================
-- FLUXO OUTLET — Terreno pré-pagamento: verificação reversa WhatsApp
-- 2026-12-18
--
-- O que entra (SÓ aditivo e idempotente — pode rodar de novo):
--   1. site_accounts.phone_verified_at — carimbo de posse do número,
--      provada pelo cliente enviando "Confirmar meu número: FLUXO-XXXXXX"
--      pra loja no WhatsApp (webhook intercepta antes do agente).
--   2. site_phone_verifications — códigos de uso único (10 min), só
--      hash no banco, tentativas/cooldown/rate-limit na aplicação.
--   3. orders.account_id — pedido pago online carimbado com a conta
--      dona (server-side, antes da reserva). Pedido legado continua
--      legível pelo telefone (account_id OR telefone).
--   4. orders.checkout_request_id — idempotência do checkout: retry
--      do mesmo toque não cria pedido duplicado.
--   5. Trigger anti-forja: INSERT/UPDATE anon/authenticated NUNCA
--      grava account_id (o navegador não escolhe dono de pedido);
--      só service_role carimba.
--
-- NOTA: o DDL original de site_accounts não está no repo e o tipo do
-- id não é inferível com segurança — por isso esta migration NÃO
-- recria a tabela; ela detecta o tipo real de site_accounts.id e
-- cria as colunas/FKs casando com ele. Rodar no SQL Editor inteiro.
-- Pré-requisito: migration 20261218_mercado_pago_foundation.sql
-- (colunas payment_* em orders) para o fluxo completo; esta aqui não
-- depende dela pra aplicar.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Carimbo de verificação na conta
-- ---------------------------------------------------------------------
ALTER TABLE public.site_accounts
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;

-- ---------------------------------------------------------------------
-- 2. Códigos de verificação (uso único, expira em 10 min)
--    purpose: 'verify' (provar posse p/ pagar online)
--             'recover' (recuperar senha de conta já verificada)
--    code_lookup = sha256('fluxo-verify:'||codigo)  -> acha a linha
--    code_hash   = sha256(codigo||':'||account_id||':'||purpose)
--    O código cru nunca é gravado. O lookup é força-brutável offline
--    em teoria, mas o código morre em 10 min, é uso único e só vale
--    vindo do remetente certo — quem lê o banco já passou do ponto.
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_id_type text;
BEGIN
  SELECT CASE WHEN data_type = 'USER-DEFINED' THEN udt_name ELSE data_type END
    INTO v_id_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'site_accounts'
     AND column_name = 'id';

  IF v_id_type IS NULL THEN
    RAISE EXCEPTION 'site_accounts.id não encontrado — tabela de contas ausente?';
  END IF;

  EXECUTE format($ddl$
    CREATE TABLE IF NOT EXISTS public.site_phone_verifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id %s NOT NULL REFERENCES public.site_accounts(id) ON DELETE CASCADE,
      phone text NOT NULL,               -- canônico DDD+número
      purpose text NOT NULL DEFAULT 'verify'
        CHECK (purpose IN ('verify', 'recover')),
      code_lookup text NOT NULL,
      code_hash text NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      expires_at timestamptz NOT NULL,
      consumed_at timestamptz,
      consumed_sender text,              -- remetente canônico que provou
      invalidated_at timestamptz,        -- substituído / tentativas estouradas
      password_reset_at timestamptz,     -- purpose=recover já virou senha nova
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $ddl$, v_id_type);

  -- 3. orders.account_id casando o tipo real da conta
  EXECUTE format(
    'ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS account_id %s',
    v_id_type
  );
END $$;

-- FK orders.account_id (separada pra ser idempotente sem recriar coluna)
DO $$
BEGIN
  BEGIN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_account_id_fk
      FOREIGN KEY (account_id) REFERENCES public.site_accounts(id)
      ON DELETE SET NULL;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;

CREATE INDEX IF NOT EXISTS site_phone_verifications_lookup_idx
  ON public.site_phone_verifications (code_lookup, created_at DESC);
CREATE INDEX IF NOT EXISTS site_phone_verifications_account_idx
  ON public.site_phone_verifications (account_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_account_id_idx
  ON public.orders (account_id, created_at DESC)
  WHERE account_id IS NOT NULL;

-- Só service_role enxerga códigos (RLS sem policy + revoke).
ALTER TABLE public.site_phone_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.site_phone_verifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.site_phone_verifications TO service_role;

-- ---------------------------------------------------------------------
-- 4. Idempotência do checkout
-- ---------------------------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS checkout_request_id text;
CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout_request_id_uidx
  ON public.orders (checkout_request_id)
  WHERE checkout_request_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 5. Anti-forja: navegador (anon/authenticated) não carimba dono.
--    account_id só entra via service_role (Edge Function mercado-pago,
--    depois de validar token + verificação + telefone).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fluxo_orders_guard_account_id()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    current_user
  );
BEGIN
  IF v_role IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.account_id := NULL;
    ELSIF TG_OP = 'UPDATE' THEN
      NEW.account_id := OLD.account_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_guard_account_id ON public.orders;
CREATE TRIGGER orders_guard_account_id
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.fluxo_orders_guard_account_id();
