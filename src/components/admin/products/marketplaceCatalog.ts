// ─────────────────────────────────────────────────────────────────────────────
// MARKETPLACE CATALOG — Loanable and Elite Funders, as data.
//
// SOURCE: read 2026-12-28 from Loanable's partner portal (Product Guide, Submit a
// Deal) and partner terms, and from Elite Funders' public partner pages. Every
// figure is THE COMPANY'S OWN printed figure; nothing was confirmed by a person at
// either company. What a company does not print is recorded as NOT PUBLISHED and
// shown that way — never guessed, never read as "none".
//
// Both are MARKETPLACES like 1 West: one file, many lenders. They sit AFTER a
// line's direct funders and AFTER 1 West, and they never displace either.
//
// LIVE COMES FROM DATA, NOT FROM THIS FILE. `live` below is always false. A
// marketplace is live only when platform_settings.marketplaces_live says so:
//     { "loanable": { "live_on": "2027-01-05" }, "elite_funders": { "live_on": "2027-01-12" } }
// Row absent = not live. Row unreadable = not live AND flagged (a failed read is
// not the same thing as "nobody is live"). Until then the team-facing wording is
// exactly NOT_LIVE_WORDING and nothing else about why.
//
// OURS, NOT THEIRS: `kind`, `lines`, `vocab`, `ourName`, `offer` are our
// classifications. An advance is never called a "loan" in our own words — Loanable's
// "MCA" row is an advance; its "… Business Loan" rows are real loan products.
// Consumer credit (HELOC, personal loans, credit-card stacking) is recorded as
// facts only: "not offered by us", never selectable.
//
// Part of the lockstep edge copy (scripts/sync-edge-product-fit.mjs).
// ─────────────────────────────────────────────────────────────────────────────
import type { BrokerProductClass } from "@/components/admin/products/lines";
import { ONE_WEST_CATALOG, type OneWestProductId } from "@/components/admin/products/oneWestCatalog";

export type MarketplaceId = "loanable" | "elite_funders";
/** The product kinds a Product Fit recommendation can be. */
export type MarketplaceKind = "advance" | "term_loan" | "line_of_credit" | "equipment" | "sba" | "receivables" | "real_estate";
/** OUR product lines a marketplace can sit on. Never gig (1099 earners) and never relief. */
export type MarketplaceLineId = "micro" | "wc" | "bridge" | "term" | "asset";

export const NOT_PUBLISHED = "not published";
export const NOT_LIVE_WORDING = "being set up — not available for submissions yet";
export const NOT_OFFERED_WORDING = "not offered by us";
export const ONE_MARKETPLACE_AT_A_TIME = "Send a file to one marketplace at a time. 1 West is the backup; these come after it.";

export type MarketplaceProduct = {
  id: string;
  /** The company's own label, as printed. */
  name: string;
  /** What WE call it. Never "loan" for an advance. */
  ourName: string;
  /** The company's own description, quoted. null = none printed. */
  description: string | null;
  /** null = the company names it but does not say what kind of product it is — listed, never matched. */
  kind: MarketplaceKind | null;
  lines: MarketplaceLineId[];
  vocab: "advance" | "credit";
  offer: "offered" | "not_offered";
  notOfferedReason?: string;
  /** null = no per-product range printed (the marketplace-wide range applies). */
  amount: { min: number; max: number; text: string } | null;
  /** number = printed minimum · "n/a" = the company prints N/A · null = not published. */
  minCredit: number | "n/a" | null;
  /** null = not published. */
  minRevenue: { amount: number; per: "month" | "year"; text: string } | null;
  /** null = NOT PUBLISHED (unknown — not "none"). */
  minMonthsInBusiness: number | null;
  term: string;
  closeTime: string;
  payment: string;
  /** The commission figure as the company prints it. See the marketplace's `commissionLabel` for what it does and does not mean. */
  commissionPrinted: string;
  /** Other conditions the company prints for the product, quoted. */
  conditions: string[];
  /** The document checklist where it was read. `printed` is the company's wording; `ours` is ours. null = not read. */
  docs: { ours: string; printed: string }[] | null;
  /** How many documents the company says the product needs. null = not read. */
  docsCount: number | null;
};

export type Marketplace = {
  id: MarketplaceId;
  name: string;
  /** ALWAYS false here — live is read from platform_settings.marketplaces_live (see isMarketplaceLive). */
  live: false;
  /** The routing difference, in one plain line. */
  routing: string;
  /** The marketplace-wide range, as printed. */
  range: { min: number; max: number; text: string };
  lenders: string;
  howSent: string[];
  howPaid: string;
  /** The heading for the per-product commission column — exactly as certain as the source is. */
  commissionLabel: string;
  whoWorksMerchant: string;
  /** Merchant minimums in one line (for a marketplace that publishes none per product). */
  merchantMinimums: string;
  /** Shown on every option for this marketplace. */
  cautions: string[];
  products: MarketplaceProduct[];
  source: string;
};

const LOANABLE_SRC = "Loanable partner portal, Product Guide (read 2026-12-28)";
const ELITE_SRC = "Elite Funders partner pages (read 2026-12-28)";

type LoanableRow = Omit<MarketplaceProduct, "minMonthsInBusiness" | "conditions" | "docs" | "offer" | "description"> &
  Partial<Pick<MarketplaceProduct, "minMonthsInBusiness" | "conditions" | "docs" | "offer" | "description" | "notOfferedReason">>;
const L = (r: LoanableRow): MarketplaceProduct => ({ minMonthsInBusiness: null, conditions: [], docs: null, offer: "offered", description: null, ...r });
const rev = (amount: number, per: "month" | "year", text: string) => ({ amount, per, text });
const CONSUMER = "Consumer product — not offered by us. Recorded as facts only; never submit, never quote.";

const LOANABLE: Marketplace = {
  id: "loanable",
  name: "Loanable",
  live: false,
  routing: "Loanable: a referral through our partner link or their portal — we are paid 50% of what Loanable earns.",
  range: { min: 5_000, max: 50_000_000, text: "$5,000 – $50,000,000 across its products" },
  lenders: "Loanable says: “Specific lender, rates, and terms are presented after we match a deal.” Loanable is not a lender.",
  howSent: [
    "Invite the client to apply through our partner link (Loanable recommends this) — the client completes the application.",
    "Or fill the application for the client in Loanable's portal; the client reviews, e-signs and submits.",
    "Or upload the client's details and documents in the portal — the form has a product-type field.",
    "Or email the signed application and the last 4 months of business bank statements to Loanable's deals inbox.",
  ],
  howPaid:
    "50% of what Loanable actually receives from the funder on the deal, after that funder's clawbacks and fees. Earned when the deal has funded and Loanable has been paid; Loanable may hold payment until the funder's clawback window (commonly about 32 days) closes. A clawback is returned by us too.",
  commissionLabel: "Commission as Loanable prints it — not known whether this is the total the funder pays Loanable or our half",
  whoWorksMerchant:
    "Not published. Loanable matches the deal and presents the lender, rates and terms; its partner terms do not say who contacts the merchant. We may not quote rates as Loanable, issue approvals, or collect any fee from the merchant.",
  merchantMinimums: "Printed per product below. Time in business is not published except on two SBA rows (2 years).",
  cautions: [
    "A merchant sent through Loanable cannot be taken directly to a funder Loanable showed the file to for 12 months (Loanable's partner terms).",
  ],
  source: LOANABLE_SRC,
  products: [
    L({
      id: "loanable_mca", name: "MCA", ourName: "Revenue-based advance",
      description: "Revenue-based advance against future receivables",
      kind: "advance", lines: ["micro", "wc", "bridge"], vocab: "advance",
      amount: { min: 5_000, max: 10_000_000, text: "$5,000 – $10,000,000" }, minCredit: 500, minRevenue: rev(10_000, "month", "$10,000/mo"),
      term: "3–18 months", closeTime: "3–24 hours", payment: "Daily / Weekly", commissionPrinted: "Up to 18%", docsCount: 4,
      docs: [
        { ours: "Last 4 months of business bank statements", printed: "Last 4 Months of Business Bank Statements" },
        { ours: "Signed application", printed: "Signed Loan Application" },
        { ours: "Government photo ID for each owner", printed: "Driver's License / ID (CDL)" },
        { ours: "Voided business check or bank verification letter", printed: "Voided Check" },
      ],
    }),
    L({
      id: "loanable_consolidation", name: "Consolidation Loan", ourName: "Consolidation loan",
      kind: null, lines: ["term"], vocab: "credit",
      amount: { min: 25_000, max: 5_000_000, text: "$25,000 – $5,000,000" }, minCredit: 600, minRevenue: rev(25_000, "month", "$25,000/mo"),
      term: "12–60 months", closeTime: "5–10 days", payment: "Monthly", commissionPrinted: "Up to 8%", docsCount: 4,
    }),
    L({
      id: "loanable_short_term", name: "Short Term Business Loan", ourName: "Short-term business loan",
      kind: "term_loan", lines: ["term"], vocab: "credit",
      amount: { min: 10_000, max: 5_000_000, text: "$10,000 – $5,000,000" }, minCredit: 600, minRevenue: rev(20_000, "month", "$20,000/mo"),
      term: "3–36 months", closeTime: "3–24 hours", payment: "Daily / Weekly / Bi-Weekly / Monthly", commissionPrinted: "Up to 15%", docsCount: 4,
    }),
    L({
      id: "loanable_long_term", name: "Long Term Business Loan (non-SBA)", ourName: "Long-term business loan (non-SBA)",
      kind: "term_loan", lines: ["term"], vocab: "credit",
      amount: { min: 25_000, max: 10_000_000, text: "$25,000 – $10,000,000" }, minCredit: 650, minRevenue: rev(30_000, "month", "$30,000/mo"),
      term: "2–7 years", closeTime: "5–15 days", payment: "Monthly", commissionPrinted: "Up to 4%", docsCount: 10,
    }),
    L({
      id: "loanable_loc", name: "Business Line of Credit", ourName: "Business line of credit",
      kind: "line_of_credit", lines: ["term"], vocab: "credit",
      amount: { min: 10_000, max: 5_000_000, text: "$10,000 – $5,000,000" }, minCredit: 620, minRevenue: rev(25_000, "month", "$25,000/mo"),
      term: "Revolving", closeTime: "3–24 hours", payment: "Monthly / Weekly / Daily", commissionPrinted: "Up to 10%", docsCount: 4,
    }),
    L({
      id: "loanable_equipment", name: "Equipment Financing", ourName: "Equipment financing",
      kind: "equipment", lines: ["term"], vocab: "credit",
      amount: { min: 5_000, max: 5_000_000, text: "$5,000 – $5,000,000" }, minCredit: 600, minRevenue: rev(15_000, "month", "$15,000/mo"),
      term: "24–84 months", closeTime: "3–10 days", payment: "Monthly", commissionPrinted: "Up to 15%", docsCount: 5,
    }),
    L({
      id: "loanable_leaseback", name: "Equipment Sale-Leaseback", ourName: "Equipment sale-leaseback",
      kind: "equipment", lines: ["term"], vocab: "credit",
      amount: { min: 25_000, max: 5_000_000, text: "$25,000 – $5,000,000" }, minCredit: 600, minRevenue: rev(25_000, "month", "$25,000/mo"),
      term: "24–72 months", closeTime: "5–14 days", payment: "Monthly", commissionPrinted: "Up to 3%", docsCount: 5,
    }),
    L({
      id: "loanable_sba_fast", name: "SBA (Fast-Track) 7(a)", ourName: "SBA 7(a) loan — Fast-Track",
      description: "Working capital. 2 years in business, no bankruptcy in 2 years. DSCR 1.15x on the business.",
      kind: "sba", lines: ["term"], vocab: "credit",
      amount: { min: 50_000, max: 150_000, text: "$50,000 – $150,000" }, minCredit: 640, minRevenue: rev(125_000, "year", "$125,000/yr"),
      minMonthsInBusiness: 24, term: "Up to 10 years", closeTime: "15 days", payment: "Monthly", commissionPrinted: "Up to 2%", docsCount: 17,
      conditions: ["No bankruptcy in 2 years", "DSCR 1.15x on the business"],
    }),
    L({
      id: "loanable_sba_boost", name: "SBA (Boost) 7(a)", ourName: "SBA 7(a) loan — Boost",
      description: "Working capital, refinance, equipment, or inventory. 2 years in business, no bankruptcy in 3 years. DSCR 1.15x",
      kind: "sba", lines: ["term"], vocab: "credit",
      amount: { min: 150_000, max: 350_000, text: "$150,000 – $350,000" }, minCredit: 660, minRevenue: rev(250_000, "year", "$250,000/yr"),
      minMonthsInBusiness: 24, term: "Up to 10 years", closeTime: "30–45 days", payment: "Monthly", commissionPrinted: "Up to 2%", docsCount: 17,
      conditions: ["No bankruptcy in 3 years", "DSCR 1.15x"],
    }),
    L({
      id: "loanable_sba_core", name: "SBA (Core 7(a))", ourName: "SBA 7(a) loan — Core",
      description: "Also covers real estate, acquisition, and expansion. No bankruptcy in 3 years. DSCR 1.25x business / 1.10x global. Credit can be lower by exception.",
      kind: "sba", lines: ["term"], vocab: "credit",
      amount: { min: 350_000, max: 5_000_000, text: "$350,000 – $5,000,000" }, minCredit: 650, minRevenue: rev(500_000, "year", "$500,000/yr"),
      // Fast-Track and Boost print "2 years in business"; the Core row's own text does not repeat it. Not printed = not published → a confirm item, never a fail.
      term: "Up to 10 years", closeTime: "60 days", payment: "Monthly", commissionPrinted: "Up to 2%", docsCount: 17,
      conditions: ["No bankruptcy in 3 years", "DSCR 1.25x business / 1.10x global", "Loanable says credit can be lower by exception", "Loanable's other SBA rows print 2 years in business; this row does not repeat it"],
    }),
    L({
      id: "loanable_re_bridge", name: "Real Estate Bridge Loan", ourName: "Real estate bridge loan",
      description: "Bridge loans only, on residential investment and commercial real estate. $5,000,000 minimum.",
      kind: "real_estate", lines: ["asset"], vocab: "credit",
      amount: { min: 5_000_000, max: 50_000_000, text: "$5,000,000 – $50,000,000" }, minCredit: 650, minRevenue: null,
      term: "6–36 months", closeTime: "7–30 days", payment: "Interest-only", commissionPrinted: "Up to 3%", docsCount: 8,
      conditions: ["Bridge loans only, on residential investment and commercial real estate", "$5,000,000 minimum"],
    }),
    L({
      id: "loanable_factoring", name: "Invoice Factoring", ourName: "Invoice factoring",
      description: "Sell B2B invoices for immediate cash.",
      kind: "receivables", lines: ["asset"], vocab: "credit",
      amount: { min: 10_000, max: 10_000_000, text: "$10,000 – $10,000,000" }, minCredit: "n/a", minRevenue: rev(25_000, "month", "$25,000/mo"),
      term: "Per invoice", closeTime: "1–5 days", payment: "Per invoice", commissionPrinted: "not printed", docsCount: null,
    }),
    L({
      id: "loanable_heloc", name: "HELOC", ourName: "Home equity line",
      description: "Primary residence or second home.",
      kind: null, lines: [], vocab: "credit", offer: "not_offered", notOfferedReason: CONSUMER,
      amount: { min: 25_000, max: 2_000_000, text: "$25,000 – $2,000,000" }, minCredit: 660, minRevenue: null,
      term: "Revolving / 5–30 years", closeTime: "14–45 days", payment: "Interest-only / revolving", commissionPrinted: "Up to 5%", docsCount: 5,
    }),
    L({
      id: "loanable_card_stacking", name: "Business Credit Card Stacking", ourName: "Credit-card stacking",
      description: "0% intro APR ... early-stage operators",
      kind: null, lines: [], vocab: "credit", offer: "not_offered",
      notOfferedReason: CONSUMER,
      amount: { min: 10_000, max: 250_000, text: "$10,000 – $250,000" }, minCredit: 680, minRevenue: null,
      term: "12–18 months 0% intro", closeTime: "7–14 days", payment: "Monthly", commissionPrinted: "not printed", docsCount: null,
    }),
    L({
      id: "loanable_personal", name: "Personal loan", ourName: "Personal loan",
      description: null,
      kind: null, lines: [], vocab: "credit", offer: "not_offered",
      notOfferedReason: "Consumer product — not offered by us. Loanable's Product Guide has no row for it (it appears only as a product key in their partner API docs); never submit, never quote.",
      amount: null, minCredit: null, minRevenue: null,
      term: NOT_PUBLISHED, closeTime: NOT_PUBLISHED, payment: NOT_PUBLISHED, commissionPrinted: "not printed", docsCount: null,
    }),
  ],
};

const ELITE_RANGE = { min: 10_000, max: 5_000_000, text: "$10K – $5M" };
const E = (id: string, name: string, ourName: string, kind: MarketplaceKind | null, lines: MarketplaceLineId[], vocab: "advance" | "credit", commissionPrinted: string): MarketplaceProduct => ({
  id, name, ourName, description: null, kind, lines, vocab, offer: "offered",
  amount: null, minCredit: null, minRevenue: null, minMonthsInBusiness: null,
  term: NOT_PUBLISHED, closeTime: NOT_PUBLISHED, payment: NOT_PUBLISHED, commissionPrinted, conditions: [], docs: null, docsCount: null,
});
const ELITE_OTHER_COMMISSION = "not published for this product";

const ELITE_FUNDERS: Marketplace = {
  id: "elite_funders",
  name: "Elite Funders",
  live: false,
  routing: "Elite Funders: we keep the merchant and close the deal ourselves.",
  range: ELITE_RANGE,
  lenders: "Elite Funders says: “70+ lenders”, “13 products” — seven are named on its partner pages.",
  howSent: [
    "Submit the complete package through Elite Funders' partner portal: a completed business funding application and recent business bank statements.",
    "Elite Funders matches it across its lenders; we present the offer to the merchant and close.",
  ],
  howPaid:
    "Elite Funders says: “6–12 points on eligible funded revenue-based transactions” (one point = 1% of the funded amount), and that commissions vary by product, deal size and partner type. Clawback terms may apply when a funded account defaults early.",
  commissionLabel: "Commission as Elite Funders prints it",
  whoWorksMerchant: "We do. Elite Funders says: “You close the deal.” A declined file remains our client.",
  merchantMinimums: "Merchant minimums (revenue, credit score, time in business) are not published — confirm each with Elite Funders.",
  cautions: [],
  source: ELITE_SRC,
  products: [
    E("elite_rbf", "Revenue-based financing / MCA", "Revenue-based advance", "advance", ["micro", "wc", "bridge"], "advance", "6–12 points"),
    E("elite_term", "Business term loans", "Business term loan", "term_loan", ["term"], "credit", ELITE_OTHER_COMMISSION),
    E("elite_loc", "Lines of credit", "Line of credit", "line_of_credit", ["term"], "credit", ELITE_OTHER_COMMISSION),
    E("elite_sba", "SBA", "SBA loan", "sba", ["term"], "credit", ELITE_OTHER_COMMISSION),
    E("elite_consolidation", "Debt consolidation", "Debt consolidation", null, ["term"], "credit", ELITE_OTHER_COMMISSION),
    E("elite_factoring", "Invoice factoring", "Invoice factoring", "receivables", ["asset"], "credit", ELITE_OTHER_COMMISSION),
    // Named on the partner pages with no description: it is not said whether this is an advance or credit, so it is listed and never matched.
    E("elite_working_capital", "Working capital", "Working capital (kind not stated)", null, [], "credit", ELITE_OTHER_COMMISSION),
  ],
};

/** Display order after 1 West: the one where we keep the merchant first. */
export const MARKETPLACES: Marketplace[] = [ELITE_FUNDERS, LOANABLE];
export const marketplace = (id: MarketplaceId): Marketplace => MARKETPLACES.find((m) => m.id === id)!;

/** The same routing line for 1 West, so the three read side by side. */
export const ONE_WEST_ROUTING_LINE = "1 West: their salespeople work the merchant.";

/** What each marketplace lists on one of OUR lines (offered products only). */
export function marketplacesForLine(lineId: string): { marketplace: Marketplace; products: MarketplaceProduct[] }[] {
  return MARKETPLACES.map((m) => ({ marketplace: m, products: m.products.filter((p) => p.offer === "offered" && (p.lines as string[]).includes(lineId)) })).filter((x) => x.products.length > 0);
}

/** The broker-registration class for a kind — read off 1 West's catalog so the gate is literally the same one. */
const KIND_AS_ONE_WEST: Record<MarketplaceKind, OneWestProductId> = {
  advance: "working_capital", term_loan: "line_of_credit", line_of_credit: "line_of_credit", equipment: "equipment", sba: "sba", receivables: "receivables", real_estate: "real_estate",
};
export function marketplaceBrokerClass(kind: MarketplaceKind): BrokerProductClass | null {
  return ONE_WEST_CATALOG.find((p) => p.id === KIND_AS_ONE_WEST[kind])?.brokerClass ?? null;
}

// ── The live setting ─────────────────────────────────────────────────────────
export const MARKETPLACES_LIVE_SETTING_KEY = "marketplaces_live";
/** The VALUE of platform_settings.marketplaces_live. */
export type MarketplacesLive = Partial<Record<MarketplaceId, { live_on?: string | null }>>;
/** absent = no row (nobody live) · ok = row read · unreadable = the read failed or the value is malformed (nobody live, AND flagged). */
export type MarketplacesLiveRead = { status: "ok" | "absent" | "unreadable"; live: MarketplacesLive | null; reason: string | null };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Turn the result of the settings read into one of three states. Never throws. */
export function parseMarketplacesLive(row: { value?: unknown } | null | undefined, error?: { message?: string } | null): MarketplacesLiveRead {
  if (error) return { status: "unreadable", live: null, reason: `the marketplaces_live setting could not be read (${error.message ?? "read failed"})` };
  if (row === null || row === undefined) return { status: "absent", live: null, reason: null };
  const v = row.value;
  if (v === null || v === undefined) return { status: "absent", live: null, reason: null };
  if (typeof v !== "object" || Array.isArray(v)) return { status: "unreadable", live: null, reason: "the marketplaces_live setting is not an object" };
  const live: MarketplacesLive = {};
  for (const m of MARKETPLACES) {
    const cell = (v as Record<string, unknown>)[m.id];
    if (cell === undefined || cell === null) continue;
    if (typeof cell !== "object" || Array.isArray(cell)) return { status: "unreadable", live: null, reason: `the marketplaces_live entry for ${m.id} is not an object` };
    const on = (cell as { live_on?: unknown }).live_on;
    if (on === undefined || on === null) continue;
    if (typeof on !== "string" || !DATE.test(on) || Number.isNaN(Date.parse(on))) return { status: "unreadable", live: null, reason: `the marketplaces_live entry for ${m.id} has a live_on that is not a YYYY-MM-DD date` };
    live[m.id] = { live_on: on };
  }
  return { status: "ok", live, reason: null };
}

/** Live = a live_on date on or before today. Anything else — no setting, no entry, a future date — is not live. */
export function isMarketplaceLive(live: MarketplacesLive | null | undefined, id: MarketplaceId, today: string): boolean {
  const on = live?.[id]?.live_on;
  return typeof on === "string" && DATE.test(on) && on <= today;
}
