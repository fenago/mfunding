export type UProduct = "advance" | "term_loan" | "line_of_credit" | "equipment" | "sba";
export type FunderId = "one_west" | "bitty";
/** Field/doc stage. "send" = application goes to the merchant to sign; "submit" = file goes to a funder; "fund" = funder ready to pay out. */
export type Stage = "send" | "submit" | "fund";
export type FieldGroup = "business" | "owner" | "request" | "financials" | "bank" | "credit" | "equipment" | "sba" | "disclosure";
export type FieldInput = "text" | "number" | "money" | "date" | "select" | "yesno" | "phone" | "email" | "state" | "percent";
export type FieldDef = {
  key: string; label: string; group: FieldGroup; input: FieldInput; options?: string[];
  /** Earliest stage that REQUIRES it; null = optional at every stage. */
  requiredAt: Stage | null;
  products: UProduct[] | "all";
  /** Existing column this maps to, e.g. "mca_applications.ein"; null = not stored today. */
  storage: string | null;
  /** true = short merchant-facing landing-page question (Send stage); false = staff / signable document. */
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
  funder: FunderId; product: UProduct; message: string;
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
