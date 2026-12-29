-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ BEFORE APPLYING — DIFF PART 1 AGAINST THE CATALOG.                       ║
-- ║                                                                          ║
-- ║ Part 1 re-creates public.get_site_performance_config(). It was written   ║
-- ║ from the text of 20261229f_site_performance_config.sql, NOT from the     ║
-- ║ live database (the author had no database access). Repo rule: recreate a ║
-- ║ function from the catalog, never from an old migration. So first run     ║
-- ║                                                                          ║
-- ║   select pg_get_functiondef('public.get_site_performance_config()'::regprocedure);
-- ║   select grantee, privilege_type from information_schema.routine_privileges
-- ║    where routine_schema = 'public' and routine_name = 'get_site_performance_config';
-- ║                                                                          ║
-- ║ and confirm the live body differs from the one below ONLY by the four    ║
-- ║ added names (BING_WEBMASTER_API_KEY, BING_SITE_URL, CLARITY_API_TOKEN,   ║
-- ║ CLARITY_PROJECT_ID). If the live function has drifted in any other way   ║
-- ║ (another name, a different search_path, a different grant), carry that   ║
-- ║ difference into this file before applying.                               ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
--
-- Site Performance — Bing Webmaster Tools + Microsoft Clarity.
--
-- Part 1: four more names on the vault allow-list.
--   BING_WEBMASTER_API_KEY  Bing Webmaster Tools → Settings → API access (read; one key per Microsoft account)
--   BING_SITE_URL           optional, defaults to https://mfunding.net/
--   CLARITY_API_TOKEN       Clarity → Settings → Data Export → Generate new API token
--   CLARITY_PROJECT_ID      optional, not secret; only used to link to the Clarity dashboard
--
-- Part 2: public.site_performance_cache — one row per tool that must not be
-- asked often. Today that is only Clarity, whose export API allows 10 calls per
-- project per DAY. The edge function's own cache lives in memory and is emptied
-- by every cold start, so it cannot protect a daily limit; this table can. It
-- holds the last good reading, the time of each call in the last 24 hours, and
-- the last refusal. No secret is stored: token_fp is 8 bytes of a SHA-256 of
-- the token, kept only so a replaced token starts a clean count.

create or replace function public.get_site_performance_config()
returns jsonb
language sql
security definer
stable
set search_path = public, vault
as $$
  select coalesce(jsonb_object_agg(s.name, s.decrypted_secret), '{}'::jsonb)
  from vault.decrypted_secrets s
  where s.name in (
    'GOOGLE_SERVICE_ACCOUNT',
    'GA4_PROPERTY_ID',
    'GSC_SITE_URL',
    'POSTHOG_API_KEY',
    'POSTHOG_PROJECT_ID',
    'POSTHOG_HOST',
    'SENTRY_AUTH_TOKEN',
    'SENTRY_ORG',
    'SENTRY_PROJECT',
    'PAGESPEED_API_KEY',
    'UPTIMEROBOT_API_KEY',
    'BING_WEBMASTER_API_KEY',
    'BING_SITE_URL',
    'CLARITY_API_TOKEN',
    'CLARITY_PROJECT_ID'
  );
$$;

revoke all on function public.get_site_performance_config() from public, anon, authenticated;
grant execute on function public.get_site_performance_config() to service_role;

create table if not exists public.site_performance_cache (
  tool          text primary key,
  token_fp      text,
  result        jsonb,
  fetched_at    timestamptz,
  attempts      timestamptz[] not null default '{}',
  last_error    jsonb,
  last_error_at timestamptz,
  updated_at    timestamptz not null default now()
);

comment on table public.site_performance_cache is
  'Site Performance: last good reading + call log for tools with a hard daily API limit (Clarity: 10/day). Written only by the site-performance edge function (service role).';

-- Service role only: RLS on, no policies, and no table privileges for browser roles.
alter table public.site_performance_cache enable row level security;
revoke all on table public.site_performance_cache from public, anon, authenticated;
grant select, insert, update on table public.site_performance_cache to service_role;
