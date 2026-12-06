-- portal-statements-in on EVERY bank statement arrival, not only on a stage move
--
-- WHY. "MCA 06 - Bank Statements (Seq A)" exits when the contact carries
-- `portal-statements-in`. Two lanes wrote it: portal/link uploads
-- (_shared/merchantDocArrived.ts) and deal-stage-sync when a deal MOVES to
-- bank_statements (commit 5000a05). Two holes remained:
--   1. Statements that arrive by EMAIL (ghl-email-doc-sweep via
--      _shared/ghlEmailDocs.ts; poll-funder-replies runMerchantPhase) never tag.
--   2. Statements that arrive while the deal is ALREADY on bank_statements cause
--      no status change, so deal-stage-sync never runs.
-- Both are "a bank_statement row landed on customer_documents", so ONE trigger
-- here covers every lane (email, staff upload, reclassification by the content
-- classifier — the email sweep inserts as 'other' and UPDATEs to bank_statement).
--
-- HOW. AFTER INSERT OR UPDATE OF document_type → pg_net → deal-stage-sync
-- {action:"statements_in", customer_id, document_id}, which resolves ALL the
-- merchant's GHL contacts (merchantIdentity) and tags the ones not already in
-- the ledger below (_shared/statementsInTag.ts). Push, not polling: ≤1 GHL call
-- per untagged contact per event, 0 once tagged.
--
-- BURSTS. One email can carry 25 statements. A per-customer 2-minute dispatch
-- claim on the ledger row sends one call per burst, not 25.
--
-- SWITCHES. Honors app.suppress_ghl_stage_sync='on' (migration 20261206f) —
-- a suppressed backfill leaves a receipt (type 'statements_in_tag',
-- actions.suppressed=true), never a silent skip.
--
-- HOLD. merchant_statements_in_tag.hold=true → never tagged (by this lane OR the
-- stage-move lane). Seeded for MF-2026-0507 (Krysbel): its emailed statements are
-- known to be another business's, filed by sender match, awaiting human review.
--
-- FAIL LOUD. Dispatch failures write a ghl_event_hook_log row (ok=false). The
-- trigger itself never fails the document insert.

create table if not exists public.merchant_statements_in_tag (
  customer_id        uuid primary key references public.customers(id) on delete cascade,
  hold               boolean not null default false,
  hold_reason        text,
  -- GHL contact ids that have successfully received portal-statements-in from
  -- the shared helper. A contact not listed gets one tag call.
  tagged_contact_ids text[] not null default '{}',
  last_tagged_at     timestamptz,
  last_dispatch_at   timestamptz,
  last_document_id   uuid,
  last_result        jsonb,
  updated_at         timestamptz not null default now()
);

comment on table public.merchant_statements_in_tag is
  'Ledger for the GHL tag portal-statements-in (MCA 06 exit gate): which merchant '
  'contacts already carry it, per-customer dispatch throttle, and a HOLD switch. '
  'Written by deal-stage-sync via _shared/statementsInTag.ts and by '
  'trg_customer_documents_statements_in. Migration 20261206j.';

alter table public.merchant_statements_in_tag enable row level security;
revoke all on public.merchant_statements_in_tag from anon, authenticated;
-- No policies: service role (edge functions) and SECURITY DEFINER triggers only.

-- MF-2026-0507 Krysbel — statements known mis-filed (another business's,
-- filed on this merchant by sender match). Do not tell GHL they are "in".
insert into public.merchant_statements_in_tag (customer_id, hold, hold_reason)
select d.customer_id, true,
       'MF-2026-0507: emailed statements are another business''s (filed by sender match) — awaiting human review'
  from public.deals d
 where d.deal_number = 'MF-2026-0507' and d.customer_id is not null
on conflict (customer_id) do update
  set hold = true, hold_reason = excluded.hold_reason, updated_at = now();

create or replace function public.customer_documents_statements_in_tag()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'vault', 'net'
as $function$
declare
  v_suppress boolean := false;
  v_claimed  uuid;
  v_secret   text;
  v_anon     text;
begin
  if NEW.document_type is distinct from 'bank_statement'::customer_document_type then
    return null;
  end if;
  -- On UPDATE only when the type just BECAME bank_statement.
  if TG_OP = 'UPDATE' and OLD.document_type is not distinct from NEW.document_type then
    return null;
  end if;
  if NEW.customer_id is null then
    return null;
  end if;

  begin
    v_suppress := coalesce(current_setting('app.suppress_ghl_stage_sync', true), '') = 'on';
  exception when others then
    v_suppress := false;
  end;
  if v_suppress then
    begin
      insert into public.ghl_event_hook_log (type, contact_id, actions, ok)
      values ('statements_in_tag', null,
              jsonb_build_object('customer_id', NEW.customer_id, 'document_id', NEW.id,
                                 'suppressed', true,
                                 'reason', 'app.suppress_ghl_stage_sync=on — portal-statements-in NOT dispatched'),
              true);
    exception when others then
      raise warning 'customer_documents_statements_in_tag: suppression receipt failed for doc %: %', NEW.id, sqlerrm;
    end;
    return null;
  end if;

  begin
    -- Per-customer burst claim: one dispatch per 2 minutes. Row-locking upsert,
    -- so concurrent inserts of one bundle serialize and only one wins.
    insert into public.merchant_statements_in_tag (customer_id, last_dispatch_at, last_document_id)
    values (NEW.customer_id, now(), NEW.id)
    on conflict (customer_id) do update
      set last_dispatch_at = now(), last_document_id = excluded.last_document_id, updated_at = now()
      where merchant_statements_in_tag.last_dispatch_at is null
         or merchant_statements_in_tag.last_dispatch_at < now() - interval '2 minutes'
    returning customer_id into v_claimed;

    if v_claimed is null then
      return null;  -- a dispatch for this merchant is already in flight
    end if;

    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'GHL_WEBHOOK_SECRET' limit 1;
    select decrypted_secret into v_anon   from vault.decrypted_secrets where name = 'SUPABASE_ANON_KEY'  limit 1;
    if v_secret is null then
      raise exception 'GHL_WEBHOOK_SECRET missing from vault';
    end if;
    perform net.http_post(
      url     := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/deal-stage-sync?secret=' || v_secret,
      headers := jsonb_build_object(
                   'Content-Type', 'application/json',
                   'Authorization', 'Bearer ' || coalesce(v_anon, '')),
      body    := jsonb_build_object('action', 'statements_in',
                                    'customer_id', NEW.customer_id,
                                    'document_id', NEW.id)
    );
  exception when others then
    -- Loud: a receipt row, not just a warning nobody reads.
    begin
      insert into public.ghl_event_hook_log (type, contact_id, actions, ok)
      values ('statements_in_tag', null,
              jsonb_build_object('customer_id', NEW.customer_id, 'document_id', NEW.id,
                                 'reason', 'dispatch FAILED in trigger: ' || sqlerrm),
              false);
    exception when others then
      raise warning 'customer_documents_statements_in_tag: dispatch AND receipt failed for doc %: %', NEW.id, sqlerrm;
    end;
  end;
  return null;  -- AFTER trigger
end;
$function$;

comment on function public.customer_documents_statements_in_tag() is
  'AFTER INSERT / UPDATE OF document_type on customer_documents: a bank_statement '
  'landed → deal-stage-sync {action:statements_in} tags every merchant GHL contact '
  'portal-statements-in (MCA 06 exit gate). 2-min per-customer burst claim; honors '
  'app.suppress_ghl_stage_sync; respects merchant_statements_in_tag.hold. 20261206j.';

drop trigger if exists trg_customer_documents_statements_in on public.customer_documents;
create trigger trg_customer_documents_statements_in
  after insert or update of document_type on public.customer_documents
  for each row execute function public.customer_documents_statements_in_tag();
