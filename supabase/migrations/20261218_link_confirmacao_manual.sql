-- =====================================================================
-- FLUXO OUTLET — Link de confirmação manual do número (2026-12-18)
--
-- Ponte enquanto o template de AUTENTICAÇÃO da Meta
-- (fluxo_codigo_acesso) não aprova: fora da janela de 24h a loja não
-- consegue enviar o código de 6 dígitos, então o cliente pede a
-- confirmação no site, o pedido fica anotado aqui e a EQUIPE manda
-- manualmente, pelo WhatsApp, um link de uso único
-- (/?confirmar=<token>) pro número da conta. Quem abre e confirma
-- prova posse do número -> site_accounts.phone_verified_at.
-- Depois que o template aprovar, isto continua como fallback manual.
--
-- Travas (o desenho aprovado, sem quebrar o gate de pagamento):
--   * token de 32 bytes aleatórios (base64url) gerado SÓ no admin;
--     no banco vai só o sha256 hex (token_hash) — vazar a tabela não
--     entrega link nenhum, e regenerar sobrescreve o hash (o link
--     anterior morre na hora);
--   * pending = cliente pediu, equipe ainda não gerou o link
--     (token_hash NULL); sent = link gerado/enviado pela equipe,
--     vale 12h; consumed = uso único confirmado; expired/cancelled
--     encerram sem verificar;
--   * um pedido ativo (pending/sent) por conta — índice único parcial;
--   * confirmar o link SÓ marca phone_verified_at: nunca vira login
--     (nenhum token de sessão nasce daqui);
--   * só service_role enxerga a tabela (RLS sem policy + revoke).
--
-- Aditiva e idempotente — pode rodar de novo. Mesmo padrão da
-- 20261218_pre_pagamento_verificacao.sql: o DDL original de
-- site_accounts não está no repo, então o tipo real de
-- site_accounts.id é detectado e a FK casa com ele.
-- Pré-requisito: 20261218_pre_pagamento_verificacao.sql
-- (phone_verified_at). Rodar no SQL Editor inteiro, ANTES do deploy
-- da Edge Function site-account nova e do admin novo — sem a tabela,
-- verify_manual_request responde 503 verification_not_configured e o
-- admin lista vazia com not_configured, sem quebrar nada.
-- =====================================================================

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
    CREATE TABLE IF NOT EXISTS public.site_verification_links (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id %s NOT NULL REFERENCES public.site_accounts(id) ON DELETE CASCADE,
      phone text NOT NULL,               -- canônico DDD+número (o da conta)
      token_hash text,                   -- sha256 hex; NULL enquanto pending
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'consumed', 'expired', 'cancelled')),
      requested_at timestamptz NOT NULL DEFAULT now(),
      sent_at timestamptz,               -- equipe gerou o link pra enviar
      consumed_at timestamptz,           -- cliente confirmou pelo link
      expires_at timestamptz,            -- sent_at + 12h
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  $ddl$, v_id_type);

  -- Se uma versão parcial chegou a rodar, completa sem recriar nada.
  EXECUTE format(
    'ALTER TABLE public.site_verification_links '
    'ADD COLUMN IF NOT EXISTS account_id %s', v_id_type
  );
END $$;

ALTER TABLE public.site_verification_links
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS token_hash text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS requested_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS consumed_at timestamptz,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Status só dentro do desenho (idempotente se a tabela já nasceu com o CHECK).
DO $$
BEGIN
  BEGIN
    ALTER TABLE public.site_verification_links
      ADD CONSTRAINT site_verification_links_status_check
      CHECK (status IN ('pending', 'sent', 'consumed', 'expired', 'cancelled'));
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;

-- token_hash único (NULL não colide: vários pending coexistem em
-- contas diferentes; o parcial abaixo limita a um ativo por conta).
CREATE UNIQUE INDEX IF NOT EXISTS site_verification_links_token_hash_uidx
  ON public.site_verification_links (token_hash)
  WHERE token_hash IS NOT NULL;

-- Um pedido ativo por conta: pedir de novo cancela o anterior antes
-- de inserir; a corrida de dois cliques não cria dois vivos.
CREATE UNIQUE INDEX IF NOT EXISTS site_verification_links_one_active_idx
  ON public.site_verification_links (account_id)
  WHERE status IN ('pending', 'sent');

-- Fila da equipe: ativos mais recentes primeiro.
CREATE INDEX IF NOT EXISTS site_verification_links_queue_idx
  ON public.site_verification_links (status, requested_at DESC)
  WHERE status IN ('pending', 'sent');

-- Rate-limit de pedidos (máx. 3/24h por conta) conta por esta coluna.
CREATE INDEX IF NOT EXISTS site_verification_links_account_idx
  ON public.site_verification_links (account_id, created_at DESC);

-- Só service_role enxerga links (RLS sem policy + revoke).
ALTER TABLE public.site_verification_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.site_verification_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.site_verification_links TO service_role;
