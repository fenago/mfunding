-- Commission math uses each funder's real terms + the 35% default closer split.
-- Owner approval 2026-12-06.
--
-- Before this, every commission was 8 points (new) / 6 points (renewal) for EVERY
-- funder, and the company-lead closer split defaulted to 30%. Three things were wrong:
--   * Bitty Advance pays a buy/sell SPREAD (Funded × (Sell − Buy)), not points.
--   * 1 West pays a SHARE of its own compensation (50% brokered / 25% referred, owner
--     ruling 2026-10-30) — 1 West's own compensation is unknown (open question).
--   * Several funders' stored terms bound the figure (GoKapital MCA caps at 6).
--
-- This migration:
--   1. commissions.commission_basis + basis_label — every commission row says WHERE
--      its number came from (actual / funder terms / estimate / needs actual).
--   2. closers.company_lead_split default 30 -> 35 (existing closer rows untouched:
--      the rate is set per closer in Admin -> Closers).
--   3. lenders.commission_type for Bitty ('spread') and 1 West ('revenue_share').
--      Both were mislabelled 'points'. commission_rate stays NULL on both — correct.
--   4. commission_terms_for_deals(uuid[]) — the ONE resolver, called by the in-app
--      funded path (dealService), the GHL stage mirror (ghl-webhook) and the displays.
--
-- Money wall: SECURITY DEFINER, gated in its BODY. service_role and admin/super_admin
-- see every deal; anyone else only deals closer_owns_deal() says are theirs, and never
-- the funder's stored range (points_min/points_max come back NULL and the label omits
-- them). No table SELECT is widened.

-- 1. Basis on the commission row -------------------------------------------------
alter table public.commissions
  add column if not exists commission_basis text,
  add column if not exists basis_label text;

alter table public.commissions drop constraint if exists commissions_commission_basis_check;
alter table public.commissions add constraint commissions_commission_basis_check
  check (commission_basis is null or commission_basis in (
    'actual',                 -- entered on the funder submission / by an admin
    'funder_terms',           -- the funder's stored FIXED rate (min = max)
    'funder_range_estimate',  -- default points clamped into the funder's stored range
    'default_estimate',       -- no funder terms on file: 8 new / 6 renewal
    'spread_needs_actual',    -- funder pays a buy/sell spread; actual not entered
    'share_unknown'           -- funder pays a share of its own comp; amount unknown
  ));

comment on column public.commissions.commission_basis is
  'Where gross_commission came from. Only ''actual'' and ''funder_terms'' are real terms; the rest are estimates or awaiting an actual figure.';
comment on column public.commissions.basis_label is
  'Human label for commission_basis at the time the row was computed.';

-- 2. 35% default company-lead split ----------------------------------------------
alter table public.closers alter column company_lead_split set default 35;
comment on column public.closers.company_lead_split is
  'Closer share on company-provided leads. Default 35% (owner, 2026-12-06); set per closer in Admin -> Closers.';

-- 3. Funder compensation models --------------------------------------------------
update public.lenders set commission_type = 'spread', updated_at = now()
 where id = '46bcc237-2837-4316-8afc-6939542411e6'           -- Bitty Advance
   and commission_type is distinct from 'spread';
update public.lenders set commission_type = 'revenue_share', updated_at = now()
 where company_name = '1 West'
   and commission_type is distinct from 'revenue_share';

-- 4. The resolver ------------------------------------------------------------------
create or replace function public.commission_terms_for_deals(p_deal_ids uuid[])
returns table (
  deal_id uuid,
  lender_id uuid,
  comp_model text,
  basis text,
  points numeric,
  commission_amount numeric,
  points_min numeric,
  points_max numeric,
  is_estimate boolean,
  label text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_all boolean := coalesce(auth.role(), '') = 'service_role'
                   or (v_uid is not null and public.is_admin_or_super(v_uid));
begin
  if not v_all and v_uid is null then
    raise exception 'commission_terms_for_deals: not authorized' using errcode = '42501';
  end if;

  return query
  with d as (
    select dl.id, dl.amount_funded, coalesce(dl.is_renewal, false) as is_renewal,
           coalesce(nullif(dl.deal_type, ''), 'mca') as product
      from public.deals dl
     where dl.id = any(p_deal_ids)
       and (v_all or public.closer_owns_deal(v_uid, dl.id))
  ),
  -- The funder that funded (or whose offer was accepted). Newest wins.
  sub as (
    select distinct on (s.deal_id)
           s.deal_id, s.lender_id, s.commission_points, s.commission_amount
      from public.deal_submissions s
      join d on d.id = s.deal_id
     where s.status in ('funded', 'offer_accepted')
     order by s.deal_id, (s.status = 'funded') desc,
              coalesce(s.response_at, s.updated_at, s.created_at) desc
  ),
  t as (
    select d.id, d.amount_funded, d.is_renewal,
           sub.lender_id,
           sub.commission_points as sub_pts,
           sub.commission_amount as sub_amt,
           case
             when l.commission_type = 'spread' then 'spread'
             when l.commission_type in ('revenue_share', 'referral') then 'revenue_share'
             else 'points'
           end as model,
           lp.points_min as pmin,
           coalesce(lp.points_max,
                    case when l.id is not null and coalesce(l.commission_type, 'points') = 'points'
                         then l.commission_rate end) as pmax,
           (case when d.is_renewal then 6 else 8 end)::numeric as dflt
      from d
      left join sub on sub.deal_id = d.id
      left join public.lenders l on l.id = sub.lender_id
      left join lateral (
        select p.points_min, p.points_max
          from public.lender_programs p
         where p.lender_id = l.id
           and p.product_type = d.product
           and (p.points_min is not null or p.points_max is not null)
         order by p.is_active desc nulls last, p.updated_at desc nulls last
         limit 1
      ) lp on true
  ),
  r as (
    select t.*,
           case
             when t.sub_amt > 0 then 'actual'
             when t.sub_pts > 0 then 'actual'
             when t.model = 'spread' then 'spread_needs_actual'
             when t.model = 'revenue_share' then 'share_unknown'
             when t.pmin is not null and t.pmax is not null and t.pmin = t.pmax then 'funder_terms'
             when t.pmin is not null or t.pmax is not null then 'funder_range_estimate'
             else 'default_estimate'
           end as b,
           case when t.pmax is not null
                then least(greatest(t.dflt, coalesce(t.pmin, t.dflt)), t.pmax)
                else greatest(t.dflt, coalesce(t.pmin, t.dflt)) end as est,
           case when t.pmin is not null and t.pmax is not null
                  then rtrim(to_char(t.pmin, 'FM990.99'), '.') || '–' || rtrim(to_char(t.pmax, 'FM990.99'), '.') || ' pts'
                when t.pmax is not null then 'up to ' || rtrim(to_char(t.pmax, 'FM990.99'), '.') || ' pts'
                when t.pmin is not null then 'from ' || rtrim(to_char(t.pmin, 'FM990.99'), '.') || ' pts'
           end as range_txt
      from t
  )
  select r.id,
         r.lender_id,
         r.model,
         r.b,
         case r.b
           when 'actual' then
             case when r.sub_amt > 0 then
                    case when r.amount_funded > 0 then round(r.sub_amt / r.amount_funded * 100, 4) end
                  else r.sub_pts end
           when 'funder_terms' then r.pmax
           when 'funder_range_estimate' then r.est
           when 'default_estimate' then r.dflt
           else null
         end,
         case when r.b = 'actual' and r.sub_amt > 0 then r.sub_amt end,
         case when v_all then r.pmin end,
         case when v_all then r.pmax end,
         r.b not in ('actual', 'funder_terms'),
         case r.b
           when 'actual' then
             case when r.sub_amt > 0
                  then 'Actual — $' || to_char(r.sub_amt, 'FM999,999,990.00') || ' entered on the funder submission'
                  else 'Actual — ' || rtrim(to_char(r.sub_pts, 'FM990.99'), '.') || ' pts entered on the funder submission' end
           when 'funder_terms' then rtrim(to_char(r.pmax, 'FM990.99'), '.') || ' pts — funder''s stored rate'
           when 'funder_range_estimate' then
             'Est. ' || rtrim(to_char(r.est, 'FM990.99'), '.') || ' pts — within the funder''s stored terms'
             || case when v_all then ' (' || r.range_txt || ')' else '' end
           when 'default_estimate' then
             'Est. ' || trim(to_char(r.dflt, 'FM990')) || ' pts — no funder terms on file'
           when 'spread_needs_actual' then 'Spread — enter actual'
           when 'share_unknown' then 'Share of the funder''s compensation — amount unknown, enter actual'
         end
    from r;
end;
$$;

revoke all on function public.commission_terms_for_deals(uuid[]) from public, anon;
grant execute on function public.commission_terms_for_deals(uuid[]) to authenticated, service_role;

comment on function public.commission_terms_for_deals(uuid[]) is
  'ONE resolver for a deal''s commission terms: actual (submission) > spread/share (needs actual) > funder fixed rate > default clamped into funder range > 8/6 default. Body-gated: service_role/admin see all; others own deals only, without the funder range.';
