-- Bank-statements reminders, and the clock that sends them.
--
-- Today the only automatic statements REMINDER is the GoHighLevel workflow
-- "MCA 06 - Bank Statements". The application chain sends one request and nothing
-- after it. This adds the reminder to ours, so MCA 06 can be retired later:
--   reminder 1 from two days after the request, reminder 2 from five — two at most.
-- The logic is supabase/functions/_shared/applicationStatementsSweep.ts.
--
-- EVERYTHING HERE IS ADDITIVE AND ARRIVES SWITCHED OFF:
--   1. application_statement_reminders   a new table, one row per reminder.
--   2. application_auto_emails           gains "statements_reminder": false — only
--                                        when the key is absent; an existing value
--                                        is never overwritten.
--   3. cron job                          created INACTIVE. Nothing calls the
--                                        function until someone activates it.
--
-- TO TURN THE REMINDERS ON (owner's decision, after MCA 06 is retired), both:
--   select cron.alter_job((select jobid from cron.job where jobname = 'application-statements-sweep-hourly'), active := true);
--   update public.platform_settings
--      set value = jsonb_set(value, '{statements_reminder}', 'true'::jsonb)
--    where key = 'application_auto_emails';
-- (Activating the job alone already retries FAILED statements requests, under the
-- existing statements_request switch. Neither does anything while
-- application_send_mode is "legacy".)
-- TO TURN THEM OFF AGAIN: set statements_reminder to false, or active := false.

-- ── 1. One row per reminder ──────────────────────────────────────────────────
create table if not exists public.application_statement_reminders (
  -- "<request_key>#<n>". The primary key is the lock: the row is claimed before
  -- anything is read from GoHighLevel, so two runs at once send one email.
  reminder_key    text primary key,
  request_key     text not null references public.application_statement_requests(request_key) on delete cascade,
  reminder_no     smallint not null check (reminder_no in (1, 2)),
  customer_id     uuid not null references public.customers(id) on delete cascade,
  deal_id         uuid references public.deals(id) on delete cascade,
  -- claimed       a run is working on it
  -- sent          ours went out (sent_at, sent_to_email, ghl_message_id)
  -- found_recent  an email carrying the bank link went out in the previous 24h
  --               (ours or a GoHighLevel workflow's), so this one was not sent;
  --               ghl_message_id points at THAT email
  -- skipped       not needed: statements on file, Do Not Contact, deal closed
  -- failed        something could not be read or GoHighLevel refused; retried by
  --               the next runs, three attempts at most
  state           text not null check (state in ('claimed', 'sent', 'found_recent', 'skipped', 'failed')),
  sent_to_email   text,
  ghl_contact_id  text,
  ghl_message_id  text,
  sent_at         timestamptz,
  detail          text,
  attempts        integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (request_key, reminder_no)
);

comment on table public.application_statement_reminders is
  'One row per bank-statements reminder (two at most per statements request). Written only by the application-statements-sweep edge function. sent_at is when OUR email went out; a found_recent row never has one.';

create index if not exists application_statement_reminders_deal_idx on public.application_statement_reminders (deal_id);

-- The sweep's two selects, so an hourly run with nothing due stays an index read.
create index if not exists application_statement_requests_sent_idx
  on public.application_statement_requests (sent_at) where state in ('sent', 'found_existing');
create index if not exists application_statement_requests_failed_idx
  on public.application_statement_requests (updated_at) where state = 'failed';

alter table public.application_statement_reminders enable row level security;

revoke all on table public.application_statement_reminders from public, anon, authenticated;
grant select on table public.application_statement_reminders to authenticated;
grant all    on table public.application_statement_reminders to service_role;

-- Staff read a reminder exactly when they can read its deal (the same rule as
-- application_statement_requests): the subquery runs under the reader's own
-- policies on deals, so the closer money wall holds. No write policy: the
-- service role is the only writer.
drop policy if exists application_statement_reminders_staff_select on public.application_statement_reminders;
create policy application_statement_reminders_staff_select
  on public.application_statement_reminders
  for select
  to authenticated
  using (
    exists (
      select 1
        from public.deals d
       where d.id = application_statement_reminders.deal_id
    )
  );

-- ── 2. The switch, OFF ───────────────────────────────────────────────────────
update public.platform_settings
   set value = value || '{"statements_reminder": false}'::jsonb
 where key = 'application_auto_emails'
   and jsonb_typeof(value) = 'object'
   and not (value ? 'statements_reminder');

-- ── 3. The hourly clock, INACTIVE ────────────────────────────────────────────
-- Minute 27: clear of ghl-doc-sweep-hourly (:12), which is what records a
-- signature and so creates the request this clock later reminds about.
-- schedule + alter_job run in one transaction, so the job is never active.
select cron.unschedule('application-statements-sweep-hourly')
 where exists (select 1 from cron.job where jobname = 'application-statements-sweep-hourly');

select cron.schedule(
  'application-statements-sweep-hourly',
  '27 * * * *',
  $$
  select net.http_post(
    url := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/application-statements-sweep?secret='
           || (public.get_ghl_config()->>'webhook_secret'),
    headers := jsonb_build_object('Content-Type','application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

select cron.alter_job(
  (select jobid from cron.job where jobname = 'application-statements-sweep-hourly'),
  active := false
);
