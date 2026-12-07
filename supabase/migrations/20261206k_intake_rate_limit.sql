-- Rate limit for the PUBLIC intake edge functions (first consumer: mca-intake).
--
-- mca-intake is verify_jwt = false and every accepted call creates a customer,
-- a deal and a GHL contact + opportunity (which fires Speed-to-Lead). Nothing
-- stopped a script from flooding the pipeline and spending GHL budget.
--
-- Table-backed sliding window, checked and recorded atomically in one RPC:
--   * 5 accepted submissions per client IP per 10 minutes
--   * 3 accepted submissions per email per hour
--   * 3 accepted submissions per phone (digits only) per hour
-- Only ACCEPTED requests are recorded, so a blocked caller's window is not
-- extended by retries. Keys are stored as sha256 hashes (no raw IP/email/phone).
-- Rows older than 1 day are pruned opportunistically inside the RPC.
--
-- Service-role only: RLS on with no policies, EXECUTE revoked from public.

create table if not exists public.intake_rate_events (
  id          bigserial primary key,
  fn          text        not null,
  key_kind    text        not null check (key_kind in ('ip', 'email', 'phone')),
  key_hash    text        not null,
  created_at  timestamptz not null default now()
);

create index if not exists intake_rate_events_lookup_idx
  on public.intake_rate_events (fn, key_kind, key_hash, created_at desc);
create index if not exists intake_rate_events_created_idx
  on public.intake_rate_events (created_at);

alter table public.intake_rate_events enable row level security;
revoke all on public.intake_rate_events from anon, authenticated;

create or replace function public.intake_rate_check(
  p_fn    text,
  p_ip    text,
  p_email text,
  p_phone text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ip    text := nullif(lower(trim(coalesce(p_ip, ''))), '');
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_phone text := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
  h_ip    text;
  h_email text;
  h_phone text;
  n       int;
begin
  -- Normalise US numbers so "+1 (555) 123-4567" and "5551234567" are one key.
  if v_phone is not null and length(v_phone) = 11 and left(v_phone, 1) = '1' then
    v_phone := substr(v_phone, 2);
  end if;

  h_ip    := case when v_ip    is not null then encode(sha256(convert_to(v_ip, 'UTF8')), 'hex') end;
  h_email := case when v_email is not null then encode(sha256(convert_to(v_email, 'UTF8')), 'hex') end;
  h_phone := case when v_phone is not null then encode(sha256(convert_to(v_phone, 'UTF8')), 'hex') end;

  -- Serialise concurrent calls for the same keys so a burst can't race past the count.
  if h_ip    is not null then perform pg_advisory_xact_lock(hashtext(p_fn || ':ip:'    || h_ip));    end if;
  if h_email is not null then perform pg_advisory_xact_lock(hashtext(p_fn || ':email:' || h_email)); end if;
  if h_phone is not null then perform pg_advisory_xact_lock(hashtext(p_fn || ':phone:' || h_phone)); end if;

  if h_ip is not null then
    select count(*) into n from public.intake_rate_events
     where fn = p_fn and key_kind = 'ip' and key_hash = h_ip
       and created_at > now() - interval '10 minutes';
    if n >= 5 then
      return jsonb_build_object('allowed', false, 'reason', 'ip', 'retry_after_seconds', 600);
    end if;
  end if;

  if h_email is not null then
    select count(*) into n from public.intake_rate_events
     where fn = p_fn and key_kind = 'email' and key_hash = h_email
       and created_at > now() - interval '1 hour';
    if n >= 3 then
      return jsonb_build_object('allowed', false, 'reason', 'email', 'retry_after_seconds', 3600);
    end if;
  end if;

  if h_phone is not null then
    select count(*) into n from public.intake_rate_events
     where fn = p_fn and key_kind = 'phone' and key_hash = h_phone
       and created_at > now() - interval '1 hour';
    if n >= 3 then
      return jsonb_build_object('allowed', false, 'reason', 'phone', 'retry_after_seconds', 3600);
    end if;
  end if;

  insert into public.intake_rate_events (fn, key_kind, key_hash)
  select p_fn, k, h from (values ('ip', h_ip), ('email', h_email), ('phone', h_phone)) v(k, h)
   where h is not null;

  -- Opportunistic prune (indexed on created_at; cheap at intake volumes).
  delete from public.intake_rate_events where created_at < now() - interval '1 day';

  return jsonb_build_object('allowed', true);
end;
$$;

revoke all on function public.intake_rate_check(text, text, text, text) from public, anon, authenticated;
grant execute on function public.intake_rate_check(text, text, text, text) to service_role;
