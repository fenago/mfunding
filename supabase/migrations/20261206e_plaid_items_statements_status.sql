-- plaid_items.statements_status / statements_note — where the last plaid-pull landed
-- on bank-statement PDFs, so staff can tell apart:
--   filed          — statement PDFs are on file as bank_statement docs
--   none_returned  — Plaid answered but listed no statements (ask for PDFs)
--   unsupported    — the bank / Item gives no statements (ask for PDFs; transactions
--                    still feed underwriting)
--   error          — the statements call FAILED (unreadable — NOT "no statements")
--   disabled       — statements pull switched off in platform_settings.plaid
-- NULL = never pulled since this column existed.
alter table public.plaid_items
  add column if not exists statements_status text
    check (statements_status in ('filed','none_returned','unsupported','error','disabled')),
  add column if not exists statements_note text;
