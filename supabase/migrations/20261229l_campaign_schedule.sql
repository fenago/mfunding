-- Campaign schedule (Synergy telemarketing agents) + costs never count the future.
--
-- 1. campaigns.schedule (jsonb): the hourly schedule set in the campaign form —
--    {agents, days:["mon","wed","thu","fri"], hours_per_week, start, end, rate}.
-- 2. campaign_costs.source: NULL = entered by hand (never touched by code);
--    'schedule' = generated from campaigns.schedule, one hourly_labor line per
--    scheduled week (incurred_on = that week's start). Editing the schedule
--    deletes + regenerates ONLY 'schedule' lines dated after current_date.
-- 3. campaign_scorecard: cost lines with incurred_on > current_date are ignored,
--    so cost/lead reflects only weeks already started. Rebuilt from the live
--    pg_get_functiondef (2026-12-29) with that single predicate added; the
--    staff gate, signature, columns and grants are unchanged.

alter table public.campaigns add column if not exists schedule jsonb;
comment on column public.campaigns.schedule is
  'Hourly schedule from the campaign form (Synergy telemarketing): {agents, days[], hours_per_week, start, end, rate}. Drives campaign_costs rows with source=''schedule''.';

alter table public.campaign_costs add column if not exists source text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campaign_costs_source_check') then
    alter table public.campaign_costs add constraint campaign_costs_source_check check (source is null or source in ('schedule'));
  end if;
end $$;
comment on column public.campaign_costs.source is
  'NULL = hand-entered. ''schedule'' = generated weekly line from campaigns.schedule; only future (incurred_on > current_date) schedule lines are ever regenerated.';

CREATE OR REPLACE FUNCTION public.campaign_scorecard(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(campaign_id uuid, code text, name text, channel text, partner text, status text, servicing_mode text, points numeric, leads_purchased integer, leads integer, qualified integer, qualified_unverified integer, unknown integer, unqualified integer, applications integer, signed integer, signed_with_statements integer, underwritten integer, uw_fit integer, submitted integer, funded integer, funded_amount numeric, total_cost numeric, cost_source text, cost_lines integer, revenue numeric, cost_per_lead numeric, cost_per_qualified_lead numeric, profit_per_lead numeric, projected_revenue numeric, projected_profit_per_lead numeric, projection_basis text, mode_mix jsonb, campaign_type text, worked_by text, list_source text, market text, list_size integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rule jsonb;
  v_rate numeric;
  v_basis text;
  v_g_sub int; v_g_fund int; v_g_sws int;
  v_default_size numeric;
begin
  if not ((public.is_staff(auth.uid()) or public.is_ops_staff(auth.uid())) or auth.role() = 'service_role' or session_user = 'postgres') then
    raise exception 'campaign_scorecard: staff only' using errcode = '42501';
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
      -- 20261229l: a cost line dated in the future has not been incurred yet.
      -- Scheduled weekly labor lines are written ahead of time (incurred_on =
      -- that week's start); they count only once their week has started.
      and cc.incurred_on <= current_date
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
      coalesce(hl.n, 0) as nlines, c.campaign_type as ctype, c.worked_by as wby, c.list_source as lsrc, c.market as mkt, c.list_size as lsize
    from campaigns c
    left join win_costs wc on wc.cid = c.id
    left join has_lines hl on hl.cid = c.id
    union all
    select null::uuid, null, 'No campaign (unattributed)', null, null, null, 'broker', 8::numeric, null::int, 0::numeric, 'none', 0, null::text, null::text, null::text, null::text, null::int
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
    coalesce(m.j, '{}'::jsonb), r.ctype, r.wby, r.lsrc, r.mkt, r.lsize
  from rows r
  left join agg a on a.cid is not distinct from r.cid
  left join mix m on m.cid is not distinct from r.cid
  where r.cid is not null or coalesce(a.leads, 0) > 0
  order by (r.cid is null), coalesce(a.leads, 0) desc;
end $function$;

-- Kyle = Synergy: one team label for Synergy's telemarketers. (Checked live
-- 2026-12-29: zero rows had worked_by = 'Kyle''s telemarketers'; one row,
-- SYN-LT-2026-001, had 'Synergy telemarketers'.)
update public.campaigns set worked_by = 'Synergy telemarketers (Kyle)'
 where worked_by in ('Synergy telemarketers', 'Kyle''s telemarketers');
