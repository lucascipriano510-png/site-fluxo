-- The legacy 3-argument SECURITY DEFINER wrapper remains the authenticated entry point.
-- The bypass-capable 4-argument overload is callable only by the server-side service role.
REVOKE ALL ON FUNCTION public.loyalty_issue_reward(text, text, bigint, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loyalty_issue_reward(text, text, bigint, boolean)
  TO service_role;
NOTIFY pgrst, 'reload schema';
