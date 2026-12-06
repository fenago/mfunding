-- ASSET-BACKED LENDING — a new Momentum product line (owner, 2026-12-06).
--
-- A LOAN product: lending language is correct for it, and MCA "not a loan" copy
-- must never be applied to it. Its only funder is 1 West, which is PRIMARY on
-- this line. Every figure below comes from the 1 West Partner Guide (filed
-- 2026-10-30, lender_documents 6626a9c3): $100K–$10M, 2–4 weeks to fund, 1–30
-- year terms, 8–14% APR, and ONE qualification band printed beneath all eight of
-- their products (minimum $100K/yr revenue, 6+ months, 550 FICO, $1,000 average
-- daily balance). Collateral types, documents and 1 West's own compensation are
-- NOT published, so nothing here records them — no commission figure is stored.
--
-- Spelling: `asset_backed` everywhere a PRODUCT is named (deal_type,
-- products_interested, lender_programs.product_type, product_requested,
-- category.products); `asset` is the product-LINE id (deals.recommended_line),
-- matching the Products page line id in src/components/admin/products/lines.ts.
--
-- Every CHECK below is the live definition (read with pg_get_constraintdef on
-- 2026-12-06) plus the one new value — nothing else in any list moves.

-- 1. deals.deal_type
alter table public.deals drop constraint if exists deals_deal_type_check;
alter table public.deals add constraint deals_deal_type_check
  check (deal_type = any (array['mca','term_loan','line_of_credit','sba','equipment_financing','vcf','asset_backed']::text[]));

-- 2. deals.products_interested (the Revenue Playbook product chips)
alter table public.deals drop constraint if exists deals_products_interested_valid;
alter table public.deals add constraint deals_products_interested_valid
  check (cardinality(products_interested) >= 1
     and products_interested <@ array['mca','term_loan','sba_loan','line_of_credit','equipment_financing','cre','debt_relief','asset_backed']::text[]);

-- 3. deals.recommended_line (Product Fit engine line ids)
alter table public.deals drop constraint if exists deals_recommended_line_check;
alter table public.deals add constraint deals_recommended_line_check
  check (recommended_line is null or recommended_line = any (array['micro','wc','bridge','term','gig','relief','asset']::text[]));

-- 4. lender_programs.product_type
alter table public.lender_programs drop constraint if exists lender_programs_product_type_check;
alter table public.lender_programs add constraint lender_programs_product_type_check
  check (product_type = any (array['mca','term_loan','line_of_credit','sba_loan','equipment_financing','invoice_factoring','real_estate_cre','asset_backed']::text[]));

-- 5. mca_applications.product_requested (the one application's product selector)
alter table public.mca_applications drop constraint if exists mca_applications_product_requested_check;
alter table public.mca_applications add constraint mca_applications_product_requested_check
  check (product_requested = any (array['mca','term_loan','line_of_credit','equipment_financing','sba_loan','asset_backed']::text[]));

-- 6. The asset the borrower says they would pledge — in their words, UNVERIFIED.
--    1 West publishes no list of acceptable collateral, so this is a question to
--    put to 1 West, never a qualification. Same row, same RLS as every other
--    application field; no new policy or grant.
alter table public.mca_applications
  add column if not exists collateral_description text;
comment on column public.mca_applications.collateral_description is
  'Asset-backed loans only: the asset the borrower says they would pledge, as stated. Unverified — 1 West publishes no collateral list; confirm with 1 West before promising anything.';

-- 7. 1 West carries asset-backed (Partner Guide). Union-safe: appended only if absent.
update public.lenders
   set category = jsonb_set(
         coalesce(category, '{}'::jsonb), '{products}',
         coalesce(category->'products', '[]'::jsonb) || '["asset_backed"]'::jsonb),
       updated_at = now()
 where id = 'e5e606c8-55dd-4490-9030-69214179a88b'
   and not coalesce(category->'products', '[]'::jsonb) ? 'asset_backed';

-- 8. 1 West asset-backed program row — guide numbers only. points_* stay NULL on
--    purpose: we are paid a share of 1 West's compensation, which is unknown.
insert into public.lender_programs (
  lender_id, product_type, is_active,
  approval_min, approval_max, term_text,
  min_credit_score, annual_revenue_required, monthly_revenue_required,
  time_in_business_months, min_daily_balance,
  cost_of_capital, time_to_approve, payment_frequency,
  important_details, notes
) values (
  'e5e606c8-55dd-4490-9030-69214179a88b', 'asset_backed', true,
  100000, 10000000, '1 – 30 years',
  550, 100000, null,
  6, 1000,
  '8–14% APR — published envelope across their lender network, not a rate to quote', '2–4 weeks to fund', 'Monthly',
  array[
    'SOURCE: 1 West Partner Guide (filed 2026-10-30) — asset-backed column: $100K–$10M, 2–4 weeks, 1–30 years, 8–14% APR.',
    '⚠ The qualification figures are 1 West''s MINIMUM band, which the guide prints ONCE beneath all eight products — not an asset-backed credit box. Ideal: $250K/yr, 2+ years, 600 FICO, $2,500 ADB. Premium: $500K/yr, 5+ years, 650 FICO, $5,000 ADB.',
    '⚠ COLLATERAL TYPES ARE NOT PUBLISHED. Do not tell a borrower any asset qualifies until 1 West confirms it.',
    '⚠ No document list is published for asset-backed, and no excluded states or industries.',
    'Pay: 50% of 1 West''s compensation for a Package, up to 25% for a Lead (owner ruling). 1 West''s own compensation is unknown — never print or forecast a commission figure.',
    'A LOAN product: lending language is correct. Never apply MCA "not a loan" copy to it.'
  ],
  'Created 2026-12-06 when Asset-Backed Lending became a Momentum line with 1 West as its only (PRIMARY) funder. Every number is from the Partner Guide; nothing is inferred.'
)
on conflict (lender_id, product_type) do nothing;
