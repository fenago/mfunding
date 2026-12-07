-- 20261207a — ONE live application link per merchant.
--
-- THE PROBLEM (memory duplicate-application-documents): every send minted a NEW
-- GHL document and voided nothing, so a merchant held several live signing links
-- and signed the wrong one. Measured 2026-12-07 from a full 438-document crawl:
-- 90 merchants hold a live unsigned application, 28 hold more than one.
--
-- WHAT THE GHL API ALLOWS (probed live 2026-12-07, evidence in the commit):
--   · POST /proposals/document/send on an EXISTING document re-delivers it.
--     medium "email" re-emails the same document; the per-recipient referenceId
--     (the signing link) is unchanged across repeat sends. -> RESEND, no mint.
--   · Retiring a copy ("Move To Draft" in the UI) is PUT /proposals/document/status
--     {documentId, status:"draft"}. The route exists, but a Private Integration
--     token gets 401 "The token is not authorized for this scope." No PIT scope
--     covers it (the integration already holds all four documents_contracts
--     scopes), the official OpenAPI spec lists only list/send/templates, and the
--     workflow builder has no document action besides "Send documents & contracts".
--     -> Retirement CANNOT be done server-side. It needs a logged-in GHL user.
--
-- SO THIS MIGRATION:
--   1. application_doc_sends        — every application copy WE minted, with a
--                                     fingerprint of the data merged into it, so a
--                                     resend can tell "same application" from
--                                     "the data changed".
--   2. application_doc_retirements  — the queue of superseded unsigned copies that
--                                     must be moved to draft in GHL, plus the audit
--                                     of each one that was. Filled automatically by
--                                     triggers (no GHL calls, no polling):
--                                       · a new application copy appears in the index
--                                       · a signature is recorded
--                                       · a merchant goes Do-Not-Contact / all deals close
--                                     Closed automatically when the index sees the
--                                     copy go to draft (verified from GHL, not asserted).
--   3. application_doc_state(deal)  — what the send buttons show ("first sent Dec 4").
--   4. mark_application_doc_retired — the operator records a Move To Draft.
--
-- RULES (one definition, used by the triggers AND the cleanup):
--   · never touch a signed copy; never "Mark as Declined".
--   · merchant closed (DNC, or every deal dead/declined) -> retire every unsigned copy.
--   · a signed copy exists -> retire every unsigned copy created before the latest
--     signature or within 14 days after it (a resend after signing, e.g. Solar
--     Wholesale 12/03 -> 12/04). A copy sent >14 days after the signature is a new
--     cycle and is left to the superseded rule.
--   · otherwise -> keep the newest live copy, retire the older ones.
--   · a document whose recipient resolves to MORE THAN ONE merchant is never
--     touched (one owner / many businesses is first-class here).

-- ── 1. what we minted ────────────────────────────────────────────────────────
create table if not exists public.application_doc_sends (
  document_id   text primary key,
  customer_id   uuid references public.customers(id) on delete set null,
  deal_id       uuid references public.deals(id) on delete set null,
  contact_id    text,
  template_name text not null,
  send_mode     text,              -- prefill | partial | blank
  doc_lane      text,              -- advance | loan
  fields_hash   text,              -- sha-256 of the merged values; null = not tracked
  minted_at     timestamptz not null default now(),
  minted_by     uuid,
  minted_via    text,              -- push-application-to-ghl | send-app-link | ghl-send-application
  last_resent_at timestamptz,
  resend_count  integer not null default 0
);
create index if not exists application_doc_sends_customer_idx on public.application_doc_sends(customer_id);
alter table public.application_doc_sends enable row level security;
drop policy if exists application_doc_sends_admin_read on public.application_doc_sends;
create policy application_doc_sends_admin_read on public.application_doc_sends
  for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin','super_admin')));

-- ── 2. the retirement queue + audit ──────────────────────────────────────────
create table if not exists public.application_doc_retirements (
  document_id    text primary key,
  customer_id    uuid references public.customers(id) on delete set null,
  deal_id        uuid references public.deals(id) on delete set null,
  contact_id     text,
  doc_name       text,
  doc_created_at timestamptz,
  reason         text not null check (reason in ('superseded','signed_copy_exists','merchant_closed')),
  superseded_by  text,             -- the document kept / signed, when there is one
  status         text not null default 'pending'
                 check (status in ('pending','retired','skipped_signed','skipped_reactivated')),
  source         text,             -- which event enqueued it
  requested_at   timestamptz not null default now(),
  retired_at     timestamptz,
  retired_by     uuid,
  retired_via    text,             -- operator | ghl_ui | index_verified
  verified_at    timestamptz       -- when a GHL read showed it as draft
);
create index if not exists application_doc_retirements_pending_idx
  on public.application_doc_retirements(status) where status = 'pending';
create index if not exists application_doc_retirements_customer_idx
  on public.application_doc_retirements(customer_id);
alter table public.application_doc_retirements enable row level security;
drop policy if exists application_doc_retirements_admin_read on public.application_doc_retirements;
create policy application_doc_retirements_admin_read on public.application_doc_retirements
  for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin','super_admin')));

-- ── helpers ──────────────────────────────────────────────────────────────────
-- The ONE customer a document recipient belongs to, or NULL when it maps to none
-- or to several (ambiguous identities are never acted on).
create or replace function public.app_doc_customer_for(p_contact_id text, p_email text)
returns uuid
language sql stable security definer set search_path = public
as $$
  with hits as (
    select distinct x.customer_id
      from public.customer_ids_for_ghl(
             case when coalesce(btrim(p_contact_id),'') = '' then '{}'::text[] else array[p_contact_id] end,
             case when coalesce(btrim(p_email),'') = '' then '{}'::text[] else array[lower(btrim(p_email))] end) x
  )
  select case when (select count(*) from hits) = 1 then (select customer_id from hits) end;
$$;
revoke all on function public.app_doc_customer_for(text, text) from public, anon, authenticated;

-- Every APPLICATION document the index holds for one merchant, one row per
-- document, with the signed flag taken from BOTH evidence sources.
create or replace function public.merchant_application_docs(p_customer_id uuid)
returns table(document_id text, doc_name text, doc_status text, doc_created_at timestamptz,
              contact_id text, signed boolean, signed_at timestamptz)
language sql stable security definer set search_path = public
as $$
  with ident as (select public.merchant_ghl_identity(p_customer_id) j),
  ids as (select array(select jsonb_array_elements_text(j->'contact_ids')) cids,
                 array(select jsonb_array_elements_text(j->'emails')) ems from ident),
  r as (
    select distinct on (g.document_id) g.*
      from public.ghl_document_recipients g, ids
     where public.is_application_doc_name(g.doc_name)
       and (g.contact_id = any (ids.cids) or g.recipient_email = any (ids.ems))
     order by g.document_id, g.seen_at desc
  )
  select r.document_id, r.doc_name, r.doc_status, r.doc_created_at, r.contact_id,
         (r.doc_status = 'completed' or c.document_id is not null) as signed,
         coalesce(c.signed_at, c.completed_seen_at) as signed_at
    from r
    left join public.ghl_doc_completions c on c.document_id = r.document_id
   where public.app_doc_customer_for(r.contact_id, r.recipient_email) = p_customer_id;
$$;
revoke all on function public.merchant_application_docs(uuid) from public, anon, authenticated;

-- ── the rule, once ───────────────────────────────────────────────────────────
-- Returns the copies that SHOULD be retired for a merchant right now. Pure read.
create or replace function public.application_docs_to_retire(p_customer_id uuid)
returns table(document_id text, doc_name text, doc_created_at timestamptz, contact_id text,
              reason text, superseded_by text)
language sql stable security definer set search_path = public
as $$
  with cust as (
    select c.id,
           coalesce(c.do_not_contact, false)
           or (exists (select 1 from public.deals d where d.customer_id = c.id)
               and not exists (select 1 from public.deals d where d.customer_id = c.id
                                and d.status::text not in ('dead','declined'))) as closed
      from public.customers c where c.id = p_customer_id
  ),
  docs as (select * from public.merchant_application_docs(p_customer_id)),
  sig as (select m.document_id, m.signed_at from docs m where m.signed
           order by m.signed_at desc nulls last limit 1),
  live as (select m.* from docs m where not m.signed and m.doc_status in ('sent','viewed')),
  by_close as (
    select l.document_id as did, 'merchant_closed'::text as why, null::text as sup
      from live l, cust where cust.closed
  ),
  by_sig as (
    select l.document_id as did, 'signed_copy_exists'::text as why, sig.document_id as sup
      from live l, sig, cust
     where not cust.closed
       and (sig.signed_at is null or l.doc_created_at <= sig.signed_at + interval '14 days')
  ),
  rest as (
    select l.* from live l, cust
     where not cust.closed and l.document_id not in (select b.did from by_sig b)
  ),
  keep as (select r.document_id as did from rest r order by r.doc_created_at desc nulls last limit 1),
  by_new as (
    select r.document_id as did, 'superseded'::text as why, (select k.did from keep k) as sup
      from rest r where r.document_id <> (select k.did from keep k)
  ),
  picked as (select * from by_close union all select * from by_sig union all select * from by_new)
  select l.document_id, l.doc_name, l.doc_created_at, l.contact_id, p.why, p.sup
    from picked p join live l on l.document_id = p.did;
$$;
revoke all on function public.application_docs_to_retire(uuid) from public, anon, authenticated;

-- Queue them. Idempotent; returns how many NEW rows were queued.
create or replace function public.enqueue_application_doc_retirements(p_customer_id uuid, p_source text)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_deal uuid;
  v_n integer;
begin
  if p_customer_id is null then return 0; end if;
  select d.id into v_deal from public.deals d
   where d.customer_id = p_customer_id
   order by (d.status::text in ('dead','declined')), d.created_at desc limit 1;

  insert into public.application_doc_retirements
    (document_id, customer_id, deal_id, contact_id, doc_name, doc_created_at, reason, superseded_by, source)
  select t.document_id, p_customer_id, v_deal, t.contact_id, t.doc_name, t.doc_created_at,
         t.reason, t.superseded_by, p_source
    from public.application_docs_to_retire(p_customer_id) t
  on conflict (document_id) do update
     set status = 'pending', reason = excluded.reason, superseded_by = excluded.superseded_by,
         source = excluded.source, requested_at = now(), retired_at = null, verified_at = null
   where public.application_doc_retirements.status = 'skipped_reactivated';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.enqueue_application_doc_retirements(uuid, text) from public, anon, authenticated;

-- Record a retirement + its timeline note (shared by the operator RPC and the
-- index-verified trigger). activity_log: entity_type 'deal', interaction 'note'.
create or replace function public._application_doc_mark_retired(p_document_id text, p_via text, p_by uuid, p_verified boolean)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare r public.application_doc_retirements%rowtype;
begin
  update public.application_doc_retirements
     set status = 'retired', retired_at = coalesce(retired_at, now()), retired_by = coalesce(retired_by, p_by),
         retired_via = coalesce(retired_via, p_via),
         verified_at = case when p_verified then now() else verified_at end
   where document_id = p_document_id and status = 'pending'
  returning * into r;
  if not found then
    if p_verified then
      update public.application_doc_retirements set verified_at = now()
       where document_id = p_document_id and status = 'retired' and verified_at is null;
    end if;
    return false;
  end if;
  if r.deal_id is not null then
    insert into public.activity_log (entity_type, entity_id, interaction_type, subject, content, logged_by)
    values ('deal', r.deal_id, 'note', 'application:link-retired',
            format('Retired an old application link in VibeReach (moved to draft, so it can no longer be signed): %s sent %s. Reason: %s.%s',
                   coalesce(r.doc_name, 'application'), to_char(r.doc_created_at at time zone 'America/New_York', 'Mon DD, YYYY'),
                   case r.reason when 'superseded' then 'a newer copy was sent'
                                 when 'signed_copy_exists' then 'the merchant already signed another copy'
                                 else 'the merchant is closed / do-not-contact' end,
                   case when p_verified then ' Confirmed from VibeReach.' else '' end),
            p_by);
  end if;
  return true;
end;
$$;
revoke all on function public._application_doc_mark_retired(text, text, uuid, boolean) from public, anon, authenticated;

-- Operator: "I moved it to draft in GHL". Admin / super_admin only.
create or replace function public.mark_application_doc_retired(p_document_id text)
returns boolean
language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin','super_admin'))
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'admin only';
  end if;
  return public._application_doc_mark_retired(p_document_id, 'operator', auth.uid(), false);
end;
$$;
revoke all on function public.mark_application_doc_retired(text) from public, anon;
grant execute on function public.mark_application_doc_retired(text) to authenticated;

-- ── triggers (event-driven; zero GHL calls) ──────────────────────────────────
-- (a) a new application copy enters the index, or a copy changes status.
create or replace function public.ghl_document_recipients_retire_hook()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_cust uuid;
begin
  if not public.is_application_doc_name(new.doc_name) then return new; end if;

  if tg_op = 'UPDATE' and new.doc_status is distinct from old.doc_status then
    if new.doc_status = 'draft' then
      perform public._application_doc_mark_retired(new.document_id, 'index_verified', null, true);
    elsif new.doc_status = 'completed' then
      update public.application_doc_retirements set status = 'skipped_signed'
       where document_id = new.document_id and status = 'pending';
    elsif new.doc_status in ('sent','viewed') and old.doc_status = 'draft' then
      -- Someone re-sent a retired copy. Say so; re-evaluate below.
      update public.application_doc_retirements set status = 'skipped_reactivated'
       where document_id = new.document_id and status = 'retired';
    end if;
  end if;

  if tg_op = 'INSERT' or (new.doc_status is distinct from old.doc_status and new.doc_status in ('sent','viewed','completed')) then
    v_cust := public.app_doc_customer_for(new.contact_id, new.recipient_email);
    if v_cust is not null then
      perform public.enqueue_application_doc_retirements(v_cust, 'index:' || lower(tg_op));
    end if;
  end if;
  return new;
exception when others then
  -- A retirement hook must never break the index write it rides on.
  raise warning 'ghl_document_recipients_retire_hook: %', sqlerrm;
  return new;
end;
$$;
drop trigger if exists trg_ghl_document_recipients_retire on public.ghl_document_recipients;
create trigger trg_ghl_document_recipients_retire
  after insert or update of doc_status on public.ghl_document_recipients
  for each row execute function public.ghl_document_recipients_retire_hook();

-- (b) a signature is recorded (hook, hourly sweep, docs-status — all write here).
create or replace function public.ghl_doc_completions_retire_hook()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.customer_id is null or not public.is_application_doc_name(new.doc_name) then return new; end if;
  update public.application_doc_retirements set status = 'skipped_signed'
   where document_id = new.document_id and status = 'pending';
  perform public.enqueue_application_doc_retirements(new.customer_id, 'signature');
  return new;
exception when others then
  raise warning 'ghl_doc_completions_retire_hook: %', sqlerrm;
  return new;
end;
$$;
drop trigger if exists trg_ghl_doc_completions_retire on public.ghl_doc_completions;
create trigger trg_ghl_doc_completions_retire
  after insert or update of customer_id, signed_at on public.ghl_doc_completions
  for each row execute function public.ghl_doc_completions_retire_hook();

-- (c) the merchant closes: DNC flips on, or a deal moves to dead/declined.
create or replace function public.customers_dnc_retire_hook()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  perform public.enqueue_application_doc_retirements(new.id, 'do_not_contact');
  return new;
exception when others then
  raise warning 'customers_dnc_retire_hook: %', sqlerrm;
  return new;
end;
$$;
drop trigger if exists trg_customers_dnc_retire on public.customers;
create trigger trg_customers_dnc_retire
  after update of do_not_contact on public.customers
  for each row when (new.do_not_contact is true and old.do_not_contact is distinct from true)
  execute function public.customers_dnc_retire_hook();

create or replace function public.deals_closed_retire_hook()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.customer_id is not null then
    perform public.enqueue_application_doc_retirements(new.customer_id, 'deal_closed');
  end if;
  return new;
exception when others then
  raise warning 'deals_closed_retire_hook: %', sqlerrm;
  return new;
end;
$$;
drop trigger if exists trg_deals_closed_retire on public.deals;
create trigger trg_deals_closed_retire
  after update of status on public.deals
  for each row when (new.status::text in ('dead','declined') and old.status is distinct from new.status)
  execute function public.deals_closed_retire_hook();

-- ── 3. what the send buttons read ────────────────────────────────────────────
-- Gated like push-application-to-ghl: admin/super_admin, a processor, or the
-- closer who owns the deal.
create or replace function public.application_doc_state(p_deal_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_cust uuid;
  v_role text;
  v_current jsonb;
  v_out jsonb;
begin
  select role::text into v_role from public.profiles where id = auth.uid();
  if v_role is null or v_role not in ('closer','admin','super_admin') then
    raise exception 'staff only';
  end if;
  if v_role = 'closer' and not public.is_processor(auth.uid())
     and not public.closer_owns_deal(auth.uid(), p_deal_id) then
    raise exception 'not your deal';
  end if;

  select customer_id into v_cust from public.deals where id = p_deal_id;
  if v_cust is null then return jsonb_build_object('readable', false, 'reason', 'deal has no merchant'); end if;

  select jsonb_build_object(
           'document_id', m.document_id, 'template', m.doc_name, 'status', m.doc_status,
           'first_sent_at', m.doc_created_at,
           'last_resent_at', s.last_resent_at, 'resend_count', coalesce(s.resend_count, 0),
           'data_tracked', s.fields_hash is not null)
    into v_current
    from public.merchant_application_docs(v_cust) m
    left join public.application_doc_sends s on s.document_id = m.document_id
    left join public.application_doc_retirements r on r.document_id = m.document_id and r.status in ('pending','retired')
   where not m.signed and m.doc_status in ('sent','viewed') and r.document_id is null
   order by m.doc_created_at desc nulls last limit 1;

  select jsonb_build_object(
    'readable', true,
    'index_seen_at', (select max(seen_at) from public.ghl_document_recipients),
    'current', v_current,
    'signed', exists (select 1 from public.merchant_application_docs(v_cust) m where m.signed),
    'live_unsigned', (select count(*) from public.merchant_application_docs(v_cust) m
                       where not m.signed and m.doc_status in ('sent','viewed')),
    'pending_retire', coalesce((select jsonb_agg(jsonb_build_object(
                         'document_id', r.document_id, 'doc_name', r.doc_name,
                         'sent_at', r.doc_created_at, 'reason', r.reason) order by r.doc_created_at)
                       from public.application_doc_retirements r
                      where r.customer_id = v_cust and r.status = 'pending'), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.application_doc_state(uuid) from public, anon;
grant execute on function public.application_doc_state(uuid) to authenticated;

-- Admin worklist.
create or replace view public.application_doc_retirement_queue
with (security_invoker = true) as
select r.*, d.deal_number, c.business_name,
       'https://app.vibereach.io/v2/location/t7NmVR4WCy927j4Zon4b/payments/proposals-estimates/edit/' || r.document_id as ghl_url
  from public.application_doc_retirements r
  left join public.deals d on d.id = r.deal_id
  left join public.customers c on c.id = r.customer_id;
