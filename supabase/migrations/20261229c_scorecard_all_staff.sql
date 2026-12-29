-- Campaign Scorecard: visible to ALL staff (owner request 2026-12-29), and
-- close a hole from 20261229a.
--
-- 1. SECURITY FIX: scorecard_deal_facts() is SECURITY DEFINER with no gate in
--    its body and was granted to `authenticated` — so ANY logged-in user,
--    including a merchant on the portal, could read every deal's revenue,
--    FICO and amounts. Nothing in the app calls it directly (campaign_scorecard
--    and campaign_scorecard_health call it as the definer), so revoke it.
revoke execute on function public.scorecard_deal_facts(date, date) from authenticated, public, anon;

-- 2. The two aggregate functions return campaign-level totals only (no
--    per-merchant row), so open them from admin-only to all staff
--    (closer/admin/super_admin via is_staff, plus employee via is_ops_staff).
--    Rewritten from the LIVE catalog definition, not migration text.
do $$
declare d text;
begin
  select pg_get_functiondef('public.campaign_scorecard(date,date)'::regprocedure) into d;
  d := replace(d, 'public.is_admin_or_super(auth.uid())',
                  '(public.is_staff(auth.uid()) or public.is_ops_staff(auth.uid()))');
  d := replace(d, 'campaign_scorecard: admin only', 'campaign_scorecard: staff only');
  execute d;
  select pg_get_functiondef('public.campaign_scorecard_health()'::regprocedure) into d;
  d := replace(d, 'public.is_admin_or_super(auth.uid())',
                  '(public.is_staff(auth.uid()) or public.is_ops_staff(auth.uid()))');
  d := replace(d, 'campaign_scorecard_health: admin only', 'campaign_scorecard_health: staff only');
  execute d;
end $$;

-- 3. Everyone on staff can READ the qualification rule shown on the page.
--    Writing it stays super_admin only.
drop policy if exists "Admins read scorecard settings" on public.scorecard_settings;
create policy "Staff read scorecard settings" on public.scorecard_settings
  for select using (public.is_staff((select auth.uid())) or public.is_ops_staff((select auth.uid())));
