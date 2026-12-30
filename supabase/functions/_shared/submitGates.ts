// Submit-to-funder gates — the owner's rulings of 2026-12-29, as one pure function.
//
// THIS FILE EXISTS TWICE, BYTE FOR BYTE:
//   supabase/functions/_shared/submitGates.ts   (the edge function enforces it)
//   src/lib/submitGates.ts                      (the Submit panel shows it)
// Edit one, copy it over the other. submitGates.test.ts fails if they differ.
// It imports nothing, so the same text runs in Deno and in the browser.
//
// The rulings:
//   1. No statements, no submission — 4 months of business bank statements.
//      Cannot be overridden. The measure is the newest underwriting run's
//      month count (deal_underwriting.metrics.months_covered).
//   2. No Product Fit result, no submission. Cannot be overridden. Only the
//      FULL run on statements counts (deal_underwriting.product_fit).
//   3. If Product Fit says nothing fits, a named admin can override with a reason.
//
// EMPTY IS NOT UNREADABLE. Every read below is one of three things — a value,
// a known absence, or "could not look" — and they are never folded together:
//   • "underwriting read 3 months"     → a known shortfall. Refused. No way round.
//   • "underwriting could not read it" → unknown. Never printed as "0 months".
//     An admin may confirm the count by hand; a hand-confirmed 3 is still refused.
//   • "we could not read our own rows" → says so, in those words.
//
// Legacy mode — a "legacy" that was READ — enforces nothing: `enforced` is false
// and there are no gates, so no screen and no send changes. A setting that could
// NOT be read never reaches this file as "legacy": the Submit panel holds the
// submission and submit-to-funders refuses it, both saying the setting could not
// be read (2026-12-30).

export const STATEMENT_MONTHS_REQUIRED = 4;

export type SubmitGateMode = "legacy" | "both" | "universal";
export type Read<T> = { ok: true; value: T } | { ok: false; why: string };

/** The newest deal_underwriting row for the deal (highest version), or null when there is none. */
export type UwRunRow = { version: number | null; created_at: string | null; metrics: unknown; per_statement: unknown; product_fit: unknown };
/** The newest deal_underwriting_attempts row for the deal, or null. */
export type UwAttemptRow = { started_at: string | null; finished_at: string | null; outcome: string | null; detail: string | null; underwriting_id: string | null };
/** A deal_submit_overrides row. */
export type OverrideRow = { kind: string; lender_id: string | null; by_name: string | null; reason: string | null; confirmed_months: number | null; created_at: string | null };

export const KIND_NO_FIT = "product_fit_not_a_fit";
export const KIND_MONTHS = "statement_months_confirmed";

export type SubmitGateInput = {
  mode: SubmitGateMode;
  run: Read<UwRunRow | null>;
  attempt: Read<UwAttemptRow | null>;
  overrides: Read<OverrideRow[]>;
  /** The funders this send is going to. Omitted on a screen that has none picked yet. */
  lenderIds?: string[];
  lenderNames?: Record<string, string>;
};

export type MonthsState =
  | { kind: "enough"; months: number; source: "underwriting" | "confirmed" }
  | { kind: "short"; months: number; source: "underwriting" | "confirmed" }
  /** `readSoFar` is what underwriting DID read when part of the file would not open — a floor, not a count. */
  | { kind: "unreadable"; why: string; readSoFar: number | null };

export type FitState =
  | { kind: "fit"; recommendation: string }
  | { kind: "nothing_fits" }
  | { kind: "no_result"; why: string };

export type AdminAction = "confirm_months" | "override_no_fit";
export type SubmitGate = { key: "statements" | "product_fit"; ok: boolean; message: string; adminAction: AdminAction | null };
export type SubmitGateResult = {
  enforced: boolean; ok: boolean; gates: SubmitGate[]; refusals: string[];
  months: MonthsState | null; fit: FitState | null;
};

// ── small helpers ────────────────────────────────────────────────────────────
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const time = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const day = (v: string | null | undefined): string => {
  const t = time(v);
  return t === null ? "an unknown date" : new Date(t).toISOString().slice(0, 10);
};
const months = (n: number) => `${n} month${n === 1 ? "" : "s"}`;
const clip = (s: string, n = 180) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const runName = (r: UwRunRow) => (typeof r.version === "number" ? `underwriting run v${r.version}` : "the newest underwriting run");
const RULE1 = "No statements, no submission";
const RULE2 = "No Product Fit result, no submission";
const NEED = `${STATEMENT_MONTHS_REQUIRED} are needed`;
const HAND = "An admin can confirm the months by hand.";

// ── Ruling 1: how many months of statements ──────────────────────────────────
/** A newer attempt than the run that did not produce a run — the file changed or was retried and was not read. */
function unfinishedAttemptAfter(run: UwRunRow | null, attempt: Read<UwAttemptRow | null>): UwAttemptRow | null {
  if (!attempt.ok || !attempt.value) return null;
  const a = attempt.value;
  if (a.outcome === "ok") return null;
  const ranAt = run ? time(run.created_at) : null;
  const startedAt = time(a.started_at);
  if (run && ranAt !== null && startedAt !== null && startedAt <= ranAt) return null;
  return a;
}
function attemptSentence(a: UwAttemptRow): string {
  const when = day(a.started_at);
  const detail = str(a.detail);
  const said = detail ? ` Underwriting's own record of it: “${clip(detail)}”` : "";
  if (a.outcome === "error" || a.outcome === "refused") return `The underwriting attempt on ${when} failed.${said}`;
  return `The underwriting attempt started on ${when} did not finish — it is still running or it timed out.${said}`;
}
/** Statement files the run tried and could not open. 0 when it says it opened them all. */
function filesNotRead(run: UwRunRow): number {
  let n = 0;
  if (Array.isArray(run.per_statement)) n = run.per_statement.filter((s) => isObj(s) && !!s._error).length;
  if (isObj(run.metrics)) {
    const sub = run.metrics.documents_submitted, an = run.metrics.documents_analyzed;
    if (typeof sub === "number" && typeof an === "number" && sub > an) n = Math.max(n, sub - an);
  }
  return n;
}

export function readStatementMonths(run: Read<UwRunRow | null>, attempt: Read<UwAttemptRow | null>): MonthsState {
  if (!run.ok) return { kind: "unreadable", readSoFar: null, why: `we could not read this deal's underwriting (${run.why}), so we do not know how many months of statements are on file` };
  const r = run.value;
  const stalled = unfinishedAttemptAfter(r, attempt);
  if (!r) {
    return {
      kind: "unreadable", readSoFar: null,
      why: `the statements on this deal have not been read by underwriting, so we do not know how many months are on file.${stalled ? ` ${attemptSentence(stalled)}` : ""}`.trim(),
    };
  }
  const raw = isObj(r.metrics) ? r.metrics.months_covered : undefined;
  const n = typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null;
  if (n === null) return { kind: "unreadable", readSoFar: null, why: `${runName(r)} carries no month count we can read` };
  if (n >= STATEMENT_MONTHS_REQUIRED) return { kind: "enough", months: n, source: "underwriting" };
  // A run that read nothing did not find "zero months" — it found nothing it could read.
  if (n === 0) return { kind: "unreadable", readSoFar: null, why: `${runName(r)} could not read any statement, so we do not know how many months are on file` };
  const unread = filesNotRead(r);
  if (unread > 0) {
    return { kind: "unreadable", readSoFar: n, why: `${runName(r)} read ${months(n)} but could not open ${unread} statement file${unread === 1 ? "" : "s"}, so the true count is unknown` };
  }
  if (stalled) return { kind: "unreadable", readSoFar: n, why: `${runName(r)} read ${months(n)}, but a newer attempt did not complete, so the count may be out of date. ${attemptSentence(stalled)}` };
  return { kind: "short", months: n, source: "underwriting" };
}

const named = (o: OverrideRow) => str(o.by_name) !== "" && str(o.reason) !== "";
const newestFirst = (a: OverrideRow, b: OverrideRow) => (time(b.created_at) ?? 0) - (time(a.created_at) ?? 0);
const sentence = (s: string) => (/[.!?…”]$/.test(s) ? s : `${s}.`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function statementsGate(input: SubmitGateInput): { gate: SubmitGate; state: MonthsState } {
  const read = readStatementMonths(input.run, input.attempt);
  if (read.kind === "enough") {
    return { state: read, gate: { key: "statements", ok: true, adminAction: null, message: `${months(read.months)} of business bank statements read by underwriting.` } };
  }
  if (read.kind === "short") {
    return {
      state: read,
      gate: {
        key: "statements", ok: false, adminAction: null,
        message: `${RULE1}: underwriting read ${months(read.months)} of business bank statements; ${NEED}. Add the missing statements and re-run underwriting. This cannot be overridden.`,
      },
    };
  }
  // Unreadable — the only case where a hand count is looked at.
  if (!input.overrides.ok) {
    return {
      state: read,
      gate: {
        key: "statements", ok: false, adminAction: "confirm_months",
        message: `${RULE1}: ${sentence(read.why)} We also could not read whether an admin has confirmed the months by hand (${input.overrides.why}) — that is not a finding that nobody has. Reload and try again.`,
      },
    };
  }
  const confirmed = input.overrides.value
    .filter((o) => o.kind === KIND_MONTHS && named(o) && typeof o.confirmed_months === "number" && Number.isInteger(o.confirmed_months) && o.confirmed_months > 0)
    .sort(newestFirst)[0];
  if (!confirmed) {
    return {
      state: read,
      gate: { key: "statements", ok: false, adminAction: "confirm_months", message: `${RULE1}: ${sentence(read.why)} Run underwriting again, or count them yourself: ${HAND}` },
    };
  }
  const n = confirmed.confirmed_months as number;
  const who = `${str(confirmed.by_name)} confirmed ${months(n)} by hand on ${day(confirmed.created_at)} (“${clip(str(confirmed.reason))}”)`;
  if (n >= STATEMENT_MONTHS_REQUIRED) {
    return {
      state: { kind: "enough", months: n, source: "confirmed" },
      gate: { key: "statements", ok: true, adminAction: null, message: `${who}, because ${sentence(read.why)}` },
    };
  }
  return {
    state: { kind: "short", months: n, source: "confirmed" },
    gate: { key: "statements", ok: false, adminAction: "confirm_months", message: `${RULE1}: ${who}; ${NEED}. Add the missing statements. This cannot be overridden.` },
  };
}

// ── Rulings 2 and 3: the full Product Fit result ─────────────────────────────
//
// WHAT COUNTS AS "NOTHING FITS". Product Fit speaks three vocabularies:
//   per funder slot / per line   fits | fits_if | no | stop     (src/lib/productFit.ts)
//   per line, on the run         fits | maybe | no              (UwFitRow.verdict)
//   the run's ONE answer         line | line_if | relief | none (UwFitRecommendation.kind)
// The gate reads only the last one — the answer the engine itself settled on
// after weighing every row — and only on a snapshot whose status is "ok":
//
//   ok + none                 → NOTHING FITS (known). A named admin may override.
//   ok + line                 → a fit.
//   ok + line_if              → a fit. Its conditions are unknowns to confirm, not a stop.
//   ok + relief               → a fit: the file goes to the debt-relief line.
//   broken | unreadable       → NO RESULT. The engine could not judge; that is not "nothing fits",
//                               so no override clears it — underwriting is re-run.
//   null / absent / anything else → NO RESULT.
const FIT_KINDS: Record<string, string> = { line: "a line fits", line_if: "a line fits once the open items are confirmed", relief: "the debt-relief line fits" };

export function readFit(run: Read<UwRunRow | null>): FitState {
  if (!run.ok) return { kind: "no_result", why: `we could not read this deal's underwriting (${run.why}) — that is not a finding that Product Fit was never run. Reload and try again` };
  const r = run.value;
  if (!r) return { kind: "no_result", why: "underwriting has not been run on this deal's statements, and the full Product Fit comes from that run. The quick check does not count. Run underwriting first" };
  const pf = r.product_fit;
  if (pf === null || pf === undefined) return { kind: "no_result", why: `${runName(r)} carries no Product Fit result. Re-run underwriting` };
  if (!isObj(pf)) return { kind: "no_result", why: `the Product Fit saved on ${runName(r)} is not in a form we can read. Re-run underwriting` };
  const status = str(pf.status);
  if (status === "broken" || status === "unreadable") {
    const reason = str(pf.status_reason);
    return { kind: "no_result", why: `Product Fit ran on ${runName(r)} but could not judge the file${reason ? ` — its own note: “${clip(reason)}”` : ""}. That is not the same as “nothing fits”. Re-run underwriting` };
  }
  if (status !== "ok") return { kind: "no_result", why: `the Product Fit saved on ${runName(r)} has a status we do not recognise. Re-run underwriting` };
  const kind = isObj(pf.recommendation) ? str(pf.recommendation.kind) : "";
  if (kind === "none") return { kind: "nothing_fits" };
  if (FIT_KINDS[kind]) return { kind: "fit", recommendation: FIT_KINDS[kind] };
  return { kind: "no_result", why: `the Product Fit saved on ${runName(r)} has no recommendation we can read. Re-run underwriting` };
}

function fitGate(input: SubmitGateInput): { gate: SubmitGate; state: FitState } {
  const state = readFit(input.run);
  if (state.kind === "fit") return { state, gate: { key: "product_fit", ok: true, adminAction: null, message: `Product Fit result on file: ${state.recommendation}.` } };
  if (state.kind === "no_result") {
    return { state, gate: { key: "product_fit", ok: false, adminAction: null, message: `${RULE2}: ${sentence(state.why)} This cannot be overridden.` } };
  }
  const SAYS = "Product Fit says no product fits this file today";
  if (!input.overrides.ok) {
    return {
      state,
      gate: {
        key: "product_fit", ok: false, adminAction: "override_no_fit",
        message: `${SAYS}. We could not read whether a named admin has overridden that (${input.overrides.why}) — that is not a finding that nobody has. Reload and try again.`,
      },
    };
  }
  const run = input.run.ok ? input.run.value : null;
  const ranAt = run ? time(run.created_at) : null;
  const rows = input.overrides.value.filter((o) => o.kind === KIND_NO_FIT && named(o)).sort(newestFirst);
  // An override answers ONE result. A newer run that still says nothing fits needs its own.
  const current = rows.filter((o) => ranAt === null || (time(o.created_at) ?? 0) >= ranAt);
  const covers = (id: string | null) => current.find((o) => o.lender_id === null || (id !== null && o.lender_id === id));
  const ids = input.lenderIds ?? [];
  const uncovered = ids.length ? ids.filter((id) => !covers(id)) : covers(null) || current.length ? [] : ["*"];
  if (uncovered.length === 0) {
    const o = (ids.length ? covers(ids[0]) : current[0]) as OverrideRow;
    return {
      state,
      gate: { key: "product_fit", ok: true, adminAction: null, message: `${SAYS}. Overridden by ${str(o.by_name)} on ${day(o.created_at)}: “${clip(str(o.reason))}”` },
    };
  }
  const earlier = rows.length > current.length ? ` The override on file (${str(rows[0].by_name)}, ${day(rows[0].created_at)}) was for an earlier result; this run needs its own.` : "";
  const partial = ids.length && uncovered.length < ids.length
    ? ` The override on file does not cover ${uncovered.map((id) => input.lenderNames?.[id] ?? "one of the selected funders").join(", ")}.`
    : "";
  return {
    state,
    gate: {
      key: "product_fit", ok: false, adminAction: "override_no_fit",
      message: `${SAYS}. It can go to a funder only if a named admin overrides that with a reason.${earlier}${partial}`,
    },
  };
}

export function evaluateSubmitGates(input: SubmitGateInput): SubmitGateResult {
  if (input.mode !== "both" && input.mode !== "universal") {
    return { enforced: false, ok: true, gates: [], refusals: [], months: null, fit: null };
  }
  const s = statementsGate(input);
  const f = fitGate(input);
  const gates = [s.gate, f.gate].map((g) => ({ ...g, message: cap(g.message) }));
  const refusals = gates.filter((g) => !g.ok).map((g) => g.message);
  return { enforced: true, ok: refusals.length === 0, gates, refusals, months: s.state, fit: f.state };
}

// ── Funder check by product ──────────────────────────────────────────────────
// mca_applications.product_requested → lender_programs.product_type. The values
// are the same words on both sides (the live CHECK constraint on lender_programs
// allows: mca, term_loan, line_of_credit, sba_loan, equipment_financing,
// invoice_factoring, real_estate_cre, asset_backed), so this map is an allow-list,
// not a translation: a value that is not on it is reported as unknown.
export const PRODUCT_TYPE_FOR_REQUEST: Record<string, string> = {
  mca: "mca",
  term_loan: "term_loan",
  line_of_credit: "line_of_credit",
  equipment_financing: "equipment_financing",
  sba_loan: "sba_loan",
};
/** `known: false` means the application names no product we recognise — the advance list is used, and the caller says so. */
export function programProductTypeFor(productRequested: string | null | undefined): { known: boolean; productType: string } {
  const key = typeof productRequested === "string" ? productRequested.trim() : "";
  const hit = Object.prototype.hasOwnProperty.call(PRODUCT_TYPE_FOR_REQUEST, key) ? PRODUCT_TYPE_FOR_REQUEST[key] : null;
  return hit ? { known: true, productType: hit } : { known: false, productType: "mca" };
}
