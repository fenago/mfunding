-- Underwriting → Product Fit, saved per run (owner request 2026-12-07).
--
-- Every underwriting run now carries the merchant checked against ALL our product
-- lines (table + recommendation + "to check"), computed ONCE by underwrite-deal from
-- the run's own metrics (src/lib/underwritingFit.ts via the generated
-- supabase/functions/_shared/productFit/ copy) and only recomputed on a re-run.
--
-- Additive + nullable: rows written before this column existed read NULL, which the
-- panel shows as "not computed for this version" — never as "nothing fits".
-- No new policy and no new grant: the column inherits deal_underwriting's existing
-- RLS (admins; closers on their own deals; processors via
-- processor_select_all_underwriting). Its content carries no commission figures and
-- no funder paper/agreement state.
alter table public.deal_underwriting
  add column if not exists product_fit jsonb;

comment on column public.deal_underwriting.product_fit is
  'Product Fit for this run (engine uwFit/v1): rows per line (fits|maybe|no, needs, merchant, note), recommendation, to_check, revenue basis. Written by underwrite-deal; see src/lib/underwritingFit.ts.';
