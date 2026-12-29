-- Site Performance (/admin/site-performance) — vault config accessor.
--
-- Mirrors get_ghl_config() / get_hotprospector_config(): a SECURITY DEFINER,
-- service-role-only RPC that reads the read-only third-party keys out of the
-- Supabase vault so the site-performance edge function never hardcodes them and
-- no table stores them.
--
-- Returns ONE jsonb object keyed by secret name. A name with no vault row is
-- simply absent from the object — the edge function reports that tool as
-- "not connected" and names the secret. It returns only the fixed list below,
-- never the vault at large.
--
-- Every key is READ-ONLY at its provider:
--   GOOGLE_SERVICE_ACCOUNT  service-account JSON (GA4 Viewer + Search Console Restricted user)
--   GA4_PROPERTY_ID         numeric GA4 property id (not secret; kept here so it sits beside the key)
--   GSC_SITE_URL            optional, defaults to sc-domain:mfunding.net
--   POSTHOG_API_KEY         personal API key (phx_), read scopes only
--   POSTHOG_PROJECT_ID      numeric project id
--   POSTHOG_HOST            optional, defaults to https://us.posthog.com
--   SENTRY_AUTH_TOKEN       org token: org:read, project:read, event:read
--   SENTRY_ORG              organization slug
--   SENTRY_PROJECT          project slug (or numeric id)
--   PAGESPEED_API_KEY       optional Google API key restricted to PageSpeed Insights
--   UPTIMEROBOT_API_KEY     the Read-only API key (ur…)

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
    'UPTIMEROBOT_API_KEY'
  );
$$;

revoke all on function public.get_site_performance_config() from public, anon, authenticated;
grant execute on function public.get_site_performance_config() to service_role;
