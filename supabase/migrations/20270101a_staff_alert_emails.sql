-- Staff alert EMAILS. In-app cards (processor_notifications) only reach someone who
-- has the app open: on 2026-12-31 a merchant's three bank statements raised a card
-- at 2:40 AM and nobody had read it 36 hours later. And a missed call from a number
-- with no deal raised nothing at all.
--
-- One outbox, two writers:
--   * the trigger below mirrors merchant actions from processor_notifications
--   * ghl-event-hook inserts missed inbound calls (deal or no deal)
-- One reader: the staff-alert-email function, which sends and records the result.
-- Funder replies are NOT mirrored: poll-funder-replies already emails those.

create table if not exists public.staff_alert_outbox (
  id              uuid primary key default gen_random_uuid(),
  dedupe_key      text not null unique,
  kind            text not null check (kind in ('documents','merchant_signed','merchant_reply','missed_call')),
  notification_id uuid references public.processor_notifications(id) on delete cascade,
  deal_id         uuid references public.deals(id) on delete cascade,
  customer_id     uuid references public.customers(id) on delete cascade,
  ghl_contact_id  text,
  title           text not null,
  detail          text,
  event_at        timestamptz not null,
  due_at          timestamptz not null default now(),
  status          text not null default 'pending' check (status in ('pending','sending','sent','skipped','failed')),
  attempts        integer not null default 0,
  claimed_at      timestamptz,
  sent_at         timestamptz,
  ghl_message_id  text,
  last_error      text,
  created_at      timestamptz not null default now()
);
create index if not exists staff_alert_outbox_due on public.staff_alert_outbox (due_at) where status in ('pending','sending');

alter table public.staff_alert_outbox enable row level security;
revoke all on public.staff_alert_outbox from anon, authenticated;
grant select on public.staff_alert_outbox to authenticated;
grant all on public.staff_alert_outbox to service_role;
drop policy if exists staff_alert_outbox_ops_read on public.staff_alert_outbox;
create policy staff_alert_outbox_ops_read on public.staff_alert_outbox
  for select to authenticated using (public.is_ops_staff(auth.uid()));

-- Recipients live in settings, never in code. Ships OFF with nobody on it.
insert into public.platform_settings (key, value)
values ('staff_alert_emails', '{"enabled": false, "to": null, "cc": []}'::jsonb)
on conflict (key) do nothing;

create or replace function public.tg_staff_alert_from_notification()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.kind not in ('documents','merchant_signed','merchant_reply') then return null; end if;
  -- A backfill of old events: nothing to announce.
  if new.event_at < now() - interval '24 hours' then return null; end if;
  -- Staff did it themselves. A merchant uploading in the portal is an actor too
  -- (role 'user'), and that one IS news.
  if exists (select 1 from public.profiles p where p.id = new.actor_id and p.role::text <> 'user') then return null; end if;

  insert into public.staff_alert_outbox as o
    (dedupe_key, kind, notification_id, deal_id, customer_id, title, detail, event_at, due_at)
  values ('ntf:' || new.id::text, new.kind, new.id, new.deal_id, new.customer_id, new.title, new.detail,
          new.event_at,
          -- Documents land in bursts; wait so one email carries the whole batch.
          now() + case when new.kind = 'documents' then interval '3 minutes' else interval '0' end)
  on conflict (dedupe_key) do update
    -- More files joined a batch already emailed: send the fuller list once more.
    set status = 'pending', attempts = 0, due_at = now() + interval '3 minutes'
    where o.kind = 'documents' and o.status in ('sent','skipped');
  return null;
exception when others then
  -- An alert must never roll back the document or reply that caused it.
  raise warning 'staff alert not queued for notification %: %', new.id, sqlerrm;
  return null;
end $$;

drop trigger if exists staff_alert_from_notification on public.processor_notifications;
create trigger staff_alert_from_notification
  after insert or update of event_count on public.processor_notifications
  for each row execute function public.tg_staff_alert_from_notification();

-- Claim atomically so overlapping runs cannot email the same alert twice. A row
-- stuck in 'sending' for 10 minutes belongs to a run that died, and is retried.
create or replace function public.claim_staff_alerts(p_limit integer default 25)
returns setof public.staff_alert_outbox language sql security definer set search_path to 'public' as $$
  update public.staff_alert_outbox o
     set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
   where o.id in (
     select id from public.staff_alert_outbox
      where (status = 'pending' and due_at <= now())
         or (status = 'sending' and claimed_at < now() - interval '10 minutes')
      order by event_at
      limit p_limit
      for update skip locked)
  returning o.*;
$$;
revoke all on function public.claim_staff_alerts(integer) from public, anon, authenticated;
grant execute on function public.claim_staff_alerts(integer) to service_role;
revoke all on function public.tg_staff_alert_from_notification() from public, anon, authenticated;

-- Reads only our own table, and calls the function only when something is due.
-- No GoHighLevel traffic while idle.
select cron.schedule('staff-alert-email-2min', '*/2 * * * *', $cron$
  select net.http_post(
    url := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/staff-alert-email?secret='
           || (public.get_ghl_config()->>'webhook_secret'),
    headers := jsonb_build_object('Content-Type','application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (select 1 from public.staff_alert_outbox
                 where (status = 'pending' and due_at <= now())
                    or (status = 'sending' and claimed_at < now() - interval '10 minutes'));
$cron$);
