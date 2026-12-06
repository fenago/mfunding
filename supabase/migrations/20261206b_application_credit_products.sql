-- Credit-product fields on the ONE application record (owner: "add the missing
-- fields to our application for term loans").
--
-- Design (owner-approved): one mca_applications row, one form, a "Product requested"
-- selector at the top. The MCA fields stay the core and are unchanged; every column
-- below is NULLABLE and adds NO default that touches an existing row, except
-- product_requested, whose default 'mca' is exactly what every existing row already
-- is (81 rows, all MCA applications). The table keeps its name — push-application-
-- to-ghl, underwrite-deal, deal-assistant and five src/lib readers select from it.
--
-- PROTECTION OF THE NEW SENSITIVE DATA. additional_owners carries SSN + DOB for
-- co-owners. The primary owner's SSN (owner_ssn) is plain text guarded only by this
-- table's RLS (ops_all / processor_* / closer_*_own via closer_owns_deal) — there is
-- no encryption or masking RPC over it. A jsonb column on the SAME row is covered by
-- the SAME policies with no new policy and no widened grant, so co-owner SSNs get
-- exactly the primary owner's protection — never weaker. No view or RPC is added
-- that exposes either.
--
-- SIGNATURE TRUTH IS NOT DUPLICATED HERE. "Signed within 30 days" (UCS) is already
-- recorded by customer_application_signatures.app_signed_at and
-- ghl_doc_completions.signed_at (read back from GHL). No application_signed_at
-- column is added — a second copy would drift from the system of record.

alter table public.mca_applications
  add column if not exists product_requested text not null default 'mca',
  add column if not exists additional_owners jsonb,
  add column if not exists owner_us_citizen boolean,
  add column if not exists credit_score_self_reported integer,
  add column if not exists prior_defaults boolean,
  add column if not exists prior_defaults_details text,
  add column if not exists net_income_annual numeric,
  add column if not exists debt_schedule jsonb,
  add column if not exists equipment jsonb,
  add column if not exists purchase_details jsonb;

-- Values are lender_programs.product_type verbatim, so a recipe can join on them.
alter table public.mca_applications drop constraint if exists mca_applications_product_requested_check;
alter table public.mca_applications
  add constraint mca_applications_product_requested_check
  check (product_requested in ('mca', 'term_loan', 'line_of_credit', 'equipment_financing', 'sba_loan'));

alter table public.mca_applications drop constraint if exists mca_applications_credit_score_check;
alter table public.mca_applications
  add constraint mca_applications_credit_score_check
  check (credit_score_self_reported is null or credit_score_self_reported between 300 and 850);

alter table public.mca_applications drop constraint if exists mca_applications_json_shapes_check;
alter table public.mca_applications
  add constraint mca_applications_json_shapes_check
  check (
    (additional_owners is null or jsonb_typeof(additional_owners) = 'array') and
    (debt_schedule     is null or jsonb_typeof(debt_schedule)     = 'array') and
    (equipment         is null or jsonb_typeof(equipment)         = 'object') and
    (purchase_details  is null or jsonb_typeof(purchase_details)  = 'object')
  );

comment on column public.mca_applications.product_requested is
  'Product the merchant is applying for: mca | term_loan | line_of_credit | equipment_financing | sba_loan (= lender_programs.product_type). Credit sections of the form show only when not mca.';
comment on column public.mca_applications.additional_owners is
  'Co-owners beyond the primary owner: [{first,last,title,ownership_pct,ssn,dob,email,cell,home_address,home_city,home_state,home_zip}]. SENSITIVE (ssn/dob) — same RLS as owner_ssn; never expose via a view/RPC.';
comment on column public.mca_applications.owner_us_citizen is 'Primary owner is a US citizen (SBA eligibility).';
comment on column public.mca_applications.credit_score_self_reported is 'Owner''s self-reported FICO (300-850). Stated, not pulled.';
comment on column public.mca_applications.prior_defaults is 'Owner/business has defaulted on a loan or advance before.';
comment on column public.mca_applications.prior_defaults_details is 'Explanation of prior defaults.';
comment on column public.mca_applications.net_income_annual is 'Business net income, last full year (credit products).';
comment on column public.mca_applications.debt_schedule is
  'Business debt schedule: [{creditor,type: mca|loan|loc|lease|other,original_amount,balance,payment,frequency,maturity}].';
comment on column public.mca_applications.equipment is
  'Equipment financing: {description,vendor,cost,new_or_used,private_party_sale}.';
comment on column public.mca_applications.purchase_details is
  'SBA purchase: {what: business|real_estate, price, description}.';

-- New document types for credit-product stips. Enum additions are append-only and
-- touch no row. None of these advance a deal: customer_documents_advance_stage acts
-- ONLY on bank_statement (verified against the live definition 2026-12-06).
alter type public.customer_document_type add value if not exists 'pnl';
alter type public.customer_document_type add value if not exists 'balance_sheet';
alter type public.customer_document_type add value if not exists 'debt_schedule';
alter type public.customer_document_type add value if not exists 'personal_financial_statement';
alter type public.customer_document_type add value if not exists 'personal_tax_return';
alter type public.customer_document_type add value if not exists 'equipment_invoice';
alter type public.customer_document_type add value if not exists 'credit_report';
alter type public.customer_document_type add value if not exists 'mca_contract';
alter type public.customer_document_type add value if not exists 'ar_aging';
alter type public.customer_document_type add value if not exists 'processing_statement';
