-- Product Fit — persist which Momentum product line a deal belongs on.
--
-- Written by two surfaces through the existing deals UPDATE policies (no new
-- policy, no widened read):
--   • the setter/closer pre-qualifier (STATED numbers typed on the call) —
--     closer_update_own_deals / closer_claim_unassigned_deals / processor_update_all_deals
--   • the admin deep analysis (VERIFIED numbers from the newest deal_underwriting
--     row) — "Admins manage deals" (is_ops_staff)
--
-- product_fit holds the engine's output snapshot (src/lib/productFit.ts): best line,
-- funder order, reachable range, per-gate results, the defense paragraph. It is a
-- snapshot — re-run the engine for a live answer.

alter table public.deals
  add column if not exists recommended_line text,
  add column if not exists product_fit jsonb,
  add column if not exists product_fit_at timestamptz,
  add column if not exists product_fit_source text;

alter table public.deals drop constraint if exists deals_recommended_line_check;
alter table public.deals
  add constraint deals_recommended_line_check
  check (recommended_line is null or recommended_line in ('micro', 'wc', 'bridge', 'term', 'gig', 'relief'));

alter table public.deals drop constraint if exists deals_product_fit_source_check;
alter table public.deals
  add constraint deals_product_fit_source_check
  check (product_fit_source is null or product_fit_source in ('stated', 'verified'));

comment on column public.deals.recommended_line is 'Product Fit: best Momentum line id (micro|wc|bridge|term|gig|relief) — see src/lib/productFit.ts';
comment on column public.deals.product_fit is 'Product Fit: engine output snapshot (best line, funder order, gates, defense)';
comment on column public.deals.product_fit_at is 'Product Fit: when the snapshot was saved';
comment on column public.deals.product_fit_source is 'Product Fit: stated (setter typed it) or verified (bank-statement underwriting)';
