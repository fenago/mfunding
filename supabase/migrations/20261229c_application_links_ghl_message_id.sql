-- Universal application — the GoHighLevel message id of the email that carried a link.
--
-- OWNER RULE: "sent" must be validated. application_links.sent_at is a stamp we
-- write ourselves; it proves we tried. The read-back is GoHighLevel's own email
-- record for that message, and to read it back we have to keep its id.
--
-- Stored with a prefix that says which id it is (the same two kinds sendMarker()
-- writes into activity_log):
--   emsg:<id>  an email RECORD id      → GET /conversations/messages/email/<id>
--   msg:<id>   a conversation message  → expanded to its email record first
--
-- Additive: one nullable column, no default, no row rewrite. Nothing reads it
-- except the application-link edge function's `status` action. public.deal_send_evidence
-- is NOT changed (see the foot of 20261229a).
alter table public.application_links
  add column if not exists ghl_message_id text;

comment on column public.application_links.ghl_message_id is
  'GoHighLevel id of the email that carried this link: emsg:<email record id> or msg:<conversation message id>. '
  'NULL = no email was sent for this link (website self-start), or GoHighLevel returned no id. '
  'Read back by application-link status to report delivery; our own sent_at is not proof.';
