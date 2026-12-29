-- Campaign types: compare EVERY kind of campaign on the same scorecard.
--
-- Owner (2026-12-29): "this is just one type of campaign. We can have
-- telemarketing campaigns, campaigns where we buy lists from different
-- locations, campaigns using Kyle's telemarketers or Synergy's telemarketers…"
--
-- A campaign = one lead SOURCE × one team WORKING it × one period. `channel`
-- alone could not say who works the leads or where the list came from, so three
-- describing dimensions are added:
--   campaign_type — the archetype (CHECKed list, labels live in the app)
--   worked_by     — the team working the leads (free text with suggestions)
--   list_source   — list vendor / data source; `market` (existing) = geography
--   list_size     — records in the list
--
-- `campaigns.channel` has NO check constraint (verified against the live
-- catalog 2026-12-29: only points/servicing_mode are CHECKed), so the new
-- `telemarketing` channel needs no DB change; next_campaign_code mints it as
-- "TEL" through campaign_channel_abbr's generic fallback.
--
-- campaign_scorecard is rebuilt from the LIVE catalog (pg_get_functiondef),
-- never from migration text, keeping its staff-only gate and every column.

alter table public.campaigns
  add column if not exists campaign_type text,
  add column if not exists worked_by text,
  add column if not exists list_source text,
  add column if not exists list_size integer;

alter table public.campaigns drop constraint if exists campaigns_campaign_type_chk;
alter table public.campaigns add constraint campaigns_campaign_type_chk check (
  campaign_type is null or campaign_type in (
    'list_dial_inhouse', 'list_dial_outsourced', 'vendor_live_transfer', 'vendor_realtime',
    'cold_email', 'paid_ads', 'organic', 'referral_partner', 'aged_or_web_leads', 'direct_mail', 'other'
  )
);
alter table public.campaigns drop constraint if exists campaigns_list_size_chk;
alter table public.campaigns add constraint campaigns_list_size_chk check (list_size is null or list_size >= 0);

comment on column public.campaigns.campaign_type is 'Archetype: list_dial_inhouse | list_dial_outsourced | vendor_live_transfer | vendor_realtime | cold_email | paid_ads | organic | referral_partner | aged_or_web_leads | direct_mail | other';
comment on column public.campaigns.worked_by is 'Team working the leads, e.g. In-house setters (PH), Kyle''s telemarketers, Synergy telemarketers, Closers, Automation';
comment on column public.campaigns.list_source is 'List vendor / data source (geography is campaigns.market)';
comment on column public.campaigns.list_size is 'Records in the list';

-- ── Backfill campaign_type from channel ─────────────────────────────────────
update public.campaigns set campaign_type = case channel
    when 'outbound_dial'     then 'list_dial_inhouse'
    when 'ucc'               then 'list_dial_inhouse'
    when 'trigger'           then 'list_dial_inhouse'
    when 'telemarketing'     then 'list_dial_outsourced'
    when 'live_transfer'     then 'vendor_live_transfer'
    when 'aged_transfer'     then 'vendor_live_transfer'
    when 'realtime_transfer' then 'vendor_realtime'
    when 'real_time'         then 'vendor_realtime'
    when 'email'             then 'cold_email'
    when 'cold_email'        then 'cold_email'
    when 'referral'          then 'referral_partner'
    when 'google_ads'        then 'paid_ads'
    when 'social'            then 'paid_ads'
    when 'seo'               then 'organic'
    when 'aged'              then 'aged_or_web_leads'
    when 'aged_leads'        then 'aged_or_web_leads'
    when 'web_purchased'     then 'aged_or_web_leads'
    else 'other' end
where campaign_type is null;

-- ── Backfill worked_by (only where we know who works the leads) ─────────────
update public.campaigns set worked_by = case
    when channel = 'outbound_dial' then 'In-house setters (PH)'
    when channel = 'live_transfer' and partner ilike 'synergy%' then 'Synergy telemarketers'
    when channel = 'realtime_transfer' and partner ilike 'synergy%' then 'Closers'
    when channel in ('email', 'cold_email') then 'Automation'
    when channel = 'referral' then 'Closers'
  end
where worked_by is null
  and (channel in ('outbound_dial', 'email', 'cold_email', 'referral')
       or (channel in ('live_transfer', 'realtime_transfer') and partner ilike 'synergy%'));

-- ── Backfill list_source / list_size from the RECORDED Lead Machine batch ───
-- Only dial campaigns that stamped a batch_id in dial_source; nothing guessed.
update public.campaigns c set
    list_source = coalesce(c.list_source, b.batch_code || ' — ' || coalesce(b.label, b.file_name, 'Lead Machine batch')),
    list_size   = coalesce(c.list_size, b.ingested_rows)
  from public.lead_batches b
 where c.dial_source ? 'batch_id'
   and b.id::text = c.dial_source->>'batch_id'
   and (c.list_source is null or c.list_size is null);

-- ── Rebuild campaign_scorecard with the new columns (from the LIVE catalog) ──
do $$
declare
  d text;
  n text;
  old_ret constant text := 'projection_basis text, mode_mix jsonb)';
  old_rows constant text := 'coalesce(hl.n, 0) as nlines';
  old_unattr constant text := $q$select null::uuid, null, 'No campaign (unattributed)', null, null, null, 'broker', 8::numeric, null::int, 0::numeric, 'none', 0$q$;
  old_final constant text := $q$coalesce(m.j, '{}'::jsonb)$q$;
begin
  select pg_get_functiondef('public.campaign_scorecard(date,date)'::regprocedure) into d;
  if position('campaign_type text' in d) > 0 then
    raise notice 'campaign_scorecard already returns campaign_type — skipping rebuild';
    return;
  end if;
  -- every anchor must exist exactly once, or we refuse rather than half-apply
  if (length(d) - length(replace(d, old_ret, ''))) / length(old_ret) <> 1
     or (length(d) - length(replace(d, old_rows, ''))) / length(old_rows) <> 1
     or (length(d) - length(replace(d, old_unattr, ''))) / length(old_unattr) <> 1
     or (length(d) - length(replace(d, old_final, ''))) / length(old_final) <> 1 then
    raise exception 'campaign_scorecard live definition changed — anchors not found exactly once; rebuild by hand';
  end if;
  n := replace(d, old_ret,
    'projection_basis text, mode_mix jsonb, campaign_type text, worked_by text, list_source text, market text, list_size integer)');
  n := replace(n, old_rows,
    old_rows || ', c.campaign_type as ctype, c.worked_by as wby, c.list_source as lsrc, c.market as mkt, c.list_size as lsize');
  n := replace(n, old_unattr,
    old_unattr || ', null::text, null::text, null::text, null::text, null::int');
  n := replace(n, old_final,
    old_final || ', r.ctype, r.wby, r.lsrc, r.mkt, r.lsize');
  -- the return type changes, so CREATE OR REPLACE is not enough
  drop function public.campaign_scorecard(date, date);
  execute n;
end $$;

revoke all on function public.campaign_scorecard(date, date) from public, anon;
grant execute on function public.campaign_scorecard(date, date) to authenticated, service_role;
