-- 20261206e — the MCA V2 and Loan V1 applications count as THE application.
--
-- 2026-12-06 the prefill send switched from '04B MCA PREFILL' to two new GHL
-- templates: 'MCA V2' (advance) and 'Loan V1' (loan products). Neither name
-- matched this function, so a merchant who signed one would have read as having
-- signed NOTHING — breaking the signature sweep, the one-application rule, stage
-- advance on evidence, and Setter Performance "signed".
--
-- Recreated from pg_get_functiondef (not from migration 20260917a's text), with
-- only the two names + one pattern added. KEEP IN LOCKSTEP with
-- isApplicationDoc() in src/utils/signing.ts.
CREATE OR REPLACE FUNCTION public.is_application_doc_name(p_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  select case
    when p_name is null then false
    -- A disclosure is never the application, whatever else its name contains.
    when p_name ~* 'disclosure' then false
    when btrim(p_name) in (
      '04B MCA PREFILL',
      '04C MCA PARTIAL',
      'MCA_Merchant_Funding_Application',
      'MCA V2',
      'Loan V1'
    ) then true
    -- Defensive: a renamed or newly added application template still reads as
    -- the application rather than silently becoming invisible.
    when p_name ~* '(funding[ _-]*application|mca[ _]*(prefill|partial))' then true
    -- The versioned templates (MCA V2, Loan V1, and later MCA V3 / Loan V2 …).
    when p_name ~* '^\s*(mca|loan)\s*v[0-9]+\M' then true
    else false
  end;
$function$;
