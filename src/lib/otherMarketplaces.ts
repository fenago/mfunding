// ─────────────────────────────────────────────────────────────────────────────
// OTHER MARKETPLACES THAT LIST THIS PRODUCT — Loanable and Elite Funders.
//
// They are never the recommendation, never an alternative and never the backup.
// When (and only when) platform_settings.marketplaces_live says one is live, it is
// listed in its own block AFTER the 1 West backup, for the product the
// recommendation is for. Rules:
//   · not live (no setting, no entry, a future date) → this returns null and the
//     saved Product Fit is exactly what it was before these companies existed;
//   · the setting could not be READ → nobody is shown and the block says so — a
//     failed read is not "nobody is live";
//   · the company's printed minimums are checked the way the 1 West backup checks
//     1 West's: a KNOWN fact that fails hides the option, with the reason; an
//     UNKNOWN — including anything the company does not publish — is "confirm";
//   · our broker-registration gate is the same function 1 West goes through
//     (brokerRegistrationCheck), on the same product class;
//   · consumer products and products whose kind the company does not state are
//     never matched;
//   · an advance is never called a "loan" in our words. A company's own document
//     names are kept apart as `printed`.
// No commission figure is put in the saved fit. Pure and deterministic. Part of
// the lockstep edge copy.
// ─────────────────────────────────────────────────────────────────────────────
import type { BrokerRegistrations } from "@/components/admin/products/lines";
import {
  MARKETPLACES,
  NOT_PUBLISHED,
  ONE_MARKETPLACE_AT_A_TIME,
  isMarketplaceLive,
  marketplaceBrokerClass,
  type Marketplace,
  type MarketplaceId,
  type MarketplaceKind,
  type MarketplaceProduct,
  type MarketplacesLive,
} from "@/components/admin/products/marketplaceCatalog";
import type { OneWestProductId } from "@/components/admin/products/oneWestCatalog";
import { brokerRegistrationCheck, type BackupCheck } from "@/lib/oneWestBackup";
import { money, parseCredit, type FitResult, type LineId } from "@/lib/productFit";

export const OTHER_MARKETPLACES_HEADING = "Other marketplaces that list this product";

export type MarketplaceOption = {
  marketplace_id: MarketplaceId;
  marketplace: string;
  product_id: string;
  /** The company's own name for the product. */
  product: string;
  /** What we call it. */
  our_name: string;
  our_words: "advance" | "credit";
  /** The routing difference, one plain line. */
  routing: string;
  /** The company's printed figures. */
  facts: { amount: string; term: string; payment: string; close_time: string; minimums: string };
  /** The file against the printed minimums: known facts pass, unknowns are "confirm". Never a fail — a fail hides the option. */
  minimums: BackupCheck[];
  confirm: string[];
  /** The document list where it is on file. `printed` is the company's own wording. null = not on file. */
  documents: { ours: string; printed: string }[] | null;
  documents_note: string | null;
  how_to_send: string[];
  who_works_merchant: string;
  cautions: string[];
  source: string;
};

export type OtherMarketplaces = {
  heading: string;
  /** read = the live setting was read; unreadable = it was not, and nobody is shown. */
  settings: "read" | "unreadable";
  /** Set when the setting could not be read. */
  flag: string | null;
  product_kind: MarketplaceKind | null;
  options: MarketplaceOption[];
  /** Live marketplaces (or their products) that are NOT offered on this file, and why. */
  not_shown: { marketplace: string; product: string | null; reason: string }[];
  caution: string;
};

export type OtherMarketplacesArgs = {
  result: FitResult;
  /** The recommendation's line and product, when there is one. */
  primary: { lineId: LineId | null; product: string | null } | null;
  /** The 1 West backup's product — used only when there is no recommended line. */
  backupProductId: OneWestProductId | null;
  state: string | null;
  monthsInBusiness: number | null;
  monthlyRevenue: number | null;
  creditScore: string | number | null;
  /** Set when the score is only what the merchant said (names where) — then it is a confirm, never a pass or fail. */
  creditStatedIn?: string | null;
  ask: number | null;
  need?: { b2bInvoices?: boolean | null; equipmentInvoice?: boolean | null; commercialProperty?: boolean | null } | null;
  brokerRegistrations: BrokerRegistrations | null;
  brokerRegistrationsUnread: boolean;
  today: string;
  /** The value of platform_settings.marketplaces_live. null = no row. */
  marketplacesLive: MarketplacesLive | null;
  /** The setting could not be read (or is malformed). */
  marketplacesLiveUnread: boolean;
  marketplacesLiveUnreadReason?: string | null;
};

const exact = (n: number) => `$${n.toLocaleString("en-US")}`;
const BACKUP_KIND: Partial<Record<OneWestProductId, MarketplaceKind>> = {
  working_capital: "advance", line_of_credit: "line_of_credit", equipment: "equipment", sba: "sba", receivables: "receivables", real_estate: "real_estate",
};

/** Which kind of product the recommendation is for. null = a product no marketplace lists (gig, debt relief) or nothing to match. */
export function marketplaceKindFor(primary: OtherMarketplacesArgs["primary"], backupProductId: OneWestProductId | null): MarketplaceKind | null {
  if (primary?.lineId) {
    const p = (primary.product ?? "").toLowerCase();
    if (primary.lineId === "wc" || primary.lineId === "micro" || primary.lineId === "bridge") return "advance";
    if (primary.lineId === "term") return /equipment/.test(p) ? "equipment" : /\bsba\b/.test(p) ? "sba" : /line of credit/.test(p) ? "line_of_credit" : "term_loan";
    if (primary.lineId === "asset") return /real estate|property/.test(p) ? "real_estate" : "receivables";
    return null;
  }
  return backupProductId ? BACKUP_KIND[backupProductId] ?? null : null;
}

function judge(a: OtherMarketplacesArgs, m: Marketplace, p: MarketplaceProduct, kind: MarketplaceKind): BackupCheck[] {
  const checks: BackupCheck[] = [];
  const src = m.source;
  const ask = `confirm with ${m.name}`;

  for (const h of a.result.hardStops.filter((x) => x.scope === "all" || (x.scope === "advance" && p.vocab === "advance")))
    checks.push({ label: p.vocab === "advance" ? "No hard stop on a new advance" : "No hard stop", status: "fail", detail: h.title, source: "our hard stops" });

  // Amount. Cash-flow products are sized by what this run supports, capped at the ask; collateral products by the ask.
  const range = p.amount ?? m.range;
  const collateral = kind === "real_estate" || kind === "receivables";
  const ceiling = collateral ? null : p.vocab === "advance" ? a.result.ceilings.advance : a.result.ceilings.credit;
  const amount = ceiling !== null ? (a.ask !== null ? Math.min(ceiling, a.ask) : ceiling) : a.ask;
  const amountLabel = `Amount ${range.text}`;
  if (amount === null) checks.push({ label: amountLabel, status: "confirm", detail: "the deal is not sized yet", source: src });
  else if (amount < range.min)
    checks.push({ label: amountLabel, status: "fail", detail: `${ceiling !== null && ceiling < (a.ask ?? Infinity) ? "this run supports" : "the ask is"} about ${money(amount)} — under the ${exact(range.min)} minimum ${m.name} prints`, source: src });
  else checks.push({ label: amountLabel, status: "pass", detail: `about ${money(Math.min(amount, range.max))}${amount > range.max ? ` (the ask is above the ${exact(range.max)} top)` : ""}`, source: src });

  // Revenue.
  if (!p.minRevenue) checks.push({ label: "Minimum revenue", status: "confirm", detail: `${m.name}'s minimum revenue for this product is ${NOT_PUBLISHED} — ${ask}`, source: src });
  else {
    const yearly = p.minRevenue.per === "year";
    const label = `${exact(p.minRevenue.amount)}+ ${yearly ? "annual" : "monthly"} revenue`;
    if (a.monthlyRevenue === null) checks.push({ label, status: "confirm", detail: `revenue is not established — ${m.name} prints ${p.minRevenue.text}`, source: src });
    else {
      const have = yearly ? a.monthlyRevenue * 12 : a.monthlyRevenue;
      const met = have >= p.minRevenue.amount;
      checks.push({ label, status: met ? "pass" : "fail", detail: `${yearly ? `${money(a.monthlyRevenue)}/mo is about ${money(have)} a year` : `${money(have)}/mo`} ${met ? "≥" : "<"} ${exact(p.minRevenue.amount)}`, source: src });
    }
  }

  // Credit score.
  if (p.minCredit === null) checks.push({ label: "Minimum credit score", status: "confirm", detail: `${m.name}'s minimum credit score for this product is ${NOT_PUBLISHED} — ${ask}`, source: src });
  else if (p.minCredit !== "n/a") {
    const label = `Credit score ${p.minCredit}+`;
    const r = parseCredit(a.creditScore);
    if (!r) checks.push({ label, status: "confirm", detail: `the credit score is not on file — ${m.name} prints ${p.minCredit}`, source: src });
    else if (a.creditStatedIn) checks.push({ label, status: "confirm", detail: `merchant says ${String(a.creditScore).trim()} (${a.creditStatedIn}, not verified) — ${m.name} prints ${p.minCredit}`, source: src });
    else if (r.high < p.minCredit) checks.push({ label, status: "fail", detail: `score ${r.low === r.high ? r.high : `${r.low}–${r.high}`} is under ${p.minCredit}`, source: src });
    else if (r.low >= p.minCredit) checks.push({ label, status: "pass", detail: `score ${r.low === r.high ? r.low : `${r.low}+`} clears ${p.minCredit}`, source: src });
    else checks.push({ label, status: "confirm", detail: `the score band on file straddles ${p.minCredit} — get the exact score`, source: src });
  }

  // Time in business. Not published is UNKNOWN, never "none".
  if (p.minMonthsInBusiness === null)
    checks.push({ label: "Time in business", status: "confirm", detail: `${m.name}'s time-in-business minimum for this product is ${NOT_PUBLISHED} — that is not the same as none; ${ask}`, source: src });
  else {
    const label = `${p.minMonthsInBusiness % 12 === 0 ? `${p.minMonthsInBusiness / 12}+ years` : `${p.minMonthsInBusiness}+ months`} in business`;
    if (a.monthsInBusiness === null) checks.push({ label, status: "confirm", detail: "time in business is not on file", source: src });
    else checks.push({ label, status: a.monthsInBusiness >= p.minMonthsInBusiness ? "pass" : "fail", detail: `${a.monthsInBusiness} months ${a.monthsInBusiness >= p.minMonthsInBusiness ? "≥" : "<"} ${p.minMonthsInBusiness}`, source: src });
  }

  // What nobody can read off a bank statement.
  if (kind === "receivables") {
    const b = a.need?.b2bInvoices;
    if (b === true) checks.push({ label: "B2B with unpaid invoices", status: "pass", detail: "the business invoices other businesses", source: "what the merchant told us" });
    else if (b === false) checks.push({ label: "B2B with unpaid invoices", status: "fail", detail: "the business has no invoices to fund against", source: "what the merchant told us" });
    else checks.push({ label: "B2B with unpaid invoices", status: "confirm", detail: "Confirm the business invoices other businesses", source: src });
  }
  // The company's other printed conditions — nothing on file answers them.
  for (const c of p.conditions) checks.push({ label: c, status: "confirm", detail: `${m.name} prints this for the product — confirm it`, source: src });

  const reg = brokerRegistrationCheck(a, marketplaceBrokerClass(kind), amount);
  if (reg) checks.push(reg);
  return checks;
}

function minimumsText(m: Marketplace, p: MarketplaceProduct): string {
  if (p.minCredit === null && !p.minRevenue && p.minMonthsInBusiness === null) return `${NOT_PUBLISHED} — ${m.merchantMinimums}`;
  return [
    p.minCredit === null ? `credit score: ${NOT_PUBLISHED}` : p.minCredit === "n/a" ? "credit score: N/A (as printed)" : `credit score ${p.minCredit}+`,
    p.minRevenue ? `revenue ${p.minRevenue.text}` : `revenue: ${NOT_PUBLISHED}`,
    p.minMonthsInBusiness === null ? `time in business: ${NOT_PUBLISHED}` : `${p.minMonthsInBusiness} months in business`,
  ].join(" · ");
}

export function buildOtherMarketplaces(a: OtherMarketplacesArgs): OtherMarketplaces | null {
  const kind = marketplaceKindFor(a.primary, a.backupProductId);
  if (a.marketplacesLiveUnread)
    return {
      heading: OTHER_MARKETPLACES_HEADING, settings: "unreadable",
      flag: `${a.marketplacesLiveUnreadReason ? a.marketplacesLiveUnreadReason.replace(/^./, (c) => c.toUpperCase()) : "Which marketplaces are live could not be read"} — so no other marketplace is shown here. This is not the same as none being live: re-run, or check the marketplaces_live setting.`,
      product_kind: kind, options: [], not_shown: [], caution: ONE_MARKETPLACE_AT_A_TIME,
    };
  const live = MARKETPLACES.filter((m) => isMarketplaceLive(a.marketplacesLive, m.id, a.today));
  if (!live.length) return null;

  const options: MarketplaceOption[] = [];
  const not_shown: OtherMarketplaces["not_shown"] = [];
  for (const m of live) {
    const products = kind ? m.products.filter((p) => p.offer === "offered" && p.kind === kind) : [];
    if (!products.length) {
      not_shown.push({
        marketplace: m.name, product: null,
        reason: kind ? `${m.name} does not list this product` : a.primary?.lineId ? `${m.name} lists nothing we place on this product line` : "no product is recommended on this file, so there is nothing to match",
      });
      continue;
    }
    for (const p of products) {
      const checks = judge(a, m, p, kind!);
      const fails = checks.filter((c) => c.status === "fail");
      if (fails.length) {
        not_shown.push({ marketplace: m.name, product: p.name, reason: fails.map((f) => `${f.label}: ${f.detail}`).join("; ") });
        continue;
      }
      options.push({
        marketplace_id: m.id, marketplace: m.name, product_id: p.id, product: p.name, our_name: p.ourName, our_words: p.vocab,
        routing: m.routing,
        facts: { amount: (p.amount ?? m.range).text, term: p.term, payment: p.payment, close_time: p.closeTime, minimums: minimumsText(m, p) },
        minimums: checks,
        confirm: checks.filter((c) => c.status === "confirm").map((c) => (/^Confirm /.test(c.detail) ? c.detail : `Confirm ${c.label} — ${c.detail}`)),
        documents: p.docs,
        documents_note: p.docs ? null : p.docsCount !== null ? `${m.name} lists ${p.docsCount} documents for this product; the checklist itself is not on file — open it in their portal before promising the merchant a list.` : `${m.name}'s document list for this product is ${NOT_PUBLISHED}.`,
        how_to_send: m.howSent,
        who_works_merchant: m.whoWorksMerchant,
        cautions: [...m.cautions, ONE_MARKETPLACE_AT_A_TIME],
        source: m.source,
      });
    }
  }
  return { heading: OTHER_MARKETPLACES_HEADING, settings: "read", flag: null, product_kind: kind, options, not_shown, caution: ONE_MARKETPLACE_AT_A_TIME };
}
