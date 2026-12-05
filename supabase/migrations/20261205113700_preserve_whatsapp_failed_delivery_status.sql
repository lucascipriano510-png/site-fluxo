-- A Meta can report a delivery failure after the send API has already been accepted.
-- Preserve delivered/read as stronger terminal outcomes, but do not hide a later failed receipt.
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
        WHEN v_status = 'failed' THEN 'failed'
        WHEN v_status = 'read' THEN 'read'
        WHEN v_status = 'delivered' THEN 'delivered'
        WHEN v_status = 'sent' THEN 'sent'
        ELSE delivery_status
      END,
      delivery_status_at = GREATEST(coalesce(delivery_status_at, '-infinity'::timestamptz), coalesce(p_status_at, now())),
      error_code = CASE
        WHEN v_status = 'failed'
          AND delivery_status IS DISTINCT FROM 'delivered'
          AND delivery_status IS DISTINCT FROM 'read'
        THEN left(nullif(p_error_code, ''), 80)
        ELSE error_code
      END,
      error_detail = CASE
        WHEN v_status = 'failed'
          AND delivery_status IS DISTINCT FROM 'delivered'
          AND delivery_status IS DISTINCT FROM 'read'
        THEN left(nullif(p_error_detail, ''), 500)
        ELSE error_detail
      END
  WHERE meta_message_id = p_meta_message_id
    AND direction = 'outbound';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_crm_record_message_status(text, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_crm_record_message_status(text, text, timestamptz, text, text) TO service_role;
