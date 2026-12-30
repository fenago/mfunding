-- Universal application — package 1: STORAGE ONLY (owner decision 2026-12-29).
--
-- One application for five products, sent to the merchant as one link. This file
-- adds the places that switch-over will write to. It is purely additive: no
-- existing column, policy, function or trigger is changed, and nothing that runs
-- today reads any object created here.
--
--   1. mca_applications      six new NULLABLE columns, no defaults (no row rewrite)
--   2. application_links     one row per link handed to a merchant
--   3. deal_submit_overrides who overrode a submit-time block, and why
--   4. platform_settings     application_send_mode = "legacy"
--
-- DELIBERATELY NOT IN THIS FILE
--   • public.deal_send_evidence(uuid[]) is NOT changed. See the note at the foot.
--   • public.seed_rail2_doc_requests() and every trigger are untouched.
--
-- WHO WRITES WHAT
--   • application_links is written ONLY by edge functions with the service role
--     (create link, stamp sent/opened/completed, revoke). The public application
--     page never touches the table: it calls a service-role edge function. There
--     is NO anon policy, NO anon grant, and NO client INSERT/UPDATE/DELETE policy.
--   • deal_submit_overrides is insert-only for admin / super_admin, and only as
--     themselves. No UPDATE, no DELETE: an override is a record, not a setting.
--
-- VISIBILITY (nothing is widened)
--   • A link is visible exactly when its application is: the policy looks the
--     parent row up through mca_applications' OWN row-level security, so ops see
--     all, processors see all, and a closer sees only links on applications of
--     deals they own. If the application rule changes, this follows it.
--   • An override is visible exactly when its deal is, by the same construction
--     over deals (closer money wall: own book + unassigned).

-- ---------------------------------------------------------------------------
-- 1. mca_applications — new nullable columns
-- ---------------------------------------------------------------------------
alter table public.mca_applications
  add column if not exists funding_timeline           text,
  add column if not exists time_in_business_months    integer,
  add column if not exists bitty_industry             text,
  add column if not exists business_checking_account  boolean,
  add column if not exists product_confirmed_at       timestamptz,
  add column if not exists merchant_completed_at      timestamptz;

comment on column public.mca_applications.product_confirmed_at is
  'When a product was actually CHOSEN. product_requested defaults to ''mca'', so '
  'on its own it cannot tell "chose an advance" from "never chose". NULL = never chosen.';
comment on column public.mca_applications.merchant_completed_at is
  'When the merchant finished the application through an application link. '
  'NULL = not completed by the merchant (staff-keyed rows stay NULL).';
comment on column public.mca_applications.bitty_industry is
  'Industry in the funder''s own option list (Bitty Advance), kept apart from the free-text industry column.';

-- ---------------------------------------------------------------------------
-- 2. application_links
-- ---------------------------------------------------------------------------
create table if not exists public.application_links (
  id               uuid primary key default gen_random_uuid(),
  application_id   uuid not null references public.mca_applications (id) on delete cascade,
  deal_id          uuid references public.deals (id) on delete cascade,
  customer_id      uuid references public.customers (id) on delete set null,
  created_by       uuid,
  sent_to_email    text,
  sent_at          timestamptz,
  expires_at       timestamptz not null,
  revoked_at       timestamptz,
  first_opened_at  timestamptz,
  open_count       integer not null default 0,
  completed_at     timestamptz,
  document_id      text,
  created_at       timestamptz not null default now()
);

create index if not exists application_links_application_id_idx
  on public.application_links (application_id);
create index if not exists application_links_deal_id_idx
  on public.application_links (deal_id);

alter table public.application_links enable row level security;

-- New tables in this project inherit full table privileges for anon and
-- authenticated from the schema's default ACL. RLS would already return nothing,
-- but the public page must have no path to this table at all, so the grants go too.
revoke all on table public.application_links from public, anon, authenticated;
grant select on table public.application_links to authenticated;
grant all    on table public.application_links to service_role;

drop policy if exists application_links_staff_select on public.application_links;
create policy application_links_staff_select
  on public.application_links
  for select
  to authenticated
  using (
    exists (
      select 1
        from public.mca_applications a
       where a.id = application_links.application_id
    )
  );

comment on table public.application_links is
  'One row per application link handed to a merchant. Service-role writes only; '
  'no anon access. Staff read a link exactly when they can read its application.';

-- ---------------------------------------------------------------------------
-- 3. deal_submit_overrides
-- ---------------------------------------------------------------------------
create table if not exists public.deal_submit_overrides (
  id          uuid primary key default gen_random_uuid(),
  deal_id     uuid not null references public.deals (id) on delete cascade,
  lender_id   uuid references public.lenders (id) on delete set null,
  kind        text not null check (kind in ('product_fit_not_a_fit')),
  by_user     uuid not null,
  by_name     text not null check (btrim(by_name) <> ''),
  reason      text not null check (btrim(reason) <> ''),
  created_at  timestamptz not null default now()
);

create index if not exists deal_submit_overrides_deal_id_idx
  on public.deal_submit_overrides (deal_id);

alter table public.deal_submit_overrides enable row level security;

revoke all on table public.deal_submit_overrides from public, anon, authenticated;
grant select, insert on table public.deal_submit_overrides to authenticated;
grant all            on table public.deal_submit_overrides to service_role;

drop policy if exists deal_submit_overrides_staff_select on public.deal_submit_overrides;
create policy deal_submit_overrides_staff_select
  on public.deal_submit_overrides
  for select
  to authenticated
  using (
    exists (
      select 1
        from public.deals d
       where d.id = deal_submit_overrides.deal_id
    )
  );

drop policy if exists deal_submit_overrides_admin_insert on public.deal_submit_overrides;
create policy deal_submit_overrides_admin_insert
  on public.deal_submit_overrides
  for insert
  to authenticated
  with check (
    (select public.is_admin_or_super((select auth.uid())))
    and by_user = (select auth.uid())
  );

comment on table public.deal_submit_overrides is
  'A named person overriding a submit-time block, with their reason. Insert-only '
  'for admin / super_admin as themselves; never updated or deleted by a client.';

-- ---------------------------------------------------------------------------
-- 4. platform_settings — application_send_mode
-- ---------------------------------------------------------------------------
-- value is jsonb, so the mode is the JSON string "legacy".
-- Allowed later: "legacy" | "both" | "universal". Nothing reads this key yet.
-- NOTE: platform_settings is readable by anyone (policy "Anyone reads platform
-- settings"), so this mode is visible to the public site. It is not a secret.
insert into public.platform_settings (key, value)
values ('application_send_mode', '"legacy"'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- NOT DONE HERE: deal_send_evidence(uuid[])
-- ---------------------------------------------------------------------------
-- The brief asked for application_links.sent_at to count as evidence that an
-- application was sent, ONLY IF that could be done additively. It cannot, so the
-- function is left exactly as it is in the live catalog:
--
--   • 'has_evidence' today means one thing: an application document was READ BACK
--     out of GHL (ghl_document_recipients). application_links.sent_at is a stamp
--     we write ourselves. Counting it would turn our own claim into the evidence
--     for that claim — the thing this function exists to prevent.
--   • The verdict is not only displayed. stage_evidence_dryrun() and the
--     stage-advance rule treat 'has_evidence' as grounds to advance a deal and
--     pair it with a GHL document date; application_claims_vs_evidence() and
--     deal_application_status() pass evidence_docs through as a document count.
--     A link-based 'has_evidence' would arrive with 0 documents and no date.
--   • The smaller edit — folding sent_at into the existing sent_signal — is worse:
--     a link send would read 'unknown_stale' until the next complete crawl and
--     'never_sent' after it, because a crawl of GHL documents can never contain
--     a link.
--
-- What has to be decided before application_send_mode leaves "legacy":
--   (a) what the read-back for a link send IS (the delivered GHL message carrying
--       the link, or the server-recorded first_opened_at — a merchant event, not
--       a staff stamp);
--   (b) how the function reports it: a new output column naming the source
--       changes the return type, which means DROP + CREATE and re-creating the
--       three dependants (deal_application_status, application_claims_vs_evidence,
--       stage_evidence_dryrun) from pg_get_functiondef — never from this repo's
--       migration text.
--
-- ---------------------------------------------------------------------------
-- DECIDED 2026-12-29 (comment only — this adds no SQL; nothing to apply)
-- ---------------------------------------------------------------------------
--   (a) The read-back for a link send is GoHighLevel's EMAIL RECORD for the
--       message that carried the link: application_links.ghl_message_id
--       (20261229c) is read back by the application-link function's `status`
--       action and reported as delivery confirmed / unconfirmed / failed /
--       unreadable. first_opened_at and completed_at are shown beside it as what
--       our merchant page recorded. sent_at is shown as OUR send record and is
--       never called proof of delivery.
--   (b) deal_send_evidence() is NOT changed. 'has_evidence' keeps its one
--       meaning (an application document read back out of GoHighLevel), so the
--       three dependants and the stage-advance rule are untouched. A link send
--       is reported as its OWN evidence line, next to the document verdict and
--       never folded into it: the Revenue Playbook's Send step reads
--       `application-link status` (src/lib/applicationLinkEvidence.ts) and may
--       say "no document was ever sent" only when the document read is complete
--       and empty AND the link read came back saying there is no link. A link
--       read that failed is shown as "could not be read".
--   Once the merchant finishes the questions GoHighLevel holds a real document
--   (MCA V3 / Loan V2 — both match is_application_doc_name), and
--   deal_send_evidence reports it like any other.
--   STILL OPEN: surfaces that read ONLY deal_application_status (list badges)
--   do not see a link send during the window between the send and the merchant
--   finishing. They need the same second read before the mode leaves "legacy".
