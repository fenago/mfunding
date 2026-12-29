// The rows of the deal's document checklist.
//
//   legacy            → the nine fixed rows, as they have always been.
//   new application   → the rows the rules library asks for (docsFor), for the
//                       application's product, split by the step that needs them:
//                         Submit — must be on file before the file goes to a funder
//                         Fund   — needed before funding; never holds up a submission
//
// A tick is stored in deals.doc_checklist under a SLUG that funder availability
// already reads (application, bank_statement, id, voided_check, …). The rules
// library names documents differently, so SLUG_FOR_DOC maps its keys onto the
// stored slugs — a tick made on either list is the same tick.
import { docsFor, fundersFor, FUNDER_LABELS, STORED_PRODUCT_VALUE } from "./universalApp";
import type { UProduct } from "./universalApp";

export type ChecklistGroup = "submit" | "fund" | "other";
export type ChecklistRow = { slug: string; label: string; group: ChecklistGroup; note?: string };

// customer_document_type slugs, in the order a closer collects them.
export const LEGACY_DOC_ROWS: ChecklistRow[] = [
  { slug: "application", label: "Signed application", group: "other" },
  { slug: "bank_statement", label: "Bank statements", group: "other" },
  { slug: "id", label: "Photo ID / driver's license", group: "other" },
  { slug: "voided_check", label: "Voided check", group: "other" },
  { slug: "credit_authorization", label: "Credit authorization", group: "other" },
  { slug: "business_license", label: "Business license / proof of ownership", group: "other" },
  { slug: "personal_guarantee", label: "Personal guarantee", group: "other" },
  { slug: "tax_return", label: "Tax return / financials", group: "other" },
  { slug: "other", label: "Other / MTD / processing stmts", group: "other" },
];

/** Rules-library document key → the slug deals.doc_checklist stores. Keys not listed are stored under their own name. */
export const SLUG_FOR_DOC: Record<string, string> = {
  signed_application: "application",
  statements: "bank_statement",
  photo_id: "id",
  proof_of_ownership: "business_license",
  voided_check: "voided_check",
  business_tax_return_latest: "tax_return",
  business_tax_returns_2yr: "tax_return",
};

export const FUND_STEP_NOTE = "needed before funding — does not hold up submission";

/** mca_applications.product_requested → the rules library's product, or null when it names none we know. */
export function uProductFor(productRequested: string | null | undefined): UProduct | null {
  const v = typeof productRequested === "string" ? productRequested.trim() : "";
  const hit = (Object.entries(STORED_PRODUCT_VALUE) as [UProduct, string][]).find(([, stored]) => stored === v);
  return hit ? hit[0] : null;
}

/** Submit-step rows, then Fund-step rows, then whatever else the legacy list carried so an old tick never disappears. */
export function checklistRowsFor(product: UProduct): ChecklistRow[] {
  const funders = fundersFor(product);
  const rows: ChecklistRow[] = [];
  for (const funder of funders) {
    for (const d of docsFor(product, funder)) {
      const slug = SLUG_FOR_DOC[d.key] ?? d.key;
      if (rows.some((r) => r.slug === slug)) continue;
      // A document only some of the product's funders ask for says which.
      const askedBy = funders.filter((f) => docsFor(product, f).some((x) => (SLUG_FOR_DOC[x.key] ?? x.key) === slug));
      const only = askedBy.length < funders.length ? `${askedBy.map((f) => FUNDER_LABELS[f]).join(", ")} only` : null;
      const group: ChecklistGroup = d.requiredAt === "fund" ? "fund" : "submit";
      const note = [group === "fund" ? FUND_STEP_NOTE : null, only].filter(Boolean).join(" · ");
      rows.push({ slug, label: d.label, group, ...(note ? { note } : {}) });
    }
  }
  const order: ChecklistGroup[] = ["submit", "fund"];
  const ours = order.flatMap((g) => rows.filter((r) => r.group === g));
  return [...ours, ...LEGACY_DOC_ROWS.filter((l) => !ours.some((r) => r.slug === l.slug))];
}
