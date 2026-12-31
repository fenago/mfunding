export type UProduct = "advance" | "term_loan" | "line_of_credit" | "equipment" | "sba";
export type FunderId = "one_west" | "bitty";
/**
 * The five steps, in order.
 *   qualify — the rep asks the qualifying numbers on the call, before anything is sent
 *   send    — what is needed to deliver the one application link
 *   sign    — on the signed application: what we already have is filled in, the merchant completes the rest and signs
 *   submit  — the file goes to a funder
 *   fund    — the funder is ready to pay out
 */
export type Stage = "qualify" | "send" | "sign" | "submit" | "fund";
export type FieldGroup = "business" | "owner" | "request" | "financials" | "bank" | "credit" | "equipment" | "sba" | "disclosure";
export type FieldInput = "text" | "number" | "money" | "date" | "select" | "yesno" | "phone" | "email" | "state" | "percent";
export type FieldDef = {
  key: string; label: string; group: FieldGroup; input: FieldInput; options?: string[];
  /** Earliest stage that REQUIRES it; null = optional at every stage. */
  requiredAt: Stage | null;
  /** Step where it is ASKED when that step does not require it (the credit score and the state: asked at qualify, never hold it up). */
  askedAt?: Stage;
  /** A yes/no question answered in other words, e.g. Business / Personal. */
  choices?: { yes: string; no: string };
  products: UProduct[] | "all";
  /** Existing column this maps to, e.g. "mca_applications.ein"; null = not stored today. */
  storage: string | null;
  /** true = a short question a merchant can answer themselves on a landing page; false = staff / signable document. */
  merchantFacing: boolean;
  help?: string;
};
export type DocDef = { key: string; label: string; requiredAt: Stage; note?: string; source: string };
export type SheetView = {
  funder: FunderId; product: UProduct; name: string; summary: string;
  amountText: string; term: string; repayment: string; collateral: string; timeToFund: string;
  minimumsText: string; sendUsFor: string[]; notAFitFor: string[]; docs: string[];
  sizing: { title: string; text: string } | null;
  contested: { field: string; values: { value: string; source: string }[]; note: string }[];
  howToSubmit: string; source: string;
  /** For funders shown as differences from 1 West: plain-language list of what differs. */
  deltasFromBase?: string[];
};
export type Flag = {
  id: string; level: "red" | "amber" | "info"; fieldKey: string | null;
  /** The funder whose rule this is. null = OUR OWN rule — never show it as a funder's. */
  funder: FunderId | null; product: UProduct; message: string;
  /** Attributed source of the rule, e.g. "1 West Unsecured Working Capital sheet (Nov 2026): 500+ FICO". */
  basis: string;
  /** Where the merchant would fit instead, if anywhere. */
  path?: string;
};
export type Answers = Record<string, string | number | boolean | null | undefined>;
/** Documents on file. statements = number of months of business bank statements; others boolean by DocDef.key. */
export type DocsOnFile = { statements?: number } & Record<string, boolean | number | undefined>;
export type Override = { by: string; reason: string } | null;
export type StageStatus = { stage: Stage; ready: boolean; missingFields: FieldDef[]; missingDocs: DocDef[]; blockers: string[]; overridden: boolean };
export type Alternative = { funder: FunderId; product: UProduct; why: string };

// ── The document the merchant signs (PREVIEW mock) ──
export type DocSectionId = "request" | "business" | "owner" | "disclosure" | "authorizations" | "signature";
/** One filled-in (or still empty) line. value null = nothing on file yet; `pending` says who fills it. */
export type DocLine = { key: string; label: string; value: string | null; pending: string };
export type DocSection = {
  id: DocSectionId; title: string;
  /** Set when the wording is a draft that a lawyer has not reviewed. */
  draftNote?: string;
  paragraphs: string[]; lines: DocLine[];
  /** The line the signer initials (the broker disclosure). */
  initialLine?: string;
};
export type SignableDocument = { kind: "advance" | "loan"; title: string; banner: string; sections: DocSection[] };
