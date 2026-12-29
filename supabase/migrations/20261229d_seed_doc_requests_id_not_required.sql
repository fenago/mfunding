-- Photo ID belongs to the Fund step — it must never read as "required, due in 24h".
--
-- Owner ruling (universal application, 2026-12-29): bank numbers, voided check
-- and photo ID belong to the Fund step and never hold up a submission. The
-- auto-seeded requests at application_sent marked the driver's license
-- required = true with a 24-hour due date, alongside the statements.
--
-- This is the LIVE definition read with pg_get_functiondef on 2026-12-29, with
-- ONE change: the 'id' row is now (due_at null, required false), the same as
-- the voided check and proof of ownership rows beside it. Bank statements stay
-- required and due in 24 hours. Nothing else is touched: same trigger, same
-- guard, same labels, same swallow-and-warn exception handler.
--
-- Applies in every application_send_mode. Existing deal_doc_requests rows are
-- NOT rewritten.
CREATE OR REPLACE FUNCTION public.seed_rail2_doc_requests()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  begin
    if NEW.status = 'application_sent'
       and OLD.status is distinct from NEW.status
       and coalesce(NEW.deal_type, 'mca') <> 'vcf'
       and not exists (select 1 from public.deal_doc_requests r where r.deal_id = NEW.id)
    then
      insert into public.deal_doc_requests
        (deal_id, customer_id, doc_type, label, status, due_at, requested_by, required)
      values
        (NEW.id, NEW.customer_id, 'bank_statement',
         'Last 4 months of business bank statements', 'requested',
         now() + interval '24 hours', null, true),
        (NEW.id, NEW.customer_id, 'id',
         'Driver''s license (photo of the front)', 'requested', null, null, false),
        (NEW.id, NEW.customer_id, 'voided_check',
         'Voided business check', 'requested', null, null, false),
        (NEW.id, NEW.customer_id, 'business_license',
         'Proof of business ownership', 'requested', null, null, false);
    end if;
  exception when others then
    raise warning 'seed_rail2_doc_requests failed for deal %: %', NEW.id, sqlerrm;
  end;
  return NEW;
end;
$function$;
