-- Campaign attribution keys (2026-12-29)
--
-- The Campaign Scorecard counts a lead for a campaign through deals.campaign_id.
-- campaigns already carries utm_* and attribution_tag (20261229a) but nothing
-- READ them, so a campaign could only be credited through dial_tag (the
-- deals_attribute_dial_campaign trigger), a live-transfer tracking address, or the
-- one hard-coded Momentum Micro Instantly mapping.
--
-- This migration:
--   1. adds campaigns.instantly_campaign_id (the Instantly campaign UUID),
--   2. makes every attribution key resolve to AT MOST ONE campaign (partial
--      unique indexes, case-insensitive for tag and utm_campaign) — a key that
--      could name two campaigns would credit one of them at random,
--   3. adds resolve_campaign_id(), the single resolver the intake paths call.
--
-- ADDITIVE ONLY. Checked before writing: no duplicate attribution_tag /
-- utm_campaign values exist (both columns are entirely NULL today), so the
-- unique indexes cannot fail on existing data.

-- ── 1. Instantly campaign id ────────────────────────────────────────────────
alter table public.campaigns add column if not exists instantly_campaign_id text;

comment on column public.campaigns.instantly_campaign_id is
  'The Instantly campaign UUID whose replies/interested events belong to this campaign. instantly-event-hook stamps deals.campaign_id from it (only into a NULL).';

create unique index if not exists campaigns_instantly_campaign_id_uidx
  on public.campaigns (instantly_campaign_id) where instantly_campaign_id is not null;

-- ── 2. One key → one campaign ───────────────────────────────────────────────
create unique index if not exists campaigns_attribution_tag_lower_uidx
  on public.campaigns (lower(attribution_tag)) where attribution_tag is not null;

create unique index if not exists campaigns_utm_campaign_lower_uidx
  on public.campaigns (lower(utm_campaign)) where utm_campaign is not null;

comment on column public.campaigns.attribution_tag is
  'A GHL contact tag that claims a lead for this campaign (case-insensitive, unique). Read by resolve_campaign_id().';
comment on column public.campaigns.utm_campaign is
  'utm_campaign value that claims a web lead for this campaign (case-insensitive, unique). If utm_source is also set, a lead whose utm_source is known and DIFFERENT is not claimed.';

-- ── 3. The resolver ─────────────────────────────────────────────────────────
-- Match order (first hit wins):
--   1. p_instantly_campaign_id = campaigns.instantly_campaign_id
--   2. any of p_tags = campaigns.attribution_tag      (case-insensitive)
--   3. any of p_tags = campaigns.dial_tag             (case-insensitive; the same
--      key the deals_attribute_dial_campaign trigger uses, but from the tags the
--      caller actually holds rather than from lead_records)
--   4. any of p_tags = campaigns.code                 (case-insensitive; the
--      start-application form puts a campaign code first in its campaign field)
--   5. p_utm_campaign = campaigns.utm_campaign        (case-insensitive), and when
--      BOTH sides carry a utm_source they must agree
-- Returns NULL when nothing matches. Every key is unique, so no tie-breaking
-- guess is ever made inside one rule.
--
-- SECURITY DEFINER because every caller is an edge function on the service role
-- and campaigns RLS is staff-only; EXECUTE is revoked from browser roles — no
-- browser path needs it (attribution happens server-side at deal birth).
create or replace function public.resolve_campaign_id(
  p_utm_campaign text default null,
  p_utm_source text default null,
  p_tags text[] default null,
  p_instantly_campaign_id text default null
) returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_tags text[];
  v_utm text := nullif(lower(btrim(coalesce(p_utm_campaign, ''))), '');
  v_src text := nullif(lower(btrim(coalesce(p_utm_source, ''))), '');
  v_inst text := nullif(btrim(coalesce(p_instantly_campaign_id, '')), '');
begin
  select coalesce(array_agg(distinct t), '{}')
    into v_tags
    from (select nullif(lower(btrim(x)), '') t from unnest(coalesce(p_tags, '{}'::text[])) x) s
   where t is not null;

  if v_inst is not null then
    select id into v_id from public.campaigns where instantly_campaign_id = v_inst;
    if v_id is not null then return v_id; end if;
  end if;

  if cardinality(v_tags) > 0 then
    select id into v_id from public.campaigns
     where attribution_tag is not null and lower(attribution_tag) = any(v_tags)
     order by created_at desc limit 1;
    if v_id is not null then return v_id; end if;

    select id into v_id from public.campaigns
     where dial_tag is not null and lower(dial_tag) = any(v_tags)
     order by created_at desc limit 1;
    if v_id is not null then return v_id; end if;

    select id into v_id from public.campaigns
     where code is not null and lower(code) = any(v_tags)
     order by created_at desc limit 1;
    if v_id is not null then return v_id; end if;
  end if;

  if v_utm is not null then
    select id into v_id from public.campaigns
     where utm_campaign is not null and lower(utm_campaign) = v_utm
       and (utm_source is null or v_src is null or lower(utm_source) = v_src);
    if v_id is not null then return v_id; end if;
  end if;

  return null;
end;
$$;

revoke all on function public.resolve_campaign_id(text, text, text[], text) from public, anon, authenticated;
grant execute on function public.resolve_campaign_id(text, text, text[], text) to service_role;

comment on function public.resolve_campaign_id(text, text, text[], text) is
  'Campaign for an inbound lead: instantly id → attribution_tag → dial_tag → code (all from p_tags) → utm_campaign(+utm_source). NULL if none. Service role only.';
