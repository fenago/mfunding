// ─────────────────────────────────────────────────────────────────────────────
// 1 WEST IS ALWAYS THE BACKUP (owner, 2026-12-28).
//
//   "whenever you recommend something, OneWest is always the backup. We will, at a
//    minimum, know every single thing that we need if we're trying to get an
//    accounts receivable or an MCA or whatever. We'll know exactly what we need to
//    have a full submission."
//
// Every Product Fit recommendation carries one of these blocks. It is built from
// 1 West's own product sheets (oneWestCatalog.ts) and the same known facts the fit
// was judged on. Rules:
//   · a KNOWN fact passes or fails a minimum; an UNKNOWN is "confirm X" — never a block;
//   · a figure 1 West's own sheets print two ways is judged on the more permissive
//     value and shown with BOTH — a score between them is a question for 1 West;
//   · 1 West's lists are quoted and attributed ("1 West says"), never reworded;
//   · our broker-registration gate applies per product and state, exactly as it does
//     to any other funder; when it closes a product the next one the state allows is tried;
//   · Home Equity is never offered — it shows as "not cleared to offer";
//   · if no product's known minimums are met, the backup is 1 West as a LEAD, said plainly.
// Pure and deterministic. Part of the lockstep edge copy.
// ─────────────────────────────────────────────────────────────────────────────
import { BROKER_CLASS_WORDS, BROKER_STATE_NAMES, type BrokerProductClass, type BrokerRegistrations } from "@/components/admin/products/lines";
import {
  ONE_WEST_CATALOG,
  ONE_WEST_GUIDE,
  ONE_WEST_GUIDE_HOW_TO_SUBMIT,
  ONE_WEST_PRODUCT_FIELD_RULE,
  ONE_WEST_STATEMENT_MONTHS,
  ONE_WEST_STATEMENT_RULE,
  type OneWestProduct,
  type OneWestProductId,
} from "@/components/admin/products/oneWestCatalog";
import { brokerFilingRow, isBrokerRegistered, money, parseCredit, type FitResult, type LineId, type UseOfFunds } from "@/lib/productFit";

export type BackupCheck = { label: string; status: "pass" | "fail" | "confirm"; detail: string; source: string };
export type BackupDoc = { doc: string; status: "on_file" | "possible" | "needed"; evidence: string | null };

export type OneWestBackup = {
  /** product = a 1 West product we can package; lead = 1 West as a Lead; none = a hard stop (debt settlement) forbids
   *  the Lead and no product's minimums are met — the block still says so, it is never missing. */
  kind: "product" | "lead" | "none";
  /** "backup" when the recommendation is another funder (or nothing); "next_1_west_product" when the recommendation is itself 1 West. */
  role: "backup" | "next_1_west_product";
  product_id: OneWestProductId | null;
  /** 1 West's name for the product. */
  product: string | null;
  /** What WE call the money: an advance is never a "loan" in our words. */
  our_words: "advance" | "credit" | null;
  headline: string;
  /** Why this product (or why a Lead). Our words. */
  why: string;
  /** 1 West's figures for the product, as printed. */
  facts: { amount: string; term: string; repayment: string; collateral: string; time_to_fund: string; minimums: string } | null;
  /** The file against the product's minimums: known facts pass or fail, unknowns are "confirm". */
  minimums: BackupCheck[];
  /** The "confirm" rows worded as actions. */
  confirm: string[];
  /** Figures 1 West's own sheets print two ways — both shown. */
  contested: { field: string; values: { value: string; source: string }[]; note: string }[];
  /** The exact documents a full submission needs, in the sheet's order. */
  documents: BackupDoc[];
  /** Submission-readiness items (the statement rule is on every 1 West path). */
  readiness: BackupCheck[];
  /** "1 West says" — quoted lists, never reworded. */
  one_west_says: { send_us_for: string[]; not_a_fit_for: string[]; weighs: { title: string; text: string } | null } | null;
  /** Lines of 1 West's "not a fit for" list (or ours) that this file's KNOWN facts match. */
  warnings: string[];
  how_to_send: { route: "Package" | "Lead" | "none"; text: string; one_west_says: string | null; product_field: string | null };
  /** Why each other 1 West product is not the backup. */
  passed_over: { product_id: OneWestProductId; product: string; reason: string }[];
  /** In the catalog as facts, never offered. */
  not_cleared: { product_id: OneWestProductId; product: string; reason: string }[];
  source: { sheet: string; updated: string } | null;
};

export type OneWestBackupArgs = {
  /** The fit this backup rides on (hard stops, the engine's own 1 West box gates, ceilings). */
  result: FitResult;
  /** The recommendation's lead funder, when there is one. */
  primary: { lineId: LineId | null; funder: string | null; product: string | null } | null;
  state: string | null;
  monthsInBusiness: number | null;
  /** Monthly revenue the fit was judged on. */
  monthlyRevenue: number | null;
  creditScore: string | number | null;
  /** Set when the score is only what the merchant said (names where) — then it is a confirm, never a pass or fail. */
  creditStatedIn?: string | null;
  ask: number | null;
  useOfFunds: UseOfFunds | null;
  /** The merchant's own words for the need, when we have them. */
  useText: string | null;
  /** Facts nobody can read off a bank statement. null = not known → "confirm". */
  need?: { b2bInvoices?: boolean | null; equipmentInvoice?: boolean | null; commercialProperty?: boolean | null } | null;
  /** Statement months the run read. */
  monthsRead: number | null;
  /** Names of documents on file that are not bank statements. null = the engine was not told. */
  otherDocNames: string[] | null;
  brokerRegistrations: BrokerRegistrations | null;
  brokerRegistrationsUnread: boolean;
  today: string;
};

const yrs = (months: number) => (months % 12 === 0 && months >= 24 ? `${months / 12}+ years` : `${months}+ months`);
const SHEET = (p: OneWestProduct) => `1 West ${p.source.sheet} sheet (Updated ${p.source.updated})`;

/** Which catalog product a 1 West recommendation on one of OUR lines already is. */
function primaryOneWestProduct(primary: OneWestBackupArgs["primary"]): OneWestProductId | null {
  if (!primary?.funder || !/1\s*West/i.test(primary.funder)) return null;
  const p = (primary.product ?? "").toLowerCase();
  if (primary.lineId === "term") return /equipment/.test(p) ? "equipment" : /\bsba\b/.test(p) ? "sba" : "line_of_credit";
  if (primary.lineId === "wc" || primary.lineId === "bridge" || primary.lineId === "micro") return "working_capital";
  if (primary.lineId === "asset") return /real estate/.test(p) ? "real_estate" : "receivables";
  return null;
}

/** The engine's own 1 West box on OUR line for this product — its known FAILS count here too, so the backup never contradicts the table above it. */
function boxFails(result: FitResult, productId: OneWestProductId): BackupCheck[] {
  const lineId: LineId | null = productId === "working_capital" ? "wc" : productId === "line_of_credit" ? "term" : null;
  if (!lineId) return [];
  const slot = result.ranked.find((l) => l.id === lineId)?.funders.find((f) => /1\s*West/i.test(f.name));
  if (!slot) return [];
  return slot.gates
    .filter((g) => g.status === "fail" && g.kind !== "registration" && !/^Size /.test(g.label) && !/months trading|^Credit /.test(g.label))
    .map((g) => ({ label: g.label, status: "fail" as const, detail: g.detail, source: `our 1 West box${g.cite?.key ? ` (${g.cite.key})` : ""}` }));
}

/** OUR broker-registration gate for one product class in one state. Exported so every marketplace is gated by the same code as 1 West. */
export function brokerRegistrationCheck(
  a: Pick<OneWestBackupArgs, "state" | "brokerRegistrations" | "brokerRegistrationsUnread" | "today">,
  brokerClass: BrokerProductClass | null,
  amount: number | null,
): BackupCheck | null {
  if (!brokerClass) return null;
  const words = BROKER_CLASS_WORDS[brokerClass];
  if (!a.state) return { label: `Broker registration for ${words}`, status: "confirm", detail: "the merchant's state is not known", source: "state law (our registrations)" };
  const row = brokerFilingRow(a.state, brokerClass);
  if (!row) return null;
  const where = BROKER_STATE_NAMES[a.state] ?? a.state;
  const src = `${row.cite} — read from the statute 2026-12-28, not yet confirmed by counsel`;
  if (row.status === "unclear")
    return { label: `Licence question: brokering ${words} in ${a.state}`, status: "confirm", detail: `Confirm with counsel that brokering ${words} in ${where} needs no licence`, source: src };
  if (row.upTo && amount !== null && (row.upTo.inclusive ? amount > row.upTo.amount : amount >= row.upTo.amount))
    return { label: `No broker filing in ${a.state} at this size`, status: "pass", detail: `about ${money(amount)} is above the ${money(row.upTo.amount)} threshold`, source: src };
  if (isBrokerRegistered(a.brokerRegistrations, a.state, brokerClass, a.today))
    return { label: `Registered to broker ${words} in ${a.state}`, status: "pass", detail: "registration on file", source: src };
  if (a.brokerRegistrationsUnread)
    return { label: `Registered to broker ${words} in ${a.state}`, status: "confirm", detail: `Confirm we are registered to broker ${words} in ${where} — our registrations could not be read just now`, source: src };
  if (row.upTo && amount === null)
    return { label: `Registered to broker ${words} in ${a.state}`, status: "confirm", detail: `Size the deal — a ${where} filing is needed ${row.upTo.inclusive ? `at ${money(row.upTo.amount)} or less` : `under ${money(row.upTo.amount)}`}`, source: src };
  return {
    label: `Registered to broker ${words} in ${a.state}`,
    status: "fail",
    detail: `We are not registered to broker ${words} in ${where} yet (${row.cite}) — register, then this path opens.`,
    source: src,
  };
}

type Judged = { p: OneWestProduct; checks: BackupCheck[]; warnings: string[]; fails: BackupCheck[]; amount: number | null };

function judge(a: OneWestBackupArgs, p: OneWestProduct): Judged {
  const checks: BackupCheck[] = [];
  const warnings: string[] = [];
  const src = SHEET(p);
  const says = `1 West says: “${p.minimumsText}”`;

  // Time in business
  if (p.minMonthsInBusiness !== null) {
    const need = yrs(p.minMonthsInBusiness);
    if (a.monthsInBusiness === null) checks.push({ label: `${need} in business`, status: "confirm", detail: `time in business is not on file — ${says}`, source: src });
    else
      checks.push({
        label: `${need} in business`,
        status: a.monthsInBusiness >= p.minMonthsInBusiness ? "pass" : "fail",
        detail: `${a.monthsInBusiness} months ${a.monthsInBusiness >= p.minMonthsInBusiness ? "≥" : "<"} ${p.minMonthsInBusiness}`,
        source: src,
      });
  }
  // Monthly revenue
  if (p.minMonthlyRevenue !== null) {
    const label = `${money(p.minMonthlyRevenue)}+ monthly revenue`;
    if (a.monthlyRevenue === null) checks.push({ label, status: "confirm", detail: `revenue is not established — ${says}`, source: src });
    else
      checks.push({
        label,
        status: a.monthlyRevenue >= p.minMonthlyRevenue ? "pass" : "fail",
        detail: `${money(a.monthlyRevenue)}/mo ${a.monthlyRevenue >= p.minMonthlyRevenue ? "≥" : "<"} ${money(p.minMonthlyRevenue)}`,
        source: src,
      });
  }
  // FICO — contested figures are judged on the permissive value and shown with both.
  if (p.minFico !== null) {
    const c = p.contested.find((x) => x.field === "Minimum FICO");
    const strict = c ? Math.max(...c.values.map((v) => Number(v.value))) : p.minFico;
    const both = c ? c.values.map((v) => `${v.value}+ (${v.source})`).join(" vs ") : null;
    const label = c ? `FICO ${p.minFico}+ or ${strict}+ — 1 West's sheets disagree` : `FICO ${p.minFico}+`;
    const r = parseCredit(a.creditScore);
    if (r && a.creditStatedIn) checks.push({ label, status: "confirm", detail: `merchant says ${String(a.creditScore).trim()} (${a.creditStatedIn}, not verified)${both ? ` — 1 West prints it two ways: ${both}` : ` — ${says}`}`, source: src });
    else if (!r) checks.push({ label, status: "confirm", detail: both ? `FICO is not on file. 1 West prints it two ways: ${both}` : `FICO is not on file — ${says}`, source: src });
    else if (r.high < p.minFico) checks.push({ label, status: "fail", detail: `score ${r.low === r.high ? r.high : `${r.low}–${r.high}`} is under ${p.minFico}${both ? ` — the lower of ${both}` : ""}`, source: src });
    else if (r.low >= strict) checks.push({ label, status: "pass", detail: `score ${r.low === r.high ? r.low : `${r.low}+`} clears ${both ? `both figures: ${both}` : `${p.minFico}`}`, source: src });
    else
      checks.push({
        label,
        status: "confirm",
        detail: both && r.low >= p.minFico ? `score sits between 1 West's two figures: ${both} — ask 1 West which applies` : `the score band on file straddles ${both ?? `${p.minFico}`} — get the exact score`,
        source: src,
      });
  }
  // Amount against the sheet's range — what this run supports for that kind of money, capped at the ask.
  const ceiling = p.vocab === "advance" ? a.result.ceilings.advance : a.result.ceilings.credit;
  const amount = ceiling !== null ? (a.ask !== null ? Math.min(ceiling, a.ask) : ceiling) : a.ask;
  if (amount === null) checks.push({ label: `Amount ${p.amount.text}`, status: "confirm", detail: "the deal is not sized yet", source: src });
  else if (amount < p.amount.min)
    checks.push({
      label: `Amount ${p.amount.text}`,
      status: "fail",
      detail: `${ceiling !== null && ceiling < (a.ask ?? Infinity) ? "this run supports" : "the ask is"} about ${money(amount)} — under the ${money(p.amount.min)} minimum`,
      source: src,
    });
  else checks.push({ label: `Amount ${p.amount.text}`, status: "pass", detail: `about ${money(Math.min(amount, p.amount.max))}${amount > p.amount.max ? ` (the ask is above the ${money(p.amount.max)} top)` : ""}`, source: src });

  // Product-specific conditions (owner's picking rules) and "not a fit for" lines a KNOWN fact matches.
  const n = a.need ?? {};
  if (p.id === "receivables") {
    if (n.b2bInvoices === true) checks.push({ label: "B2B with unpaid invoices", status: "pass", detail: "the business invoices other businesses", source: "what the merchant told us" });
    else if (n.b2bInvoices === false) {
      checks.push({ label: "B2B with unpaid invoices", status: "fail", detail: "the business has no receivables to fund against", source: "what the merchant told us" });
      warnings.push("No receivables or creditworthy clients");
    } else checks.push({ label: "B2B with unpaid invoices", status: "confirm", detail: "Confirm the business invoices other businesses and has an A/R aging report", source: src });
    if (a.monthsInBusiness !== null && a.monthsInBusiness < 24) warnings.push("Under 2 years in business");
  }
  if (p.id === "equipment") {
    if (n.equipmentInvoice === true) checks.push({ label: "A purchase with an equipment invoice", status: "pass", detail: "there is an invoice for the equipment", source: "what the merchant told us" });
    else if (n.equipmentInvoice === false) checks.push({ label: "A purchase with an equipment invoice", status: "fail", detail: "there is no equipment purchase to finance", source: "what the merchant told us" });
    else checks.push({ label: "A purchase with an equipment invoice", status: "confirm", detail: "Confirm there is a purchase with a vendor invoice — 1 West does not lend against equipment already owned", source: src });
  }
  if (p.id === "real_estate") {
    if (n.commercialProperty === true) checks.push({ label: "Commercial property", status: "pass", detail: "the property is commercial", source: "what the merchant told us" });
    else if (n.commercialProperty === false) {
      checks.push({ label: "Commercial property", status: "fail", detail: "the property is not commercial", source: "what the merchant told us" });
      warnings.push("Residential property");
    } else checks.push({ label: "Commercial property", status: "confirm", detail: "Confirm the property is commercial, and the equity or down payment (1 West says: 50% or more, or a down payment)", source: src });
  }
  if (p.id === "sba" && a.monthsInBusiness !== null && a.monthsInBusiness < 36) warnings.push("Under 3 years in business or below 650 FICO");
  if (p.id === "working_capital") {
    if (a.monthlyRevenue !== null && a.monthlyRevenue <= 0) {
      warnings.push("Pre-revenue businesses (try SBA or Equipment)");
      checks.push({ label: "Not pre-revenue", status: "fail", detail: "no revenue on the statements", source: src });
    }
    if (a.result.ceilings.advance !== null && a.result.ceilings.advance <= 0) {
      warnings.push("Deposits too thin to carry daily or weekly debits");
      checks.push({ label: "Deposits can carry a daily or weekly debit", status: "fail", detail: "this run supports $0 of new daily or weekly debits", source: "this underwriting run" });
    }
  }
  if (p.id === "line_of_credit" && a.useOfFunds === "equipment") warnings.push("One large purchase (try Equipment)");

  // The engine's own 1 West box, and hard stops.
  checks.push(...boxFails(a.result, p.id));
  if (p.vocab === "advance")
    for (const h of a.result.hardStops.filter((x) => x.scope === "advance"))
      checks.push({ label: "No hard stop on a new advance", status: "fail", detail: h.title, source: "our hard stops" });

  const reg = brokerRegistrationCheck(a, p.brokerClass, amount);
  if (reg) checks.push(reg);

  return { p, checks, warnings, fails: checks.filter((c) => c.status === "fail"), amount };
}

const DOC_MATCHERS: [RegExp, RegExp][] = [
  [/application|1003/i, /applic|1003/i],
  [/voided/i, /void|check/i],
  [/photo id|government-issued/i, /\b(id|dl|licen[cs]e|passport)\b|driver/i],
  [/equipment invoice/i, /invoice|quote/i],
  [/tax return/i, /tax|1120|1065|1040/i],
  [/a\/r aging/i, /aging|a[ _/-]?r\b|receivable/i],
  [/debt schedule/i, /debt/i],
  [/p&l|balance sheet/i, /p ?& ?l|profit|balance sheet|financial/i],
  [/personal financial statement/i, /pfs|personal financial/i],
  [/real estate schedule/i, /real estate|reo|schedule/i],
  [/mortgage|ownership/i, /mortgage|deed|title/i],
  [/appraisal/i, /apprais|valuation/i],
];

function documents(a: OneWestBackupArgs, p: OneWestProduct): BackupDoc[] {
  return p.docs.map((doc) => {
    const st = doc.match(/Last (\d+) months of business bank statements/i);
    if (st) {
      const want = Number(st[1]);
      if (a.monthsRead !== null && a.monthsRead >= want) return { doc, status: "on_file" as const, evidence: `this run read ${a.monthsRead} statement months` };
      return { doc, status: "needed" as const, evidence: a.monthsRead !== null ? `this run read ${a.monthsRead} of ${want} months` : null };
    }
    const m = DOC_MATCHERS.find(([d]) => d.test(doc));
    const hit = m && a.otherDocNames ? a.otherDocNames.find((nm) => m[1].test(nm.replace(/[_.-]+/g, " "))) : undefined;
    // A filename is a hint, not proof: "possible", with the file named so a person can check it.
    return hit ? { doc, status: "possible" as const, evidence: `a file named “${hit}” is on the deal — open it to confirm` } : { doc, status: "needed" as const, evidence: null };
  });
}

function statementReadiness(a: OneWestBackupArgs): BackupCheck {
  const label = `At least ${ONE_WEST_STATEMENT_MONTHS} months of business bank statements`;
  const source = `1 West ${ONE_WEST_GUIDE.sheet} (Updated ${ONE_WEST_GUIDE.updated})`;
  const quote = `1 West says: “${ONE_WEST_STATEMENT_RULE}”`;
  if (a.monthsRead === null) return { label, status: "confirm", detail: `how many statement months are on file is not known. ${quote}`, source };
  return a.monthsRead >= ONE_WEST_STATEMENT_MONTHS
    ? { label, status: "pass", detail: `this run read ${a.monthsRead} months. ${quote}`, source }
    : { label, status: "fail", detail: `this run read ${a.monthsRead} — ${ONE_WEST_STATEMENT_MONTHS - a.monthsRead} more needed before it can be sent. ${quote}`, source };
}

/** The order to try 1 West's products in, from the merchant's stated need and the file (owner's picking rules). */
function candidates(a: OneWestBackupArgs, exclude: OneWestProductId | null): { ids: OneWestProductId[]; skipped: { id: OneWestProductId; reason: string }[] } {
  const t = (a.useText ?? "").toLowerCase();
  const n = a.need ?? {};
  const ids: OneWestProductId[] = [];
  const skipped: { id: OneWestProductId; reason: string }[] = [];
  const consider = (id: OneWestProductId, on: boolean, whyNot: string) => (on ? ids.push(id) : skipped.push({ id, reason: whyNot }));

  consider("real_estate", n.commercialProperty === true || (n.commercialProperty !== false && /commercial (property|real estate|building)|buy(ing)? (a |the )?(building|property)/.test(t)), "only for commercial property — nothing on file says there is one");
  consider("equipment", n.equipmentInvoice === true || (n.equipmentInvoice !== false && a.useOfFunds === "equipment"), "only when there is an equipment purchase with an invoice — none stated");
  consider("receivables", n.b2bInvoices === true || (n.b2bInvoices !== false && /receivable|invoice|factoring|a\/r\b|net ?(30|60|90)/.test(t)), "only when the business is B2B with unpaid invoices — not stated; ask if it invoices other businesses");
  consider(
    "sba",
    a.monthsInBusiness !== null && a.monthsInBusiness >= 36 && (a.useOfFunds === "expansion" || /\bsba\b|acqui|buy(ing)? (a|an|the) (existing )?business/.test(t)),
    a.monthsInBusiness !== null && a.monthsInBusiness >= 36 ? "3+ years is met, but the stated need is not an SBA use (expansion, land, buying a business) and it takes about a month" : "only at 3+ years in business — not established on this file",
  );
  // Otherwise working capital or a line of credit, by the minimums. A credit recommendation is backed by credit first.
  const creditFirst = a.primary?.lineId === "term" || a.primary?.lineId === "asset";
  ids.push(...((creditFirst ? ["line_of_credit", "working_capital"] : ["working_capital", "line_of_credit"]) as OneWestProductId[]));
  return { ids: ids.filter((id) => id !== exclude), skipped };
}

export function buildOneWestBackup(a: OneWestBackupArgs): OneWestBackup {
  const mine = primaryOneWestProduct(a.primary);
  const primaryIsOneWest = !!a.primary?.funder && /1\s*West/i.test(a.primary.funder);
  const role: OneWestBackup["role"] = primaryIsOneWest ? "next_1_west_product" : "backup";
  const not_cleared = ONE_WEST_CATALOG.filter((p) => p.offer === "not_cleared").map((p) => ({ product_id: p.id, product: p.name, reason: p.notClearedReason ?? "Not cleared to offer." }));
  const name = (id: OneWestProductId) => ONE_WEST_CATALOG.find((p) => p.id === id)!.name;
  const statements = statementReadiness(a);

  const { ids, skipped } = candidates(a, mine);
  const judged = ids.map((id) => judge(a, ONE_WEST_CATALOG.find((p) => p.id === id)!));
  const pick = judged.find((j) => j.p.offer === "cleared" && j.fails.length === 0) ?? null;
  const passed_over: OneWestBackup["passed_over"] = [
    ...(mine ? [{ product_id: mine, product: name(mine), reason: "the recommendation already goes to 1 West as (or closest to) this product — the backup has to be a different one" }] : []),
    ...judged.filter((j) => j !== pick).map((j) => ({
      product_id: j.p.id,
      product: j.p.name,
      reason: j.fails.length ? j.fails.map((f) => `${f.label}: ${f.detail}`).join("; ") : "workable, but ranks behind the pick for this need",
    })),
    ...skipped.map((s) => ({ product_id: s.id, product: name(s.id), reason: s.reason })),
  ];

  if (!pick) {
    const settlement = a.result.hardStops.find((h) => /debt-settlement/i.test(h.title));
    const lead = a.result.catchAll;
    // Owner's rule 2026-12-06: a merchant our hard stops exclude never goes out as a Lead.
    if (settlement)
      return {
        kind: "none", role, product_id: null, product: null, our_words: null,
        headline: "No 1 West backup while the hard stop stands",
        why: `${settlement.title} No 1 West product's known minimums are met on this file, and a merchant under that hard stop is not sent as a Lead either (owner's rule, 2026-12-06).`,
        facts: null, minimums: [], confirm: [], contested: [], documents: [], readiness: [statements], one_west_says: null, warnings: [],
        how_to_send: { route: "none", text: "Do not send while the hard stop stands.", one_west_says: null, product_field: null },
        passed_over, not_cleared, source: null,
      };
    const regStates = a.state ? judged.filter((j) => j.fails.some((f) => /^Registered to broker/.test(f.label))).map((j) => j.p.name) : [];
    return {
      kind: "lead", role, product_id: null, product: null, our_words: null,
      headline: primaryIsOneWest ? "If this falls through: 1 West as a Lead" : "1 West backup: send it as a Lead",
      why:
        `No 1 West product's known minimums are met on this file, so the backup is 1 West as a Lead: the business plus one contact, and 1 West does the rest (referred — up to 25% of 1 West's compensation, owner ruling 2026-10-30).` +
        (lead?.caution ? ` ${lead.caution}` : regStates.length && a.state ? ` Check before sending a ${BROKER_STATE_NAMES[a.state] ?? a.state} merchant as a Lead: a Lead is a referral, and a referral does not clear a filing we do not hold.` : ""),
      facts: null, minimums: [], confirm: [], contested: [],
      documents: [], readiness: [{ ...statements, status: statements.status === "fail" ? "confirm" : statements.status, detail: `A Lead needs no documents, but 1 West will ask the merchant for statements. ${statements.detail}` }],
      one_west_says: null, warnings: [],
      how_to_send: {
        route: "Lead",
        text: "Submit as a 1 West Lead from the partner portal. Say what the merchant wants in “Notes for 1West”, and fill both “Your notes” fields (salesperson, and our deal number as the tracking ID). Check 1 West's Deals list first — a merchant already sent as a Lead may land as a duplicate.",
        one_west_says: null,
        product_field: ONE_WEST_PRODUCT_FIELD_RULE,
      },
      passed_over, not_cleared, source: null,
    };
  }

  const p = pick.p;
  const confirm = pick.checks.filter((c) => c.status === "confirm").map((c) => (/^Confirm |^Size /.test(c.detail) ? c.detail : `Confirm ${c.label} — ${c.detail}`));
  const ours = p.vocab === "advance" ? "an advance in our words: fixed daily or weekly ACH payments" : "a credit product";
  const whyNeed =
    p.id === "receivables" ? "the business invoices other businesses, so the unpaid invoices can carry the funding"
    : p.id === "equipment" ? "the stated need is an equipment purchase"
    : p.id === "real_estate" ? "the stated need is commercial property"
    : p.id === "sba" ? "the business is 3+ years old and the stated need is an SBA use"
    : p.id === "line_of_credit" ? (judged.some((j) => j.p.id === "working_capital" && j.fails.length) ? "1 West's working-capital product is closed on this file (see below), and the line of credit's known minimums are met" : "a credit recommendation is backed by 1 West's credit product first")
    : "no specialty product applies, and working capital's known minimums are met";
  const channel = p.contested.find((c) => c.field === "How to submit");
  return {
    kind: "product", role, product_id: p.id, product: p.name, our_words: p.vocab,
    headline: `${primaryIsOneWest ? "If this falls through, next 1 West product" : "1 West backup"}: ${p.name} — send as a Package`,
    why: `${p.name} (${ours}): ${whyNeed}. Nothing known about this file fails its minimums${confirm.length ? `; ${confirm.length} item${confirm.length === 1 ? "" : "s"} to confirm` : ""}.`,
    facts: { amount: p.amount.text, term: p.term, repayment: p.repayment, collateral: p.collateral, time_to_fund: p.timeToFund, minimums: p.minimumsText },
    minimums: pick.checks,
    confirm,
    contested: p.contested.map((c) => ({ field: c.field, values: c.values.map((v) => ({ value: String(v.value), source: v.source })), note: c.note })),
    documents: documents(a, p),
    readiness: [statements],
    one_west_says: { send_us_for: p.sendUsFor, not_a_fit_for: p.notAFitFor, weighs: p.weighs },
    warnings: pick.warnings,
    how_to_send: {
      route: "Package",
      text:
        `Send as a Package (brokered — 50% of 1 West's compensation, owner ruling 2026-10-30) with every document below. Write “${p.name}” in “Notes for 1West” — the portal has no product field — and fill both “Your notes” fields (salesperson, and our deal number as the tracking ID).` +
        (channel ? ` 1 West's sheets name different channels: the Partner Guide says “${ONE_WEST_GUIDE_HOW_TO_SUBMIT}” — confirm with the partner contact.` : ""),
      one_west_says: p.howToSubmit,
      product_field: ONE_WEST_PRODUCT_FIELD_RULE,
    },
    passed_over, not_cleared,
    source: p.source,
  };
}
