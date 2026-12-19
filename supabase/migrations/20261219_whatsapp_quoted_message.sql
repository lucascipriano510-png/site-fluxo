-- Foto citada no WhatsApp (2026-12-19, caso Freitas).
-- NÃO APLICADA — preparada pra revisão. Aplicar ANTES ou DEPOIS do
-- deploy do webhook: o código tolera a coluna ausente (repete o
-- insert sem ela) e o marcador [citou mensagem id=...] no conteúdo
-- guarda a citação desde o deploy; esta migration só estrutura.
--
-- quoted_message_id = wamid da mensagem citada pelo cliente
-- (message.context.id do webhook da Meta). Resolve contra
-- meta_message_id da mensagem de saída (foto do agente guarda
-- [foto url=...] + legenda no conteúdo -> casa com o índice -> SKU).

ALTER TABLE public.whatsapp_crm_messages
  ADD COLUMN IF NOT EXISTS quoted_message_id text;

CREATE INDEX IF NOT EXISTS whatsapp_crm_messages_quoted_idx
  ON public.whatsapp_crm_messages (quoted_message_id)
  WHERE quoted_message_id IS NOT NULL;

-- Backfill das citações já capturadas pelo marcador no conteúdo.
UPDATE public.whatsapp_crm_messages
SET quoted_message_id = substring(content from '\[citou mensagem id=([^\]]+)\]')
WHERE quoted_message_id IS NULL
  AND content LIKE '%[citou mensagem id=%';

COMMENT ON COLUMN public.whatsapp_crm_messages.quoted_message_id IS
  'WAMID da mensagem citada (context.id da Meta); resolve pra foto/SKU citado pelo cliente.';
