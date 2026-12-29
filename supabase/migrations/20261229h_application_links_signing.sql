-- Application link — what the merchant's page needs to carry on in the browser.
--
-- signing_url        the signing link GoHighLevel returned when the document was
--                    made at Finish. Kept so a merchant who comes back to their
--                    application link before signing is offered "Sign my
--                    application" again, without waiting for GoHighLevel's email.
--                    It is NOT evidence of anything: having the link is not
--                    having signed. Signed is read from ghl_doc_completions.
-- signed_checked_at  when application-page `checkSigned` last asked GoHighLevel
--                    whether this document is signed. The throttle: at most one
--                    GoHighLevel read a minute per link, however often the page
--                    asks.
--
-- Additive: two nullable columns, no default, no row rewrite. Service-role
-- writes only (unchanged grants); the URL leaves only through application-page,
-- to the holder of the link's own token.
alter table public.application_links
  add column if not exists signing_url text,
  add column if not exists signed_checked_at timestamptz;

comment on column public.application_links.signing_url is
  'The signing link GoHighLevel returned for document_id at Finish. Shown again by application-page load while the document is unsigned. Not proof of a signature.';
comment on column public.application_links.signed_checked_at is
  'When application-page checkSigned last read GoHighLevel for this document. Throttles that read to once a minute per link.';
