-- deal_submit_overrides: a second kind — an admin confirming the statement months by hand.
--
-- Owner ruling (2026-12-29): every deal needs 4 months of business bank
-- statements before it goes to a funder, and that cannot be overridden. The
-- measure is the month count from the deal's newest underwriting run
-- (deal_underwriting.metrics->>'months_covered').
--
-- When underwriting could NOT READ the file — no run, a failed run, a run that
-- read nothing, files it could not open — the count is unknown, not zero. Then,
-- and only then, an admin may record the count they checked by hand:
--
--   kind             = 'statement_months_confirmed'
--   confirmed_months = the months they counted (1..120)
--   by_name, reason  = who, and what they looked at (both already NOT NULL)
--
-- This is NOT an override of the 4-month rule: a hand-confirmed 3 is refused
-- exactly like a read 3, and a readable count is never overruled by a row here
-- (supabase/functions/_shared/submitGates.ts decides; this table only records).
--
-- RLS is unchanged: insert-only, admin / super_admin, as themselves.
alter table public.deal_submit_overrides
  add column if not exists confirmed_months integer;

alter table public.deal_submit_overrides
  drop constraint if exists deal_submit_overrides_kind_check;
alter table public.deal_submit_overrides
  add constraint deal_submit_overrides_kind_check
  check (kind in ('product_fit_not_a_fit', 'statement_months_confirmed'));

-- The count is carried by exactly the kind that means it.
alter table public.deal_submit_overrides
  drop constraint if exists deal_submit_overrides_confirmed_months_check;
alter table public.deal_submit_overrides
  add constraint deal_submit_overrides_confirmed_months_check
  check (
    (kind = 'statement_months_confirmed' and confirmed_months is not null and confirmed_months between 1 and 120)
    or (kind <> 'statement_months_confirmed' and confirmed_months is null)
  );

comment on column public.deal_submit_overrides.confirmed_months is
  'kind = statement_months_confirmed only: the months of business bank statements an admin counted by hand '
  'because underwriting could not read the file. Never overrules a readable count.';
