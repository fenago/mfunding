// Universal application (PREVIEW) — product sheets and the figures the checks read.
//
// 1 West: built from ONE_WEST_CATALOG (the eight partner product sheets, already
// transcribed as data). Nothing is retyped here — the catalog is read.
// Bitty: shown as DIFFERENCES from 1 West's working capital sheet. Every Bitty
// figure names the repo file it was read from; where Bitty's own documents
// disagree, both values are kept.
//
// A value no source states is `null` in RULES and "not stated" in the sheet. A
// check built on a null never blocks.
import {
  ONE_WEST_CATALOG,
  ONE_WEST_GUIDE,
  ONE_WEST_GUIDE_HOW_TO_SUBMIT,
  ONE_WEST_PARTNER_CONTACT,
  ONE_WEST_PRODUCT_FIELD_RULE,
  ONE_WEST_STATEMENT_RULE,
  ONE_WEST_TIERS,
  type OneWestProduct,
  type OneWestProductId,
} from "../../components/admin/products/oneWestCatalog";
import { BITTY_INDUSTRY_NOTICE, BITTY_PROHIBITED } from "../../components/admin/funder/bittyIndustries";
import type { FunderId, SheetView, UProduct } from "./types";

export const FUNDER_LABELS: Record<FunderId, string> = { one_west: "1 West", bitty: "Bitty" };
export const STATEMENT_MONTHS_REQUIRED = 4;
export const NOT_STATED = "not stated";

/** Our product → 1 West's sheet. term_loan has none. */
const ONE_WEST_SHEET_FOR: Record<UProduct, OneWestProductId | null> = {
  advance: "working_capital",
  term_loan: null,
  line_of_credit: "line_of_credit",
  equipment: "equipment",
  sba: "sba",
};

export function fundersFor(product: UProduct): FunderId[] {
  return product === "advance" ? ["one_west", "bitty"] : ["one_west"];
}

export function oneWestSheet(product: UProduct): OneWestProduct | null {
  const id = ONE_WEST_SHEET_FOR[product];
  return id ? ONE_WEST_CATALOG.find((p) => p.id === id) ?? null : null;
}

// ── The figures the checks read ──────────────────────────────────────────────
/** A floor with its attributed source. `confirmBelow` = a second, higher figure from the same funder: between the two is a question, not a decline. */
export type Floor = { value: number; basis: string; confirmBelow?: { value: number; note: string } };
export type Rules = {
  funder: FunderId; product: UProduct;
  /** false = the funder publishes no credit box for this product; every floor is "confirm", never a decline. */
  hasProductSheet: boolean;
  minFico: Floor | null;
  minMonthlyRevenue: Floor | null;
  minMonthsInBusiness: Floor | null;
  amount: { min: number; max: number; text: string; basis: string; maxContested?: { value: number; note: string } } | null;
};

const money = (n: number) => `$${n.toLocaleString("en-US")}`;

function oneWestRules(product: UProduct): Rules {
  const p = oneWestSheet(product);
  if (!p) {
    // No term-loan sheet. The only band 1 West prints is the Partner Guide MINIMUM
    // tier, which is the door into 1 West and not a term-loan credit box — so it can
    // raise a "confirm", never a decline.
    const door = `1 West ${ONE_WEST_GUIDE.sheet}, ${ONE_WEST_GUIDE.updated}, MINIMUM tier: “${ONE_WEST_TIERS[0].text}”. 1 West has no product sheet for term loans, so this is the door into 1 West, not a term-loan credit box`;
    return {
      funder: "one_west", product, hasProductSheet: false,
      minFico: { value: 550, basis: door },
      minMonthlyRevenue: { value: 10_000, basis: door },
      minMonthsInBusiness: { value: 6, basis: door },
      amount: null,
    };
  }
  const basis = (what: string) => `1 West ${p.source.sheet} sheet (${p.source.updated}): ${what}`;
  const fico = p.contested.find((c) => c.field === "Minimum FICO");
  const ficoHigh = fico ? Math.max(...fico.values.map((v) => Number(v.value))) : null;
  return {
    funder: "one_west", product, hasProductSheet: true,
    minFico: p.minFico === null ? null : {
      value: p.minFico,
      basis: fico
        ? `1 West prints two figures — ${fico.values.map((v) => `${v.value}+ (${v.source})`).join("; ")}`
        : basis(`“${p.minimumsText}”`),
      ...(fico && ficoHigh !== null && ficoHigh > p.minFico ? { confirmBelow: { value: ficoHigh, note: fico.note } } : {}),
    },
    minMonthlyRevenue: p.minMonthlyRevenue === null ? null : { value: p.minMonthlyRevenue, basis: basis(`“${p.minimumsText}”`) },
    minMonthsInBusiness: p.minMonthsInBusiness === null ? null : { value: p.minMonthsInBusiness, basis: basis(`“${p.minimumsText}”`) },
    amount: { min: p.amount.min, max: p.amount.max, text: p.amount.text, basis: basis(`“${p.amount.text}”`) },
  };
}

// Bitty — every figure with the file it was read from.
const BITTY_SRC = {
  playbook: "src/components/admin/funder/BittyPlaybook.tsx (Bitty Underwriting Guide, October 2026)",
  flows: "src/components/admin/products/flows.ts (Micro line, corrected 2026-12-06 from Bitty's Underwriting Guide v10, Partner Funding Overview and Referral Agreement v6)",
  lines: "src/components/admin/products/lines.ts (Micro line checklist)",
  industries: "src/components/admin/funder/bittyIndustries.ts",
  skill: ".claude/skills/funder-bitty-advance/SKILL.md (generated from the funder record)",
};
export const BITTY = {
  minFico: 500,
  minMonthlyRevenue: 5_000,
  /** Under this is an automatic decline. */
  autoDeclineMonths: 6,
  /** Every tier that carries a price says this. */
  pricedTierMonths: 12,
  amountMin: 2_000,
  amountMaxGuide: 100_000,
  amountMaxOverview: 250_000,
  portal: "https://broker.bittyadvance.com/",
} as const;

const BITTY_RULES: Rules = {
  funder: "bitty", product: "advance", hasProductSheet: true,
  minFico: { value: BITTY.minFico, basis: "Bitty Underwriting Guide (Oct 2026): a FICO under 500, or an open bankruptcy, is an automatic decline" },
  minMonthlyRevenue: { value: BITTY.minMonthlyRevenue, basis: "Bitty Underwriting Guide (Oct 2026): $5,000 a month is the lowest revenue any tier accepts" },
  minMonthsInBusiness: {
    value: BITTY.autoDeclineMonths,
    basis: "Bitty Underwriting Guide (Oct 2026): under 6 months in business is an automatic decline; every tier that carries a price says 12+ months",
    confirmBelow: { value: BITTY.pricedTierMonths, note: "6 to 11 months is not an automatic decline, but no priced tier covers it. Ask Bitty before promising anything." },
  },
  amount: {
    min: BITTY.amountMin, max: BITTY.amountMaxGuide, text: "$2,000 to $100,000",
    basis: "Bitty prints two maximums — $100,000 (Underwriting Guide, Oct 2026: “New Business Funding: $2,000-$100,000”) and $250,000 (Partner Funding Overview)",
    maxContested: { value: BITTY.amountMaxOverview, note: "Quote $100,000. Anything above it is a question for Bitty." },
  },
};

export function rulesFor(funder: FunderId, product: UProduct): Rules | null {
  if (!fundersFor(product).includes(funder)) return null;
  return funder === "bitty" ? BITTY_RULES : oneWestRules(product);
}

// ── Sheet views ──────────────────────────────────────────────────────────────
const GUIDE_LINE = `Partner Guide (${ONE_WEST_GUIDE.updated}): “${ONE_WEST_STATEMENT_RULE}”`;
const TIERS_LINE = `Partner Guide tiers — ${ONE_WEST_TIERS.map((t) => `${t.tier}: ${t.text}`).join(" · ")}`;

function oneWestView(product: UProduct): SheetView {
  const p = oneWestSheet(product);
  if (!p) {
    return {
      funder: "one_west", product,
      name: "Term loan — 1 West has no product sheet",
      summary:
        "1 West has no product sheet for term loans. What is shown here is only what 1 West's Partner Guide says; everything else is not stated and has to be confirmed with the partner contact. No other product's figures are borrowed.",
      // Transcribed from lines.ts ONE_WEST_PRODUCT_MAP (Partner Guide, filed 2026-10-30) — a test checks the row still reads this way.
      amountText: "$25K – $1M (Partner Guide, “Long-term financing”)",
      term: "2–7 years (Partner Guide)",
      repayment: NOT_STATED,
      collateral: NOT_STATED,
      timeToFund: "3–7 days (Partner Guide)",
      minimumsText: `${NOT_STATED} for term loans. ${TIERS_LINE}. The guide prints one band for all its products — it is the door into 1 West, not a term-loan credit box.`,
      sendUsFor: [],
      notAFitFor: [],
      docs: [`${NOT_STATED} for term loans`, GUIDE_LINE],
      sizing: null,
      contested: [],
      howToSubmit: `1 West says (Partner Guide): “${ONE_WEST_GUIDE_HOW_TO_SUBMIT}” Partner contact: ${ONE_WEST_PARTNER_CONTACT.name}, ${ONE_WEST_PARTNER_CONTACT.email}. ${ONE_WEST_PRODUCT_FIELD_RULE}`,
      source: `1 West ${ONE_WEST_GUIDE.sheet} (${ONE_WEST_GUIDE.updated}); product row as recorded in src/components/admin/products/lines.ts. No term-loan product sheet exists.`,
    };
  }
  return {
    funder: "one_west", product,
    name: p.name,
    summary: p.summary,
    amountText: p.amount.text,
    term: p.term,
    repayment: p.repayment,
    collateral: p.collateral,
    timeToFund: p.timeToFund,
    minimumsText: `${p.minimumsText}. ${TIERS_LINE}`,
    sendUsFor: p.sendUsFor,
    notAFitFor: p.notAFitFor,
    docs: [...p.docs, GUIDE_LINE],
    sizing: p.weighs,
    contested: p.contested.map((c) => ({
      field: c.field,
      values: c.values.map((v) => ({ value: String(v.value), source: v.source })),
      note: c.note,
    })),
    howToSubmit: `1 West says: “${p.howToSubmit}” ${ONE_WEST_PRODUCT_FIELD_RULE}`,
    source: `1 West ${p.source.sheet} sheet (Updated ${p.source.updated}) and ${ONE_WEST_GUIDE.sheet} (Updated ${ONE_WEST_GUIDE.updated}), via src/components/admin/products/oneWestCatalog.ts`,
  };
}

function bittyView(): SheetView {
  const base = oneWestSheet("advance")!;
  const m = (n: number) => money(n);
  return {
    funder: "bitty", product: "advance",
    name: "Bitty Advance — small advances",
    summary:
      "Shown as differences from 1 West's Unsecured Working Capital sheet. Bitty takes smaller files, decides automatically off the application and the bank statements, and is submitted through its broker portal.",
    amountText: `${m(BITTY.amountMin)} to ${m(BITTY.amountMaxGuide)} (Underwriting Guide, Oct 2026) — the Partner Funding Overview says up to ${m(BITTY.amountMaxOverview)}`,
    term: "50 to 69 weeks at most, depending on the pricing tier (Underwriting Guide tier grid)",
    repayment: NOT_STATED,
    collateral: NOT_STATED,
    timeToFund: `${NOT_STATED}. The merchant must sign within 5 days of approval.`,
    minimumsText: `${m(BITTY.minMonthlyRevenue)}+ monthly revenue, verified on the bank statements · FICO ${BITTY.minFico}+ and no open bankruptcy · under ${BITTY.autoDeclineMonths} months in business is an automatic decline, and every priced tier says ${BITTY.pricedTierMonths}+ months · business checking account on every file`,
    sendUsFor: [],
    notAFitFor: [
      `Prohibited industries — do not submit at all: ${BITTY_PROHIBITED.join(" · ")}`,
      "19 or more negative days across the last 3 months (automatic decline)",
      "Unresolved cash-advance UCC filings or business funding judgments (automatic decline)",
      "No business checking account — a personal account does not substitute",
    ],
    docs: [
      "Merchant application, keyed into Bitty's broker portal — have our signed advance application to hand",
      `Business bank statements — Bitty states no count; we require ${STATEMENT_MONTHS_REQUIRED} months`,
      "No photo ID to chase: Bitty texts the owner an ID-verification link after signing",
      "Bank link by Plaid at approval",
      "Voided check, or a bank-portal screenshot showing account holder, account number and routing number",
    ],
    sizing: {
      title: "Industry decides the file",
      text: `Bitty says: “${BITTY_INDUSTRY_NOTICE.quotes[0]}” (${BITTY_INDUSTRY_NOTICE.source}). The industry list here is from Bitty's October 2026 guide; Bitty's application dropdown is not the same list, and the dropdown is what decides.`,
    },
    contested: [
      {
        field: "Maximum amount",
        values: [
          { value: m(BITTY.amountMaxGuide), source: "Bitty Underwriting Guide, October 2026 (“New Business Funding: $2,000-$100,000”)" },
          { value: m(BITTY.amountMaxOverview), source: "Bitty Partner Funding Overview, 2026-10-26" },
        ],
        note: "Quote $100,000. Both may be true (more on a renewal), but nothing on file says so.",
      },
      {
        field: "Minimum time in business",
        values: [
          { value: `${BITTY.autoDeclineMonths} months`, source: "Bitty Underwriting Guide, October 2026 — the automatic-decline floor" },
          { value: `${BITTY.pricedTierMonths} months`, source: "Bitty Underwriting Guide, October 2026 — every priced tier" },
        ],
        note: "6 to 11 months is not quoted by any tier. Ask Bitty before promising anything.",
      },
    ],
    howToSubmit: `Bitty's broker portal, ${BITTY.portal} — key the application in and upload the statements. There is no submission email. Bitty approves or declines automatically off the application and the bank statements.`,
    source: [BITTY_SRC.playbook, BITTY_SRC.flows, BITTY_SRC.lines, BITTY_SRC.industries, BITTY_SRC.skill].join("; "),
    deltasFromBase: [
      `Monthly revenue: ${m(BITTY.minMonthlyRevenue)}+ at Bitty, against ${m(base.minMonthlyRevenue ?? 0)}+ at 1 West.`,
      `Amount: ${m(BITTY.amountMin)} to ${m(BITTY.amountMaxGuide)} at Bitty (their overview says ${m(BITTY.amountMaxOverview)} — unsettled), against ${base.amount.text} at 1 West.`,
      `Time in business: under ${BITTY.autoDeclineMonths} months is an automatic decline at Bitty and every priced tier says ${BITTY.pricedTierMonths}+; 1 West says ${base.minMonthsInBusiness}+ months.`,
      `Credit score: ${BITTY.minFico} at Bitty. 1 West prints 500 on its sheet and 550 in its Partner Guide.`,
      "Business checking account: required on every Bitty file. 1 West's sheet does not ask.",
      `Bank statements: Bitty states no count (we still require ${STATEMENT_MONTHS_REQUIRED} months). 1 West says at least 4.`,
      "No photo ID for Bitty — it texts the owner an ID-verification link after signing. 1 West lists a government-issued photo ID.",
      `Industry must match Bitty's list, and ${BITTY_PROHIBITED.length} industries are prohibited outright. 1 West's sheet has no industry list.`,
      "Submitted through Bitty's broker portal, not by email.",
      "Bitty approves or declines automatically off the application and the bank statements.",
    ],
  };
}

export function sheetFor(funder: FunderId, product: UProduct): SheetView | null {
  if (!fundersFor(product).includes(funder)) return null;
  return funder === "bitty" ? bittyView() : oneWestView(product);
}
