-- deal_application_status(uuid[]) — stop answering callers who are not signed in.
--
-- GRANTS ONLY. The function body is not touched and must not be recreated from
-- this file (see pg_get_functiondef in the catalog for its text).
--
-- WHY. Read from the catalog on 2026-12-30:
--   proacl = {=X/postgres, postgres=X, anon=X, authenticated=X, service_role=X}
-- so EXECUTE was held by PUBLIC and by anon. The function is SECURITY DEFINER and
-- its row filter is
--   is_ops_staff(auth.uid()) or is_processor(auth.uid())
--   or d.assigned_closer_id is null            <-- true for a caller with no user
--   or d.assigned_closer_id = auth.uid() or ...
-- With no signed-in user every branch that names auth.uid() is false and the
-- "unassigned" branch still passes, so anyone holding the public anon key and a
-- deal id could read, for an UNASSIGNED deal: when the application was sent and
-- by whom (a staff member's name), whether and when it was signed, and whether
-- the disclosure was signed.
--
-- WHO CALLS IT (grep of src/ and supabase/functions/, 2026-12-30):
--   · src/**  — nine call sites, all through the signed-in browser client on
--     staff pages (My Day, Processor, Setter console, Setter Performance,
--     Quick App, the signature badge hook). Role: authenticated.
--   · supabase/functions/ask/tools/calls.ts — the service-role client.
-- Nothing calls it without a session, so nothing is taken away from a real caller.
--
-- Same shape as 20261229o (deal_application_link_status).

revoke all on function public.deal_application_status(uuid[]) from public, anon;
grant execute on function public.deal_application_status(uuid[]) to authenticated, service_role;
