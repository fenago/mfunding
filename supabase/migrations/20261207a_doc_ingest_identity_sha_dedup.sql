-- 20261207a — merchant document ingest: content dedup, upload-field push, safety net.
--
-- 1. customer_documents.content_sha256 + customer_document_refs
--    Every emailed file was stored twice (ghl-email-doc-sweep + poll-funder-replies,
--    two dedup keys that never overlap). The customer-scoped sha256 is the one key
--    every route agrees on; customer_document_refs remembers refs whose bytes were
--    already on file so a duplicate is downloaded once, not every pass.
--    Scope is ONE customer: the same bytes on two customers is the misfiling signal
--    (Star Solar's statements on Krysbel AND Solar Wholesale) and stays visible.
--
-- 2. customers.ghl_uploads_checked_at — the safety net's recheck gate.
--
-- 3. trg_ghl_doc_completions_ingest_uploads — PUSH: the moment an application
--    signature lands (any writer: ghl-event-hook, ghl-doc-sweep, ghl-docs-status),
--    ask ingest-ghl-documents to pull the merchant's upload-field files across its
--    whole contact set AND the signed application PDF. Aneidy (MF-2026-0510) had
--    five statements sitting in her upload field for days after signing.
--    Never fails the completion write (exception → receipt row).
--
-- 4. Nightly safety net cron (ingest-ghl-documents?sweep=1) — open deals in
--    application_sent/docs_collected with ZERO live statements only. See the
--    function header + ghl-standing-consumers-ledger.

alter table public.customer_documents add column if not exists content_sha256 text;
create index if not exists customer_documents_customer_sha_idx
  on public.customer_documents (customer_id, content_sha256) where content_sha256 is not null;
comment on column public.customer_documents.content_sha256 is
  'Lower-case hex sha256 of the stored bytes. Customer-scoped dedup key shared by every ingest route (_shared/ghlDocs.ts findDocBySha).';

create table if not exists public.customer_document_refs (
  customer_id  uuid not null references public.customers(id) on delete cascade,
  external_ref text not null,
  document_id  uuid references public.customer_documents(id) on delete set null,
  source       text not null,
  created_at   timestamptz not null default now(),
  primary key (customer_id, external_ref)
);
alter table public.customer_document_refs enable row level security;
-- Service-role only (edge functions). No policies on purpose.
comment on table public.customer_document_refs is
  'External refs (GHL file ids / email attachment ids / ghl-signed:<doc>) seen for a customer whose bytes were ALREADY on file as document_id. Consulted as "already have it" by every ingester.';

alter table public.customers add column if not exists ghl_uploads_checked_at timestamptz;
comment on column public.customers.ghl_uploads_checked_at is
  'Last time ingest-ghl-documents READ every contact''s upload fields for this merchant without error. Gate for the nightly safety net.';

create or replace function public.ghl_doc_completions_ingest_uploads()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'vault', 'net'
as $function$
declare
  v_signed timestamptz;
  v_secret text;
  v_anon   text;
begin
  begin
    if NEW.customer_id is null or not public.is_application_doc_name(NEW.doc_name) then
      return null;
    end if;
    v_signed := coalesce(NEW.signed_at, NEW.completed_seen_at);
    if v_signed is null then
      return null;
    end if;
    -- UPDATE: only when the signature just appeared OR an orphaned signature was
    -- just adopted by a customer. Re-saving anything else is not news.
    if TG_OP = 'UPDATE'
       and coalesce(OLD.signed_at, OLD.completed_seen_at) is not distinct from v_signed
       and OLD.customer_id is not distinct from NEW.customer_id then
      return null;
    end if;

    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'GHL_WEBHOOK_SECRET' limit 1;
    select decrypted_secret into v_anon   from vault.decrypted_secrets where name = 'SUPABASE_ANON_KEY'  limit 1;
    if v_secret is null then
      raise exception 'GHL_WEBHOOK_SECRET missing from vault';
    end if;
    perform net.http_post(
      url     := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/ingest-ghl-documents?secret=' || v_secret,
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'Authorization', 'Bearer ' || coalesce(v_anon, '')),
      body    := jsonb_build_object('customerId', NEW.customer_id,
                                    'signedDocumentId', NEW.document_id,
                                    'signedDocName', NEW.doc_name,
                                    'signedAt', v_signed,
                                    'reason', 'app_signature'),
      timeout_milliseconds := 120000
    );
  exception when others then
    begin
      insert into public.ghl_event_hook_log (type, contact_id, actions, ok)
      values ('upload_ingest_on_signature', NEW.ghl_contact_id,
              jsonb_build_object('customer_id', NEW.customer_id, 'document_id', NEW.document_id,
                                 'reason', 'dispatch FAILED in trigger: ' || sqlerrm),
              false);
    exception when others then
      raise warning 'ghl_doc_completions_ingest_uploads: dispatch AND receipt failed for %: %', NEW.document_id, sqlerrm;
    end;
  end;
  return null;  -- AFTER trigger
end;
$function$;

drop trigger if exists trg_ghl_doc_completions_ingest_uploads on public.ghl_doc_completions;
create trigger trg_ghl_doc_completions_ingest_uploads
  after insert or update of signed_at, completed_seen_at, customer_id on public.ghl_doc_completions
  for each row execute function public.ghl_doc_completions_ingest_uploads();

-- Nightly safety net, 07:40 UTC (quiet hours; well after the ~17:33Z GHL budget reset window).
select cron.unschedule('ingest-ghl-uploads-safety-net')
 where exists (select 1 from cron.job where jobname = 'ingest-ghl-uploads-safety-net');
select cron.schedule('ingest-ghl-uploads-safety-net', '40 7 * * *', $cron$
  select net.http_post(
    url := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/ingest-ghl-documents?sweep=1&secret='
           || (select decrypted_secret from vault.decrypted_secrets where name = 'GHL_WEBHOOK_SECRET'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_ANON_KEY')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
$cron$);
