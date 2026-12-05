-- Allow another send of the same active reward after the previous attempt is confirmed.
-- Keep the per-request idempotency index and only serialize unresolved sends per reward.
DROP INDEX IF EXISTS public.whatsapp_crm_one_live_reward_send_idx;

CREATE UNIQUE INDEX whatsapp_crm_one_live_reward_send_idx
  ON public.whatsapp_crm_messages (reward_id)
  WHERE reward_id IS NOT NULL
    AND direction = 'outbound'
    AND delivery_status IN ('pending', 'unknown');
