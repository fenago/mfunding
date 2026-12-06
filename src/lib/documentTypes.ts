// Credit-product document types (customer_document_type enum values added by
// migration 20261206b_application_credit_products). ONE canonical label source:
// every client label map / picker spreads these instead of re-typing them.
//
// Labels are merchant-safe (some surfaces are merchant-facing): no "loan" wording —
// `mca_contract` is an existing funding contract, not a loan agreement.
//
// None of these advance a deal's stage: customer_documents_advance_stage acts only
// on bank_statement. The underwriter reads only bank_statement. The content
// classifier (supabase/functions/_shared/docClassify.ts) does NOT know these types;
// a human pick is authoritative there, so staff/portal uploads keep their type.

export const CREDIT_DOC_TYPES: { value: string; label: string }[] = [
  { value: "pnl", label: "Profit & loss statement" },
  { value: "balance_sheet", label: "Balance sheet" },
  { value: "debt_schedule", label: "Business debt schedule" },
  { value: "personal_financial_statement", label: "Personal financial statement" },
  { value: "personal_tax_return", label: "Personal tax return" },
  { value: "equipment_invoice", label: "Equipment quote / invoice" },
  { value: "credit_report", label: "Credit report" },
  { value: "mca_contract", label: "Existing funding contract" },
  { value: "ar_aging", label: "Accounts receivable aging" },
  { value: "processing_statement", label: "Card processing statement" },
];

export const CREDIT_DOC_LABELS: Record<string, string> = Object.fromEntries(
  CREDIT_DOC_TYPES.map((t) => [t.value, t.label]),
);
