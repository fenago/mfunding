-- Campaign Scorecard (2026-12-29)
-- One funnel, every campaign: Leads → Qualified (Bitty OR 1 West box) →
-- Applications → Signed → Signed + statements → Submitted → Funded, with
-- cost per lead and profit per lead as the headline numbers.
--
-- ADDITIVE ONLY. New columns are nullable / defaulted; nothing existing is
-- altered or dropped.
--
-- Evidence rules (each stage is a recorded EVENT, never a status flag):
--   applications  = deals.application_sent_at, EXCLUDING phantom sends
--                   (is_phantom_application_send — the GHL mirror importing an
--                   opportunity already in that stage), OR a recorded app signature
--   signed        = customer_application_signatures.app_signed_at (the
--                   ghl_doc_completions mirror filtered by is_application_doc_name),
--                   signed no earlier than 7 days before the deal was created
--   statements    = a non-rejected bank_statement FILE in customer_documents
--                   (the file, not the bank_statements_at stamp)
--   submitted     = deals.submitted_at
--   funded        = deals.funded_at
-- Qualification is tri-state: qualified / not qualified / UNKNOWN (missing
-- revenue or time in business). Unknown is never folded into "not qualified".

-- ── 1. campaigns: servicing mode, points, UTMs, attribution tag ─────────────
alter table public.campaigns
  add column if not exists servicing_mode text not null default 'broker',
  add column if not exists points numeric not null default 8,
  add column if not exists utm_source text,
  add column if not exists utm_medium text,
  add column if not exists utm_campaign text,
  add column if not exists utm_content text,
  add column if not exists attribution_tag text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campaigns_servicing_mode_chk') then
    alter table public.campaigns add constraint campaigns_servicing_mode_chk
      check (servicing_mode in ('broker','co_broker','referral'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'campaigns_points_chk') then
    alter table public.campaigns add constraint campaigns_points_chk
      check (points >= 0 and points <= 30);
  end if;
end $$;

comment on column public.campaigns.servicing_mode is
  'How we service deals from this campaign: broker = 100% of the fee, co_broker = 50%, referral = 25% (shares live in scorecard_settings.shares). Per-deal override: deals.servicing_mode_override.';
comment on column public.campaigns.points is
  'Commission points on amount_funded (default 8). Bitty pays a buy/sell SPREAD, not points — enter the spread-equivalent per deal via deals.points_override.';

-- ── 2. deals: per-deal overrides ────────────────────────────────────────────
alter table public.deals
  add column if not exists servicing_mode_override text,
  add column if not exists points_override numeric;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'deals_servicing_mode_override_chk') then
    alter table public.deals add constraint deals_servicing_mode_override_chk
      check (servicing_mode_override is null or servicing_mode_override in ('broker','co_broker','referral'));
  end if;
end $$;

-- ── 3. campaign_costs: itemised cost lines ──────────────────────────────────
create table if not exists public.campaign_costs (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  kind text not null check (kind in ('list_purchase','per_lead','monthly_fixed','hourly_labor','tooling','ad_spend','other')),
  description text,
  amount numeric not null check (amount >= 0),      -- the line TOTAL in dollars
  quantity numeric,                                  -- e.g. 100 leads, 25 hours, 2 months
  unit text,                                         -- 'lead', 'hour', 'month', …
  unit_cost numeric,                                 -- e.g. 10 ($/lead), 12 ($/hr)
  incurred_on date not null default current_date,    -- start of the period / purchase date
  period_end date,                                    -- optional: end of a monthly/hourly period
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists campaign_costs_campaign_idx on public.campaign_costs(campaign_id, incurred_on);

alter table public.campaign_costs enable row level security;
-- Mirrors public.campaigns exactly: staff read, super_admin manage.
drop policy if exists "Staff can view campaign costs" on public.campaign_costs;
create policy "Staff can view campaign costs" on public.campaign_costs
  for select using ((select public.is_staff((select auth.uid()))));
drop policy if exists "Super admins can manage campaign costs" on public.campaign_costs;
create policy "Super admins can manage campaign costs" on public.campaign_costs
  for all using (exists (select 1 from public.profiles where profiles.id = (select auth.uid()) and profiles.role = 'super_admin'))
  with check (exists (select 1 from public.profiles where profiles.id = (select auth.uid()) and profiles.role = 'super_admin'));

create or replace function public.campaign_costs_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists campaign_costs_touch_trg on public.campaign_costs;
create trigger campaign_costs_touch_trg before update on public.campaign_costs
  for each row execute function public.campaign_costs_touch();

-- ── 4. scorecard_settings: the editable qualification rule + revenue shares ─
create table if not exists public.scorecard_settings (
  id smallint primary key default 1 check (id = 1),
  rule jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.scorecard_settings enable row level security;
drop policy if exists "Admins read scorecard settings" on public.scorecard_settings;
create policy "Admins read scorecard settings" on public.scorecard_settings
  for select using (public.is_admin_or_super((select auth.uid())));
drop policy if exists "Super admins write scorecard settings" on public.scorecard_settings;
create policy "Super admins write scorecard settings" on public.scorecard_settings
  for all using (exists (select 1 from public.profiles where profiles.id = (select auth.uid()) and profiles.role = 'super_admin'))
  with check (exists (select 1 from public.profiles where profiles.id = (select auth.uid()) and profiles.role = 'super_admin'));

-- Seeded from the real funder records (2026-12-29). Each funder's FLOOR =
-- its most permissive published tier.
insert into public.scorecard_settings (id, rule) values (1, $json$
{
  "funders": [
    {
      "key": "bitty",
      "label": "Bitty Advance",
      "lender_id": "46bcc237-2837-4316-8afc-6939542411e6",
      "min_monthly_revenue": 5000,
      "min_tib_months": 6,
      "min_fico": 500,
      "source": "funder_doc_facts, Bitty Underwriting Guide 10-2026.pdf p.1: lowest tiers (Standard/Essential/Access) Min Revenue $5K/mo; Access tier Credit 500+; AUTO DECLINES 'Time in Business - Under 6 months' (every tier reads 12+ mo, so 6-12 months is a gray zone). lenders.min_time_in_business reads 12."
    },
    {
      "key": "one_west",
      "label": "1 West",
      "lender_id": "e5e606c8-55dd-4490-9030-69214179a88b",
      "min_monthly_revenue": 10000,
      "min_tib_months": 3,
      "min_fico": null,
      "source": "lenders.category->criteria: min_tib_months 3, min_monthly_revenue 10000, fico_floor 0 (published FAQ floor 3 months TIB + $10K/mo; partner-deck STARTER tier FICO 0). lenders scalar columns read TIB 6 / FICO 550 (the ABLE marketplace minimum) — criteria notes say do not collapse the floors."
    }
  ],
  "fico_unknown_blocks": false,
  "shares": { "broker": 1.0, "co_broker": 0.5, "referral": 0.25 },
  "projection": {
    "submit_to_fund_rate": 0.39,
    "default_deal_size": 50000,
    "source": "PLANNING BENCHMARK, not observed: CLAUDE.md funnel targets 60% approval x 75% offer acceptance x 87.5% accepted-to-funded = 0.39. Replaced by the observed rate once any campaign deal funds."
  }
}
$json$::jsonb)
on conflict (id) do nothing;

-- ── 5. parsers for free-text lead facts (Synergy lead_qual etc.) ────────────
-- "$30,000 to $50,000" → 30000 (the LOWER bound — conservative);
-- "$100.000" → 100000; "$30k" → 30000; junk → NULL.
create or replace function public.scorecard_parse_money(p text)
returns numeric language plpgsql immutable parallel safe as $$
declare m text; v numeric;
begin
  if p is null then return null; end if;
  m := substring(p from '[0-9][0-9.,]*');
  if m is null then return null; end if;
  m := replace(m, ',', '');
  if m ~ '^[0-9]{1,3}(\.[0-9]{3})+$' then m := replace(m, '.', ''); end if;  -- "100.000"
  begin v := m::numeric; exception when others then return null; end;
  if p ~* ('^\s*\$?\s*' || substring(p from '[0-9][0-9.,]*') || '\s*k') then v := v * 1000; end if;
  return v;
end $$;

-- "10 Years" → 120; "6 Months" → 6; a BARE number → read as MONTHS (the
-- conservative reading: if N ≥ the floor in months it passes under either unit).
create or replace function public.scorecard_parse_tib_months(p text)
returns numeric language plpgsql immutable parallel safe as $$
declare n numeric;
begin
  if p is null then return null; end if;
  n := nullif(substring(p from '[0-9]+(?:\.[0-9]+)?'), '')::numeric;
  if n is null then return null; end if;
  if p ~* 'y' then return n * 12; end if;
  return n;
end $$;

-- ── 6. per-deal facts (one definition the RPC and the hand-checks share) ────
create or replace function public.scorecard_deal_facts(p_from date default null, p_to date default null)
returns table (
  deal_id uuid, campaign_id uuid, customer_id uuid, created_at timestamptz,
  monthly_revenue numeric, revenue_source text,
  tib_months numeric, tib_source text,
  fico numeric, fico_source text,
  qualification text,             -- qualified | unqualified | unknown
  qualified_by text[],            -- funder keys whose box it passes
  is_application boolean, is_signed boolean, has_statements boolean,
  is_signed_with_statements boolean, is_underwritten boolean, uw_has_fit boolean,
  is_submitted boolean, is_funded boolean, amount_funded numeric, amount_requested numeric,
  servicing_mode text, points numeric
)
language sql stable security definer set search_path = public as $$
  with s as (select rule from scorecard_settings where id = 1),
  base as (
    select d.*,
      c.monthly_revenue as c_rev, c.annual_revenue as c_arev, c.time_in_business as c_tib, c.credit_score_range as c_fico,
      a.monthly_revenue as a_rev, a.average_monthly_deposits as a_dep, a.business_start_date as a_start,
      a.time_in_business_months as a_tibm, a.credit_score_self_reported as a_fico,
      uw.metrics as uw_metrics, uw.product_fit as uw_fit, uw.id as uw_id,
      sig.app_signed_at,
      cp.servicing_mode as camp_mode, cp.points as camp_points
    from deals d
    left join customers c on c.id = d.customer_id
    left join campaigns cp on cp.id = d.campaign_id
    left join lateral (select * from mca_applications a where a.deal_id = d.id order by a.updated_at desc nulls last limit 1) a on true
    left join lateral (select u.id, u.metrics, u.product_fit from deal_underwriting u where u.deal_id = d.id order by u.created_at desc limit 1) uw on true
    left join customer_application_signatures sig on sig.customer_id = d.customer_id
    where d.duplicate_of_deal_id is null
      and (p_from is null or d.created_at >= p_from)
      and (p_to is null or d.created_at < (p_to + 1))
  ),
  f as (
    select b.*,
      -- revenue: bank-verified first, then the application, then the CRM, then the lead feed
      coalesce(nullif((b.uw_metrics->>'true_avg_monthly_revenue'),'')::numeric, b.a_rev, b.a_dep, b.c_rev, b.c_arev / 12.0,
               scorecard_parse_money(case when jsonb_typeof(b.lead_qual)='object' then b.lead_qual->>'monthly_deposits' end)) as rev,
      case when nullif((b.uw_metrics->>'true_avg_monthly_revenue'),'') is not null then 'bank statements (underwriting)'
           when b.a_rev is not null then 'application' when b.a_dep is not null then 'application (avg deposits)'
           when b.c_rev is not null then 'customer record' when b.c_arev is not null then 'customer annual ÷ 12'
           when scorecard_parse_money(case when jsonb_typeof(b.lead_qual)='object' then b.lead_qual->>'monthly_deposits' end) is not null then 'lead feed (stated)'
      end as rev_src,
      coalesce(case when b.a_start is not null then (extract(year from age(b.created_at, b.a_start)) * 12 + extract(month from age(b.created_at, b.a_start)))::numeric end,
               b.a_tibm::numeric, b.c_tib::numeric,
               scorecard_parse_tib_months(case when jsonb_typeof(b.lead_qual)='object' then b.lead_qual->>'time_as_owner' end)) as tib,
      case when b.a_start is not null then 'application (start date)' when b.a_tibm is not null then 'application'
           when b.c_tib is not null then 'customer record'
           when scorecard_parse_tib_months(case when jsonb_typeof(b.lead_qual)='object' then b.lead_qual->>'time_as_owner' end) is not null then 'lead feed (stated)'
      end as tib_src,
      coalesce(scorecard_parse_money(b.a_fico::text), scorecard_parse_money(b.c_fico),
               scorecard_parse_money(case when jsonb_typeof(b.lead_qual)='object' then b.lead_qual->>'fico' end)) as fico_v,
      case when scorecard_parse_money(b.a_fico::text) is not null then 'application'
           when scorecard_parse_money(b.c_fico) is not null then 'customer record'
           when scorecard_parse_money(case when jsonb_typeof(b.lead_qual)='object' then b.lead_qual->>'fico' end) is not null then 'lead feed (stated)'
      end as fico_src
    from base b
  ),
  q as (
    select f.*,
      (select array_agg(x.key) filter (where x.verdict = 'pass') from (
         select fu->>'key' as key,
           case
             when (fu->>'min_monthly_revenue') is not null and f.rev is not null and f.rev < (fu->>'min_monthly_revenue')::numeric then 'fail'
             when (fu->>'min_tib_months') is not null and f.tib is not null and f.tib < (fu->>'min_tib_months')::numeric then 'fail'
             when (fu->>'min_fico') is not null and f.fico_v is not null and f.fico_v < (fu->>'min_fico')::numeric then 'fail'
             when ((fu->>'min_monthly_revenue') is not null and f.rev is null)
               or ((fu->>'min_tib_months') is not null and f.tib is null)
               or ((fu->>'min_fico') is not null and f.fico_v is null and coalesce(((select rule from s)->>'fico_unknown_blocks')::boolean, false)) then 'unknown'
             else 'pass' end as verdict
         from jsonb_array_elements((select rule from s)->'funders') fu) x) as passes,
      (select bool_and(x.verdict = 'fail') from (
         select case
             when (fu->>'min_monthly_revenue') is not null and f.rev is not null and f.rev < (fu->>'min_monthly_revenue')::numeric then 'fail'
             when (fu->>'min_tib_months') is not null and f.tib is not null and f.tib < (fu->>'min_tib_months')::numeric then 'fail'
             when (fu->>'min_fico') is not null and f.fico_v is not null and f.fico_v < (fu->>'min_fico')::numeric then 'fail'
             else 'not_fail' end as verdict
         from jsonb_array_elements((select rule from s)->'funders') fu) x) as all_fail
    from f
  )
  select q.id, q.campaign_id, q.customer_id, q.created_at,
    q.rev, q.rev_src, q.tib, q.tib_src, q.fico_v, q.fico_src,
    case when coalesce(array_length(q.passes,1),0) > 0 then 'qualified'
         when q.all_fail then 'unqualified' else 'unknown' end,
    coalesce(q.passes, '{}'::text[]),
    (q.application_sent_at is not null and not is_phantom_application_send(q.application_sent_at, q.created_at, q.created_by))
      or (q.app_signed_at is not null and q.app_signed_at >= q.created_at - interval '7 days'),
    q.app_signed_at is not null and q.app_signed_at >= q.created_at - interval '7 days',
    exists (select 1 from customer_documents cd where cd.customer_id = q.customer_id and cd.document_type = 'bank_statement' and cd.status <> 'rejected'),
    (q.app_signed_at is not null and q.app_signed_at >= q.created_at - interval '7 days')
      and exists (select 1 from customer_documents cd where cd.customer_id = q.customer_id and cd.document_type = 'bank_statement' and cd.status <> 'rejected'),
    q.uw_id is not null,
    exists (select 1 from jsonb_array_elements(case when jsonb_typeof(q.uw_fit->'rows')='array' then q.uw_fit->'rows' else '[]'::jsonb end) r where r->>'verdict' in ('yes','maybe')),
    q.submitted_at is not null,
    q.funded_at is not null,
    q.amount_funded, q.amount_requested,
    coalesce(q.servicing_mode_override, q.camp_mode, 'broker'),
    coalesce(q.points_override, q.camp_points, 8)
  from q
  -- Gate in the BODY: EXECUTE defaults to PUBLIC, and current_user inside a
  -- DEFINER is the owner, so it can't be the test. session_user = 'postgres' is
  -- the management-API/psql connection (PostgREST connects as 'authenticator').
  where public.is_admin_or_super(auth.uid()) or auth.role() = 'service_role' or session_user = 'postgres';
$$;

-- ── 7. the scorecard ────────────────────────────────────────────────────────
-- Cohort = deals CREATED in [p_from, p_to] (NULL = all time). Stage counts are
-- cumulative "reached this stage" from the evidence in scorecard_deal_facts.
-- Revenue = Σ amount_funded × points/100 × share(servicing mode).
-- Cost = Σ campaign_costs in the window; a campaign with NO cost lines at all
-- falls back to campaigns.spent (all-time — cost_source says which).
drop function if exists public.campaign_scorecard(date, date);
create or replace function public.campaign_scorecard(p_from date default null, p_to date default null)
returns table (
  campaign_id uuid, code text, name text, channel text, partner text, status text,
  servicing_mode text, points numeric, leads_purchased integer,
  leads integer, qualified integer, qualified_unverified integer, unknown integer, unqualified integer,
  applications integer, signed integer, signed_with_statements integer,
  underwritten integer, uw_fit integer,
  submitted integer, funded integer, funded_amount numeric,
  total_cost numeric, cost_source text, cost_lines integer,
  revenue numeric, cost_per_lead numeric, cost_per_qualified_lead numeric,
  profit_per_lead numeric,
  projected_revenue numeric, projected_profit_per_lead numeric, projection_basis text,
  mode_mix jsonb
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_rule jsonb;
  v_rate numeric;
  v_basis text;
  v_g_sub int; v_g_fund int; v_g_sws int;
  v_default_size numeric;
begin
  if not (public.is_admin_or_super(auth.uid()) or auth.role() = 'service_role' or session_user = 'postgres') then
    raise exception 'campaign_scorecard: admin only' using errcode = '42501';
  end if;
  select s.rule into v_rule from scorecard_settings s where s.id = 1;
  v_default_size := coalesce((v_rule->'projection'->>'default_deal_size')::numeric, 50000);

  -- Observed submit→fund across ALL attributed deals; the benchmark is used only
  -- while nothing has funded, and the basis string says so.
  select count(*) filter (where x.is_submitted), count(*) filter (where x.is_funded), count(*) filter (where x.is_signed_with_statements)
    into v_g_sub, v_g_fund, v_g_sws
    from scorecard_deal_facts(null, null) x where x.campaign_id is not null;
  if v_g_fund > 0 and v_g_sub > 0 then
    v_rate := v_g_fund::numeric / v_g_sub;
    v_basis := 'observed submit→fund ' || v_g_fund || '/' || v_g_sub;
  else
    v_rate := coalesce((v_rule->'projection'->>'submit_to_fund_rate')::numeric, 0.39);
    v_basis := 'BENCHMARK submit→fund ' || round(v_rate * 100) || '% — 0 funded to date, not observed';
  end if;

  return query
  with facts as (select * from scorecard_deal_facts(p_from, p_to)),
  win_costs as (
    select cc.campaign_id cid, sum(cc.amount) amt, count(*)::int n
    from campaign_costs cc
    where (p_from is null or coalesce(cc.period_end, cc.incurred_on) >= p_from)
      and (p_to is null or cc.incurred_on <= p_to)
    group by cc.campaign_id
  ),
  has_lines as (select cc.campaign_id cid, count(*)::int n from campaign_costs cc group by cc.campaign_id),
  agg as (
    select f.campaign_id cid,
      count(*)::int leads,
      (count(*) filter (where f.qualification = 'qualified'))::int q,
      (count(*) filter (where f.qualification = 'qualified' and coalesce(f.revenue_source,'') <> 'bank statements (underwriting)'))::int qs,
      (count(*) filter (where f.qualification = 'unknown'))::int u,
      (count(*) filter (where f.qualification = 'unqualified'))::int uq,
      (count(*) filter (where f.is_application))::int apps,
      (count(*) filter (where f.is_signed))::int sg,
      (count(*) filter (where f.is_signed_with_statements))::int sws,
      (count(*) filter (where f.is_underwritten))::int uw,
      (count(*) filter (where f.uw_has_fit))::int uwf,
      (count(*) filter (where f.is_submitted))::int sub,
      (count(*) filter (where f.is_funded))::int fnd,
      coalesce(sum(f.amount_funded) filter (where f.is_funded), 0) famt,
      coalesce(sum(coalesce(f.amount_funded, 0) * f.points / 100.0
                   * coalesce((v_rule->'shares'->>f.servicing_mode)::numeric, 1)) filter (where f.is_funded), 0) rev,
      avg(coalesce(f.amount_funded, f.amount_requested)) filter (where f.is_submitted or f.is_signed_with_statements) avg_size
    from facts f group by f.campaign_id
  ),
  mix as (
    select m.cid, jsonb_object_agg(m.servicing_mode, jsonb_build_object('leads', m.leads, 'funded', m.funded, 'revenue', m.revenue)) j
    from (
      select f.campaign_id cid, f.servicing_mode, count(*)::int leads, (count(*) filter (where f.is_funded))::int funded,
        coalesce(sum(coalesce(f.amount_funded,0) * f.points / 100.0 * coalesce((v_rule->'shares'->>f.servicing_mode)::numeric, 1)) filter (where f.is_funded), 0) revenue
      from facts f group by 1, 2
    ) m group by m.cid
  ),
  rows as (
    select c.id cid, c.code, c.name, c.channel, c.partner, c.status, c.servicing_mode, c.points, c.leads_purchased,
      case when hl.cid is not null then coalesce(wc.amt, 0) when coalesce(c.spent, 0) > 0 then c.spent else 0 end as cost,
      case when hl.cid is not null then 'cost_lines' when coalesce(c.spent, 0) > 0 then 'campaign_spent' else 'none' end as csrc,
      coalesce(hl.n, 0) as nlines
    from campaigns c
    left join win_costs wc on wc.cid = c.id
    left join has_lines hl on hl.cid = c.id
    union all
    select null::uuid, null, 'No campaign (unattributed)', null, null, null, 'broker', 8::numeric, null::int, 0::numeric, 'none', 0
  )
  select r.cid, r.code, r.name, r.channel, r.partner, r.status, r.servicing_mode, r.points, r.leads_purchased,
    coalesce(a.leads, 0), coalesce(a.q, 0), coalesce(a.qs, 0), coalesce(a.u, 0), coalesce(a.uq, 0),
    coalesce(a.apps, 0), coalesce(a.sg, 0), coalesce(a.sws, 0), coalesce(a.uw, 0), coalesce(a.uwf, 0),
    coalesce(a.sub, 0), coalesce(a.fnd, 0), coalesce(a.famt, 0),
    r.cost, r.csrc, r.nlines,
    coalesce(a.rev, 0),
    case when coalesce(a.leads, 0) > 0 then round(r.cost / a.leads, 2) end,
    case when coalesce(a.q, 0) > 0 then round(r.cost / a.q, 2) end,
    case when coalesce(a.leads, 0) > 0 then round((coalesce(a.rev, 0) - r.cost) / a.leads, 2) end,
    -- projection only while the campaign has funded nothing
    case when coalesce(a.fnd, 0) = 0 and coalesce(a.leads, 0) > 0 then round(
      (case when a.sub > 0 then a.sub * v_rate
            when a.sws > 0 and v_g_sws > 0 then a.sws * (v_g_sub::numeric / v_g_sws) * v_rate
            else 0 end)
      * coalesce(a.avg_size, v_default_size) * r.points / 100.0
      * coalesce((v_rule->'shares'->>r.servicing_mode)::numeric, 1), 2) end,
    case when coalesce(a.fnd, 0) = 0 and coalesce(a.leads, 0) > 0 then round((
      (case when a.sub > 0 then a.sub * v_rate
            when a.sws > 0 and v_g_sws > 0 then a.sws * (v_g_sub::numeric / v_g_sws) * v_rate
            else 0 end)
      * coalesce(a.avg_size, v_default_size) * r.points / 100.0
      * coalesce((v_rule->'shares'->>r.servicing_mode)::numeric, 1) - r.cost) / a.leads, 2) end,
    case when coalesce(a.fnd, 0) > 0 then 'actual'
         when coalesce(a.sub, 0) > 0 then v_basis || '; × campaign submissions'
         when coalesce(a.sws, 0) > 0 then v_basis || '; × signed+stmts × observed stmts→submit ' || v_g_sub || '/' || v_g_sws
         else 'nothing past signed+statements yet — projected revenue 0' end,
    coalesce(m.j, '{}'::jsonb)
  from rows r
  left join agg a on a.cid is not distinct from r.cid
  left join mix m on m.cid is not distinct from r.cid
  where r.cid is not null or coalesce(a.leads, 0) > 0
  order by (r.cid is null), coalesce(a.leads, 0) desc;
end $$;


-- ── 7b. readability of the evidence the scorecard leans on ──────────────────
-- So the page can say "can't read" instead of printing a confident 0.
create or replace function public.campaign_scorecard_health()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_admin_or_super(auth.uid()) or auth.role() = 'service_role' or session_user = 'postgres') then
    raise exception 'campaign_scorecard_health: admin only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'signature_sweep_at', (select max(ghl_docs_checked_at) from customers),
    'customers_never_swept', (select count(*) from customers where ghl_docs_checked_at is null),
    'unattributed_app_signatures', (select count(*) from unattributed_doc_signatures where is_application),
    'statement_stamp_without_file', (select count(*) from deals d where d.bank_statements_at is not null and d.duplicate_of_deal_id is null
        and not exists (select 1 from customer_documents cd where cd.customer_id = d.customer_id and cd.document_type = 'bank_statement' and cd.status <> 'rejected')),
    'phantom_application_sends', (select count(*) from deals d where d.duplicate_of_deal_id is null and is_phantom_application_send(d.application_sent_at, d.created_at, d.created_by)),
    'signed_long_before_deal', (select count(*) from deals d join customer_application_signatures s on s.customer_id = d.customer_id
        where d.duplicate_of_deal_id is null and s.app_signed_at < d.created_at - interval '7 days'),
    'duplicate_deals_excluded', (select count(*) from deals where duplicate_of_deal_id is not null),
    'checked_at', now()
  );
end $$;

-- ── 8. grants: admins via the body gate; never anon ─────────────────────────
revoke all on function public.scorecard_deal_facts(date, date) from public, anon;
revoke all on function public.campaign_scorecard(date, date) from public, anon;
grant execute on function public.scorecard_deal_facts(date, date) to authenticated, service_role;
grant execute on function public.campaign_scorecard(date, date) to authenticated, service_role;
revoke all on function public.campaign_scorecard_health() from public, anon;
grant execute on function public.campaign_scorecard_health() to authenticated, service_role;
grant select on public.campaign_costs to authenticated;
grant insert, update, delete on public.campaign_costs to authenticated;
grant select, insert, update on public.scorecard_settings to authenticated;
