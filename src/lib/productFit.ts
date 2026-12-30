// ─────────────────────────────────────────────────────────────────────────────
// Product Fit — which Momentum product line is the best one for THIS merchant.
//
// Pure: no Supabase, no React. One function, `evaluateProductFit`, used by both
// the setter pre-qualifier (stated numbers, typed on the call) and the admin
// deep analysis (verified numbers from the newest deal_underwriting row).
//
// ALSO RUNS SERVER-SIDE: underwrite-deal saves a Product Fit on every run
// (src/lib/underwritingFit.ts) from a GENERATED copy of this file, lines.ts and
// bittyIndustries.ts in supabase/functions/_shared/productFit/. After editing any
// of them run `node scripts/sync-edge-product-fit.mjs` and commit the copy; the
// edge deploy script refuses a stale one.
//
// Where the numbers come from — two kinds, kept apart on purpose:
//
//  1. FUNDER GATES (credit floors, TIB, revenue floors, state exclusions, amount
//     ranges). Each one is a constant here because lines.ts stores its boxes as
//     prose, but every gate CITES the box row in lines.ts it was read from, and
//     the citation is resolved against LINES at runtime — so the text shown next
//     to a gate is the funder's own box text, not ours. A box row lines.ts marks
//     "not recorded" is never turned into a pass or a fail: it surfaces as
//     UNKNOWN, and only when the merchant actually has the attribute in question
//     (a position limit nobody recorded only matters if they HAVE positions).
//
//  2. OUR RULES OF THUMB (factor, affordability cap, the 0.5–1.0× revenue sizing,
//     amortisation assumptions, staleness). Named `RULE_*`, commented as ours.
//     They are NOT funder criteria and the UI never presents them as such.
//
// Vocabulary: advance lines (micro / wc / bridge / gig) are purchases of future
// receivables and the word "loan" never attaches to them. The term and asset
// lines are real credit and use lending language. Relief is neither.
//
// Asset-Backed Lending (line `asset`, 2026-12-06): 1 West is its only funder and
// PRIMARY there. Its gates are 1 West's MINIMUM band from the Partner Guide —
// one band printed under all eight of their products — plus the $100K floor of
// the asset-backed column. Which collateral counts is NOT published, so the
// asset gate can never PASS: at best it is UNKNOWN ("closer confirms with 1
// West"), which caps the line at fits_if by construction.
//
// Catch-all (owner's rule, 2026-12-06): when no line fits, the result carries
// `catchAll` — send it to 1 West as a LEAD. Not when the merchant is in a
// debt-settlement program (a hard stop the catch-all itself excludes).
// ─────────────────────────────────────────────────────────────────────────────

import {
  LINES, ONE_WEST_CATCH_ALL, STATE_COVERAGE, BROKER_FILING, BROKER_CLASS_WORDS, BROKER_STATE_NAMES, brokerClassOf,
  type ProductLine, type FunderSlot, type BrokerRegistrations, type BrokerFilingRow,
} from "@/components/admin/products/lines";
import { BITTY_PROHIBITED } from "@/components/admin/funder/bittyIndustries";

// ── OUR rules of thumb (owner-approved method, NOT funder rules) ─────────────
/** Typical advance payback multiple we assume when estimating payments. */
export const RULE_ADVANCE_FACTOR = 1.4;
/** Typical advance term range (months) for payment estimates. */
export const RULE_ADVANCE_TERM_MONTHS = { short: 6, long: 12 } as const;
/** Total debt service (existing + new) should stay within this share of monthly revenue. */
export const RULE_DEBT_SERVICE_CAP = { low: 0.25, high: 0.3 } as const;
/** An advance sizes at roughly this multiple of monthly revenue, net of existing balances. */
export const RULE_ADVANCE_REV_MULTIPLE = { low: 0.5, high: 1.0 } as const;
/** Ask above this multiple of monthly revenue cannot be carried as an advance → redirect. */
export const RULE_ADVANCE_REDIRECT_MULTIPLE = 2.0;
/** Credit payment estimate: amortised over 36 months at 1.5%–3% per month (UCS publishes "from 1–4% per month"). */
export const RULE_CREDIT_TERM_MONTHS = 36;
export const RULE_CREDIT_RATE_MONTHLY = { low: 0.015, high: 0.03 } as const;
/** When existing advance balances are known but their payments are not, assume they run off over ~6 months. */
export const RULE_EXISTING_RUNOFF_MONTHS = 6;
/** Micro is the natural home for an ask under this, or revenue under this per month. */
export const RULE_MICRO_ASK_CEILING = 25_000;
export const RULE_MICRO_REVENUE_CEILING = 25_000;
/** Debt service above this share of revenue is "crushing" → Relief is worth raising. */
export const RULE_RELIEF_DEBT_SERVICE = 0.4;
/** Asset-backed floor and cap — 1 West Partner Guide, asset-backed column ($100K – $10M). */
/** The Asset-Backed line's floor. 1 West's Accounts Receivable Financing sheet (Updated Nov 2026) starts at
 *  $10K — the line was $100K+ until 2026-12-28, when that sheet was filed. Commercial property still starts at $100K. */
export const ASSET_MIN = 10_000;
export const ASSET_PROPERTY_MIN = 100_000;
export const ASSET_PROPERTY_MAX = 20_000_000;
export const ASSET_MAX = 10_000_000;
/**
 * PAYOFF SIZING (owner, 2026-12-29). A credit product that PAYS OFF the open advances
 * REPLACES their payments; it does not stack on top of them. Bounds on the amount:
 *   · the underwriter's own consolidation test (underwrite-deal REFI_*): 1.45× payback
 *     over 24 months at ≤15% of average revenue, and ≤22% of the WORST month;
 *   · our 36-month credit estimate, with only the advance payments removed — other
 *     recurring debt (metrics.other_obligations_monthly) stays.
 * The tightest one wins, and it must be enough to clear the balance.
 */
export const RULE_PAYOFF_FACTOR = 1.45;
export const RULE_PAYOFF_TERM_MONTHS = 24;
export const RULE_PAYOFF_REV_SHARE = 0.15;
export const RULE_PAYOFF_WORST_MONTH_SHARE = 0.22;
/**
 * What a funder has TOLD us about payoff files (never an approval of any one file).
 * 1 West: the owner spoke with Mike Bernier, reported 2026-12-29 — on a file with 6 open
 * advances asking $100K, with the payoff they might get the full amount. Verbal, not in writing.
 */
export const FUNDER_PAYOFF_WORD: Record<string, { ask: string; detail: string }> = {
  "1 West": {
    ask: "said by phone it may work with the payoff",
    detail: "Mike Bernier (1 West) told the owner by phone (reported 2026-12-29) that a file with 6 open advances might get its full $100K with a payoff. Verbal, and about that file only",
  },
};
/** Statements whose latest month is older than this are stale for a submission. */
export const RULE_STALE_STATEMENT_DAYS = 45;
/**
 * Credit-shape cautions (OURS, deterministic — never parsed from the model's prose).
 * A term desk prices steady monthly deposits; these are the facts in a run that say
 * the file is not that yet. Each is a CAUTION, not a gate: two known ones rank the
 * credit lines behind an advance line that fits; they never fail a line.
 *   · worst month under this share of the average month  → erratic revenue
 *   · any NSF in the last three months
 *   · fewer statement months read than a term file needs (UCS / GoKapital ask for 3–4)
 *   · time in business not on file (half weight — an unknown, not a known fact)
 */
export const RULE_CREDIT_WORST_MONTH_SHARE = 0.5;
export const RULE_CREDIT_MIN_MONTHS_READ = 3;
export const RULE_CREDIT_CAUTION_LIMIT = 2;
/** Underwriting sanity: an average daily balance this many times monthly revenue means the read is broken. */
export const RULE_BROKEN_ADB_MULTIPLE = 20;
export const RULE_BROKEN_MIN_ADB = 25_000;

// ── Types ────────────────────────────────────────────────────────────────────
export type LineId = "micro" | "wc" | "bridge" | "term" | "asset" | "gig" | "relief";
export const LINE_IDS: LineId[] = ["micro", "wc", "bridge", "term", "asset", "gig", "relief"];

export type UseOfFunds =
  | "inventory"
  | "equipment"
  | "expansion"
  | "consolidation"
  | "working_capital"
  | "other";

export const USE_OF_FUNDS_OPTIONS: { value: UseOfFunds; label: string }[] = [
  { value: "working_capital", label: "Payroll / working capital" },
  { value: "inventory", label: "Inventory / recurring purchases" },
  { value: "equipment", label: "Equipment / vehicle" },
  { value: "expansion", label: "Expansion" },
  { value: "consolidation", label: "Consolidation / refinance" },
  { value: "other", label: "Other" },
];

/** Credit bands chosen so every funder floor (500/550/575/640/650/660) is a band edge. */
export const CREDIT_BANDS = [
  "Under 500",
  "500-549",
  "550-574",
  "575-639",
  "640-649",
  "650-659",
  "660-699",
  "700+",
] as const;

export type FitInput = {
  monthlyRevenue: number | null;
  revenueSource: "stated" | "verified";
  ask: number | null;
  monthsInBusiness?: number | null;
  /** Free text like "650-699", "700+", "Under 500", "620". */
  creditScore?: string | number | null;
  /** Set when creditScore is only what the merchant SAID; names where ("the call notes"). It then never passes
   *  or fails a floor — every credit gate stays a "confirm". */
  creditStatedIn?: string | null;
  state?: string | null;
  useOfFunds?: UseOfFunds | null;
  wantsSpeed?: boolean | null;
  existingPositions?: number | null;
  owedOnAdvances?: number | null;
  /** What the merchant SAYS is owed across every open advance, and where they said it. The higher of this and
   *  our estimate is what a payoff has to clear. */
  owedStated?: number | null;
  owedStatedIn?: string | null;
  /** Recurring non-advance debt payments per month: a payoff of the advances does not remove these. */
  otherObligationsMonthly?: number | null;
  /** Existing debt service as % of revenue, when verified. */
  debtServicePct?: number | null;
  negDaysLast3?: number | null;
  negDaysLastMonth?: number | null;
  nsfLast3?: number | null;
  /** Lowest single month's revenue — 1 West's "every month" test. */
  worstMonthRevenue?: number | null;
  avgDailyBalance?: number | null;
  /** Underwriter's verified maximum affordable advance. */
  maxAffordableAdvance?: number | null;
  inDebtSettlement?: boolean | null;
  behindOnPayments?: boolean | null;
  bankAccount?: "business" | "personal" | null;
  soleProp1099?: boolean | null;
  industry?: string | null;
  /** False for UCC-list leads, whose industry is scrambled — never gate hard on it. */
  industryTrusted?: boolean;
  /** Asset-backed only: does the business have an asset it could pledge? `true`
   *  never PASSES the gate — 1 West publishes no collateral list, so a named
   *  asset is still "confirm with 1 West". `false` fails the asset line. */
  hasAssetToPledge?: boolean | null;
  /** Asset-backed, receivables route: is the business B2B with unpaid invoices? null = not known → a confirm
   *  item, and Asset-Backed is then never the recommendation by default. */
  b2bInvoices?: boolean | null;
  /** Asset-backed, property route: is there commercial property to buy or borrow against? */
  commercialProperty?: boolean | null;
  /**
   * UNDERWRITING IS THE CEILING. When the input comes from an underwriting run
   * (revenueSource "verified"), no line may be sized above what that run supports:
   *   · advance lines → `maxAffordableAdvance` (the run's as-is STRUCTURED figure on
   *     a WEEKLY payment, after the balance buffer; see verifiedMaxAdvance).
   *     OWNER RULING 2026-12-28: weekly, not daily. The weekly figure is a little
   *     higher and makes more deals placeable — on the Texas run that started this
   *     hardening it is $10,278 against $9,788 daily, which clears a $10K funder
   *     minimum the daily figure missed. A run with no weekly figure falls back to
   *     the daily one (never to zero);
   *   · credit lines  → `creditCeiling` (the run's BROAD ceiling,
   *     metrics.max_affordable_advance: holdback-ceiling × revenue − existing debits
   *     over a 120-business-day term). The structured figure prices a short daily /
   *     weekly debit and is the wrong yardstick for a monthly-payment product, but a
   *     credit line still may not be sized past the run's own broadest number — our
   *     36-month annuity estimate alone (creditReach) knows nothing the run measured
   *     beyond average revenue.
   */
  creditCeiling?: number | null;
  /**
   * OUR broker registrations — the value of platform_settings.broker_registrations.
   * null / absent = registered nowhere (the fact as of 2026-12-28).
   */
  brokerRegistrations?: BrokerRegistrations | null;
  /** True when the setting could NOT be read. Then a needed filing is a "confirm" item, not a block:
   *  an unreadable setting is not "registered nowhere". */
  brokerRegistrationsUnread?: boolean;
  /** "YYYY-MM-DD" — the day registrations are judged on. Defaults to today. */
  today?: string | null;
  /** Statement months the run read. */
  monthsRead?: number | null;
  /** Funders this same underwriting run ruled out (metrics.profile.excluded_note) — "one run, one answer". */
  excludedByRun?: { lenderId: string | null; name: string | null; reason: string }[] | null;
};

export type GateStatus = "pass" | "fail" | "unknown";
export type Cite = { line: LineId; funder: string; key: string; text: string };
export type Gate = {
  label: string;
  status: GateStatus;
  /** What we compared, in words. */
  detail: string;
  /** For an UNKNOWN: the question to ask the merchant (or the funder). */
  ask?: string;
  cite: Cite | null;
  /** "state" = the state-coverage gate (lines.ts STATE_COVERAGE); "run" = this underwriting run ruled the funder out;
   *  "registration" = OUR broker registration for this state × product (lines.ts BROKER_FILING). */
  kind?: "state" | "run" | "registration" | "payoff";
};

export type Verdict = "fits" | "fits_if" | "no" | "stop";
export type Range = { low: number; high: number };

export type FunderFit = {
  name: string;
  role: "Primary" | "Secondary" | "Last resort";
  lenderId: string;
  verdict: Verdict;
  gates: Gate[];
  reach: Range | null;
};

/** This line only works by PAYING OFF the open advances (sized as replacing their payments). */
export type Payoff = {
  /** What has to be cleared: the higher of our estimate and the merchant's figure. */
  balance: number;
  estimate: number | null;
  stated: number | null;
  statedIn: string | null;
  /** The most this file carries once the advance payments are gone. */
  supports: number;
  /** Advance payments that stop. */
  monthlyNow: number | null;
  positions: number;
};

export type LineFit = {
  id: LineId;
  name: string;
  tab: string;
  vocab: ProductLine["vocab"];
  /** e.g. "Line of credit" on the term line, "Bank refinance" on relief. */
  product: string;
  verdict: Verdict;
  /** Conditions for a fits_if, as short phrases. */
  conditions: string[];
  /** Why it does not fit (fails), as short phrases. */
  reasons: string[];
  funders: FunderFit[];
  /** Funders in the order a file should go, fitting ones only. */
  funderOrder: string[];
  reach: Range | null;
  coversAsk: "yes" | "partial" | "no" | "unknown";
  payment: { low: number; high: number; basis: string } | null;
  costNote: string;
  rank: number;
  /** Credit lines only: the run's facts that say this is not a term-shaped file yet (cautions, not fails). */
  cautions: string[];
  /** True when the cautions pushed this credit line behind the advance lines. */
  demoted: boolean;
  payoff?: Payoff | null;
};

export type HardStop = { title: string; body: string; scope: "advance" | "all" };

export type RealityCheck = {
  multiple: number | null;
  tone: "green" | "yellow" | "red" | "unknown";
  verdict: string;
  /** What a term loan of this size would need — the redirect math. */
  creditNeed: { paymentLow: number; paymentHigh: number; revenueNeeded: number } | null;
  advanceReach: Range | null;
};

/** Owner's rule 2026-12-06: nothing fits (or not ready) → 1 West as a LEAD. */
export type CatchAll = {
  title: string;
  body: string;
  /** 1 West's lenders.id — the only place a catch-all Lead goes. */
  lenderId: string;
  /** Set when the merchant's state has a broker filing we do not hold — a Lead is a referral, and a referral does not clear it. */
  caution?: string;
};

export type FitResult = {
  source: "stated" | "verified";
  ranked: LineFit[];
  best: LineFit | null;
  runnerUp: LineFit | null;
  hardStops: HardStop[];
  reality: RealityCheck;
  defense: string;
  sayToMerchant: string;
  /** Everything marked UNKNOWN on the best line, as questions. */
  askTheMerchant: string[];
  /** Set when NO line fits: send the file to 1 West as a Lead. Null otherwise,
   *  and null when a debt-settlement hard stop forbids any send. */
  catchAll: CatchAll | null;
  /** The merchant's state as the engine normalised it (2-letter), or null when not known. */
  state: string | null;
  /** What the underwriting run supports, per kind of money (null on a stated call — nothing to cap against). */
  ceilings: { advance: number | null; credit: number | null };
  /** Deterministic credit-shape cautions from the run's own metrics. */
  creditCautions: string[];
  /** False when the cautions add up to "not a term-shaped file yet" — credit lines then rank behind advances that fit. */
  creditShaped: boolean;
};

// ── Citation: resolve a gate's source text from lines.ts ─────────────────────
type SlotKey = "primary" | "secondary" | "secondary2" | "last";
function slotOf(line: ProductLine, slot: SlotKey): FunderSlot | undefined {
  return slot === "primary" ? line.primary : slot === "secondary" ? line.secondary : slot === "secondary2" ? line.secondary2 : line.lastResort;
}

/** Look up the box row (or checklist item) a gate came from. Degrades to a visible "not found" rather than inventing text. */
export function cite(
  lineId: LineId,
  slot: SlotKey,
  key: string,
  from: "box" | "check" = "box",
): Cite {
  const line = LINES.find((l) => l.id === lineId);
  const f = line ? slotOf(line, slot) : undefined;
  const funder = f?.shortName ?? f?.name ?? lineId;
  if (!line) return { line: lineId, funder, key, text: "(line not found in lines.ts)" };
  if (from === "check") {
    const c = line.checklist.find((x) => x.id === key);
    return { line: lineId, funder, key: c?.label ?? key, text: c ? `${c.label}${c.why ? ` — ${c.why}` : ""}` : "(checklist item not found in lines.ts)" };
  }
  const row = f?.box.find((b) => b.k === key);
  return { line: lineId, funder, key, text: row ? row.v : "(box row not found in lines.ts)" };
}

// ── Small helpers ────────────────────────────────────────────────────────────
const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

export const money = (v: number): string => {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `$${(v / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1)}M`;
  if (a >= 10_000) return `$${Math.round(v / 1000)}K`;
  if (a >= 1000) return `$${(v / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return `$${Math.round(v)}`;
};
const rangeText = (r: Range) => (Math.round(r.low) === Math.round(r.high) ? money(r.low) : `${money(r.low)}–${money(r.high)}`);

/** Parse free-text credit into a band. "650-699" → 650..699, "700+" → 700..850, "620" → 620..620. */
export function parseCredit(v: string | number | null | undefined): Range | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? { low: v, high: v } : null;
  const s = v.trim().toLowerCase();
  if (!s || s === "unknown") return null;
  const nums = (s.match(/\d{3}/g) ?? []).map(Number);
  if (/under|below|</.test(s) && nums[0]) return { low: 300, high: nums[0] - 1 };
  if (nums.length >= 2) return { low: Math.min(nums[0], nums[1]), high: Math.max(nums[0], nums[1]) };
  if (nums.length === 1) return /\+|plus|over|above/.test(s) ? { low: nums[0], high: 850 } : { low: nums[0], high: nums[0] };
  return null;
}

/** Map free-text use_of_funds (what's on deals today) onto the enum. */
export function normalizeUseOfFunds(v: string | null | undefined): UseOfFunds | null {
  if (!v) return null;
  const s = v.toLowerCase();
  if ((USE_OF_FUNDS_OPTIONS as { value: string }[]).some((o) => o.value === s)) return s as UseOfFunds;
  if (/consolidat|refinanc|refi|pay ?off|debt/.test(s)) return "consolidation";
  if (/equip|vehicle|truck|machine|trailer/.test(s)) return "equipment";
  if (/inventor|goods|commodit|stock|purchas|material|supplies/.test(s)) return "inventory";
  if (/expan|grow|location|build|renovat|project/.test(s)) return "expansion";
  if (/payroll|working|cash ?flow|capital|operat/.test(s)) return "working_capital";
  return "other";
}

/** Annuity present value: principal supportable by `payment` per month. */
const pvAnnuity = (payment: number, r: number, months: number) => (payment * (1 - Math.pow(1 + r, -months))) / r;
/** Amortised monthly payment for `principal`. */
export const amortPayment = (principal: number, r: number, months: number) => (principal * r) / (1 - Math.pow(1 + r, -months));

const STATE_ALIASES: Record<string, string> = { texas: "TX", "north dakota": "ND", california: "CA", "new york": "NY", oregon: "OR" };
const normState = (s: string | null | undefined): string | null => {
  if (!s) return null;
  const t = s.trim();
  if (t.length === 2) return t.toUpperCase();
  return STATE_ALIASES[t.toLowerCase()] ?? t.toUpperCase();
};

// ── Gate builders ────────────────────────────────────────────────────────────
type Ctx = {
  i: FitInput;
  rev: number | null;
  credit: Range | null;
  tib: number | null;
  state: string | null;
  ask: number | null;
  /** The amount a line has to carry: the ask, capped at what the run supports for that kind of money. */
  target: { advance: number | null; credit: number | null };
  /** "YYYY-MM-DD" — the day our broker registrations are judged on. */
  today: string;
};

function gateMin(label: string, value: number | null, min: number, unit: string, c: Cite, askQ: string): Gate {
  if (value === null) return { label, status: "unknown", detail: `need ${unit === "$" ? money(min) : `${min}${unit}`}`, ask: askQ, cite: c };
  const fmt = (x: number) => (unit === "$" ? money(x) : `${x}${unit}`);
  return value >= min
    ? { label, status: "pass", detail: `${fmt(value)} ≥ ${fmt(min)}`, cite: c }
    : { label, status: "fail", detail: `${fmt(value)} < ${fmt(min)}`, cite: c };
}

function gateMax(label: string, value: number | null, max: number, unit: string, c: Cite, askQ: string): Gate {
  if (value === null) return { label, status: "unknown", detail: `must be ≤ ${max}${unit}`, ask: askQ, cite: c };
  return value <= max
    ? { label, status: "pass", detail: `${value}${unit} ≤ ${max}${unit}`, cite: c }
    : { label, status: "fail", detail: `${value}${unit} > ${max}${unit}`, cite: c };
}

function gateCredit(ctx: Ctx, min: number, c: Cite): Gate {
  const label = `Credit ${min}+`;
  if (!ctx.credit) return { label, status: "unknown", detail: `need ${min}+`, ask: "What's your credit score, roughly?", cite: c };
  if (ctx.i.creditStatedIn) {
    const said = `merchant says ${String(ctx.i.creditScore).trim()} (${ctx.i.creditStatedIn}, not verified)`;
    const where = ctx.credit.low >= min ? `would clear ${min}` : ctx.credit.high < min ? `under the ${min} floor` : `may or may not clear ${min}`;
    return { label, status: "unknown", detail: `${said} — ${where}`, ask: `Verify the credit score: ${said}, ${where}`, cite: c };
  }
  if (ctx.credit.low >= min) return { label, status: "pass", detail: `${ctx.credit.low}+ ≥ ${min}`, cite: c };
  if (ctx.credit.high < min) return { label, status: "fail", detail: `≤ ${ctx.credit.high} < ${min}`, cite: c };
  return { label, status: "unknown", detail: `band ${ctx.credit.low}–${ctx.credit.high} straddles ${min}`, ask: `Is your score above ${min}?`, cite: c };
}

function gateNoFico(lineId: LineId, slot: "primary" | "secondary", key: string): Gate {
  return { label: "No credit floor", status: "pass", detail: "no minimum published", cite: cite(lineId, slot, key) };
}

/**
 * The state gate — ONE mechanism for every funder slot, driven by the
 * STATE_COVERAGE table in lines.ts (data, not code):
 *   all       → PASS        excludes / only → PASS or FAIL on a known state
 *   no row    → UNKNOWN "Confirm <funder> funds <state>" — coverage we never
 *               recorded is a question for the funder, never a fail and never a pass.
 */
function gateStateCoverage(ctx: Ctx, line: ProductLine, slot: SlotKey, product: string | undefined): Gate {
  const lineId = line.id as LineId;
  const f = slotOf(line, slot);
  const name = f?.shortName ?? f?.name ?? lineId;
  const row =
    STATE_COVERAGE.find((c) => c.line === lineId && c.slot === slot && !!c.product && c.product === product) ??
    STATE_COVERAGE.find((c) => c.line === lineId && c.slot === slot && !c.product);
  const st = ctx.state;
  if (!row) {
    const where = st ?? "the merchant's state";
    const gap = f?.box.find((b) => /states/i.test(b.k) && b.missing);
    return {
      kind: "state",
      label: `${name} funds ${where}`,
      status: "unknown",
      detail: `${name}'s state coverage is not on file`,
      ask: `Confirm ${name} funds ${where}`,
      cite: gap ? cite(lineId, slot, gap.k) : null,
    };
  }
  const c = cite(lineId, slot, row.citeKey);
  const fresh = row.verifiedNote ? ` (${row.verifiedNote})` : "";
  if (row.rule.kind === "all")
    return { kind: "state", label: "Funds every state", status: "pass", detail: st ? `${st} ok — no restricted states` : "no restricted states", cite: c };
  if (row.rule.kind === "excludes") {
    const ex = [...row.rule.states, ...(row.rule.ours ?? [])];
    const label = `Not in ${ex.join("/")}`;
    if (!st) return { kind: "state", label, status: "unknown", detail: `excludes ${ex.join(", ")}`, ask: "Which state is the business in?", cite: c };
    if ((row.rule.ours ?? []).includes(st))
      return { kind: "state", label, status: "fail", detail: `${st} is held back by us, not by ${name}${fresh}`, cite: c };
    return ex.includes(st)
      ? { kind: "state", label, status: "fail", detail: `${st} is excluded`, cite: c }
      : { kind: "state", label, status: "pass", detail: `${st} ok`, cite: c };
  }
  const only = row.rule.states;
  const what = `${name}${row.product ? ` ${row.product.toLowerCase()}` : ""}`;
  const label = `In one of the ${only.length} states for the ${what}`;
  if (!st) return { kind: "state", label, status: "unknown", detail: `offered in ${only.length} states only`, ask: "Which state is the business in?", cite: c };
  return only.includes(st)
    ? { kind: "state", label, status: "pass", detail: `${st} is on the list${fresh}`, cite: c }
    : { kind: "state", label, status: "fail", detail: `${st} is not one of the ${only.length} states${fresh}`, cite: c };
}

/** The BROKER_FILING row for a state × class, or null (= no filing needed). */
export function brokerFilingRow(state: string | null, cls: string): BrokerFilingRow | null {
  return state ? BROKER_FILING.find((r) => r.state === state && r.product === cls) ?? null : null;
}
/** Are WE registered for this state × class on `today` ("YYYY-MM-DD")? */
export function isBrokerRegistered(regs: BrokerRegistrations | null | undefined, state: string, cls: string, today: string): boolean {
  const cell = (regs?.[state] as Record<string, { registered_on?: string | null; expires_on?: string | null }> | undefined)?.[cls];
  const on = typeof cell?.registered_on === "string" ? cell.registered_on.slice(0, 10) : null;
  if (!on || !/^\d{4}-\d{2}-\d{2}$/.test(on) || on > today) return false;
  const ex = typeof cell?.expires_on === "string" ? cell.expires_on.slice(0, 10) : null;
  return !(ex && ex < today);
}

/**
 * BROKER REGISTRATION gate — OUR side of the state question (the state gate above
 * is the FUNDER's side). One mechanism for every funder slot, per PRODUCT class.
 *   not listed for this state × class      → no gate (nothing to say)
 *   filing_needed, we are registered       → PASS
 *   filing_needed, amount above threshold  → PASS (no filing at that size)
 *   filing_needed, NOT registered          → FAIL (a known fact)
 *   unclear                                → UNKNOWN "confirm with counsel" — never a block
 *   merchant state unknown                 → UNKNOWN — never a block
 * The amount tested against a threshold is the amount we would actually recommend:
 * the funder's reach, capped at the ask.
 */
function gateRegistration(ctx: Ctx, lineId: LineId, product: string | undefined, reach: Range | null): Gate | null {
  const cls = brokerClassOf(lineId, product);
  const words = BROKER_CLASS_WORDS[cls];
  const st = ctx.state;
  if (!st) {
    const needing = BROKER_FILING.filter((r) => r.product === cls);
    if (!needing.length) return null;
    return {
      kind: "registration",
      label: `Broker registration for ${words} — state not known`,
      status: "unknown",
      detail: `${Array.from(new Set(needing.map((r) => r.state))).join(", ")} have a broker-filing rule for ${words}`,
      ask: "Which state is the business in?",
      cite: null,
    };
  }
  const row = brokerFilingRow(st, cls);
  if (!row) return null;
  const where = BROKER_STATE_NAMES[st] ?? st;
  const c: Cite = { line: lineId, funder: "State law", key: row.cite, text: `${where}: ${row.status === "unclear" ? "unclear whether brokering" : "a broker filing is needed to broker"} ${words}${row.note ? ` — ${row.note}` : ""}` };
  const extra = `${row.note ? ` ${row.note}` : ""}${row.route ? ` ${row.route}` : ""}`;
  if (row.status === "unclear")
    return {
      kind: "registration",
      label: `Licence question: brokering ${words} in ${st}`,
      status: "unknown",
      detail: `it is unclear whether ${where} requires a licence to broker ${words} (${row.cite}).${extra}`,
      ask: `Confirm with counsel that brokering ${words} in ${where} needs no licence`,
      cite: c,
    };
  const label = `Registered to broker ${words} in ${st}`;
  if (row.upTo) {
    const hi = reach && reach.high > 0 ? reach.high : null;
    const amt = hi !== null ? (ctx.ask !== null ? Math.min(hi, ctx.ask) : hi) : ctx.ask;
    const lim = `${row.upTo.inclusive ? `${money(row.upTo.amount)} or less` : `under ${money(row.upTo.amount)}`}`;
    if (amt !== null && (row.upTo.inclusive ? amt > row.upTo.amount : amt >= row.upTo.amount))
      return { kind: "registration", label: `No broker filing in ${st} at this size`, status: "pass", detail: `${where} requires the filing only at ${lim}; this is about ${money(amt)} (${row.cite})`, cite: c };
    if (amt === null && !isBrokerRegistered(ctx.i.brokerRegistrations, st, cls, ctx.today) )
      return {
        kind: "registration", label, status: "unknown",
        detail: `${where} requires a broker filing for ${words} at ${lim} (${row.cite}); the amount is not sized yet.${extra}`,
        ask: `Size the deal — a ${where} filing is needed at ${lim}`,
        cite: c,
      };
  }
  if (isBrokerRegistered(ctx.i.brokerRegistrations, st, cls, ctx.today))
    return { kind: "registration", label, status: "pass", detail: `registered ${ctx.i.brokerRegistrations![st]![cls]!.registered_on} (${row.cite})`, cite: c };
  if (ctx.i.brokerRegistrationsUnread)
    return {
      kind: "registration", label, status: "unknown",
      detail: `${where} requires a broker filing for ${words} (${row.cite}), and our registrations could not be read just now.${extra}`,
      ask: `Confirm we are registered to broker ${words} in ${where}`,
      cite: c,
    };
  const size = row.upTo ? ` at ${row.upTo.inclusive ? `${money(row.upTo.amount)} or less` : `under ${money(row.upTo.amount)}`}` : "";
  return {
    kind: "registration",
    label,
    status: "fail",
    detail: `We are not registered to broker ${words} in ${where} yet (${row.cite}${size ? `, required${size}` : ""}) — register, then this path opens.${extra}`,
    cite: c,
  };
}

const normName = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** "One run, one answer": a funder the SAME underwriting run ruled out is a known fail here too — in the run's words, attributed. */
function gateExcludedByRun(ctx: Ctx, f: FunderSlot): Gate | null {
  const list = ctx.i.excludedByRun ?? [];
  if (!list.length) return null;
  const names = [f.shortName, f.name].filter((x): x is string => !!x).map(normName);
  const hit = list.find((e) => (e.lenderId && e.lenderId === f.lenderId) || (e.name && names.includes(normName(e.name))));
  if (!hit) return null;
  return {
    kind: "run",
    label: "Not ruled out by this run's funder match",
    status: "fail",
    detail: `this run's funder match ruled them out: “${hit.reason}”`,
    cite: null,
  };
}

/** A box row lines.ts records as "not recorded" — UNKNOWN, and only raised when it matters. */
function gateNotRecorded(label: string, why: string, c: Cite, askQ: string): Gate {
  return { label, status: "unknown", detail: `not recorded — ${why}`, ask: askQ, cite: c };
}

function gateAmount(ctx: Ctx, reach: Range | null, fmin: number, fmax: number, c: Cite, noun: string): Gate {
  const label = `Size ${money(fmin)}–${money(fmax)}`;
  if (reach && reach.high <= 0) return { label, status: "fail", detail: `the underwriting supports no new ${noun || "amount"}`.trim(), cite: c };
  if (reach && reach.high < fmin)
    return { label, status: "fail", detail: `merchant supports ~${money(reach.high)}, below the ${money(fmin)} minimum ${noun}`.trim(), cite: c };
  if (ctx.ask !== null && ctx.ask < fmin)
    return { label, status: "fail", detail: `ask ${money(ctx.ask)} is under the ${money(fmin)} minimum`, cite: c };
  if (ctx.ask === null && !reach) return { label, status: "unknown", detail: "ask unknown", ask: "How much do you need?", cite: c };
  return { label, status: "pass", detail: ctx.ask !== null && ctx.ask > fmax ? `capped at ${money(fmax)} (ask ${money(ctx.ask)})` : "in range", cite: c };
}

function gateIndustry(ctx: Ctx, prohibited: string[], c: Cite): Gate {
  const label = "Industry allowed";
  const ind = ctx.i.industry?.trim();
  if (!ind) return { label, status: "unknown", detail: `${prohibited.length} prohibited industries`, ask: "What does the business actually do?", cite: c };
  // A text match is a heuristic, so a hit is never a hard fail — it is an
  // UNKNOWN that says loudly what it looks like. Words are stemmed (trailing s)
  // and a multi-word entry needs two of its words, so "Health Supplements" does
  // not catch "Healthcare" and "Pawn Shops" does catch "pawn shop".
  const hay = ind.toLowerCase();
  const hit = prohibited.find((p) => {
    const words = p
      .toLowerCase()
      .split(/[\s/,-]+/)
      .map((w) => w.replace(/s$/, ""))
      .filter((w) => w.length > 3);
    if (!words.length) return false;
    const found = words.filter((w) => hay.includes(w)).length;
    return found >= Math.min(2, words.length);
  });
  if (hit)
    return { label, status: "unknown", detail: `"${ind}" looks like prohibited "${hit}" — if it is, do not submit`, ask: `Confirm the business is not ${hit}`, cite: c };
  if (ctx.i.industryTrusted === false)
    return { label, status: "unknown", detail: `"${ind}" is from a UCC list — confirm with merchant`, ask: "What does the business actually do?", cite: c };
  return { label, status: "pass", detail: `"${ind}" not on the list`, cite: c };
}

function verdictOf(gates: Gate[]): Verdict {
  if (gates.some((g) => g.status === "fail")) return "no";
  if (gates.some((g) => g.status === "unknown")) return "fits_if";
  return "fits";
}

// ── Sizing ───────────────────────────────────────────────────────────────────
/** Existing monthly debt service in dollars, or null if we cannot say. */
function existingDebtMonthly(i: FitInput, rev: number | null): number | null {
  const dsp = n(i.debtServicePct);
  if (dsp !== null && rev !== null) return (dsp / 100) * rev;
  const owed = n(i.owedOnAdvances);
  if (owed !== null) return owed / RULE_EXISTING_RUNOFF_MONTHS;
  if (n(i.existingPositions) === 0) return 0;
  return null;
}

/** Reachable advance range: 0.5–1.0× revenue net of balances, capped by affordability, or the verified max. */
export function advanceReach(i: FitInput): Range | null {
  const rev = n(i.monthlyRevenue);
  if (rev === null || rev <= 0) return null;
  const owed = n(i.owedOnAdvances) ?? 0;
  let low = Math.max(0, RULE_ADVANCE_REV_MULTIPLE.low * rev - owed);
  let high = Math.max(0, RULE_ADVANCE_REV_MULTIPLE.high * rev - owed);
  const existing = existingDebtMonthly(i, rev) ?? 0;
  // Affordability: new payment = amount × factor / term ≤ cap × rev − existing.
  const room = Math.max(0, RULE_DEBT_SERVICE_CAP.high * rev - existing);
  const affordHigh = (room * RULE_ADVANCE_TERM_MONTHS.long) / RULE_ADVANCE_FACTOR;
  high = Math.min(high, affordHigh);
  low = Math.min(low, high);
  const maa = n(i.maxAffordableAdvance);
  if (i.revenueSource === "verified" && maa !== null) {
    high = Math.max(0, maa);
    low = Math.min(low, high);
  }
  return { low, high };
}

/** Principal a credit facility can carry over 36 months at our assumed rates. */
export function creditReach(i: FitInput): Range | null {
  const rev = n(i.monthlyRevenue);
  if (rev === null || rev <= 0) return null;
  const existing = existingDebtMonthly(i, rev) ?? 0;
  const payLow = Math.max(0, RULE_DEBT_SERVICE_CAP.low * rev - existing);
  const payHigh = Math.max(0, RULE_DEBT_SERVICE_CAP.high * rev - existing);
  return {
    low: pvAnnuity(payLow, RULE_CREDIT_RATE_MONTHLY.high, RULE_CREDIT_TERM_MONTHS),
    high: pvAnnuity(payHigh, RULE_CREDIT_RATE_MONTHLY.low, RULE_CREDIT_TERM_MONTHS),
  };
}

/** The balance a payoff has to clear: the higher of our estimate and what the merchant says. */
export function balanceToClear(i: FitInput): number | null {
  const xs = [n(i.owedOnAdvances), n(i.owedStated)].filter((x): x is number => x !== null && x > 0);
  return xs.length ? Math.max(...xs) : null;
}

/**
 * Can credit REPLACE the open advances? Verified runs only (a payoff is sized on
 * measured payments). Null = not a payoff file, or the numbers cannot carry it.
 * Never while a debt-settlement program runs: those balances are being negotiated.
 */
export function payoffOf(i: FitInput): Payoff | null {
  const rev = n(i.monthlyRevenue);
  const positions = n(i.existingPositions) ?? 0;
  const balance = balanceToClear(i);
  if (i.revenueSource !== "verified" || i.inDebtSettlement || rev === null || rev <= 0 || positions <= 0 || balance === null) return null;
  const perMonth = RULE_PAYOFF_TERM_MONTHS / RULE_PAYOFF_FACTOR;
  const room = Math.max(0, RULE_DEBT_SERVICE_CAP.high * rev - (n(i.otherObligationsMonthly) ?? 0));
  const caps = [rev * RULE_PAYOFF_REV_SHARE * perMonth, pvAnnuity(room, RULE_CREDIT_RATE_MONTHLY.high, RULE_CREDIT_TERM_MONTHS)];
  const worst = n(i.worstMonthRevenue);
  if (worst !== null) caps.push(Math.max(0, worst) * RULE_PAYOFF_WORST_MONTH_SHARE * perMonth);
  const supports = Math.min(...caps);
  if (supports < balance) return null;
  return {
    balance, supports, positions,
    estimate: n(i.owedOnAdvances), stated: n(i.owedStated), statedIn: i.owedStatedIn ?? null,
    monthlyNow: existingDebtMonthly(i, rev),
  };
}

/**
 * How much a payoff deal is FOR: the full ask when the statements carry it once the advance
 * payments are gone (owner, 2026-12-29 — clearing the balance is the minimum, not the offer),
 * never less than what clears every advance, never more than the file supports.
 */
export function payoffDealAmount(p: Payoff, ask: number | null): number {
  const clears = Math.min(Math.ceil(p.balance / 1_000) * 1_000, Math.floor(p.supports));
  if (ask === null || ask <= clears) return clears;
  return Math.max(clears, ask <= p.supports ? ask : Math.floor(p.supports / 1_000) * 1_000);
}

const clip = (r: Range | null, fmin: number, fmax: number): Range | null =>
  r ? { low: Math.min(Math.max(r.low, fmin), fmax), high: Math.min(r.high, fmax) } : null;

// ── Funder evaluations, per line ─────────────────────────────────────────────
type Built = { funders: FunderFit[]; product: string; reach: Range | null; extraReasons?: string[] };

/**
 * Assemble one funder slot. Every slot gets the same two closing gates, so no
 * builder can forget them: the STATE gate (lines.ts STATE_COVERAGE) and — on an
 * underwriting run — the "this run ruled them out" cross-check.
 */
function funder(ctx: Ctx, line: ProductLine, slot: SlotKey, gates: Gate[], reach: Range | null, product?: string): FunderFit {
  const f = slotOf(line, slot)!;
  const all = [...gates];
  if (!all.some((g) => g.kind === "state")) all.push(gateStateCoverage(ctx, line, slot, product));
  const ex = gateExcludedByRun(ctx, f);
  if (ex) all.push(ex);
  const reg = gateRegistration(ctx, line.id as LineId, product, reach);
  if (reg) all.push(reg);
  return {
    name: f.shortName ?? f.name,
    role: slot === "last" ? "Last resort" : f.role,
    lenderId: f.lenderId,
    verdict: verdictOf(all),
    gates: all,
    reach,
  };
}

/** 1 West's door band. Last resort on the advance lines; PRIMARY on Term & LOC (owner's ruling 2026-12-06). */
function oneWest(ctx: Ctx, line: ProductLine, lineId: LineId, reach: Range | null, slot: SlotKey = "last", product?: string): FunderFit {
  const g: Gate[] = [
    gateMin("6+ months trading", ctx.tib, 6, " mo", cite(lineId, slot, "Time in business"), "How long have you been in business?"),
    gateCredit(ctx, 550, cite(lineId, slot, "Credit")),
  ];
  // CONTESTED by 1 West's own sheets (oneWestCatalog.ts): the Unsecured Working Capital sheet (Nov 2026) prints
  // 500+, the Partner Guide (Dec 2026) and their rep say 550+. On the advance lanes a score of 500–549 is
  // therefore a question for 1 West, never a decline; under 500 fails both.
  if ((lineId === "wc" || lineId === "bridge") && g[1].status === "fail" && ctx.credit && ctx.credit.high >= 500) {
    g[1] = {
      ...g[1],
      status: "unknown",
      detail: `score is between 1 West's two figures: 500+ (Unsecured Working Capital sheet, Updated Nov 2026) vs 550+ (Partner Guide, Updated Dec 2026)`,
      ask: "Ask 1 West which FICO floor applies to working capital — their sheets say 500+ and 550+",
    };
  }
  const worst = n(ctx.i.worstMonthRevenue);
  // "Must EXCEED $10,000 every month" — strictly greater, so the floor is $10,001.
  const revG = gateMin("Over $10K every month", worst ?? ctx.rev, 10_001, "$", cite(lineId, slot, "Revenue"), "What are your monthly deposits?");
  if (worst === null && revG.status === "pass") {
    revG.status = "unknown";
    revG.detail = `average ${money(ctx.rev ?? 0)} — they test EVERY month`;
    revG.ask = "Did any month dip under $10K?";
  }
  g.push(revG);
  const r = clip(reach, 5_000, 1_000_000);
  g.push(gateAmount(ctx, r, 5_000, 1_000_000, cite(lineId, slot, "Funding"), ""));
  return funder(ctx, line, slot, g, r, product);
}

function buildMicro(ctx: Ctx, line: ProductLine, adv: Range | null): Built {
  const bitty: Gate[] = [
    gateMin("12+ months trading", ctx.tib, 12, " mo", cite("micro", "primary", "Time in business"), "How long have you been in business?"),
    gateCredit(ctx, 500, cite("micro", "primary", "Credit")),
    gateMin("$5K+/mo revenue", ctx.rev, 5_000, "$", cite("micro", "primary", "Revenue"), "What are your monthly deposits?"),
    gateMax("Under 19 negative days (3 mo)", n(ctx.i.negDaysLast3), 18, "", cite("micro", "primary", "Negative days"), "How many days has the account been negative in the last 3 months?"),
    gateIndustry(ctx, BITTY_PROHIBITED, cite("micro", "primary", "Excluded industries")),
  ];
  if (ctx.i.bankAccount === "personal")
    bitty.push({ label: "Business checking", status: "fail", detail: "personal account — Bitty requires business checking", cite: cite("micro", "primary", "m-chk", "check") });
  else if (ctx.i.bankAccount !== "business")
    bitty.push({ label: "Business checking", status: "unknown", detail: "required on every file", ask: "Is it a business bank account?", cite: cite("micro", "primary", "m-chk", "check") });
  if ((n(ctx.i.existingPositions) ?? 0) > 0)
    bitty.push(gateNotRecorded("Position limit", "they have open positions", cite("micro", "primary", "Max positions"), "Ask Bitty their position limit"));
  const bReach = clip(adv, 2_000, 100_000);
  bitty.push(gateAmount(ctx, bReach, 2_000, 100_000, cite("micro", "primary", "Funding"), ""));

  const ta: Gate[] = [
    gateMin("12+ months trading", ctx.tib, 12, " mo", cite("micro", "secondary", "Time in business"), "How long have you been in business?"),
    gateCredit(ctx, 500, cite("micro", "secondary", "Credit")),
    gateMin("$10K+/mo revenue", ctx.rev, 10_000, "$", cite("micro", "secondary", "Revenue"), "What are your monthly deposits?"),
    gateMax("5 or fewer positions", n(ctx.i.existingPositions), 5, "", cite("micro", "secondary", "Max positions"), "How many advances do you have open?"),
    gateStateCoverage(ctx, line, "secondary", "Small advance"),
  ];
  const tReach = clip(adv, 2_000, 200_000);
  ta.push(gateAmount(ctx, tReach, 2_000, 200_000, cite("micro", "secondary", "Funding"), ""));
  return { product: "Small advance", reach: adv, funders: [funder(ctx, line, "primary", bitty, bReach, "Small advance"), funder(ctx, line, "secondary", ta, tReach, "Small advance")] };
}

function buildWc(ctx: Ctx, line: ProductLine, adv: Range | null): Built {
  const pos = n(ctx.i.existingPositions) ?? 0;
  const messy = (n(ctx.i.nsfLast3) ?? 0) > 0 || (n(ctx.i.negDaysLast3) ?? 0) > 0;
  const rel: Gate[] = [
    gateMin("6+ months trading", ctx.tib, 6, " mo", cite("wc", "primary", "Time in business"), "How long have you been in business?"),
    gateMin("$4K+/mo revenue", ctx.rev, 4_000, "$", cite("wc", "primary", "Revenue"), "What are your monthly deposits?"),
    gateNoFico("wc", "primary", "Credit"),
  ];
  if (pos > 0) rel.push(gateNotRecorded("Position limit", "they have open positions", cite("wc", "primary", "Max positions"), "Ask Reliant their position limit"));
  if (messy) rel.push(gateNotRecorded("NSF / negative-day tolerance", "the statements show some", cite("wc", "primary", "NSF / negative days"), "Ask Reliant their NSF tolerance"));
  const rReach = clip(adv, 10_000, 300_000);
  rel.push(gateAmount(ctx, rReach, 10_000, 300_000, cite("wc", "primary", "Funding"), ""));

  const gn: Gate[] = [
    gateMin("12+ months trading", ctx.tib, 12, " mo", cite("wc", "secondary", "Time in business"), "How long have you been in business?"),
    gateMin("$20K+/mo deposits", ctx.rev, 20_000, "$", cite("wc", "secondary", "Revenue"), "What are your monthly deposits?"),
    gateCredit(ctx, 550, cite("wc", "secondary", "Credit")),
    gateMax("5 or fewer NSFs", n(ctx.i.nsfLast3), 5, "", cite("wc", "secondary", "NSFs"), "Any bounced payments (NSFs) in the last 3 months?"),
  ];
  const gReach = clip(adv, 10_000, 2_000_000);
  gn.push(gateAmount(ctx, gReach, 10_000, 2_000_000, cite("wc", "secondary", "Funding"), ""));
  return { product: "Working-capital advance", reach: adv, funders: [funder(ctx, line, "primary", rel, rReach), funder(ctx, line, "secondary", gn, gReach), oneWest(ctx, line, "wc", adv)] };
}

function buildBridge(ctx: Ctx, line: ProductLine, adv: Range | null): Built {
  const len: Gate[] = [
    gateMin("8+ months trading", ctx.tib, 8, " mo", cite("bridge", "primary", "Time in business"), "How long have you been in business?"),
    gateMin("$5.1K+/mo revenue", ctx.rev, 5_100, "$", cite("bridge", "primary", "Revenue"), "What are your monthly deposits?"),
    gateCredit(ctx, 500, cite("bridge", "primary", "Credit")),
    // TX/ND are Lendini's; CA is ours — our DFPI licence is unconfirmed (line warning). The list lives in lines.ts STATE_COVERAGE.
    gateStateCoverage(ctx, line, "primary", "Bridge advance"),
    gateMax("≤20 negative days (3 mo)", n(ctx.i.negDaysLast3), 20, "", cite("bridge", "primary", "Negative days"), "How many days negative in the last 3 months?"),
    gateMax("1st–4th position only", n(ctx.i.existingPositions), 3, " open", cite("bridge", "primary", "Max positions"), "How many advances do you have open?"),
  ];
  const ld = n(ctx.i.negDaysLastMonth);
  if (ld !== null) len.push(gateMax("≤6 negative days last month", ld, 6, "", cite("bridge", "primary", "Negative days"), ""));
  const adb = n(ctx.i.avgDailyBalance);
  if (adb !== null) len.push(gateMin("$500 avg daily balance", adb, 500, "$", cite("bridge", "primary", "Average daily balance"), ""));
  const lReach = clip(adv, 5_100, 300_000);
  len.push(gateAmount(ctx, lReach, 5_100, 300_000, cite("bridge", "primary", "Funding"), ""));

  const pos = n(ctx.i.existingPositions) ?? 0;
  const lcf: Gate[] = [
    gateMin("3+ months trading", ctx.tib, 3, " mo", cite("bridge", "secondary", "Time in business"), "How long have you been in business?"),
    gateMin("$6K+/mo revenue", ctx.rev, 6_000, "$", cite("bridge", "secondary", "Revenue"), "What are your monthly deposits?"),
    gateNoFico("bridge", "secondary", "Credit"),
  ];
  if (pos > 0) lcf.push(gateNotRecorded("Position limit", "they have open positions", cite("bridge", "secondary", "Max positions"), "Ask LCF their position limit"));
  if ((n(ctx.i.nsfLast3) ?? 0) > 0) lcf.push(gateNotRecorded("NSF tolerance", "the statements show NSFs", cite("bridge", "secondary", "NSF / negative days"), "Ask LCF their NSF tolerance"));
  const cReach = clip(adv, 25_000, 300_000);
  lcf.push(gateAmount(ctx, cReach, 25_000, 300_000, cite("bridge", "secondary", "Funding"), ""));
  return { product: "Bridge advance", reach: adv, funders: [funder(ctx, line, "primary", len, lReach), funder(ctx, line, "secondary", lcf, cReach), oneWest(ctx, line, "bridge", adv)] };
}

// Term & LOC order: 1 West PRIMARY (owner's ruling 2026-12-06), GoKapital behind it.
// United Capital Source is NOT considered here — owner, 2026-12-29: "just get rid of them."
// (Their lines.ts slot, agreement and lender record are untouched; this is routing only.)
function buildTerm(ctx: Ctx, line: ProductLine, cred: Range | null): Built {
  const use = ctx.i.useOfFunds;
  if (use === "equipment")
    return { product: "Equipment financing", reach: cred, funders: [oneWest(ctx, line, "term", cred, "primary", "Equipment financing")] };
  const loc = use === "inventory";
  const gk: Gate[] = loc
    ? [
        gateMin("36+ months trading", ctx.tib, 36, " mo", cite("term", "secondary2", "Line of credit — CONTESTED"), "How long have you been in business?"),
        gateCredit(ctx, 650, cite("term", "secondary2", "Line of credit — CONTESTED")),
        gateMin("$15K+/mo revenue", ctx.rev, 15_000, "$", cite("term", "secondary2", "Line of credit — CONTESTED"), "What are your monthly deposits?"),
        gateMin("$5K avg daily balance", n(ctx.i.avgDailyBalance), 5_000, "$", cite("term", "secondary2", "Line of credit — CONTESTED"), "What's your typical daily balance?"),
      ]
    : [
        gateMin("24+ months trading", ctx.tib, 24, " mo", cite("term", "secondary2", "Term loan — CONTESTED"), "How long have you been in business?"),
        gateCredit(ctx, 660, cite("term", "secondary2", "Term loan — CONTESTED")),
        gateMin("$250K+/yr revenue", ctx.rev === null ? null : ctx.rev * 12, 250_000, "$", cite("term", "secondary2", "Term loan — CONTESTED"), "What are your annual sales?"),
      ];
  const gMin = loc ? 5_000 : 10_000;
  const gReach = clip(cred, gMin, 350_000);
  gk.push(gateAmount(ctx, gReach, gMin, 350_000, cite("term", "secondary2", loc ? "Line of credit — CONTESTED" : "Term loan — CONTESTED"), ""));
  // GoKapital's state list is per PRODUCT (their term loan is offered in 30 states;
  // their line-of-credit coverage is not on file) — so the product goes to the gate.
  const product = loc ? "Line of credit" : "Term loan";
  return {
    product,
    reach: cred,
    funders: [oneWest(ctx, line, "term", cred, "primary", product), funder(ctx, line, "secondary2", gk, gReach, product)],
  };
}

/**
 * Asset-backed (1 West, PRIMARY). Not sized off cash flow: credit secured by an
 * asset is sized by the asset and the lender, neither of which we know — so the
 * line carries no reach and no payment estimate, and the amount gate tests the ASK.
 *
 * Two routes, from 1 West's Nov 2026 product sheets (oneWestCatalog.ts), which
 * replaced the single "$100K–$10M, collateral not published" column on 2026-12-28:
 *   · RECEIVABLES (default): $10K–$10M, 2+ years, $10K+/mo, 550+ FICO, and a B2B
 *     business with unpaid invoices. This is lending AGAINST receivables, not
 *     invoice factoring (1 West's rep said no to factoring, 2026-10-23).
 *   · COMMERCIAL PROPERTY (only when we are told there is one): $100K–$20M+; the
 *     sheet gives equity / collateral minimums and calls credit flexible.
 * B2B not known → a confirm item; evaluateProductFit then never makes this line
 * the recommendation by default (assetConfirmed).
 */
function buildAsset(ctx: Ctx, line: ProductLine): Built {
  const src = (key: string, text: string): Cite => ({ line: "asset", funder: "1 West", key, text });
  const b2b = ctx.i.b2bInvoices ?? (ctx.i.hasAssetToPledge === false ? false : null);
  if (ctx.i.commercialProperty === true && b2b !== true) {
    const re = src("Real Estate Financing sheet (Updated Nov 2026)", "$100K to $20M+ per deal · Equity: 50% or more or Down Payment · Collateral: Eligible Real Estate · Credit: Flexible, Program Specific");
    const g: Gate[] = [
      gateAmount(ctx, null, ASSET_PROPERTY_MIN, ASSET_PROPERTY_MAX, re, ""),
      { label: "Commercial property", status: "pass", detail: "there is commercial property (1 West: commercial only, all 50 states)", cite: re },
      { label: "Equity 50%+ or a down payment", status: "unknown", detail: "1 West's sheet asks for 50% or more equity, or a down payment", ask: "How much equity or down payment is there? Confirm the amount with 1 West before quoting", cite: re },
    ];
    return { product: "Commercial real estate loan", reach: null, funders: [funder(ctx, line, "primary", g, null, "Commercial real estate loan")] };
  }
  const ar = src("Accounts Receivable Financing sheet (Updated Nov 2026)", "$10K to $10M per deal · 2+ years in business · $10K+ monthly revenue · 550+ FICO · Not a fit for: No receivables or creditworthy clients · Under 2 years in business");
  const g: Gate[] = [
    gateAmount(ctx, null, ASSET_MIN, ASSET_MAX, ar, ""),
    gateMin("$10K+/mo revenue", ctx.rev, 10_000, "$", ar, "What are your monthly sales?"),
    gateMin("24+ months trading", ctx.tib, 24, " mo", ar, "How long have you been in business?"),
    gateCredit(ctx, 550, ar),
  ];
  g.push(
    b2b === false
      ? { label: "B2B with unpaid invoices", status: "fail", detail: "no receivables to fund against", cite: ar }
      : b2b === true
        ? { label: "B2B with unpaid invoices", status: "pass", detail: "the business invoices other businesses — 1 West will want the A/R aging report", cite: ar }
        : { label: "B2B with unpaid invoices", status: "unknown", detail: "not known whether the business invoices other businesses", ask: "Does the business invoice other businesses, and is there an A/R aging report?", cite: ar },
  );
  return { product: "Receivables financing", reach: null, funders: [funder(ctx, line, "primary", g, null, "Receivables financing")] };
}

function buildGig(ctx: Ctx, line: ProductLine, adv: Range | null): Built {
  const sp = ctx.i.soleProp1099;
  const g: Gate[] = [
    sp === true
      ? { label: "Self-employed / 1099", status: "pass", detail: "sole prop or 1099", cite: cite("gig", "primary", "Who does NOT qualify") }
      : sp === false
        ? { label: "Self-employed / 1099", status: "fail", detail: "an incorporated business — not a gig borrower", cite: cite("gig", "primary", "Who does NOT qualify") }
        : { label: "Self-employed / 1099", status: "unknown", detail: "this line is for 1099 / sole props", ask: "Are you a sole proprietor or paid on a 1099?", cite: cite("gig", "primary", "Who does NOT qualify") },
    gateMin("3+ months income", ctx.tib, 3, " mo", cite("gig", "primary", "Time in business"), "How long have you been earning this way?"),
    gateMin("$2.5K+/mo income", ctx.rev, 2_500, "$", cite("gig", "primary", "Revenue"), "What do you bring in a month?"),
    gateStateCoverage(ctx, line, "primary", "Gig advance"),
  ];
  // The same box row: "$3,000+ sitting in the account". Only tested when we HAVE a
  // balance (verified statements) — the average daily balance is the closest
  // measured figure; a stated call with no balance does not invent one.
  const gigAdb = n(ctx.i.avgDailyBalance);
  if (gigAdb !== null) g.push(gateMin("$3K+ in the account", gigAdb, 3_000, "$", cite("gig", "primary", "Revenue"), ""));
  const r = clip(adv, 0, 15_000);
  // Tested against the amount this line would actually have to carry: when the
  // underwriting supports less than the ask, the counter — not the ask — is what
  // has to fit under $15K. With no run behind it, that IS the ask.
  const need = ctx.target.advance;
  const askOver = need !== null && need > 15_000;
  const noRoom = !!r && r.high <= 0;
  const countered = ctx.ask !== null && need !== null && need < ctx.ask;
  g.push({
    label: "Up to $15K",
    status: noRoom || askOver ? "fail" : need === null ? "unknown" : "pass",
    detail: noRoom
      ? "the underwriting supports no new advance"
      : askOver
        ? `${countered ? "the supported" : "ask"} ${money(need!)} is over $15K`
        : need === null
          ? "max $15K new"
          : countered
            ? `ask ${money(ctx.ask!)}, but the underwriting supports ${money(need)} — in range as a counter`
            : "in range",
    ask: need === null && !noRoom ? "How much do you need?" : undefined,
    cite: cite("gig", "primary", "Funding"),
  });
  return { product: "Gig advance", reach: r, funders: [funder(ctx, line, "primary", g, r, "Gig advance")] };
}

function buildRelief(ctx: Ctx, line: ProductLine): Built {
  const est = n(ctx.i.owedOnAdvances);
  const owed = balanceToClear(ctx.i) ?? est;
  // A minimum met only on the merchant's own figure is a question for the payoff letters, never a pass.
  const onHisWord = (min: number) => owed !== null && owed >= min && (est === null || est < min);
  const hisWord = `merchant says ${money(owed ?? 0)} (${ctx.i.owedStatedIn ?? "stated"})${est !== null ? `; our estimate from the debits is ${money(est)}` : ""} — payoff letters decide`;
  const wantsConsol = ctx.i.useOfFunds === "consolidation";
  const dsp = n(ctx.i.debtServicePct);
  const crushing = dsp !== null && dsp / 100 >= RULE_RELIEF_DEBT_SERVICE;
  const restruct: Gate[] = [
    owed === null
      ? { label: "$50K+ of advance debt", status: wantsConsol || crushing ? "unknown" : "fail", detail: wantsConsol || crushing ? "balance unknown" : "no existing advance debt on file", ask: "Roughly how much do you still owe across your advances?", cite: cite("relief", "primary", "Qualifier") }
      : onHisWord(50_000)
        ? { label: "$50K+ of advance debt", status: "unknown", detail: hisWord, ask: "Get payoff letters on every open advance", cite: cite("relief", "primary", "Qualifier") }
      : owed >= 50_000
        ? { label: "$50K+ of advance debt", status: "pass", detail: `${money(owed)} owed`, cite: cite("relief", "primary", "Qualifier") }
        : { label: "$50K+ of advance debt", status: "fail", detail: `${money(owed)} owed < $50K`, cite: cite("relief", "primary", "Qualifier") },
  ];
  // Bank refinance — VCF's own triage: try it first when the merchant is CURRENT.
  const bank: Gate[] = [
    ctx.i.behindOnPayments === true
      ? { label: "Current on payments", status: "fail", detail: "behind → restructuring, not the refinance", cite: cite("relief", "primary", "r-which", "check") }
      : ctx.i.behindOnPayments === false
        ? { label: "Current on payments", status: "pass", detail: "current", cite: cite("relief", "primary", "r-which", "check") }
        : { label: "Current on payments", status: "unknown", detail: "picks the program", ask: "Are you current on every advance payment?", cite: cite("relief", "primary", "r-which", "check") },
    gateCredit(ctx, 640, cite("relief", "secondary", "Credit")),
    gateMin("2+ years trading", ctx.tib, 24, " mo", cite("relief", "secondary", "Time in business"), "How long have you been in business?"),
    gateMin("$250K+/yr revenue", ctx.rev === null ? null : ctx.rev * 12, 250_000, "$", cite("relief", "secondary", "Revenue"), "What are your annual sales?"),
    owed === null
      ? { label: "$100K+ to refinance", status: "unknown", detail: "minimum $100K", ask: "Roughly how much do you owe?", cite: cite("relief", "secondary", "Amount") }
      : onHisWord(100_000)
        ? { label: "$100K+ to refinance", status: "unknown", detail: hisWord, ask: "Get payoff letters on every open advance", cite: cite("relief", "secondary", "Amount") }
      : owed >= 100_000
        ? { label: "$100K+ to refinance", status: "pass", detail: `${money(owed)}`, cite: cite("relief", "secondary", "Amount") }
        : { label: "$100K+ to refinance", status: "fail", detail: `${money(owed)} < $100K`, cite: cite("relief", "secondary", "Amount") },
    // The box names Transportation, Logistics and Cannabis; Trucking/Freight/Drayage are
    // OUR synonyms for transportation so a trucking file is flagged (as unknown, not failed).
    gateIndustry(ctx, ["Transportation", "Logistics", "Cannabis", "Trucking", "Freight", "Drayage"], cite("relief", "secondary", "Excluded industries")),
  ];
  const reasons: string[] = [];
  if (!wantsConsol && !crushing && (owed === null || owed < 50_000)) reasons.push("no debt to restructure");
  const bankFit = funder(ctx, line, "secondary", bank, null, "Bank refinance");
  bankFit.role = "Primary";
  const restructFit = funder(ctx, line, "primary", restruct, null, "Restructuring");
  restructFit.role = "Secondary";
  // Order per VCF's triage: bank refinance first if current, restructuring otherwise.
  const funders = ctx.i.behindOnPayments === true ? [restructFit, bankFit] : [bankFit, restructFit];
  return { product: bankFit.verdict !== "no" ? "Bank refinance" : "Restructuring", reach: null, funders, extraReasons: reasons };
}

// ── Line assembly ────────────────────────────────────────────────────────────
const VERDICT_RANK: Record<Verdict, number> = { fits: 0, fits_if: 1, no: 2, stop: 3 };
/** Cheapest-first base order (OUR reading of the pricing rows in lines.ts). */
const COST_ORDER: Record<LineId, number> = { term: 0, asset: 0.5, wc: 1, micro: 2, bridge: 3, gig: 4, relief: 5 };
const COST_NOTE: Record<LineId, string> = {
  term: "cheapest money — priced per month, not a factor",
  asset: "8–14% APR is 1 West's published envelope over 1–30 years — the matched lender prices it",
  wc: "factor from ~1.20–1.30, the cheapest advance paper",
  micro: "factor ~1.39–1.59 over 50–69 weeks",
  bridge: "buy from 1.25 plus up to 15 pts, short term — expensive",
  gig: "cost to the borrower not recorded",
  relief: "no new money — renegotiates what they already owe",
};

function assemble(id: LineId, b: Built, ctx: Ctx, stops: HardStop[]): LineFit {
  const line = LINES.find((l) => l.id === id)!;
  const fitting = b.funders.filter((f) => f.verdict !== "no");
  let verdict: Verdict = fitting.length === 0 ? "no" : fitting.some((f) => f.verdict === "fits") ? "fits" : "fits_if";
  const reasons: string[] = [...(b.extraReasons ?? [])];
  if (reasons.length) verdict = "no";
  const isAdvance = line.vocab === "advance";
  const stopHere = stops.find((s) => s.scope === "all" || (s.scope === "advance" && isAdvance));
  if (stopHere) {
    verdict = "stop";
    reasons.unshift(stopHere.title);
  }
  // Best funder's gates drive the conditions / reasons.
  const lead = fitting[0] ?? b.funders[0];
  const conditions = verdict === "fits_if" ? lead.gates.filter((g) => g.status === "unknown").map((g) => g.label) : [];
  if ((verdict === "fits" || verdict === "fits_if") && lead.role === "Last resort") conditions.unshift("only 1 West (last resort) fits");
  if (verdict === "no" && !reasons.length) {
    const fails = new Set<string>();
    b.funders.forEach((f) => f.gates.filter((g) => g.status === "fail").forEach((g) => fails.add(`${g.label} (${g.detail})`)));
    reasons.push(...Array.from(fails).slice(0, 3));
  }
  // The line's reach is the LEAD funder's — the one the file goes to first. A
  // union across funders would mix one funder's floor with another's cap.
  const reach = fitting.length ? lead.reach ?? b.reach : b.reach;
  // "Covers" is judged against the amount this line has to carry — the ask, capped
  // at what the underwriting run supports for this kind of money. A line that can
  // place the whole SUPPORTED amount covers; the ask above the ceiling is a counter
  // for every line equally, so it must not decide which line leads.
  const need = line.vocab === "credit" ? ctx.target.credit : line.vocab === "advance" ? ctx.target.advance : ctx.ask;
  const coversAsk: LineFit["coversAsk"] =
    id === "relief" ? "unknown" : need === null || !reach ? "unknown" : reach.high + 0.5 >= need ? "yes" : reach.high > 0 ? "partial" : "no";

  // Payment estimate at the amount we'd actually place.
  let payment: LineFit["payment"] = null;
  const amt = ctx.ask !== null ? (reach ? Math.min(ctx.ask, reach.high) : ctx.ask) : reach?.high ?? null;
  // Asset-backed carries no estimate: 1–30 year terms on an unknown asset are
  // not something our 36-month rule of thumb can price honestly.
  if (amt && amt > 0 && id !== "asset") {
    if (line.vocab === "credit") {
      payment = {
        low: amortPayment(amt, RULE_CREDIT_RATE_MONTHLY.low, RULE_CREDIT_TERM_MONTHS),
        high: amortPayment(amt, RULE_CREDIT_RATE_MONTHLY.high, RULE_CREDIT_TERM_MONTHS),
        basis: `${money(amt)} over ${RULE_CREDIT_TERM_MONTHS} mo at 1.5–3%/mo (our estimate)`,
      };
    } else if (id !== "relief" && id !== "gig") {
      const payback = amt * RULE_ADVANCE_FACTOR;
      payment = {
        low: payback / RULE_ADVANCE_TERM_MONTHS.long,
        high: payback / RULE_ADVANCE_TERM_MONTHS.short,
        basis: `${money(amt)} × ${RULE_ADVANCE_FACTOR} payback over ${RULE_ADVANCE_TERM_MONTHS.short}–${RULE_ADVANCE_TERM_MONTHS.long} mo (our estimate)`,
      };
    }
  }

  return {
    id,
    name: line.name,
    tab: line.tab,
    vocab: line.vocab,
    product: b.product,
    verdict,
    conditions,
    reasons,
    funders: b.funders,
    funderOrder: fitting.map((f) => f.name),
    reach,
    coversAsk,
    payment,
    costNote: COST_NOTE[id],
    rank: 0,
    cautions: [],
    demoted: false,
  };
}

/** Deterministic credit-shape cautions from numbers the run already has. Weights: a known fact 1, an unknown ½. */
function creditCautionsOf(i: FitInput, rev: number | null): { text: string; weight: number }[] {
  const out: { text: string; weight: number }[] = [];
  const worst = n(i.worstMonthRevenue);
  if (worst !== null && rev !== null && rev > 0 && worst < RULE_CREDIT_WORST_MONTH_SHARE * rev)
    out.push({ text: `the worst month (${money(worst)}) is ${Math.round((worst / rev) * 100)}% of the ${money(rev)} average — a term desk wants steady months`, weight: 1 });
  const nsf = n(i.nsfLast3);
  if (nsf !== null && nsf >= 1) out.push({ text: `${nsf} NSF${nsf === 1 ? "" : "s"} in the last 3 months`, weight: 1 });
  const mr = n(i.monthsRead);
  if (mr !== null && mr < RULE_CREDIT_MIN_MONTHS_READ)
    out.push({ text: `only ${mr} statement month${mr === 1 ? "" : "s"} read — a term file needs ${RULE_CREDIT_MIN_MONTHS_READ}–4`, weight: 1 });
  if (n(i.monthsInBusiness) === null) out.push({ text: "time in business is not on file", weight: 0.5 });
  // The advance lines are hard-stopped on this; a credit line is not, but it is no clean term file either.
  if (i.inDebtSettlement) out.push({ text: "debt-settlement payments are in the statements", weight: 2 });
  return out;
}

function preference(l: LineFit, ctx: Ctx, needsRelief: boolean): number {
  let p = COST_ORDER[l.id];
  // Only the last-resort marketplace fits → the line is a last resort too.
  if (l.funders.length > 1 && l.funderOrder.length > 0 && l.funders.filter((f) => f.verdict !== "no").every((f) => f.role === "Last resort")) p += 4;
  if (l.id === "relief" && needsRelief) p = -1;
  // Credit is not same-day money — a merchant who needs it in 48h goes to an advance first.
  if (l.id === "term" && ctx.i.wantsSpeed) p = 3.5;
  // Asset-backed takes 2–4 weeks (Partner Guide) — slower still.
  if (l.id === "asset" && ctx.i.wantsSpeed) p = 4.5;
  // Below Reliant's $10K floor, Micro is the cheapest real option.
  if (l.id === "micro" && ctx.ask !== null && ctx.ask < 10_000) p = 0.5;
  return p;
}

const COVER_RANK = { yes: 0, unknown: 1, partial: 2, no: 3 } as const;

// ── Public entry ─────────────────────────────────────────────────────────────
export function evaluateProductFit(input: FitInput): FitResult {
  const rev = n(input.monthlyRevenue);
  const ctx: Ctx = {
    i: input,
    rev: rev !== null && rev > 0 ? rev : null,
    credit: parseCredit(input.creditScore),
    tib: n(input.monthsInBusiness),
    state: normState(input.state),
    ask: n(input.ask) && n(input.ask)! > 0 ? n(input.ask) : null,
    target: { advance: null, credit: null },
    today: typeof input.today === "string" && /^\d{4}-\d{2}-\d{2}/.test(input.today) ? input.today.slice(0, 10) : new Date().toISOString().slice(0, 10),
  };
  // ── Underwriting is the ceiling (verified runs only; see FitInput.creditCeiling) ──
  const verified = input.revenueSource === "verified";
  const advCeil = verified && n(input.maxAffordableAdvance) !== null ? Math.max(0, n(input.maxAffordableAdvance)!) : null;
  const credCeil = verified && n(input.creditCeiling) !== null ? Math.max(0, n(input.creditCeiling)!) : null;
  const capAsk = (ceil: number | null) => (ctx.ask === null ? null : ceil === null ? ctx.ask : Math.min(ctx.ask, ceil));
  ctx.target = { advance: capAsk(advCeil), credit: capAsk(credCeil) };

  // Hard stops — shown loudly, and they override any advance verdict.
  const stops: HardStop[] = [];
  if (input.inDebtSettlement)
    stops.push({
      title: "In a debt-settlement program — do NOT submit any new advance",
      body: "A settlement servicer is debiting the account. Funders decline on it, and a returned debit can claw back the whole commission (Bitty takes back the entire commission if any debit is returned before 20% of RTR). Work the merchant's existing debt instead, or nurture.",
      scope: "advance",
    });
  if (ctx.rev !== null && ctx.rev < 2_500)
    stops.push({ title: `Revenue ${money(ctx.rev)}/mo is below every funder's floor`, body: "The lowest floor on the shelf is Giggle at $2,500/mo (self-employed only); the lowest business floor is Reliant at $4,000/mo.", scope: "all" });

  const adv = advanceReach(input);
  // Credit is sized by our 36-month annuity estimate, then CAPPED at the run's
  // ceiling. Every funder's minimum-amount gate downstream is tested against the
  // capped figure (clip → gateAmount), so a $10K-minimum loan cannot "fit" a file
  // the run supports at $6K.
  const credRaw = creditReach(input);
  const cred = credRaw && credCeil !== null ? { low: Math.min(credRaw.low, credCeil), high: Math.min(credRaw.high, credCeil) } : credRaw;
  const byId = (id: LineId) => LINES.find((l) => l.id === id)!;
  const owed = n(input.owedOnAdvances);
  const dsp = n(input.debtServicePct);
  const needsRelief = input.useOfFunds === "consolidation" || (owed !== null && owed >= 50_000) || (dsp !== null && dsp / 100 >= RULE_RELIEF_DEBT_SERVICE);

  // ── Term & LOC: new money on top, or a payoff that replaces the advances? ──
  // Asked to consolidate → sized as a payoff. Otherwise only when new money on top
  // does not work. The payoff's own cap replaces the run's ceiling, because that
  // ceiling is "revenue share MINUS the advance payments" — the payments it removes.
  const stackedTerm = assemble("term", buildTerm(ctx, byId("term"), cred), ctx, stops);
  const payoff = input.useOfFunds === "equipment" ? null : payoffOf(input);
  let term = stackedTerm;
  if (payoff && (input.useOfFunds === "consolidation" || stackedTerm.verdict === "no")) {
    const need = payoffDealAmount(payoff, ctx.ask);
    // The gates test the amount the payoff needs, not a smaller ask that would leave advances open.
    const pctx: Ctx = { ...ctx, ask: need, target: { ...ctx.target, credit: need } };
    const built = buildTerm(pctx, byId("term"), { low: payoff.balance, high: payoff.supports });
    for (const f of built.funders) {
      const word = FUNDER_PAYOFF_WORD[f.name];
      f.gates.push(
        {
          kind: "payoff", label: `Payoff letters on ${payoff.positions} open position${payoff.positions === 1 ? "" : "s"}`, status: "unknown",
          detail: `about ${money(payoff.balance)} to clear — an estimate until the letters are in`,
          ask: `Get a payoff letter for each of the ${payoff.positions} open position${payoff.positions === 1 ? "" : "s"}`, cite: null,
        },
        {
          kind: "payoff", label: `${f.name} will pay off the open advances`, status: "unknown",
          detail: word ? word.detail : `whether ${f.name} takes a file with ${payoff.positions} open position${payoff.positions === 1 ? "" : "s"} and pays them off is not on file`,
          ask: word
            ? `Get ${f.name}'s yes on this file in writing: about ${money(need)}, ${payoff.positions} open position${payoff.positions === 1 ? "" : "s"}, and they pay them off at closing (${word.ask})`
            : `Ask ${f.name} whether they take a file with ${payoff.positions} open position${payoff.positions === 1 ? "" : "s"} and pay them off at closing`, cite: null,
        },
      );
      f.verdict = verdictOf(f.gates);
    }
    const viaPayoff = assemble("term", built, pctx, stops);
    if (viaPayoff.verdict === "fits_if") term = { ...viaPayoff, payoff };
  }

  const lines: LineFit[] = [
    assemble("micro", buildMicro(ctx, byId("micro"), adv), ctx, stops),
    assemble("wc", buildWc(ctx, byId("wc"), adv), ctx, stops),
    assemble("bridge", buildBridge(ctx, byId("bridge"), adv), ctx, stops),
    term,
    assemble("asset", buildAsset(ctx, byId("asset")), ctx, stops),
    assemble("gig", buildGig(ctx, byId("gig"), adv), ctx, stops),
    assemble("relief", buildRelief(ctx, byId("relief")), ctx, stops),
  ];

  // Ask beyond what an advance can carry → advances can only cover part of it.
  const multiple = ctx.rev && ctx.ask ? ctx.ask / ctx.rev : null;

  // Owner's rule: best fit = the cheapest product the merchant can qualify for
  // AT THE AMOUNT THEY NEED. So among viable lines (fits, or fits pending
  // answers we don't have yet) the one that covers the ask wins — a certain
  // line that can only place half the money must NOT outrank a credit line
  // whose only open items are questions the setter can ask on the call
  // (the unknowns surface as "ask the merchant"). Certainty is a tiebreak.
  //
  // Hardening 2026-12-27 (the GoKapital-in-Texas run):
  //  · "covers" is now judged against the SUPPORTED amount (see assemble), so a
  //    credit line no longer wins just because our annuity estimate is bigger
  //    than the run's ceiling;
  //  · a file that is plainly not credit-shaped (two known cautions) puts the
  //    credit lines BEHIND every advance line that fits — they stay recommendable
  //    when no advance fits, with the cautions on the confirm list;
  //  · with cost equal, the line whose lead funder has FEWER unverified gates wins.
  const viableV = (l: LineFit) => (l.verdict === "fits" || l.verdict === "fits_if" ? 0 : 1);
  const cautions = creditCautionsOf(input, ctx.rev);
  const creditShaped = cautions.reduce((a, c) => a + c.weight, 0) < RULE_CREDIT_CAUTION_LIMIT;
  for (const l of lines) {
    if (l.vocab !== "credit") continue;
    l.cautions = cautions.map((c) => c.text);
    // A payoff the merchant did not ask for never outranks an advance that already fits.
    l.demoted = (!creditShaped || (!!l.payoff && input.useOfFunds !== "consolidation")) && viableV(l) === 0 && lines.some((x) => x.vocab === "advance" && viableV(x) === 0);
  }
  const unverified = (l: LineFit) => (l.funders.find((f) => f.verdict !== "no")?.gates ?? []).filter((g) => g.status === "unknown").length;
  const ranked = [...lines].sort((a, b) => {
    const g = viableV(a) - viableV(b);
    if (g) return g;
    if (viableV(a) === 1) return VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict];
    const d = Number(a.demoted) - Number(b.demoted);
    if (d) return d;
    const c = COVER_RANK[a.coversAsk] - COVER_RANK[b.coversAsk];
    if (c) return c;
    const pr = preference(a, ctx, needsRelief) - preference(b, ctx, needsRelief);
    if (pr) return pr;
    const u = unverified(a) - unverified(b);
    if (u) return u;
    return VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict];
  });
  ranked.forEach((l, idx) => (l.rank = idx + 1));
  const viable = ranked.filter((l) => l.verdict === "fits" || l.verdict === "fits_if");
  // Asset-Backed is never the recommendation BY DEFAULT: receivables financing needs a B2B business with
  // invoices, and property needs a property. Until one of those is known the line stays in the table as
  // "confirm", and the recommendation goes to the next workable line (or to "nothing fits", which names it).
  const assetConfirmed = input.b2bInvoices === true || input.commercialProperty === true;
  const leadable = viable.filter((l) => l.id !== "asset" || assetConfirmed);
  const best = leadable[0] ?? null;
  const runnerUp = leadable[1] ?? null;

  const reality = realityCheck(ctx, adv, multiple);
  const askTheMerchant = best
    ? Array.from(new Set((best.funders.find((f) => f.verdict !== "no")?.gates ?? []).filter((g) => g.status === "unknown" && g.ask && !(g.kind === "registration" && !g.ask.startsWith("Which state"))).map((g) => g.ask!)))
    : [];

  // Owner's rule 2026-12-06: no line fits → 1 West as a LEAD. The catch-all
  // itself excludes a merchant in a debt-settlement program, so that hard stop
  // suppresses it; every other no-fit gets it.
  // A Lead is a REFERRAL, and a referral does not clear a broker-filing rule
  // (BROKER_FILING `route` notes). Where the merchant's state has a filing we do not
  // hold, the catch-all carries that caution instead of reading as a free pass.
  const unheld = ctx.state
    ? BROKER_FILING.filter((r) => r.state === ctx.state && r.status === "filing_needed" && !isBrokerRegistered(input.brokerRegistrations, r.state, r.product, ctx.today))
    : [];
  const leadCaution = unheld.length
    ? `Check before sending a ${BROKER_STATE_NAMES[ctx.state!] ?? ctx.state} merchant as a Lead: a Lead is a referral, and we hold no ${BROKER_STATE_NAMES[ctx.state!] ?? ctx.state} filing for ${Array.from(new Set(unheld.map((r) => BROKER_CLASS_WORDS[r.product]))).join(" / ")}. ${Array.from(new Set(unheld.map((r) => r.route).filter((x): x is string => !!x && x.startsWith("Possible route")))).join(" ")}`.trim()
    : null;
  const catchAll: CatchAll | null =
    best || input.inDebtSettlement
      ? null
      : { title: CATCH_ALL_TITLE, body: ONE_WEST_CATCH_ALL.body, lenderId: ONE_WEST_LENDER_ID, ...(leadCaution ? { caution: leadCaution } : {}) };

  return {
    source: input.revenueSource,
    ranked,
    best,
    runnerUp,
    hardStops: stops,
    reality,
    defense: defend(best, runnerUp, ranked, ctx, catchAll),
    sayToMerchant: sayTo(best, ctx, reality, stops, catchAll),
    askTheMerchant,
    catchAll,
    state: ctx.state,
    ceilings: { advance: advCeil, credit: credCeil },
    creditCautions: cautions.map((c) => c.text),
    creditShaped,
  };
}

/** The one-line catch-all instruction — the owner's wording, 2026-12-06. */
export const CATCH_ALL_TITLE =
  "No line fits → send to 1 West as a Lead (up to 25%). Salesperson: Dr. Ernesto Lee; tracking ID: our deal number.";
/** lenders.id of 1 West — the asset line's primary slot, read from lines.ts. */
const ONE_WEST_LENDER_ID = LINES.find((l) => l.id === "asset")?.primary.lenderId ?? "e5e606c8-55dd-4490-9030-69214179a88b";

function realityCheck(ctx: Ctx, adv: Range | null, multiple: number | null): RealityCheck {
  let creditNeed: RealityCheck["creditNeed"] = null;
  if (ctx.ask) {
    const pl = amortPayment(ctx.ask, RULE_CREDIT_RATE_MONTHLY.low, RULE_CREDIT_TERM_MONTHS);
    const ph = amortPayment(ctx.ask, RULE_CREDIT_RATE_MONTHLY.high, RULE_CREDIT_TERM_MONTHS);
    // Revenue needed: the payment must fit inside our debt-service cap.
    creditNeed = { paymentLow: pl, paymentHigh: ph, revenueNeeded: ph / RULE_DEBT_SERVICE_CAP.high };
  }
  if (multiple === null) {
    return { multiple: null, tone: "unknown", verdict: ctx.rev === null ? "Get monthly revenue (deposits) to size the ask." : "Get the ask to size it against revenue.", creditNeed, advanceReach: adv };
  }
  const m = multiple.toFixed(1);
  const reach = adv ? rangeText(adv) : "unknown";
  if (multiple <= RULE_ADVANCE_REV_MULTIPLE.high)
    return { multiple, tone: "green", verdict: `**${m}×** monthly revenue — **in range** for an advance (reach ~${reach}).`, creditNeed, advanceReach: adv };
  if (multiple <= RULE_ADVANCE_REDIRECT_MULTIPLE)
    return { multiple, tone: "yellow", verdict: `**${m}×** monthly revenue — a **stretch** as an advance (reach ~${reach}); credit may carry it.`, creditNeed, advanceReach: adv };
  const credit = creditNeed ? ` A ${money(ctx.ask!)} term loan runs ~**${money(creditNeed.paymentLow)}–${money(creditNeed.paymentHigh)}/mo** and needs ~**${money(creditNeed.revenueNeeded)}/mo** revenue.` : "";
  return {
    multiple,
    tone: "red",
    verdict: `**${m}×** monthly revenue — **too big for an advance**: it tops out around **${reach}**.${credit} **Redirect.**`,
    creditNeed,
    advanceReach: adv,
  };
}

const lineLabel = (l: LineFit) => `${l.name} (${l.product})`;

function defend(best: LineFit | null, second: LineFit | null, ranked: LineFit[], ctx: Ctx, catchAll: CatchAll | null): string {
  if (!best) {
    const top = ranked[0];
    const base = top ? `**Nothing fits today.** Closest is ${lineLabel(top)}: ${top.reasons.join("; ") || "gates fail"}.` : "**Nothing fits today.**";
    return catchAll ? `${base} **${catchAll.title}**` : base;
  }
  const parts: string[] = [];
  const reachB = best.reach ? rangeText(best.reach) : "an unknown amount";
  parts.push(`**${lineLabel(best)}** is #1 — ${best.verdict === "fits" ? "every gate passes" : `fits if confirmed: ${best.conditions.slice(0, 3).join(", ")}`}. It reaches **${reachB}**${ctx.ask ? ` against a **${money(ctx.ask)}** ask` : ""}. Cost: ${best.costNote}.`);
  if (!second) {
    parts.push("No other line is viable, so there is no fallback.");
    return parts.join(" ");
  }
  const why: string[] = [];
  if (VERDICT_RANK[best.verdict] < VERDICT_RANK[second.verdict]) why.push(`#2 still has open questions (${second.conditions.slice(0, 2).join(", ")})`);
  if (COVER_RANK[best.coversAsk] < COVER_RANK[second.coversAsk] && second.reach) why.push(`#2 only reaches **${rangeText(second.reach)}**`);
  if (COST_ORDER[best.id] < COST_ORDER[second.id]) why.push(`#2 costs the merchant more (${second.costNote})`);
  if (best.id === "relief") why.push("the merchant's existing debt is the problem, and new money on top of it makes it worse");
  if (best.id === "term" && ctx.i.wantsSpeed === false) why.push("they are not in a rush, so credit's 1–2 week timeline is fine");
  if (best.id === "asset") why.push("it is the only line built for $100K+ secured by an asset — 1 West is the primary, and the collateral must be confirmed with them first");
  if (!why.length) why.push(`#2 is next in our cost order`);
  parts.push(`It beats **${lineLabel(second)}** because ${why.join("; ")}. Keep ${second.name} as the **fallback**${second.reach ? ` (~${rangeText(second.reach)})` : ""}.`);
  return parts.join(" ");
}

function sayTo(best: LineFit | null, ctx: Ctx, reality: RealityCheck, stops: HardStop[], catchAll: CatchAll | null): string {
  // Product-neutral words: on a no-fit we do not know which product a partner
  // would offer, so neither advance nor loan language is used.
  const partnerAsk = `"With your permission, I can pass your business to a partner with a much wider network of funding sources — they'd contact you directly. Is that OK?" (Get a clear yes — consent is required before a 1 West Lead.)`;
  if (stops.some((s) => s.scope === "all"))
    return catchAll
      ? `Be straight with them: based on what they're bringing in, there isn't a funding option we can place ourselves right now. ${partnerAsk}`
      : "Be straight with them: based on what they're bringing in, there isn't a funding option we can place right now. Offer to check back when deposits grow.";
  if (!best) {
    if (stops.length) return "Don't pitch new funding. Ask about the program they're in and what they're paying each week — we may be able to help with what they already owe.";
    return catchAll
      ? `Tell them honestly it isn't a fit for our own programs today. ${partnerAsk}`
      : "Thank them, tell them honestly it isn't a fit today, and ask what would change in the next few months.";
  }
  const amount = best.reach ? rangeText(best.reach) : "an amount we'll confirm from your statements";
  switch (best.id) {
    case "term":
      return best.product === "Line of credit"
        ? `"Since you're buying stock over and over, a revolving line of credit fits better than a lump sum — you draw when you buy and only pay on what you use. It takes a few days, not same-day."`
        : best.product === "Equipment financing"
          ? `"Because you're buying equipment, it can secure the financing itself — that usually means a longer term and a lower payment than working capital."`
          : `"For ${ctx.ask ? money(ctx.ask) : "that amount"}, a term loan with a fixed monthly payment is the better fit than a daily-debit product — it takes a week or two, but the payment is built for the size."`;
    case "asset":
      return `"For ${ctx.ask ? money(ctx.ask) : "an amount that size"}, an asset-backed loan may fit — the business pledges an asset, and in exchange the term can be much longer with a monthly payment. It takes two to four weeks, and the lender decides which assets it will accept, so I can't promise yet that yours qualifies."`;
    case "relief":
      return `"It sounds like the payments you already have are the problem, not a lack of capital. A specialist can review what you owe and see whether those payments can be restructured — no new debt on top."`;
    case "gig":
      return `"Since you're self-employed, there's a program built for that — you connect your bank account and get a decision fast, up to $15K."`;
    default:
      if (reality.tone === "red")
        return `"Based on your deposits, the funding we can place right now is around ${amount}. Bigger amounts need more revenue or a different product — let's start with what you'll actually get approved for."`;
      return `"Based on what you've told me, you're looking at around ${amount} in working capital, and the funder decides once it has your file. Let's get your last 4 months of business bank statements."`;
  }
}

// ── Verified-metrics adapter (deal_underwriting.metrics) ─────────────────────
export type UwRead =
  | { state: "none" }
  | { state: "unreadable"; reason: string }
  | { state: "broken"; reason: string; metrics: Record<string, unknown> }
  | { state: "ok"; metrics: Record<string, unknown> };

/** Classify the newest underwriting row's metrics. Never turns "couldn't read" into zeros. */
export function readUnderwriting(metrics: unknown): UwRead {
  if (metrics === undefined || metrics === null) return { state: "none" };
  if (typeof metrics !== "object") return { state: "unreadable", reason: "metrics is not an object" };
  const m = metrics as Record<string, unknown>;
  const rev = n(m.true_avg_monthly_revenue);
  if (rev === null) return { state: "unreadable", reason: "no true_avg_monthly_revenue in the result" };
  const adb = n(m.avg_daily_balance);
  if (rev <= 0) return { state: "broken", reason: `revenue read as ${money(rev)}`, metrics: m };
  if (adb !== null && adb >= RULE_BROKEN_MIN_ADB && adb > rev * RULE_BROKEN_ADB_MULTIPLE)
    return { state: "broken", reason: `revenue ${money(rev)}/mo against a ${money(adb)} average balance — the read is inconsistent`, metrics: m };
  return { state: "ok", metrics: m };
}

type PerMonth = { month?: string; negative_days?: number; nsf_count?: number; true_deposits?: number };

/** Build FitInput fields from verified metrics. Stated values fill only what metrics lack. */
export function inputFromMetrics(m: Record<string, unknown>): Partial<FitInput> & { latestStatementMonth: string | null; debtSettlement: boolean; collectionNote: string | null } {
  const profile = (m.profile ?? null) as { merchant_state?: unknown; excluded_note?: unknown } | null;
  // The run's own funder exclusions. A "deprioritized" entry is recorded by the
  // matcher as "not an exclusion (they can still be called)" — so it is not one here.
  const excludedByRun = (Array.isArray(profile?.excluded_note) ? (profile!.excluded_note as Record<string, unknown>[]) : [])
    .filter((e) => e && typeof e === "object" && e.deprioritized !== true)
    .map((e) => ({
      lenderId: typeof e.lender_id === "string" ? e.lender_id : null,
      name: typeof e.company_name === "string" ? e.company_name : null,
      reason: typeof e.reason === "string" && e.reason ? e.reason : "no reason recorded",
    }));
  const runState = typeof profile?.merchant_state === "string" && profile.merchant_state.trim() ? profile.merchant_state.trim() : null;
  const per = (Array.isArray(m.per_month) ? m.per_month : []) as PerMonth[];
  const last3 = per.slice(-3);
  const sum = (k: keyof PerMonth) => (last3.length ? last3.reduce((a, p) => a + (n(p[k]) ?? 0), 0) : null);
  const deposits = per.map((p) => n(p.true_deposits)).filter((x): x is number => x !== null);
  const coll = (m.collection_activity ?? null) as { types?: string[]; note?: string; detected?: boolean } | null;
  const settlement = !!coll && Array.isArray(coll.types) && coll.types.includes("debt_settlement");
  return {
    monthlyRevenue: n(m.true_avg_monthly_revenue),
    revenueSource: "verified",
    avgDailyBalance: n(m.avg_daily_balance),
    negDaysLast3: per.length ? sum("negative_days") : n(m.negative_days),
    negDaysLastMonth: per.length ? n(per[per.length - 1].negative_days) : null,
    nsfLast3: per.length ? sum("nsf_count") : n(m.nsf_total),
    worstMonthRevenue: deposits.length ? Math.min(...deposits) : n(m.worst_month_revenue),
    existingPositions: n(m.est_open_positions),
    owedOnAdvances: n(m.est_outstanding_mid),
    otherObligationsMonthly: n(m.other_obligations_monthly),
    debtServicePct: n(m.debt_service_pct),
    maxAffordableAdvance: verifiedMaxAdvance(m),
    // The run's BROAD ceiling — what a credit line is capped at (see FitInput.creditCeiling).
    creditCeiling: n(m.max_affordable_advance) === null ? null : Math.max(0, n(m.max_affordable_advance)!),
    monthsRead: n(m.months_covered) ?? (per.length ? per.length : null),
    excludedByRun: excludedByRun.length ? excludedByRun : null,
    // The state the RUN judged the file on (it may have been read off the statements).
    ...(runState ? { state: runState } : {}),
    inDebtSettlement: settlement,
    latestStatementMonth: typeof m.latest_statement_month === "string" ? m.latest_statement_month : null,
    debtSettlement: settlement,
    collectionNote: coll?.detected ? coll.note ?? null : null,
  };
}

/**
 * The underwriter's as-is maximum advance — the figure its own "Right-sized counter"
 * path quotes. `metrics.max_affordable_advance` is the REVENUE-only ceiling (holdback
 * × revenue); the as-is scenario also applies the balance buffer, and on a merchant
 * with thin month-end balances that is the binding limit (Flints Trucking: $49K on
 * revenue, $20K once balances bind). Quoting the revenue-only figure would put a
 * number in front of the merchant the underwriter itself rejected. Lower of the
 * revenue-only ceiling and the structured (weekly) figure; null only when neither is present.
 */
export function verifiedMaxAdvance(m: Record<string, unknown>, basis: "as_is" | "conservative" = "as_is"): number | null {
  const aff = (m.affordability ?? null) as Record<string, unknown> | null;
  // OWNER RULING 2026-12-28 — the structured figure is the WEEKLY one. The as-is
  // scenario's own number is the DAILY figure (identical to affordability.
  // max_advance_daily on every stored run that has both, checked 2026-12-28), so
  // it is only the fallback when the run carries no weekly figure — then daily.
  // A missing weekly figure is never read as zero.
  if (basis === "conservative") {
    const c = (aff?.conservative ?? null) as Record<string, unknown> | null;
    const xs = [n(m.conservative_max_affordable_advance), n(c?.max_advance_weekly) ?? n(c?.max_advance_daily)].filter((x): x is number => x !== null);
    return xs.length ? Math.max(0, Math.min(...xs)) : null;
  }
  const sc = Array.isArray(m.scenarios) ? (m.scenarios as { key?: string; max_affordable_advance?: unknown }[]) : [];
  const asIs = sc.find((s) => s?.key === "as_is");
  const structured = n(aff?.max_advance_weekly) ?? n(asIs?.max_affordable_advance) ?? n(aff?.max_advance_daily);
  const xs = [n(m.max_affordable_advance), structured].filter((x): x is number => x !== null);
  return xs.length ? Math.max(0, Math.min(...xs)) : null;
}

/** "October 2026" → days since the END of that month; null if unparseable. */
export function statementAgeDays(latestMonth: string | null, now: Date = new Date()): number | null {
  if (!latestMonth) return null;
  const d = new Date(`${latestMonth} 1`);
  if (Number.isNaN(d.getTime())) return null;
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return Math.floor((now.getTime() - end.getTime()) / 86_400_000);
}

// ── Persistence snapshot (deals.product_fit) ─────────────────────────────────
/** A compact, JSON-safe record of a result — what was recommended, from what. */
export function fitSnapshot(result: FitResult, input: FitInput) {
  const line = (l: LineFit | null) =>
    l && {
      id: l.id,
      product: l.product,
      verdict: l.verdict,
      funder_order: l.funderOrder,
      reach: l.reach && { low: Math.round(l.reach.low), high: Math.round(l.reach.high) },
      covers_ask: l.coversAsk,
      conditions: l.conditions,
      reasons: l.reasons,
    };
  return {
    engine: "productFit/v1",
    source: result.source,
    best: line(result.best),
    runner_up: line(result.runnerUp),
    best_gates: result.best?.funders.find((f) => f.verdict !== "no")?.gates.map((g) => ({ label: g.label, status: g.status, detail: g.detail })) ?? [],
    ranked: result.ranked.map((l) => ({ id: l.id, verdict: l.verdict, rank: l.rank })),
    hard_stops: result.hardStops.map((s) => s.title),
    ask_multiple: result.reality.multiple,
    reality: result.reality.verdict,
    defense: result.defense,
    ask_the_merchant: result.askTheMerchant,
    catch_all: result.catchAll ? result.catchAll.title : null,
    inputs: input,
  };
}
