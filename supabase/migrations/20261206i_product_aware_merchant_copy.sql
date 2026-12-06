-- Product-aware merchant portal copy
--
-- merchant_notice_copy(kind, deal_type, ...) ignored the deal's PRODUCTS: every
-- renewal notice said "your current advance" / "additional working capital",
-- including on deals whose products are loan lines (term, LOC, equipment, SBA,
-- asset-backed, CRE). MCA = purchase of future receivables — its words stay;
-- a loan product is not an advance either, so it gets lending-neutral words.
--
--   merchant_copy_line(deal_type, products) →
--     'advance'  products contain mca and no loan line (or products unknown and deal_type mca)
--     'loan'     products are loan lines only
--     'neutral'  mixed, debt_relief, vcf, anything else
--
-- Only the 'renewal' kind carried product words; every other kind was already
-- neutral ("funding", "funding partners", "your file") and is unchanged.
-- An MCA is never called a loan in any branch.
--
-- Signature change: p_products text[] DEFAULT NULL added. Adding a defaulted
-- param via CREATE OR REPLACE would leave the 4-arg version as an OVERLOAD and
-- every 4-arg call would fail "function is not unique", so the old one is
-- dropped and recreated in the same transaction (plpgsql callers hold no
-- dependency; their 4-arg calls resolve to the new default). Bodies are from
-- pg_get_functiondef on 2026-12-06. deals_merchant_notify now passes
-- NEW.products_interested; the doc/submission/signature callers keep 4 args
-- (their kinds are product-neutral).
--
-- Also mirrored in supabase/functions/notify-merchant (email half).

begin;

create or replace function public.merchant_copy_line(p_deal_type text, p_products text[])
returns text
language sql
immutable
as $fn$
  select case
    when p_products is null or cardinality(p_products) = 0 then
      case when coalesce(p_deal_type, 'mca') = 'mca' then 'advance' else 'neutral' end
    when 'mca' = any(p_products)
         and not (p_products && array['term_loan','sba_loan','line_of_credit','equipment_financing','asset_backed','cre']::text[])
         and not ('debt_relief' = any(p_products))
      then 'advance'
    when p_products <@ array['term_loan','sba_loan','line_of_credit','equipment_financing','asset_backed','cre']::text[]
      then 'loan'
    else 'neutral'
  end
$fn$;

comment on function public.merchant_copy_line(text, text[]) is
  'Which vocabulary merchant copy may use for a deal: advance (MCA only) / loan (loan lines only) / neutral. 20261206i.';

drop function public.merchant_notice_copy(text, text, text, text);

create function public.merchant_notice_copy(p_kind text, p_deal_type text, p_arg1 text DEFAULT NULL::text, p_arg2 text DEFAULT NULL::text, p_products text[] DEFAULT NULL::text[])
 RETURNS TABLE(title text, body text)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select * from (values (
    case p_kind
      when 'stage' then (case p_arg1
        when 'application' then 'Your application is ready'
        when 'documents'   then 'Time to upload your documents'
        when 'in_review'   then 'Your file is with our funding partners'
        when 'funded'      then E'You’re funded \U0001F389'
        when 'positions'    then 'We’re reviewing your positions'
        when 'relief_plan'  then 'Your relief plan is underway'
        when 'agreement'    then 'Your agreement is ready to sign'
        when 'in_process'   then 'We’re working your file'
        when 'restructured' then 'Your positions have been restructured'
        else 'An update on your file'
      end)
      when 'doc_requested'       then 'A document was requested'
      when 'doc_approved'        then 'A document was approved'
      when 'doc_rejected'        then 'A document needs another look'
      when 'offer'               then 'You have an offer to review'
      when 'signature_requested' then 'A document is ready to sign'
      when 'signature_signed'    then 'Thanks for signing'
      when 'renewal' then (case p_arg1
        when '40'  then 'You may qualify for additional capital'
        when '60'  then 'Renewal options typically improve from here'
        when '75'  then 'Often the best time to renew'
        when '100' then E'You’re paid in full — congratulations'
        else 'You may qualify for additional capital'
      end)
      else 'An update on your file'
    end,
    case p_kind
      when 'stage' then (case p_arg1
        when 'application' then 'Please complete and sign your application so we can start matching you with funding partners. It only takes about 5 minutes.'
        when 'documents'   then 'Upload your most recent business bank statements and a few quick items so our funding partners can review your file. The sooner these come in, the sooner you can see offers.'
        when 'in_review'   then 'Your file is in front of our funding partners now. They typically respond within 24 to 48 hours, so a quiet day or two is completely normal.'
        when 'funded'      then 'Your funding is on the way to your account. Funds usually arrive within one business day. Congratulations!'
        when 'positions'    then 'We are tallying your current advances and balances so we understand your full picture. This usually takes a day or two.'
        when 'relief_plan'  then 'We are building a plan to ease your daily payments and give your business some breathing room. Your specialist will walk you through it.'
        when 'agreement'    then 'Please review and sign your engagement so we can begin working on your behalf. It takes just a few minutes.'
        when 'in_process'   then 'We are actively working your file and negotiating on your behalf. We will keep you posted at every step.'
        when 'restructured' then 'Your positions have been consolidated and your payments restructured. You will see the relief reflected in your payments.'
        else 'There is a new update on your file. Sign in to your portal to see where things stand.'
      end)
      when 'doc_requested' then 'Your funding specialist requested: ' || coalesce(p_arg1,'a document') || '. Upload it in your portal to keep your file moving.'
      when 'doc_approved'  then 'Your ' || coalesce(p_arg1,'document') || ' was reviewed and approved. Thank you — that is one less thing to worry about.'
      when 'doc_rejected'  then 'We were not able to use your ' || coalesce(p_arg1,'document') ||
        coalesce(': ' || nullif(p_arg2,''), '.') || ' Please re-upload it in your portal when you get a chance.'
      when 'offer' then 'An offer has come in on your file. Sign in to your portal to review the details, and your advisor will help you weigh your options.'
      when 'signature_requested' then 'Your ' || coalesce(p_arg1,'document') || ' is ready. Sign in to your portal to read it in full and sign — it only takes a minute.'
      when 'signature_signed' then 'We have recorded your signature on ' || coalesce(p_arg1,'your document') || '. Your signed copy is on file — no further action is needed right now.'
      when 'renewal' then (
        -- Product-aware (2026-12-06): MCA lines keep advance wording; loan-only
        -- lines say "financing"; mixed / unknown say "funding". Never "loan" for an MCA.
        with w as (
          select l,
                 case l when 'advance' then 'advance'         when 'loan' then 'financing' else 'funding' end as held,
                 case l when 'advance' then 'working capital' when 'loan' then 'financing' else 'funding' end as more_of
            from (select public.merchant_copy_line(p_deal_type, p_products) as l) x
        )
        select case p_arg1
          when '60'  then 'You are well into paying down your ' || held || '. Around this point, renewal options typically improve. If more ' || more_of || ' would help your business, your advisor can walk you through what may be available.'
          when '75'  then 'You have paid down most of your ' || held || ' — for many businesses this is the most favorable point to consider additional capital. Reply here or ask your advisor to review your options.'
          when '100' then 'You have fully paid off your ' || held || '. Thank you for your business. When you are planning your next move, you may qualify for fresh ' || more_of || ' — your advisor is ready whenever you are.'
          else 'You have paid down a good portion of your current ' || held || '. You may qualify for additional ' || more_of || ', often on more favorable terms. Reply here or ask your advisor to explore your options.'
        end from w)
      else 'There is a new update on your file. Sign in to your portal to see the latest.'
    end
  )) as t(title, body);
$function$;

CREATE OR REPLACE FUNCTION public.deals_merchant_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old_step text;
  v_new_step text;
  v_backward boolean;
  nm int;
  c record;
begin
  begin
    if NEW.status is distinct from OLD.status then
      -- A rewind (admin pipeline correction) must never message the merchant.
      v_backward := public.deals_stage_rank(NEW.status) is not null
                and public.deals_stage_rank(OLD.status) is not null
                and public.deals_stage_rank(NEW.status) < public.deals_stage_rank(OLD.status);

      v_old_step := public.merchant_step_key(NEW.deal_type, OLD.status);
      v_new_step := public.merchant_step_key(NEW.deal_type, NEW.status);
      if not v_backward
         and v_new_step is not null
         and v_new_step is distinct from v_old_step
         and v_new_step not in ('getting_started','growing','support','offers') then
        select * into c from public.merchant_notice_copy('stage', NEW.deal_type, v_new_step, null, NEW.products_interested);
        perform public.notify_merchant(NEW.customer_id, NEW.id, 'stage', c.title, c.body, '/portal');
      end if;
    end if;

    if NEW.paydown_percentage is distinct from OLD.paydown_percentage then
      nm := public.renewal_milestone_for(NEW.paydown_percentage);
      if nm is not null and nm > coalesce(OLD.last_renewal_milestone, 0) then
        NEW.last_renewal_milestone := nm;
        select * into c from public.merchant_notice_copy('renewal', NEW.deal_type, nm::text, null, NEW.products_interested);
        perform public.notify_merchant(NEW.customer_id, NEW.id, 'renewal_milestone', c.title, c.body, '/portal');
      end if;
    end if;
  exception when others then
    raise warning 'deals_merchant_notify skipped: %', sqlerrm;
  end;
  return NEW;
end
$function$;

commit;
