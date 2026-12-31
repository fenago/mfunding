// Universal application (PREVIEW) — the ONE list of application fields.
//
// Keys and `storage` are the columns the app already writes today
// (src/lib/applicationCompleteness.ts REQUIRED_APPLICATION_FIELDS, the AppForm in
// MerchantApplicationModal.tsx, CreditForm in application/CreditProductSections.tsx),
// so a later switch-over maps 1:1. Nothing here is read by the live application.
//
// Step rulings (owner, re-cut 2026-12-29) — five steps:
//   QUALIFY the rep asks the qualifying numbers on the call, before anything is sent
//   SEND    what delivers the one application link
//   SIGN    what the signed application carries: tax ID, owner details, the
//           broker disclosure. What we already have is filled in; the merchant
//           completes the rest and signs.
//           THE SSN IS NOT ON THIS LIST (owner, 2026-12-29): the owner types it
//           into the document at signing. We do not ask for it, no step waits for
//           it, and a signed application on file is what carries it. The field,
//           its masking and ssnStatus stay, for a number that is already stored.
//   SUBMIT  product add-ons and a funder's own extras
//   FUND    the bank numbers — they never block steps 1–4.
import { BITTY_PREFERRED, BITTY_PROHIBITED, BITTY_STANDARD } from "../../components/admin/funder/bittyIndustries";
import type { Answers, FieldDef, FieldGroup, FieldInput, Stage, UProduct } from "./types";

export const ALL_PRODUCTS: UProduct[] = ["advance", "term_loan", "line_of_credit", "equipment", "sba"];
export const LOAN_PRODUCTS: UProduct[] = ["term_loan", "line_of_credit", "equipment", "sba"];

export const PRODUCT_LABELS: Record<UProduct, string> = {
  advance: "Working capital advance",
  term_loan: "Term loan",
  line_of_credit: "Line of credit",
  equipment: "Equipment financing",
  sba: "SBA loan",
};

/** Our product id → the value mca_applications.product_requested holds today (CreditProductSections PRODUCT_OPTIONS). */
export const STORED_PRODUCT_VALUE: Record<UProduct, string> = {
  advance: "mca",
  term_loan: "term_loan",
  line_of_credit: "line_of_credit",
  equipment: "equipment_financing",
  sba: "sba_loan",
};

// ── Answer options (OUR form wording, not a funder's) ────────────────────────
export const USE_OF_FUNDS = {
  running: "Payroll, rent or other running costs",
  inventory: "Inventory or materials",
  contract: "Staff or materials for a won contract",
  bridge: "Bridging slow payers or a seasonal dip",
  equipmentPurchase: "Buying equipment or a vehicle",
  oneLargePurchase: "One large purchase",
  downPayment: "Down payment or installation",
  ownedEquipment: "Cash against equipment already owned",
  expansion: "Expansion or construction",
  refinance: "Refinancing existing debt",
  buyBusiness: "Buying an existing business",
  losses: "Cover ongoing losses",
  other: "Other",
} as const;

export const FUNDING_TIMELINE = { days: "Within days", weeks: "Within a few weeks", noRush: "No rush" } as const;

export const REAL_ESTATE_OWNED = ["none", "residential", "commercial", "both"];

// ── Placeholders ─────────────────────────────────────────────────────────────
/** QuickAppModal's default DOB (src/components/admin/processor/QuickAppModal.tsx). */
export const PLACEHOLDER_DOB = "1980-10-01";
const BANK_NUMBER_KEYS = new Set(["bank_routing_number", "bank_account_number"]);

// ── SSN ──────────────────────────────────────────────────────────────────────
// Owner: "I would like the whole thing, but let's at least get the last four digits."
export const SSN_KEYS = ["owner_ssn", "owner2_ssn"];
export type SsnStatus = "full" | "last4" | "missing";

/** The digits of a typed SSN, or null when it holds anything that is not a digit, a separator or a mask character. */
function ssnDigits(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const rest = value.replace(/[\s\-.]/g, "").replace(/[x*•]/gi, "");
  return /^\d*$/.test(rest) ? rest : null;
}

/**
 * 9 digits (any formatting) = full. Exactly 4 = the last four, accepted for signing.
 * Anything else — blank, a stand-in such as XXXX or all zeros, the wrong count — is missing.
 */
export function ssnStatus(value: unknown): SsnStatus {
  const d = ssnDigits(value);
  if (d === null || /^0*$/.test(d)) return "missing";
  if (d.length === 9) return "full";
  if (d.length === 4) return "last4";
  return "missing";
}

/** The only form an SSN is ever shown in: "•••-••-1234". null = nothing usable on file. */
export function maskSsn(value: unknown): string | null {
  if (ssnStatus(value) === "missing") return null;
  return `•••-••-${ssnDigits(value)!.slice(-4)}`;
}

/** True when the value is a stand-in the app typed for the merchant, not something the merchant said. */
export function isPlaceholder(key: string, value: unknown): boolean {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (SSN_KEYS.includes(key)) return v !== "" && /^0*$/.test(ssnDigits(v) ?? "x");
  if (key === "owner_dob" || key === "owner2_dob") return v === PLACEHOLDER_DOB;
  // "XXXX", "xxxxxxxxx", "XXXX-XXXX" — appAutofill.ts fills XXXX; any all-X value is the same stand-in.
  if (BANK_NUMBER_KEYS.has(key)) return /^x+$/i.test(v.replace(/[\s\-_.]/g, ""));
  return false;
}

/** Answered = present, not blank, not a placeholder. `0` and `false` ARE answers. */
export function isAnswered(key: string, value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  if (typeof value !== "string") return false;
  if (value.trim() === "") return false;
  if (SSN_KEYS.includes(key)) return ssnStatus(value) !== "missing";
  return !isPlaceholder(key, value);
}

// ── Reading typed answers ────────────────────────────────────────────────────
/** A number out of "$125,000" / "125000" / 125000. null = not answered or not a number. */
export function num(answers: Answers, key: string): number | null {
  const v = answers[key];
  if (!isAnswered(key, v)) return null;
  if (typeof v === "number") return v;
  if (typeof v !== "string") return null;
  const cleaned = v.replace(/[^0-9.-]/g, "");
  if (cleaned === "" || !Number.isFinite(Number(cleaned))) return null;
  return Number(cleaned);
}

export function text(answers: Answers, key: string): string | null {
  const v = answers[key];
  if (!isAnswered(key, v)) return null;
  return String(v).trim();
}

/** true / false / null (not answered). Accepts booleans and "yes"/"no". */
export function yesNo(answers: Answers, key: string): boolean | null {
  const v = answers[key];
  if (typeof v === "boolean") return v;
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (s === "yes" || s === "true") return true;
  if (s === "no" || s === "false") return false;
  return null;
}

/**
 * Whole months in business. The start date wins when it is a real date; otherwise
 * the merchant's own "how long" answer. null = unknown.
 */
export function monthsInBusiness(answers: Answers, now: Date = new Date()): number | null {
  const t = tenureAnswers(answers, now);
  return t.fromStartDate ?? t.typed;
}

/** Both answers to "how long", kept apart, so a check can see when they disagree. */
export function tenureAnswers(answers: Answers, now: Date = new Date()): { typed: number | null; fromStartDate: number | null } {
  let fromStartDate: number | null = null;
  const start = text(answers, "business_start_date");
  if (start) {
    const d = new Date(start);
    if (!Number.isNaN(d.getTime()) && d.getTime() <= now.getTime()) {
      let months = (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
      if (now.getDate() < d.getDate()) months -= 1;
      fromStartDate = Math.max(0, months);
    }
  }
  const typed = num(answers, "time_in_business_months");
  return { typed: typed !== null && typed >= 0 ? typed : null, fromStartDate };
}

/** Asked on the call; on the merchant's own page only when nobody has asked yet. */
export const BUSINESS_ACCOUNT_KEY = "business_checking_account";
const BUSINESS_ACCOUNT_LABEL = "Is the bank account a business checking or a personal checking account?";

// ── The field list ───────────────────────────────────────────────────────────
const col = (k: string) => `mca_applications.${k}`;
type Extra = Partial<Pick<FieldDef, "options" | "products" | "merchantFacing" | "help" | "askedAt" | "choices">> & { storage?: string | null };
function f(key: string, label: string, group: FieldGroup, input: FieldInput, requiredAt: Stage | null, extra: Extra = {}): FieldDef {
  return {
    key, label, group, input, requiredAt,
    products: extra.products ?? "all",
    storage: extra.storage === undefined ? col(key) : extra.storage,
    merchantFacing: extra.merchantFacing ?? false,
    ...(extra.askedAt ? { askedAt: extra.askedAt } : {}),
    ...(extra.options ? { options: extra.options } : {}),
    ...(extra.choices ? { choices: extra.choices } : {}),
    ...(extra.help ? { help: extra.help } : {}),
  };
}
const M = { merchantFacing: true };
const owner2 = (k: string) => ({ storage: `mca_applications.additional_owners[0].${k}` });
const equip = (k: string) => ({ storage: `mca_applications.equipment.${k}`, products: ["equipment"] as UProduct[] });
const purchase = (k: string) => ({ storage: `mca_applications.purchase_details.${k}`, products: ["sba"] as UProduct[] });
const LOANS = { products: LOAN_PRODUCTS };

export const FIELDS: FieldDef[] = [
  // ── Request ──
  f("product_requested", "What kind of funding", "request", "select", "qualify", {
    // Stored today as mca / term_loan / line_of_credit / equipment_financing / sba_loan (STORED_PRODUCT_VALUE).
    ...M, options: ALL_PRODUCTS.map((p) => PRODUCT_LABELS[p]),
  }),
  f("amount_requested", "Amount requested", "request", "money", "qualify", M),
  f("use_of_funds", "Use of funds", "request", "select", "sign", { ...M, options: Object.values(USE_OF_FUNDS), help: "Free text in today's application; the choices here are ours." }),
  f("funding_timeline", "How soon the money is needed", "request", "select", null, { ...M, options: Object.values(FUNDING_TIMELINE) }),

  // ── Business ──
  f("business_legal_name", "Business legal name", "business", "text", "send", M),
  f("business_dba", "DBA (if any)", "business", "text", null),
  f("business_type", "Entity type", "business", "select", "sign", { options: ["LLC", "S-Corp", "C-Corp", "Sole Proprietor", "Partnership", "LP", "LLP", "Non-profit"], help: "Same choices as today's application." }),
  f("ein", "EIN", "business", "text", "sign"),
  f("business_start_date", "Business start date", "business", "date", "sign"),
  f("time_in_business_months", "Months in business", "business", "number", "qualify", {
    ...M, help: "The merchant's own answer on the call. A real business start date answers this too, and replaces it once we have one.",
  }),
  f("industry", "Industry", "business", "text", "sign", M),
  // Found from the industry words and tapped by the rep — never a question of its own.
  f("naics_code", "NAICS code", "business", "text", null),
  f("naics_title", "NAICS title", "business", "text", null),
  f("business_phone", "Business phone", "business", "phone", "sign"),
  f("business_email", "Business email", "business", "email", "sign"),
  f("business_address", "Business street address", "business", "text", "sign"),
  f("business_city", "Business city", "business", "text", "sign"),
  f("business_state", "Business state", "business", "state", "sign", { askedAt: "qualify", help: "Ask on the call. Some states rule a product out, and the flags say so as soon as this is filled in." }),
  f("business_zip", "Business ZIP", "business", "text", "sign"),
  f("business_website", "Business website", "business", "text", null),
  f("number_of_employees", "Number of employees", "business", "number", null),
  f("bitty_industry", "Bitty industry value", "business", "select", null, {
    products: ["advance"],
    options: [...BITTY_PREFERRED, ...BITTY_STANDARD, ...BITTY_PROHIBITED],
    help: "Needed before a file goes to Bitty. The list is from Bitty's October 2026 underwriting guide; Bitty's own application dropdown is not identical — pick the value you will click there.",
  }),

  // ── Owner ──
  f("owner_first_name", "Owner first name", "owner", "text", "send", M),
  f("owner_last_name", "Owner last name", "owner", "text", "send", M),
  f("owner_phone", "Owner phone", "owner", "phone", "send", M),
  f("owner_email", "Owner email", "owner", "email", "send", M),
  f("owner_title", "Owner title", "owner", "text", "sign"),
  f("owner_ownership_pct", "Ownership %", "owner", "percent", "sign"),
  f("owner_dob", "Owner date of birth", "owner", "date", "sign", { help: `${PLACEHOLDER_DOB} is the quick-application placeholder and does not count as answered.` }),
  f("owner_ssn", "Owner SSN", "owner", "text", null, {
    help: "Not asked for: the owner types it into the document when signing. A number already on file is only ever shown as •••-••-1234.",
  }),
  f("owner_home_address", "Home address", "owner", "text", "sign"),
  f("owner_home_city", "Home city", "owner", "text", "sign"),
  f("owner_home_state", "Home state", "owner", "state", "sign"),
  f("owner_home_zip", "Home ZIP", "owner", "text", "sign"),
  f("owner_dl_number", "Driver's licence number (if any)", "owner", "text", null),
  f("owner_dl_state", "Driver's licence state (if any)", "owner", "state", null),
  // Second owner — capturable on every product, advance included.
  f("owner2_first_name", "Second owner first name", "owner", "text", null, owner2("first")),
  f("owner2_last_name", "Second owner last name", "owner", "text", null, owner2("last")),
  f("owner2_title", "Second owner title", "owner", "text", null, owner2("title")),
  f("owner2_ownership_pct", "Second owner ownership %", "owner", "percent", null, owner2("ownership_pct")),
  f("owner2_dob", "Second owner date of birth", "owner", "date", null, owner2("dob")),
  f("owner2_ssn", "Second owner SSN", "owner", "text", null, { ...owner2("ssn"), help: "Not asked for: entered on the document at signing. A number already on file is only ever shown masked." }),
  f("owner2_email", "Second owner email", "owner", "email", null, owner2("email")),
  f("owner2_phone", "Second owner mobile", "owner", "phone", null, owner2("cell")),
  f("owner2_home_address", "Second owner home address", "owner", "text", null, owner2("home_address")),
  f("owner2_home_city", "Second owner home city", "owner", "text", null, owner2("home_city")),
  f("owner2_home_state", "Second owner home state", "owner", "state", null, owner2("home_state")),
  f("owner2_home_zip", "Second owner home ZIP", "owner", "text", null, owner2("home_zip")),

  // ── Financials ──
  f("monthly_revenue", "Monthly revenue", "financials", "money", "qualify", M),
  f("annual_gross_revenue", "Annual gross revenue", "financials", "money", null),
  f("average_monthly_deposits", "Average monthly deposits", "financials", "money", null),
  f("average_daily_balance", "Average daily balance", "financials", "money", null),
  f("existing_positions", "Open advance positions (if any)", "financials", "number", null),
  f("existing_balance", "Balance owed on open positions (if any)", "financials", "money", null),
  f("has_bankruptcy", "Any bankruptcy", "financials", "yesno", null),
  f("bankruptcy_details", "Bankruptcy details", "financials", "text", null),
  f("has_tax_liens", "Any tax liens or judgments", "financials", "yesno", null),
  f("tax_lien_details", "Tax lien details", "financials", "text", null),

  // ── Bank (FUND stage — never blocks Send or Submit) ──
  f("bank_name", "Bank name", "bank", "text", "fund"),
  f("bank_routing_number", "Routing number", "bank", "text", "fund", { help: "XXXX is a placeholder and does not count as answered." }),
  f("bank_account_number", "Account number", "bank", "text", "fund", { help: "XXXX is a placeholder and does not count as answered." }),
  f("bank_account_type", "Account type", "bank", "select", null, { options: ["Checking", "Savings"] }),
  f("business_checking_account", BUSINESS_ACCOUNT_LABEL, "bank", "yesno", "qualify", {
    choices: { yes: "Business", no: "Personal" },
    help: "Always ask on the call. A personal account is not a dead end: the flags say where to send them.",
  }),

  // ── Credit ──
  f("credit_score_self_reported", "Credit score (merchant's own estimate)", "credit", "number", null, {
    ...M, askedAt: "qualify", help: "Ask on the call. A single score, or a band such as 500-549. Not knowing it never holds anything up.",
  }),
  f("prior_defaults", "Any prior default on business credit", "credit", "yesno", null, LOANS),
  f("prior_defaults_details", "Prior default details", "credit", "text", null, LOANS),
  f("net_income_annual", "Annual net income", "credit", "money", null, LOANS),
  f("debt_schedule", "Business debt schedule", "credit", "text", null, { ...LOANS, help: "Stored as a list of creditors: creditor, type, balance, payment, frequency." }),
  f("premises_ownership", "Business premises", "credit", "select", null, { ...LOANS, options: ["own", "rent"] }),
  f("monthly_rent_or_mortgage", "Monthly rent or mortgage", "credit", "money", null, LOANS),
  f("landlord_name", "Landlord name", "credit", "text", null, LOANS),
  f("landlord_contact_name", "Landlord contact", "credit", "text", null, LOANS),
  f("landlord_phone", "Landlord phone", "credit", "phone", null, LOANS),
  f("real_estate_owned", "Real estate owned", "credit", "select", null, { ...LOANS, options: REAL_ESTATE_OWNED }),
  f("monthly_card_processing", "Monthly card processing volume", "credit", "money", null, LOANS),

  // ── Equipment ──
  f("equipment_description", "Equipment description", "equipment", "text", "submit", equip("description")),
  f("equipment_vendor", "Vendor", "equipment", "text", null, equip("vendor")),
  f("equipment_cost", "Equipment cost", "equipment", "money", "submit", equip("cost")),
  f("equipment_new_or_used", "New or used", "equipment", "select", null, { ...equip("new_or_used"), options: ["new", "used"] }),
  f("equipment_private_party_sale", "Private sale (not from a dealer)", "equipment", "yesno", null, equip("private_party_sale")),

  // ── SBA ──
  f("owner_us_citizen", "Owner is a U.S. citizen", "sba", "yesno", null, { products: ["sba"] }),
  f("purchase_what", "What is being purchased", "sba", "text", null, purchase("what")),
  f("purchase_price", "Purchase price", "sba", "money", null, purchase("price")),
  f("purchase_description", "Purchase details", "sba", "text", null, purchase("description")),

  // ── Disclosure ──
  f("broker_disclosure_ack", "Broker disclosure initialled", "disclosure", "yesno", "sign", {
    storage: null, help: "The broker compensation disclosure is a section of the signed application with its own initial line. A signed application carries it.",
  }),
];

export function fieldsFor(product: UProduct): FieldDef[] {
  return FIELDS.filter((x) => x.products === "all" || x.products.includes(product));
}

/** Fields a funder needs before a file goes to them, beyond the product's own list. */
export const BITTY_SUBMIT_FIELD_KEYS = ["business_checking_account", "bitty_industry"];

// ── One link: what the merchant is still asked ───────────────────────────────
/** Acknowledged by initialling the document at signing — not a question. */
export const DISCLOSURE_ACK_KEY = "broker_disclosure_ack";

/**
 * The signed-application lines we do not have yet — the questions the merchant's page
 * asks before review and signing. Blank, partly filled and fully filled are the same
 * link with a different number of these left.
 */
export function merchantGapsFor(answers: Answers, product: UProduct): FieldDef[] {
  // Somebody who starts on their own never had the call, so their page asks the account question.
  return fieldsFor(product).filter((x) => (x.requiredAt === "sign" || x.key === BUSINESS_ACCOUNT_KEY) && x.key !== DISCLOSURE_ACK_KEY && !isAnswered(x.key, answers[x.key]));
}

/** The plain line shown next to Send. */
export function merchantGapLine(answers: Answers, product: UProduct): string {
  const n = merchantGapsFor(answers, product).length;
  return n === 0 ? "Nothing left to ask — the merchant reviews and signs" : `The merchant will be asked ${n} question${n === 1 ? "" : "s"}, then sign`;
}
