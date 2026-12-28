// ─────────────────────────────────────────────────────────────────────────────
// Per-PROGRAM state gate for the underwriting funder shortlist.
//
// The shortlist (underwrite-deal → metrics.profile.recommended_funders /
// excluded_note) gated state only on FUNDER-level criteria
// (lenders.category.criteria.restricted_states / states_coverage). A rule that
// belongs to ONE program — GoKapital's term loan is offered in 30 states, its MCA
// program in all of them — could not reach it. This reads
// lender_programs.excluded_states for the product(s) the funder is being matched on:
//
//     []    funds every state (sourced)           → open
//     [..]  states that program does not fund     → excluded if the merchant's is listed
//     NULL  not on file                           → UNKNOWN: "confirm they fund <state>"
//                                                   never a fail, never a silent pass
//
// A funder is EXCLUDED only when every product it is matched on is known to exclude
// the merchant's state. One open (or unknown) program keeps it on the list, with a
// note naming the program that is out — so the term-loan rule can never block the
// MCA program.
//
// Pure (no Supabase, no Deno APIs) so it is unit-tested: programStateGate.test.ts.
// ─────────────────────────────────────────────────────────────────────────────

export type ProgramStateRow = { lender_id: string; product_type: string; excluded_states: string[] | null };

export type ProgramStateRead = {
  /** Set → exclude the funder, with this reason (excluded_note style). */
  hard: string | null;
  /** Informational, goes into why_matched. */
  why: string[];
  /** "unverified" style notes — the funder stays on the list. */
  unverified: string[];
  /** Loud verify-first line + which side is unverified, same contract as the funder-level gate. */
  stateVerify: string | null;
  stateVerifyKind: "merchant" | "coverage" | null;
};

const LABEL: Record<string, string> = {
  mca: "MCA", term_loan: "term loan", line_of_credit: "line of credit", sba_loan: "SBA", equipment_financing: "equipment financing",
  invoice_factoring: "invoice factoring", real_estate_cre: "commercial real estate", asset_backed: "asset-backed",
};
const label = (p: string) => LABEL[p] ?? p.replace(/_/g, " ");
const list = (ps: string[]) => ps.map(label).join(" / ");

export function readProgramStateGate(a: {
  /** Every lender_programs row (or just this lender's). NULL = the table could not be read. */
  programs: ProgramStateRow[] | null;
  lenderId: string;
  /** lenders.category.products — the funder's recorded menu ([] when none is recorded). */
  funderProducts: string[];
  /** The products this merchant is being matched for (the run's product signals; always includes "mca"). */
  wanted: string[];
  merchantState: string | null;
  /** "low" = inferred from a phone area code — too weak to exclude on. */
  merchantStateConfidence?: string | null;
  /** True when the FUNDER-level record already settles the footprint (a restricted list, or verified all-50). */
  funderCoverageKnown: boolean;
}): ProgramStateRead {
  const out: ProgramStateRead = { hard: null, why: [], unverified: [], stateVerify: null, stateVerifyKind: null };
  const st = a.merchantState ? a.merchantState.trim().toUpperCase() : null;
  const where = st ?? "the merchant's state";
  const coverageUnverified = () => {
    out.stateVerify = `⚠ state coverage unverified — confirm this funder funds ${where} before submitting`;
    out.stateVerifyKind = "coverage";
    out.unverified.push(`funder state coverage never verified${st ? ` — confirm they fund ${st}` : ""}`);
  };
  // The product(s) this funder is on the list FOR. No recorded menu → whatever the merchant needs.
  const matched = a.funderProducts.length ? a.funderProducts.filter((p) => a.wanted.includes(p)) : [...a.wanted];

  // Unreadable is not "no rule": say so rather than pass silently.
  if (a.programs === null) {
    if (!a.funderCoverageKnown) {
      coverageUnverified();
      out.unverified[out.unverified.length - 1] += " (per-program state rules could not be read)";
    }
    return out;
  }

  const excluded: string[] = [];
  const open: string[] = [];
  const unknown: string[] = [];
  const restrictedSomewhere: string[] = [];
  for (const p of matched) {
    const rows = a.programs.filter((r) => r.lender_id === a.lenderId && r.product_type === p);
    const lists = rows.filter((r) => Array.isArray(r.excluded_states)).map((r) => (r.excluded_states as string[]).map((s) => String(s).trim().toUpperCase()));
    if (lists.length === 0) { unknown.push(p); continue; } // no row, or NULL: not on file
    if (lists.some((l) => l.length > 0)) restrictedSomewhere.push(p);
    if (!st) continue;
    if (lists.every((l) => l.includes(st))) excluded.push(p);
    else open.push(p);
  }

  if (!st) {
    if (restrictedSomewhere.length) {
      out.stateVerify = `⚠ verify merchant state before submitting — no merchant state on file, and their ${list(restrictedSomewhere)} program does not fund every state`;
      out.stateVerifyKind = "merchant";
      out.unverified.push(`merchant state not recorded — their ${list(restrictedSomewhere)} state restrictions unchecked`);
    } else if (unknown.length && !a.funderCoverageKnown) coverageUnverified();
    return out;
  }

  if (excluded.length && open.length === 0 && unknown.length === 0) {
    const reason = `does not fund ${st} on their ${list(excluded)} program${excluded.length === 1 ? "" : "s"}`;
    if (a.merchantStateConfidence === "low") {
      out.stateVerify = `⚠ verify merchant state before submitting — the only state signal on file is the phone area code (${st}), and this funder ${reason}`;
      out.stateVerifyKind = "merchant";
      out.unverified.push(`merchant state inferred from phone area code (${st}) — per-program state restrictions not verified`);
    } else out.hard = `${reason} — merchant is in ${st}`;
    return out;
  }
  if (excluded.length)
    out.why.push(`their ${list(excluded)} program does not fund ${st} — matched on ${list([...open, ...unknown])} only`);
  if (open.length) out.why.push(`${list(open)} program funds ${st} (per-program record)`);
  // Nothing on file at either level for any product they are matched on → confirm, never a silent pass.
  if (open.length === 0 && unknown.length > 0 && !a.funderCoverageKnown) coverageUnverified();
  return out;
}
