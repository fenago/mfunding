-- deal_application_link_status(uuid[]) — the one-link application as a SECOND
-- evidence source for list badges, in one call for a whole board.
--
-- WHY. A universal send emails the merchant a LINK; the GoHighLevel document is
-- only made when the merchant finishes the questions. Between those two moments
-- public.deal_send_evidence() — correctly — finds no document, and every list
-- that reads only public.deal_application_status() can print "never sent" about
-- an application that went out a minute ago. (The "STILL OPEN" note at the foot
-- of 20261229a.) The Revenue Playbook's Send step asks the application-link
-- function per deal; a board with hundreds of rows cannot.
--
-- WHAT IS WRONG TODAY. The boards (fefaebb2) read public.application_links
-- directly, batched. That table's row-level security shows a link exactly when
-- its APPLICATION is readable, and a closer who is not a processor can read an
-- application only on a deal they own (closer_select_own_mca_applications →
-- closer_owns_deal). But that closer can SEE unassigned deals. So for an
-- unassigned deal with a link, the direct read returns no rows and HTTP 200 —
-- the same bytes as "this deal has no link" — and the board prints "not sent"
-- about an application that is out. A refused read reading as an empty one.
-- This function answers for every deal the caller may see and says so per deal,
-- which is what lets the screen tell "no link" from "was not answered".
--
-- WHAT THIS IS
--   · ONE NEW function. Nothing existing is dropped, replaced or re-created:
--     deal_send_evidence(), deal_application_status() and their dependants are
--     untouched, and 'has_evidence' keeps its one meaning (an application
--     DOCUMENT read back out of GoHighLevel).
--   · It reports OUR OWN link record — application_links — and nothing more.
--     sent_at is the stamp our send wrote; it is not proof of delivery, and the
--     callers label it "our record". Delivery is still read back from
--     GoHighLevel only by `application-link status`, one deal at a time.
--   · Local tables only. No GoHighLevel call, so it costs nothing against the
--     daily API cap however many deals are asked about.
--
-- THE ROW CONTRACT (what lets a caller tell "no link" from "could not read")
--   At least one row comes back for EVERY deal the caller may see:
--     has_link = false  → read, and this deal has no application link
--                         (one row, every link column NULL)
--     has_link = true   → one row PER link the deal has; the caller folds them
--                         (src/lib/applicationLinkBoard.ts linkBoardFromRecords)
--   A deal with NO ROW was not answered for (not visible to the caller, or not a
--   deal) and must be shown as "could not read" — never as "no link".
--
-- WHO MAY SEE WHAT (the closer money wall is not widened)
--   · WHICH DEALS: the WHERE clause is the predicate
--     public.deal_application_status(uuid[]) carries in the live catalog (read
--     with pg_get_functiondef on 2026-12-29), word for word: ops staff and
--     processors see every deal; a closer sees their own book plus unassigned
--     deals. So this answers for exactly the deals whose application
--     sent / signed state that caller is already told.
--   · WHAT ABOUT THEM: timestamps, an open count and GoHighLevel's document id.
--     No amount, no score, no split, no token, no signing URL.
--   · sent_to_email is returned only to a caller who can read the APPLICATION
--     itself (ops, processor, or closer_owns_deal's three conditions). For a
--     closer looking at an unassigned deal it is NULL, and `emailed` still says
--     whether our record holds an email send. So the one new thing that closer
--     learns is how far a link on an unassigned deal got — the same class of
--     fact deal_application_status already gives them for the same deals.
--   · Unlike deal_application_status (executable by anon in the live catalog),
--     EXECUTE here is taken away from anon and PUBLIC.

create or replace function public.deal_application_link_status(p_deal_ids uuid[])
returns table (
  deal_id          uuid,
  has_link         boolean,
  emailed          boolean,
  sent_to_email    text,
  sent_at          timestamptz,
  expires_at       timestamptz,
  revoked_at       timestamptz,
  first_opened_at  timestamptz,
  open_count       integer,
  completed_at     timestamptz,
  document_id      text,
  created_at       timestamptz
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  select
    d.id,
    al.id is not null,
    al.sent_at is not null and al.sent_to_email is not null,
    case when who.reads_application then al.sent_to_email end,
    al.sent_at,
    al.expires_at,
    al.revoked_at,
    al.first_opened_at,
    al.open_count,
    al.completed_at,
    al.document_id,
    al.created_at
  from public.deals d
  left join lateral (
    select (
      public.is_ops_staff(auth.uid())
      or public.is_processor(auth.uid())
      or d.created_by = auth.uid()
      or d.assigned_closer_id = auth.uid()
      or d.assigned_closer_id = any (public.my_closer_ids(auth.uid()))
    ) as reads_application
  ) who on true
  left join public.application_links al on al.deal_id = d.id
  where d.id = any (p_deal_ids)
    and (
      public.is_ops_staff(auth.uid())
      or public.is_processor(auth.uid())
      or d.assigned_closer_id is null
      or d.assigned_closer_id = auth.uid()
      or d.created_by = auth.uid()
      or d.assigned_closer_id = any (public.my_closer_ids(auth.uid()))
    );
$function$;

-- New functions in this project are executable by PUBLIC, anon and authenticated
-- from the default ACL. Staff only.
revoke all on function public.deal_application_link_status(uuid[]) from public, anon;
grant execute on function public.deal_application_link_status(uuid[]) to authenticated, service_role;

comment on function public.deal_application_link_status(uuid[]) is
  'Application links (our own record) for a list of deals, in one call. At least one row for every deal the caller may see: '
  'has_link=false when the deal has none, otherwise one row per link. A deal with no row was not answered for. '
  'Same deal visibility as deal_application_status; sent_to_email only for a caller who can read the application. '
  'sent_at is our send stamp, not proof of delivery.';
