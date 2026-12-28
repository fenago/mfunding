// ─────────────────────────────────────────────────────────────────────────────
// Underwriting Fit — the "which of our products fits this merchant" answer that
// is computed ONCE per underwriting run and saved on the row
// (deal_underwriting.product_fit), so View shows it instantly and only a re-run
// recomputes it.
//
// OWNER REQUEST 2026-12-07: "I want that type of analysis right there done for
// anybody that puts something in" — the merchant checked against ALL our
// products, a table, a recommendation, and what to check.
//
// This is NOT a second engine. Every gate, floor and funder order comes from
// `evaluateProductFit` (src/lib/productFit.ts), whose thresholds cite the box rows
// in lines.ts. This file only:
//   1. builds the engine's input from a saved run (verified metrics + the few
//      facts statements can't tell: credit, time in business, state, the ask);
//   2. picks the revenue we can STAND BEHIND. When the underwriter flagged
//      deposits that may not be business revenue (Social Security, factoring
//      advances, a single dominant payer…) or the application states far less
//      than the statements show, the fit uses the LOWER figure and says so. A
//      line that only fits on the higher figure is shown as "maybe — only if…",
//      never as a fit;
//   3. turns the engine's ranked lines into a short table + recommendation +
//      "to check" list in plain English.
//
// Runs in TWO places from ONE source: the browser imports it via "@/lib/…", and
// the underwrite-deal edge function imports a GENERATED copy in
// supabase/functions/_shared/productFit/ (scripts/sync-edge-product-fit.mjs —
// edit here, then run `node scripts/sync-edge-product-fit.mjs`; the deploy script
// refuses a stale copy).
//
// Language: advance lines are purchases of future receivables — never "loan".
// Term & LOC / Asset-Backed are credit and may say loan. Relief is neither.
// Funder paper / agreement state and our commission are NOT in this output — it
// is shown to processors and closers.
// ─────────────────────────────────────────────────────────────────────────────

import {
  evaluateProductFit,
  inputFromMetrics,
  money,
  normalizeUseOfFunds,
  readUnderwriting,
  statementAgeDays,
  verifiedMaxAdvance,
  RULE_RELIEF_DEBT_SERVICE,
  RULE_STALE_STATEMENT_DAYS,
  type FitInput,
  type FitResult,
  type Gate,
  type LineFit,
  type LineId,
} from "@/lib/productFit";
import { LINES } from "@/components/admin/products/lines";

// v2 (2026-12-27, hardening after the GoKapital-in-Texas run): the underwriting run
// is the ceiling on every line's amount; a funder the same run ruled out cannot be
// picked; state coverage is gated for every funder slot; an unverified pick is
// worded "Best path … — confirm … first"; the recommendation shows its work.
export const UW_FIT_ENGINE = "uwFit/v2";

/** The owner's table order: the advance lines first, credit last. */
export const UW_FIT_ORDER: LineId[] = ["wc", "micro", "bridge", "gig", "relief", "term", "asset"];

export type UwFitVerdict = "fits" | "maybe" | "no";

export type UwFitRow = {
  id: LineId;
  /** Our line name, short ("Working Capital"). */
  line: string;
  /** The funder the file would go to first on this line (or that line's primary when nothing fits). */
  funder: string;
  verdict: UwFitVerdict;
  /** The requirement that decided it, in the funder's terms ("$4K+/mo revenue"). */
  needs: string;
  /** What this merchant has against it ("$818 < $4K"). */
  merchant: string;
  /** One short reason / condition. */
  note: string;
  /** Rough amount this line could place, when sized. */
  amount: number | null;
};

export type UwFitRecommendation = {
  kind: "line" | "line_if" | "relief" | "none";
  line_id: LineId | null;
  line: string | null;
  funder: string | null;
  amount: number | null;
  headline: string;
  detail: string;
  // ── v2: the work behind the pick. All optional so a saved v1 snapshot still renders. ──
  /** The product on the line ("Term loan", "Line of credit", "Small advance"). */
  product?: string | null;
  /** "Confirm before submitting" — one plain item per unverified requirement of the picked funder. */
  confirm?: string[];
  /** Requirements the picked funder PASSED, with what was compared and the box row it came from. */
  passed?: { label: string; detail: string; cite: string | null }[];
  /** Requirements still unverified (the same items `confirm` words as actions). */
  unverified?: { label: string; detail: string }[];
  /** Facts in this run that argue against a credit product (deterministic; never the model's prose). */
  cautions?: string[];
  /** Other workable lines, in order — where the file goes if the pick falls through. */
  alternatives?: { line_id: LineId; line: string; funder: string | null; amount: number | null }[];
  /** Why each other line is not the pick. `workable` = it fits but ranks behind. */
  ruled_out?: { line_id: LineId; line: string; reason: string; workable?: boolean }[];
  /** What this underwriting run supports — no amount above is over these. */
  ceiling?: { advance: number | null; credit: number | null; ask: number | null };
};

export type UwFitSnapshot = {
  engine: typeof UW_FIT_ENGINE;
  computed_at: string;
  status: "ok" | "broken" | "unreadable";
  status_reason: string | null;
  basis: {
    /** Monthly revenue the fit was judged on. */
    revenue_used: number | null;
    /** True average from the statements (before our caution). */
    revenue_statements: number | null;
    source: "statements" | "conservative" | "application";
    note: string | null;
  };
  rows: UwFitRow[];
  recommendation: UwFitRecommendation;
  to_check: string[];
};

export type UwFitContext = {
  metrics: unknown;
  ask: number | null;
  useOfFunds?: string | null;
  stated?: {
    monthlyRevenue?: number | null;
    annualRevenue?: number | null;
    monthsInBusiness?: number | null;
    creditScore?: string | null;
    state?: string | null;
    industry?: string | null;
  };
  /** Documents on file NOT typed as bank statements (so the run did not read them). */
  otherDocs?: { count: number; names: string[] } | null;
  now?: Date;
};

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const viable = (v: string) => v === "fits" || v === "fits_if";
const lineName = (id: LineId) => LINES.find((l) => l.id === id)?.tab ?? id;
/** Counter amounts are quoted to the nearest $1K, down — never above what the underwriter supports. */
const roundDown = (x: number) => (x >= 5_000 ? Math.floor(x / 1_000) * 1_000 : Math.floor(x / 100) * 100);

/** The gate that decided a line: the first failure, else the first open question, else the revenue gate. */
function decidingGate(gates: Gate[]): Gate | null {
  return (
    gates.find((g) => g.status === "fail") ??
    gates.find((g) => g.status === "unknown") ??
    gates.find((g) => /revenue|income|deposits|debt/i.test(g.label)) ??
    gates[0] ??
    null
  );
}

function rowFrom(l: LineFit, verdict: UwFitVerdict, note: string): UwFitRow {
  const fitting = l.funders.find((f) => f.verdict !== "no");
  const lead = verdict === "no" ? l.funders[0] : fitting ?? l.funders[0];
  // A row may only say "Fits" for the funder the file goes to FIRST. When that funder
  // still has an unverified requirement (Bitty's state coverage is not on file) the
  // row is a "maybe", even if a funder further down the line passes everything.
  if (verdict === "fits" && lead && lead.verdict !== "fits") {
    verdict = "maybe";
    note = `confirm: ${lead.gates.filter((x) => x.status === "unknown").map((x) => x.label).slice(0, 3).join(", ")}`;
  }
  const g = lead ? decidingGate(verdict === "fits" ? lead.gates.filter((x) => x.status !== "unknown") : lead.gates) : null;
  const amount = verdict !== "no" && l.reach && l.reach.high > 0 ? roundDown(l.reach.high) : null;
  return {
    id: l.id,
    line: lineName(l.id),
    funder: funderLabel(l.id, lead?.name),
    verdict,
    needs: g?.label ?? "—",
    merchant: (g?.detail ?? "—").trim(),
    note,
    amount,
  };
}

/** Relief's two "funders" are VCF's two programs; say whose they are. */
function funderLabel(id: LineId, name: string | undefined): string {
  if (!name) return "—";
  if (id === "relief") return /restructur/i.test(name) ? "VCF (restructuring)" : "VCF (bank refinance)";
  return name;
}

/** Top questionable payers, for naming the deposits we left out. */
function questionablePayers(m: Record<string, unknown>): string {
  const qp = Array.isArray(m.questionable_revenue_by_payer)
    ? (m.questionable_revenue_by_payer as { label?: string; payer_key?: string; monthly?: unknown }[])
    : [];
  const names = qp
    .slice()
    .sort((a, b) => (n(b.monthly) ?? 0) - (n(a.monthly) ?? 0))
    .map((p) => p.payer_key || p.label)
    .filter((x): x is string => !!x)
    .slice(0, 2);
  return names.length ? names.join(", ") : "deposits the underwriter flagged";
}

/**
 * "Nothing fits" is the last resort and still has to point somewhere: the funder
 * with the FEWEST failed requirements, and exactly what would open it. Lines under a
 * hard stop (debt settlement, revenue under every floor) are not offered as "closest".
 */
function closestPath(r: FitResult): string {
  let pick: { line: LineFit; name: string; fails: Gate[] } | null = null;
  for (const l of r.ranked) {
    if (l.verdict === "stop" || l.id === "relief" || l.id === "asset") continue;
    for (const f of l.funders) {
      const fails = f.gates.filter((g) => g.status === "fail");
      if (fails.length && (!pick || fails.length < pick.fails.length)) pick = { line: l, name: f.name, fails };
    }
  }
  if (!pick) return "";
  return `Closest path: ${lineName(pick.line.id)} (${pick.name}) — what it still needs: ${pick.fails.map((g) => `${g.label} (${g.detail})`).join("; ")}. `;
}

export function buildUnderwritingFit(ctx: UwFitContext): UwFitSnapshot {
  const now = ctx.now ?? new Date();
  const computed_at = now.toISOString();
  const empty = (status: UwFitSnapshot["status"], reason: string, headline: string): UwFitSnapshot => ({
    engine: UW_FIT_ENGINE,
    computed_at,
    status,
    status_reason: reason,
    basis: { revenue_used: null, revenue_statements: null, source: "statements", note: null },
    rows: [],
    recommendation: { kind: "none", line_id: null, line: null, funder: null, amount: null, headline, detail: reason },
    to_check: [],
  });

  const uw = readUnderwriting(ctx.metrics);
  if (uw.state === "none" || uw.state === "unreadable")
    return empty("unreadable", uw.state === "unreadable" ? uw.reason : "no metrics on this run", "Couldn't read this run's numbers — re-run underwriting");
  if (uw.state === "broken")
    return empty("broken", uw.reason, "The underwriting numbers look broken — re-run before trusting any fit");

  const m = uw.metrics;
  const v = inputFromMetrics(m);
  const st = ctx.stated ?? {};
  const statedRev = n(st.monthlyRevenue) && n(st.monthlyRevenue)! > 0 ? n(st.monthlyRevenue) : n(st.annualRevenue) ? n(st.annualRevenue)! / 12 : null;
  const fullRev = n(v.monthlyRevenue);
  const consRev = n(m.conservative_avg_monthly_revenue);

  // ── Which revenue can we stand behind? ──
  const flagged = consRev !== null && fullRev !== null && consRev < fullRev * 0.97;
  const appLow = statedRev !== null && fullRev !== null && statedRev < fullRev * 0.5;
  let firmRev = fullRev;
  let source: UwFitSnapshot["basis"]["source"] = "statements";
  if (flagged && consRev! < (firmRev ?? Infinity)) {
    firmRev = consRev;
    source = "conservative";
  }
  if (appLow && statedRev! < (firmRev ?? Infinity)) {
    firmRev = statedRev;
    source = "application";
  }
  const conditions: string[] = [];
  if (flagged)
    conditions.push(`the ${money(fullRev! - consRev!)}/mo we did not count (${questionablePayers(m)}) is real business revenue`);
  if (appLow) conditions.push(`the statements' ${money(fullRev!)}/mo holds up — the application says ${money(statedRev!)}/mo`);
  const condition = conditions.join(", and ");

  const basisNote =
    source === "statements"
      ? null
      : source === "conservative"
        ? `Judged on ${money(firmRev!)}/mo, not ${money(fullRev!)}/mo: ${money(fullRev! - consRev!)}/mo of deposits (${questionablePayers(m)}) may not be business revenue, so we left them out.`
        : `Judged on ${money(firmRev!)}/mo — what the application states — not the ${money(fullRev!)}/mo on the statements, until the gap is explained.`;

  const base: FitInput = {
    monthlyRevenue: null,
    revenueSource: "verified",
    ask: ctx.ask,
    monthsInBusiness: n(st.monthsInBusiness),
    creditScore: st.creditScore ?? null,
    state: st.state ?? null,
    useOfFunds: normalizeUseOfFunds(ctx.useOfFunds ?? null),
    industry: st.industry ?? null,
    industryTrusted: false,
    ...Object.fromEntries(Object.entries(v).filter(([, val]) => val !== null && val !== undefined)),
  } as FitInput;

  // CEILINGS (see FitInput.creditCeiling for the why). Advance lines are capped at the
  // run's as-is STRUCTURED figure (verifiedMaxAdvance); credit lines at the run's BROAD
  // ceiling (metrics.max_affordable_advance). On the conservative basis both drop to
  // the run's conservative figures.
  const fullCredit = n(base.creditCeiling);
  const fullInput: FitInput = { ...base, monthlyRevenue: fullRev, maxAffordableAdvance: verifiedMaxAdvance(m), creditCeiling: fullCredit };
  const lowered = firmRev !== null && fullRev !== null && firmRev < fullRev;
  const firmMax = (() => {
    const xs = [verifiedMaxAdvance(m), source === "conservative" || flagged ? verifiedMaxAdvance(m, "conservative") : null].filter(
      (x): x is number => x !== null,
    );
    return xs.length ? Math.min(...xs) : null;
  })();
  const worst = n(base.worstMonthRevenue);
  const firmInput: FitInput = lowered
    ? {
        ...base,
        monthlyRevenue: firmRev,
        maxAffordableAdvance: firmMax,
        creditCeiling: (() => {
          const xs = [fullCredit, source === "conservative" || flagged ? n(m.conservative_max_affordable_advance) : null].filter((x): x is number => x !== null);
          return xs.length ? Math.max(0, Math.min(...xs)) : null;
        })(),
        // "Every month" tests must not pass on months we just declined to believe.
        worstMonthRevenue: worst === null ? firmRev : Math.min(worst, firmRev!),
      }
    : fullInput;

  const dsp = n(m.debt_service_pct);
  const crushing = dsp !== null && dsp / 100 >= RULE_RELIEF_DEBT_SERVICE;
  const openPositions = n(m.est_open_positions) ?? 0;

  const firm: FitResult = evaluateProductFit(firmInput);
  const full: FitResult = lowered ? evaluateProductFit(fullInput) : firm;

  // ── Table ──
  const rows: UwFitRow[] = UW_FIT_ORDER.map((id) => {
    const fl = firm.ranked.find((l) => l.id === id)!;
    const ul = full.ranked.find((l) => l.id === id)!;
    if (viable(fl.verdict)) {
      const verdict: UwFitVerdict = fl.verdict === "fits" ? "fits" : "maybe";
      const open = fl.conditions;
      const note =
        verdict === "fits"
          ? fl.coversAsk === "partial" && ctx.ask
            ? `fits, but not at ${money(ctx.ask)}`
            : "every recorded requirement passes"
          : open.length
            ? `confirm: ${open.slice(0, 3).join(", ")}`
            : "fits if confirmed";
      return rowFrom(fl, verdict, note);
    }
    if (lowered && ul && viable(ul.verdict)) return { ...rowFrom(ul, "maybe", `only if ${condition}`), amount: null };
    const r = rowFrom(fl, "no", "");
    // A stop (debt settlement, revenue under every floor) is the reason that matters.
    if (fl.verdict === "stop") r.note = fl.reasons[0] ?? "";
    if (id === "relief" && fl.reasons.includes("no debt to restructure")) {
      r.funder = "VCF (restructuring)";
      r.needs = "Existing advances to restructure ($50K+ combined)";
      r.merchant =
        openPositions === 0
          ? "0 open positions"
          : `${openPositions} open position${openPositions === 1 ? "" : "s"}${dsp !== null ? `, ${Math.round(dsp * 10) / 10}% of revenue` : ""}`;
      if (fl.verdict !== "stop") r.note = "";
    }
    return r;
  });
  // Never quote more than was asked for.
  if (ctx.ask !== null) for (const r of rows) if (r.amount !== null) r.amount = Math.min(r.amount, ctx.ask);

  // Debt Relief: VCF's test is $50K+ of COMBINED advance debt. Our balance is an
  // estimate from the debits (the underwriter says payoff letters are required),
  // so on a crushing stack a "no" built on that estimate is an open question.
  const reliefRow = rows.find((r) => r.id === "relief")!;
  const estLow = n(m.est_outstanding_low);
  const estHigh = n(m.est_outstanding_high);
  if (crushing && openPositions > 0 && reliefRow.verdict === "no") {
    reliefRow.verdict = "maybe";
    reliefRow.funder = "VCF (restructuring)";
    reliefRow.needs = "$50K+ of advance debt, combined";
    reliefRow.merchant =
      estLow !== null && estHigh !== null ? `est. ${money(estLow)}–${money(estHigh)} (from the debits, not payoff letters)` : "balance unknown";
    reliefRow.note = "payoff letters decide";
  }

  // ── Recommendation ──
  const fundersOnFile = Array.isArray(m.active_positions)
    ? (m.active_positions as { funder?: string }[]).map((p) => p.funder).filter((f): f is string => !!f)
    : [];
  let recommendation: UwFitRecommendation;
  // Asset-Backed can never be sized from statements (the asset decides) and its
  // collateral gate can never pass, so the engine ranks its "unknown" coverage
  // above a line that can only place part of the ask. As the ONE recommendation
  // on an underwriting run that reads as "go get a secured loan" for a merchant
  // we have not asked about assets — so a sized line leads, and Asset-Backed is
  // named as the route to the full ask if they have something to pledge.
  const preferSized = (r: FitResult): { pick: LineFit | null; assetAlt: boolean } => {
    const b = r.best;
    if (!b || b.id !== "asset") return { pick: b, assetAlt: false };
    const alt = r.ranked.find((l) => l.id !== "asset" && viable(l.verdict)) ?? null;
    return alt ? { pick: alt, assetAlt: true } : { pick: b, assetAlt: false };
  };
  const firmPick = preferSized(firm);
  const best = firmPick.pick;
  // Named whenever Asset-Backed is workable and the pick cannot carry the full ask —
  // whether the engine ranked it first (and preferSized stepped past it) or, now that
  // "covers" is judged against the supported amount, ranked it behind a sized line.
  const assetWorkable = viable(firm.ranked.find((l) => l.id === "asset")?.verdict ?? "no");
  const assetNote = (amount: number | null) =>
    best && best.id !== "asset" && assetWorkable && (firmPick.assetAlt || (ctx.ask !== null && (amount ?? 0) < ctx.ask))
      ? ` If they have a business asset to pledge, ${lineName("asset")} (1 West) could reach the full ask — confirm the asset with 1 West first.`
      : "";
  // ── Showing the work (v2) ──
  const leadOf = (l: LineFit) => l.funders.find((f) => f.verdict !== "no") ?? null;
  const amountOf = (l: LineFit): number | null => {
    const reach = l.reach && l.reach.high > 0 ? roundDown(l.reach.high) : null;
    return reach !== null ? (ctx.ask !== null ? Math.min(reach, ctx.ask) : reach) : null;
  };
  const lc = (x: string) => (/^[A-Z][a-z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x);
  /** One unverified requirement, as something a closer can go and do. */
  const confirmItem = (g: Gate): string => {
    if (g.kind === "state" && g.ask?.startsWith("Confirm ")) return g.ask;
    if (g.detail.startsWith("not recorded") && g.ask) return `${g.ask} (${lc(g.label)} is not on file)`;
    return g.ask ? `${g.label} — ${g.ask}` : `${g.label} — not on file`;
  };
  const shortItem = (g: Gate): string => (g.kind === "state" && g.ask?.startsWith("Confirm ") ? g.label : lc(g.label));
  /** Why a line is out: the hard stop, or each funder's first failed requirement — in the funder's terms. */
  const whyOut = (x: LineFit): string => {
    if (x.verdict === "stop") return x.reasons[0] ?? "hard stop";
    if (x.id === "relief" && x.reasons.includes("no debt to restructure")) return "no existing advance debt to restructure";
    const per = x.funders
      .map((f) => {
        const g = f.gates.find((y) => y.status === "fail");
        return g ? `${funderLabel(x.id, f.name)}: ${g.label} (${g.detail})` : null;
      })
      .filter((y): y is string => !!y);
    return Array.from(new Set(per)).join(" · ") || x.reasons.join("; ") || "requirements not met";
  };
  const work = (r: FitResult, l: LineFit) => {
    const lead = leadOf(l);
    const gates = lead?.gates ?? [];
    const open = gates.filter((g) => g.status === "unknown");
    const shown = {
      product: l.product,
      confirm: Array.from(new Set(open.map(confirmItem))),
      passed: gates.filter((g) => g.status === "pass").map((g) => ({ label: g.label, detail: g.detail, cite: g.cite ? `${g.cite.funder} — ${g.cite.key}` : null })),
      unverified: open.map((g) => ({ label: g.label, detail: g.detail })),
      cautions: l.vocab === "credit" ? l.cautions : [],
      alternatives: r.ranked
        .filter((x) => x.id !== l.id && viable(x.verdict) && x.id !== "asset" && x.id !== "relief")
        .map((x) => ({ line_id: x.id, line: lineName(x.id), funder: leadOf(x)?.name ?? null, amount: amountOf(x) })),
      ruled_out: UW_FIT_ORDER.filter((id) => id !== l.id).map((id) => {
        const x = r.ranked.find((y) => y.id === id)!;
        if (!viable(x.verdict)) return { line_id: id, line: lineName(id), reason: whyOut(x) };
        return {
          line_id: id,
          line: lineName(id),
          workable: true,
          reason: x.demoted
            ? `workable, but not the lead on this file — ${x.cautions.join("; ")}`
            : id === "asset"
              ? "can't be sized from statements — only if they have a business asset to pledge"
              : `workable — ranks behind ${lineName(l.id)} (${x.costNote})`,
        };
      }),
      ceiling: { advance: r.ceilings.advance, credit: r.ceilings.credit, ask: ctx.ask },
    };
    return { shown, open };
  };
  const listOf = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, 2).join(", ")} and ${xs.length - 2} more`);

  if (crushing) {
    recommendation = {
      kind: "relief",
      line_id: "relief",
      line: lineName("relief"),
      funder: reliefRow.funder,
      amount: null,
      headline: reliefRow.verdict === "no" ? "No new advance" : `No new advance — ${lineName("relief")}`,
      detail:
        `Existing daily debits already take ${Math.round(dsp!)}% of revenue; new money on top makes it worse.` +
        (reliefRow.verdict === "no"
          ? " Debt Relief doesn't fit either (" + reliefRow.note + ")."
          : ` Debt Relief restructures what they already owe — VCF needs $50K+ combined${estLow !== null && estHigh !== null ? `; our estimate is ${money(estLow)}–${money(estHigh)}` : ""}.`),
    };
  } else if (best) {
    // "Best path" wording: a pick with unverified requirements is a path to confirm,
    // never something that "already fits" — and an unknown never blocks it.
    const lead = leadOf(best);
    const amount = amountOf(best);
    const word = best.vocab === "credit" ? (best.product === "Line of credit" ? "line of credit" : "loan") : best.vocab === "relief" ? "restructuring" : "advance";
    const article = word === "advance" ? "an" : "a";
    const short = ctx.ask !== null && amount !== null && amount < ctx.ask;
    const { open, shown } = work(firm, best);
    const name = `${lineName(best.id)} — ${lead?.name ?? "see funders"}${amount ? ` at about ${money(amount)}` : ""}`;
    const next = shown.alternatives.find((a) => !firm.ranked.find((l) => l.id === a.line_id)?.demoted);
    // A credit line that is workable but ranked behind (the file is not term-shaped
    // yet) is still NAMED with its amount — the closer decides whether to chase it.
    const held = shown.alternatives.find((a) => firm.ranked.find((l) => l.id === a.line_id)?.demoted);
    recommendation = {
      kind: "line",
      line_id: best.id,
      line: lineName(best.id),
      funder: lead?.name ?? null,
      amount,
      headline: open.length ? `Best path: ${name} — confirm ${listOf(open.map(shortItem))} first` : name,
      detail:
        (short
          ? `Counter: the ${money(ctx.ask!)} ask is more than this underwriting run supports — offer ${article} ${word} of about ${money(amount!)}.`
          : open.length
            ? `${amount ? `About ${money(amount)} as ${article} ${word}` : `${article === "an" ? "An" : "A"} ${word}`} is workable on this run's numbers.`
            : `Every recorded requirement passes for ${article} ${word}${amount ? ` of about ${money(amount)}` : ""}.`) +
        (open.length ? ` ${open.length} requirement${open.length === 1 ? " is" : "s are"} not confirmed yet — clear ${open.length === 1 ? "it" : "them"} before submitting.` : "") +
        (best.vocab === "credit" && best.cautions.length && !firm.creditShaped ? ` The statements do not read like a term file yet: ${best.cautions.join("; ")}.` : "") +
        (next ? ` If it falls through: ${next.line}${next.funder ? ` (${next.funder})` : ""}${next.amount ? ` at about ${money(next.amount)}` : ""}.` : "") +
        (held
          ? ` ${held.line}${held.funder ? ` (${held.funder})` : ""} could carry${held.amount ? ` about ${money(held.amount)}` : " more"}, but the statements do not read like a term file yet — worth a call to the funder, not the lead.`
          : "") +
        assetNote(amount),
      ...shown,
    };
  } else if (full.best && lowered) {
    const b = preferSized(full).pick!;
    const lead = leadOf(b);
    const amount = amountOf(b);
    const { shown } = work(full, b);
    recommendation = {
      kind: "line_if",
      line_id: b.id,
      line: lineName(b.id),
      funder: lead?.name ?? null,
      amount,
      headline: `Nothing fits on the numbers we can stand behind (${money(firmRev!)}/mo counted)`,
      detail: `Only if ${condition}: ${lineName(b.id)} (${lead?.name ?? "—"})${amount ? ` at about ${money(amount)}` : ""}. Confirm that before anything goes out.`,
      ...shown,
    };
  } else {
    const settle = !!v.debtSettlement;
    recommendation = {
      kind: "none",
      line_id: null,
      line: null,
      funder: null,
      amount: null,
      headline: "No product fits today",
      detail:
        (firm.ceilings.advance !== null && firm.ceilings.advance <= 0 && (firm.ceilings.credit ?? 0) <= 0
          ? "This underwriting run leaves no room for new money today — its affordable amount is $0. What would open it: lower existing debits or stronger deposits, then re-run. "
          : closestPath(firm)) +
        "Tell the merchant honestly, put them on Nurture, and recheck in 3–6 months." +
        (settle ? " They're paying a debt-settlement program — no new advance while that runs." : "") +
        (firm.catchAll ? " If they agree to be contacted, 1 West can take it as a Lead." : ""),
      ruled_out: UW_FIT_ORDER.map((id) => ({ line_id: id, line: lineName(id), reason: whyOut(firm.ranked.find((y) => y.id === id)!) })),
      ceiling: { advance: firm.ceilings.advance, credit: firm.ceilings.credit, ask: ctx.ask },
    };
  }

  // ── One run, one answer: the last cross-check before the recommendation is final ──
  // The gates above already hold these by construction (the run's ceiling caps every
  // reach; a funder the run ruled out fails its slot). This is the belt to those
  // braces: an amount can never leave here above the run's ceiling for its kind of money.
  if (recommendation.amount !== null && recommendation.line_id) {
    const vocab = LINES.find((l) => l.id === recommendation.line_id)?.vocab;
    const src = recommendation.kind === "line_if" ? full : firm;
    const cap = vocab === "credit" ? src.ceilings.credit : vocab === "advance" ? src.ceilings.advance : null;
    if (cap !== null && recommendation.amount > cap) recommendation.amount = roundDown(cap);
  }

  // ── To check ──
  const toCheck: string[] = [];
  const opensUp = rows.some((r) => r.note.startsWith("only if"));
  if (basisNote)
    toCheck.push(
      basisNote +
        (opensUp ? (source === "application" ? " If the statements are right, the “only if” rows open up." : " If they are real, the “only if” rows open up.") : ""),
    );
  const ledger = Array.isArray(m.document_ledger) ? (m.document_ledger as { status?: string; filename?: string; account_last4?: string | null }[]) : [];
  const errored = ledger.filter((r) => r.status === "error");
  if (errored.length)
    toCheck.push(
      `${errored.length} statement file${errored.length === 1 ? "" : "s"} couldn't be read (${errored.slice(0, 2).map((r) => r.filename).join(", ")}) — ask for a clean copy.`,
    );
  if (ctx.otherDocs && ctx.otherDocs.count > 0)
    toCheck.push(
      `${ctx.otherDocs.count} other document${ctx.otherDocs.count === 1 ? " is" : "s are"} on file but not filed as bank statements, so ${ctx.otherDocs.count === 1 ? "it wasn't" : "they weren't"} read — ask if there's another business account; if one is a statement, re-file it as one.`,
    );
  const accounts = new Set(ledger.filter((r) => r.status === "analyzed" && r.account_last4).map((r) => r.account_last4));
  if (appLow)
    toCheck.push(
      `Application says ${money(statedRev!)}/mo; statements show ${money(fullRev!)}/mo.` +
        (accounts.size > 1 ? ` Statements cover ${accounts.size} accounts — rule out transfers between them being counted twice.` : " Ask which is right."),
    );
  else if (accounts.size > 1) toCheck.push(`Statements cover ${accounts.size} accounts — make sure transfers between them aren't counted as revenue.`);
  if (v.collectionNote) toCheck.push(v.collectionNote.split(". ")[0] + " — confirm with the merchant.");
  if (crushing && fundersOnFile.length)
    toCheck.push(`Get payoff letters from ${fundersOnFile.slice(0, 5).join(", ")} — the balances above are estimates.`);
  const recRow = recommendation.line_id ? rows.find((r) => r.id === recommendation.line_id) : null;
  const recLine = recommendation.line_id ? (recommendation.kind === "line_if" ? full : firm).ranked.find((l) => l.id === recommendation.line_id) : null;
  const recLead = recLine?.funders.find((f) => f.verdict !== "no");
  if (recRow && recLead && recommendation.kind !== "relief") {
    for (const g of recLead.gates.filter((x) => x.status === "unknown"))
      toCheck.push(
        g.kind === "state" && g.ask?.startsWith("Confirm ")
          ? `${g.ask} — their state coverage is not on file.`
          : `${recLead.name} needs ${g.label.toLowerCase()} — ${g.detail.startsWith("not recorded") ? "we don't have their number; ask them" : "not on file; ask the merchant"}.`,
      );
  }
  const ageDays = statementAgeDays(v.latestStatementMonth, now);
  if (ageDays !== null && ageDays > RULE_STALE_STATEMENT_DAYS)
    toCheck.push(`Latest statement is ${v.latestStatementMonth} (${ageDays} days old) — get a fresh month before submitting.`);
  if (m.latest_month_is_partial === true && v.latestStatementMonth)
    toCheck.push(`${v.latestStatementMonth} is a partial month — a full statement will firm up the numbers.`);

  return {
    engine: UW_FIT_ENGINE,
    computed_at,
    status: "ok",
    status_reason: null,
    basis: { revenue_used: firmRev, revenue_statements: fullRev, source, note: basisNote },
    rows,
    recommendation,
    to_check: Array.from(new Set(toCheck)).slice(0, 10),
  };
}
