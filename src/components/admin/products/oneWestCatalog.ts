// ─────────────────────────────────────────────────────────────────────────────
// 1 WEST PRODUCT CATALOG — the eight partner product sheets, as data.
//
// SOURCE: eight PDFs from the 1 West partner portal (Resources → 1West Product
// Info), handed over by the owner on 2026-12-28 and transcribed by the main
// session. Every quoted string below is 1 WEST'S OWN WORDING from the sheet named
// in `source`; every figure is a figure printed on that sheet. Nothing here is our
// opinion. When we show a quoted list to the team it is attributed: "1 West says: …".
//
// Where two of 1 West's own sheets disagree, BOTH values are kept (`contested`) —
// never one picked silently. When a contested figure decides a check, the engine
// uses the more permissive value and turns it into a "confirm with 1 West" item,
// never a block.
//
// OURS, NOT 1 WEST'S (kept apart on purpose):
//   · `vocab` / `brokerClass` / `offer` are OUR classifications.
//   · An advance is never called a "loan" in our own words. 1 West's "Unsecured
//     Working Capital" is the advance-style product (fixed daily/weekly ACH).
//   · Home Equity is credit secured by the owner's residence. Whether we may broker
//     or refer it has NOT been cleared (on the counsel list) — it is in the catalog
//     as facts and is never offered as a recommendation or a backup.
//
// This file is part of the lockstep edge copy (scripts/sync-edge-product-fit.mjs).
// ─────────────────────────────────────────────────────────────────────────────
import type { BrokerProductClass } from "@/components/admin/products/lines";

export type OneWestProductId = "working_capital" | "line_of_credit" | "equipment" | "sba" | "receivables" | "real_estate" | "home_equity";

/** A figure 1 West's own sheets print two ways. `use` is the more permissive one. */
export type Contested<T> = { field: string; values: { value: T; source: string }[]; use: T; note: string };

export type OneWestProduct = {
  id: OneWestProductId;
  /** 1 West's name for it. */
  name: string;
  /** 1 West's one-paragraph description, quoted. */
  summary: string;
  amount: { min: number; max: number; text: string };
  term: string;
  repayment: string;
  collateral: string;
  timeToFund: string;
  /** Minimums to submit. null = the sheet gives no such figure. */
  minMonthsInBusiness: number | null;
  minMonthlyRevenue: number | null;
  minFico: number | null;
  /** The sheet's own "Minimums to submit" line, quoted. */
  minimumsText: string;
  /** Statement months the DOCS list asks for. The all-products banner says 4 on every deal. */
  statementMonths: number;
  contested: Contested<number | string>[];
  /** "Docs to submit" — the exact list, in the sheet's order. */
  docs: string[];
  /** "Send us this deal for". */
  sendUsFor: string[];
  /** "Not a fit for". */
  notAFitFor: string[];
  /** The sheet's boxed note: sizing rule, good to know, what underwriters weigh, programs… */
  weighs: { title: string; text: string } | null;
  /** The product sheet's "How to submit", quoted. */
  howToSubmit: string;
  source: { sheet: string; updated: string };
  // ── ours ──
  /** What we call the money in our own words. */
  vocab: "advance" | "credit";
  /** Which broker-registration class it falls in (lines.ts BROKER_FILING). null = not researched for this product. */
  brokerClass: BrokerProductClass | null;
  /** "not_cleared" = recorded as facts only; never recommended, never a backup. */
  offer: "cleared" | "not_cleared";
  notClearedReason?: string;
};

export const ONE_WEST_SHEETS_NOTICE =
  "For partner use only. Not for distribution to borrowers. All offers are subject to funder approval. Amounts, terms and funding times vary by funder and deal.";
export const ONE_WEST_PARTNER_CONTACT = { name: "Mike Bernier", email: "mike@1west.com", phone: "(888) 881-9378" };
/** Partner Guide (Updated Dec 2026) — applies to every 1 West path. */
export const ONE_WEST_STATEMENT_RULE = "Every deal needs at least 4 months of business bank statements. No statements, no submission.";
export const ONE_WEST_STATEMENT_MONTHS = 4;
/** Partner Guide — how to submit, quoted. The product sheets differ (see each product's `contested`). */
export const ONE_WEST_GUIDE_HOW_TO_SUBMIT = "Working Capital: your partner portal. All other products: send the deal and docs to your partner contact.";
export const ONE_WEST_GUIDE = { sheet: "Partner Guide (all products)", updated: "Dec 2026" };
/** Partner Guide — qualification tiers, quoted. */
export const ONE_WEST_TIERS = [
  { tier: "MINIMUM", text: "$10K+/mo revenue, 6+ months in business, 550+ FICO, $1,000 ADB" },
  { tier: "IDEAL", text: "$250K+/yr revenue, 2+ years in business, 600+ FICO, $2,500 ADB" },
  { tier: "PREMIUM", text: "$500K+/yr revenue, 5+ years in business, 650+ FICO, $5,000 ADB" },
];
/** OURS: the portal forms have no product field (checked in the live portal 2026-12-28). */
export const ONE_WEST_PRODUCT_FIELD_RULE =
  "1 West's portal has no product field — write the product in “Notes for 1West” (portal) or `purpose` (API, packages only).";

const SHEET = (sheet: string) => ({ sheet, updated: "Nov 2026" });
const channel = (sheetSays: string, sheet: string): Contested<string> => ({
  field: "How to submit",
  values: [
    { value: sheetSays, source: `${sheet} sheet` },
    { value: ONE_WEST_GUIDE_HOW_TO_SUBMIT, source: "Partner Guide" },
  ],
  use: sheetSays,
  note: "1 West's sheets name different channels — confirm with the partner contact which one they want.",
});
const statements6 = (sheet: string): Contested<number> => ({
  field: "Statement months",
  values: [
    { value: 4, source: "Partner Guide banner (“at least 4 months” on every deal)" },
    { value: 6, source: `${sheet} sheet, docs list (“Last 6 months of business bank statements”)` },
  ],
  use: 4,
  note: "4 months gets it submitted per the banner; the product's own docs list asks for 6 — send 6 if the merchant has them.",
});

export const ONE_WEST_CATALOG: OneWestProduct[] = [
  {
    id: "working_capital",
    name: "Unsecured Working Capital",
    summary:
      "Fast funding sized to the business's cash flow, with no collateral. Repaid through fixed daily or weekly payments via ACH from the business bank account.",
    amount: { min: 5_000, max: 1_000_000, text: "$5K to $1M per deal" },
    term: "2 to 24 mo, fixed payments",
    repayment: "Daily or weekly, ACH debit",
    collateral: "None, cash-flow based",
    timeToFund: "2 to 4 hrs after docs are in",
    minMonthsInBusiness: 6,
    minMonthlyRevenue: 10_000,
    minFico: 500,
    minimumsText: "6+ months in business · $10K+ monthly revenue · 500+ FICO",
    statementMonths: 4,
    contested: [
      {
        field: "Minimum FICO",
        values: [
          { value: 500, source: "Unsecured Working Capital sheet (Updated Nov 2026)" },
          { value: 550, source: "Partner Guide table and MINIMUM tier (Updated Dec 2026)" },
        ],
        use: 500,
        note: "1 West's own sheets disagree: 500+ on the product sheet, 550+ in the Partner Guide. A score between them is a question for 1 West, not a decline.",
      },
      channel("Send a completed application and Bank Statements to partnersubs@1west.com.", "Unsecured Working Capital"),
    ],
    docs: ["Signed business application", "Last 4 months of business bank statements", "Voided business check", "Government-issued photo ID"],
    sendUsFor: [
      "Payroll, rent and utilities",
      "Inventory against orders already in hand",
      "Staff or materials for a won contract",
      "Bridging slow payers or a seasonal dip",
      "Equipment repairs or a marketing push",
    ],
    notAFitFor: ["Covering ongoing losses", "Pre-revenue businesses (try SBA or Equipment)", "Deposits too thin to carry daily or weekly debits"],
    weighs: {
      title: "Sizing rule of thumb",
      text: "Offers typically run up to about 125% of monthly revenue, so $40K a month in deposits could see up to roughly $50K. Industry, credit and revenue consistency move the final number.",
    },
    howToSubmit: "Send a completed application and Bank Statements to partnersubs@1west.com.",
    source: SHEET("Unsecured Working Capital"),
    vocab: "advance",
    brokerClass: "advance",
    offer: "cleared",
  },
  {
    id: "line_of_credit",
    name: "Lines of Credit",
    summary:
      "A revolving line of credit allows the merchant to draw on as needed basis, paying interest only on what they use. Available credit is restored as they repay.",
    amount: { min: 5_000, max: 500_000, text: "$5K to $500K per line" },
    term: "3 to 24 mo, renewable",
    repayment: "Daily/Weekly/Monthly, options vary",
    collateral: "Either, secured or unsecured",
    timeToFund: "2 to 4 hrs after docs are in",
    minMonthsInBusiness: 6,
    minMonthlyRevenue: 20_000,
    minFico: 600,
    minimumsText: "6+ months in business · $20K+ monthly revenue · 600+ FICO",
    statementMonths: 6,
    contested: [statements6("Lines of Credit"), channel("Send a completed application and Bank Statements to partnersubs@1west.com.", "Lines of Credit")],
    docs: ["Business application", "Last 6 months of business bank statements", "Online banking connection (preferred)"],
    sendUsFor: ["Unplanned expenses", "Bridging slow, project-based billing", "Ongoing or seasonal cash-flow gaps", "Funds now and funding in the near future"],
    notAFitFor: ["One large purchase (try Equipment)", "Merchants without 6 months of statements"],
    weighs: {
      title: "Good to know",
      text: "Interest accrues only on the drawn balance, so an idle line costs the merchant little to keep open. Secured lines typically get better rates and terms.",
    },
    howToSubmit: "Send a completed application and Bank Statements to partnersubs@1west.com.",
    source: SHEET("Lines of Credit"),
    vocab: "credit",
    brokerClass: "loan",
    offer: "cleared",
  },
  {
    id: "equipment",
    name: "Equipment Financing",
    summary: "Loans or leases for new or used equipment. The equipment is the collateral, and the lender pays the vendor directly.",
    amount: { min: 10_000, max: 5_000_000, text: "$10K to $5M per deal" },
    term: "5 to 60 mo, loan or lease",
    repayment: "Fixed over the term (Partner Guide: Monthly)",
    collateral: "The equipment, released at payoff",
    timeToFund: "About 1 week after docs are in",
    minMonthsInBusiness: 24,
    minMonthlyRevenue: 10_000,
    minFico: 650,
    minimumsText: "2+ year in business · $10K+ monthly revenue · 650+ FICO",
    statementMonths: 6,
    contested: [statements6("Equipment Financing"), channel("Send the documentation listed above to partnersubs@1west.com.", "Equipment Financing")],
    docs: ["Business application", "Last 6 months of business bank statements", "Equipment invoice", "Most recent business tax return"],
    sendUsFor: ["Vehicles and construction equipment", "Medical or manufacturing gear", "Tech, software and furniture", "Merchants who want to keep cash on hand"],
    notAFitFor: ["Cash against equipment already owned (no leasebacks)", "Down payments or installation (try Working Capital)"],
    weighs: {
      title: "Loan or lease",
      text: "Loan: the merchant owns the equipment from day one. Lease: at the end of the term they return it, renew, or buy it out.",
    },
    howToSubmit: "Send the documentation listed above to partnersubs@1west.com.",
    source: SHEET("Equipment Financing"),
    vocab: "credit",
    brokerClass: "equipment",
    offer: "cleared",
  },
  {
    id: "sba",
    name: "SBA Loans",
    summary:
      "Long-term, SBA-guaranteed financing with fixed monthly payments for established businesses. More paperwork and a longer timeline than working capital.",
    amount: { min: 50_000, max: 5_000_000, text: "$50K to $5M per deal" },
    term: "10 to 25 yrs, where applicable",
    repayment: "Monthly, fixed payments",
    collateral: "Varies, real estate over $350K",
    timeToFund: "About 1 month, SBA timeline",
    minMonthsInBusiness: 36,
    minMonthlyRevenue: 50_000,
    minFico: 650,
    minimumsText: "3+ years in business · $50K+ monthly revenue · 650+ FICO",
    statementMonths: 6,
    contested: [statements6("SBA Loans"), channel("Send documentation listed above to partnersubs@1west.com.", "SBA Loans")],
    docs: ["Last 6 months of business bank statements", "Business debt schedule", "2 years of business tax returns", "Interim YTD P&L and balance sheet"],
    sendUsFor: ["Expansion or construction", "Working capital or supplies", "Equipment or land", "Refinancing existing debt", "Buying an existing business"],
    notAFitFor: ["Under 3 years in business or below 650 FICO", "Needs cash in days (try Working Capital)", "Over $350K with no real estate to pledge"],
    weighs: {
      title: "Programs",
      text: "SBA 7(a), 504 and microloans. Set expectations early: this is the most document-heavy product we offer, and the timeline runs weeks, not days.",
    },
    howToSubmit: "Send documentation listed above to partnersubs@1west.com.",
    source: SHEET("SBA Loans"),
    vocab: "credit",
    brokerClass: "sba",
    offer: "cleared",
  },
  {
    id: "receivables",
    name: "Accounts Receivable Financing",
    summary: "Funding against the merchant's unpaid invoices. The receivables are the collateral, so their clients' credit carries the most weight.",
    amount: { min: 10_000, max: 10_000_000, text: "$10K to $10M per deal" },
    term: "No minimum, tied to invoices (client terms: Net 30 to 120 invoice terms)",
    repayment: "As invoices pay (Partner Guide)",
    collateral: "Receivables, unpaid client invoices",
    timeToFund: "About 2 weeks after docs are in",
    minMonthsInBusiness: 24,
    minMonthlyRevenue: 10_000,
    minFico: 550,
    minimumsText: "2+ years in business · $10K+ monthly revenue · 550+ FICO",
    statementMonths: 4,
    contested: [],
    docs: ["A/R aging report", "Business debt schedule", "2 years of business tax returns", "Interim YTD P&L and balance sheet", "Last 4 months of business bank statements"],
    sendUsFor: [
      "B2B businesses with slow-paying clients",
      "Heavy payroll or supplier bills",
      "Tech and IT services on long terms",
      "Growth, expansion or new equipment",
      "Refinancing term debt into a facility",
    ],
    notAFitFor: ["No receivables or creditworthy clients", "Under 2 years in business"],
    weighs: {
      title: "What underwriters weigh",
      text: "Client creditworthiness matters most. Stable or growing income and a clean A/R report make the strongest file.",
    },
    howToSubmit: "Send the deal and docs to your partner contact.",
    source: SHEET("Accounts Receivable Financing"),
    vocab: "credit",
    // The 2026-12-28 registration research did not cover receivables financing.
    brokerClass: null,
    offer: "cleared",
  },
  {
    id: "real_estate",
    name: "Real Estate Financing",
    summary: "Commercial property loans on a 1st or 2nd lien, to buy, renovate or expand commercial property in all 50 states.",
    amount: { min: 100_000, max: 20_000_000, text: "$100K to $20M+ per deal" },
    term: "1 to 30 yrs, interest-only options",
    repayment: "Monthly (Partner Guide)",
    collateral: "The property, 1st or 2nd lien",
    timeToFund: "2 to 3 weeks after docs are in",
    minMonthsInBusiness: 6,
    minMonthlyRevenue: null,
    minFico: 500,
    minimumsText: "Equity: 50% or more or Down Payment · Collateral: Eligible Real Estate · Credit: Flexible, Program Specific",
    statementMonths: 4,
    contested: [
      {
        field: "Minimums",
        values: [
          { value: "6+ mo · 500+", source: "Partner Guide table" },
          { value: "Equity: 50% or more or Down Payment · Collateral: Eligible Real Estate · Credit: Flexible, Program Specific", source: "Real Estate Financing sheet" },
        ],
        use: "6+ mo · 500+",
        note: "The guide gives time-in-business and FICO; the product sheet gives equity and collateral and calls credit flexible. Confirm with the partner contact.",
      },
      {
        field: "Bank statements",
        values: [
          { value: "Every deal needs at least 4 months of business bank statements.", source: "Partner Guide banner" },
          { value: "Flexible underwriting options available. Tax returns and bank statements are not always required.", source: "Real Estate Financing sheet" },
        ],
        use: "Flexible underwriting options available. Tax returns and bank statements are not always required.",
        note: "Send the statements if the merchant has them; the product sheet says they are not always required.",
      },
      {
        field: "Maximum amount",
        values: [
          { value: "$100K to $20M", source: "Partner Guide table" },
          { value: "$100K to $20M+", source: "Real Estate Financing sheet" },
        ],
        use: "$100K to $20M+",
        note: "The sheet leaves the top open.",
      },
      channel("Send documentation listed above to partnersubs@1west.com.", "Real Estate Financing"),
    ],
    docs: ["1003 application", "Personal financial statement", "Real estate schedule", "2 years of business tax returns", "Last 4 months of business bank statements"],
    sendUsFor: ["Buying commercial property", "Renovating or expanding a property", "Offices, retail, hotels, apartments", "Developers, funds, trusts, REITs"],
    notAFitFor: ["Residential property", "Needs cash in days (try Working Capital)"],
    weighs: {
      title: "Good to know",
      text: "These deals go to specialist real estate lenders and take longer than working capital. A down payment applies: confirm the amount with your partner contact before quoting.",
    },
    howToSubmit: "Send documentation listed above to partnersubs@1west.com.",
    source: SHEET("Real Estate Financing"),
    vocab: "credit",
    brokerClass: "loan",
    offer: "cleared",
  },
  {
    id: "home_equity",
    name: "Home Equity Line Of Credit",
    summary: "A line of credit secured by the owner's home equity. Draw as needed, with interest-only draw periods available and no prepayment penalty.",
    amount: { min: 25_000, max: 750_000, text: "$25K to $750K, appraisal over $400K" },
    term: "10 to 30 yrs, 2 to 5 yr draw",
    repayment: "Monthly, no prepay penalty",
    collateral: "Home equity, owner's residence",
    timeToFund: "5 to 10 days after docs are in",
    minMonthsInBusiness: 6,
    minMonthlyRevenue: 10_000,
    minFico: 620,
    minimumsText: "6+ months in business · $10K+ monthly revenue · 620+ FICO (typical)",
    statementMonths: 4,
    contested: [channel("Send documentation listed above to partnersubs@1west.com.", "Home Equity Line Of Credit")],
    docs: [
      "Application and government-issued ID",
      "2 years of tax returns",
      "Last 4 months of business bank statements",
      "Proof of ownership and mortgage statement",
      "Appraisal or home value estimate",
    ],
    sendUsFor: ["Owners with real equity in their home", "Business expansion or cash flow", "Debt consolidation", "Home improvement or unexpected costs"],
    notAFitFor: ["Under 15% equity, or DTI of 50%+", "Under 2 years of stable income", "Multi-family or commercial property", "Recent missed mortgage payments"],
    weighs: {
      title: "Eligible property",
      text: "Single-family homes, condos and townhouses, primary or secondary residence. Equity and market value drive the decision.",
    },
    howToSubmit: "Send documentation listed above to partnersubs@1west.com.",
    source: SHEET("Home Equity Line Of Credit"),
    vocab: "credit",
    brokerClass: null,
    offer: "not_cleared",
    notClearedReason:
      "Not cleared to offer — it is credit secured by the owner's residence, and whether we may broker or refer it is on the counsel list. Recorded as facts only.",
  },
];

export const oneWestProduct = (id: OneWestProductId): OneWestProduct => ONE_WEST_CATALOG.find((p) => p.id === id)!;
