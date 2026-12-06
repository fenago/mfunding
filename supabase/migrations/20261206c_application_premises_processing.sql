-- Fields the funders' OWN credit applications ask for that 20261206b still lacked.
-- Cross-checked field-by-field against the UCS "Merchant Application" and the
-- GoKapital "Loan Application" + "Business Debt Schedule" (2026-12-06):
--   • both: own-or-rent the location, landlord / mortgage company, landlord phone,
--     monthly rent / mortgage payment;
--   • UCS: landlord contact name, "do you own any real estate" (none/residential/
--     commercial/both);
--   • GoKapital: monthly credit-card processing volume.
-- Per-owner credit score and the debt-schedule extras (original date, interest
-- rate, collateral, current/delinquent) live inside the existing jsonb columns, so
-- they need only the comment updates below.
--
-- All nullable, no defaults — existing rows are untouched. Same RLS as the row.

alter table public.mca_applications
  add column if not exists premises_ownership text,
  add column if not exists monthly_rent_or_mortgage numeric,
  add column if not exists landlord_name text,
  add column if not exists landlord_contact_name text,
  add column if not exists landlord_phone text,
  add column if not exists real_estate_owned text,
  add column if not exists monthly_card_processing numeric;

alter table public.mca_applications drop constraint if exists mca_applications_premises_ownership_check;
alter table public.mca_applications
  add constraint mca_applications_premises_ownership_check
  check (premises_ownership is null or premises_ownership in ('own', 'rent'));

alter table public.mca_applications drop constraint if exists mca_applications_real_estate_owned_check;
alter table public.mca_applications
  add constraint mca_applications_real_estate_owned_check
  check (real_estate_owned is null or real_estate_owned in ('none', 'residential', 'commercial', 'both'));

comment on column public.mca_applications.premises_ownership is 'Business location: own | rent.';
comment on column public.mca_applications.monthly_rent_or_mortgage is 'Monthly rent or mortgage payment on the business location.';
comment on column public.mca_applications.landlord_name is 'Landlord or mortgage company.';
comment on column public.mca_applications.landlord_contact_name is 'Landlord contact person (UCS asks).';
comment on column public.mca_applications.landlord_phone is 'Landlord / mortgage company phone.';
comment on column public.mca_applications.real_estate_owned is 'Owner owns real estate: none | residential | commercial | both (UCS asks).';
comment on column public.mca_applications.monthly_card_processing is 'Monthly credit-card processing volume (GoKapital asks).';
comment on column public.mca_applications.additional_owners is
  'Co-owners beyond the primary owner: [{first,last,title,ownership_pct,ssn,dob,email,cell,home_address,home_city,home_state,home_zip,credit_score}]. SENSITIVE (ssn/dob) — same RLS as owner_ssn; never expose via a view/RPC.';
comment on column public.mca_applications.debt_schedule is
  'Business debt schedule: [{creditor,type: mca|loan|loc|lease|other,original_amount,original_date,balance,interest_rate,payment,frequency,maturity,collateral,status: current|delinquent}].';
