-- Application chain — the two automatic emails, their kill switches, and the
-- record of a statements request.
--
-- 1. platform_settings.application_auto_emails = {"start_link": true, "statements_request": true}
--      start_link          the email carrying the application link, sent right
--                          after a visitor submits the public start form.
--      statements_request  the bank-statements request after a signed application.
--    Read by _shared/applicationAutoEmails.ts. A switch that is missing, not a
--    boolean, or unreadable is OFF: nothing is sent on a setting we cannot read.
--    The statements request is ALSO off while application_send_mode is "legacy".
--
-- 2. application_links.handoff — set when the start form was a partner hand-off
--    page ("1west" | "giggle"): the visitor is applying on the partner's site, so
--    the record is made and NO application-link email is sent.
--
-- 3. application_statement_requests — one row per signed application (keyed by
--    the deal), claimed BEFORE anything is sent so a webhook that fires twice and
--    a sweep that also sees the signature cannot both email the merchant.
--      sent            we sent the request; ghl_message_id is GoHighLevel's id
--      found_existing  an email carrying this merchant's bank link had ALREADY
--                      gone out since the signature (GoHighLevel's own workflow,
--                      or a staff send) — recorded, nothing further sent
--      skipped         deliberately not sent (statements already on file, Do Not
--                      Contact) — `detail` says which
--      failed          could not be sent or could not be checked — `detail` says
--                      why, in GoHighLevel's words where it gave any
--      claimed         in flight
--    `ghl_message_id` uses the same prefixes as application_links.ghl_message_id
--    (emsg:<email record id> | msg:<conversation message id>); delivery is read
--    back from GoHighLevel by application-link `status`, never from this row.
--
-- Additive only. Service-role writes; staff read a row exactly when they can read
-- its deal; no anon access.

insert into public.platform_settings (key, value)
values ('application_auto_emails', '{"start_link": true, "statements_request": true}'::jsonb)
on conflict (key) do nothing;

alter table public.application_links
  add column if not exists handoff text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'application_links_handoff_check'
       and conrelid = 'public.application_links'::regclass
  ) then
    alter table public.application_links
      add constraint application_links_handoff_check
      check (handoff is null or handoff in ('1west', 'giggle'));
  end if;
end $$;

comment on column public.application_links.handoff is
  'Partner hand-off start (1west | giggle): the visitor continues on the partner''s site, so no application-link email is sent. NULL = our own application.';

create table if not exists public.application_statement_requests (
  request_key     text primary key,
  customer_id     uuid not null references public.customers (id) on delete cascade,
  deal_id         uuid references public.deals (id) on delete cascade,
  document_id     text,
  doc_name        text,
  signed_at       timestamptz,
  state           text not null default 'claimed'
                    check (state in ('claimed', 'sent', 'found_existing', 'skipped', 'failed')),
  source          text check (source is null or source in ('edge', 'ghl_existing')),
  sent_to_email   text,
  ghl_contact_id  text,
  ghl_message_id  text,
  sent_at         timestamptz,
  detail          text,
  via             text,
  attempts        integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists application_statement_requests_deal_id_idx
  on public.application_statement_requests (deal_id);
create index if not exists application_statement_requests_customer_id_idx
  on public.application_statement_requests (customer_id);

alter table public.application_statement_requests enable row level security;

revoke all on table public.application_statement_requests from public, anon, authenticated;
grant select on table public.application_statement_requests to authenticated;
grant all    on table public.application_statement_requests to service_role;

drop policy if exists application_statement_requests_staff_select on public.application_statement_requests;
create policy application_statement_requests_staff_select
  on public.application_statement_requests
  for select
  to authenticated
  using (
    exists (
      select 1
        from public.deals d
       where d.id = application_statement_requests.deal_id
    )
  );

comment on table public.application_statement_requests is
  'One row per signed application (request_key = deal:<deal id>, or customer:<id> when no deal resolves): the bank-statements request that followed the signature. '
  'Claimed before any send, so two detectors cannot both email. state says what happened; delivery is read back from GoHighLevel via ghl_message_id, never asserted from this row. '
  'Service-role writes only; no anon access.';
