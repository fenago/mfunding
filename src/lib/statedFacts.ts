// ─────────────────────────────────────────────────────────────────────────────
// Stated facts — what the MERCHANT told us that never reached the fit.
//
// OWNER, 2026-12-29 (Lormi Xpress): he told us on the call that his credit is above
// 650 and he owes about $77K, and product fit judged him as "credit unknown, owes
// $45K". The facts were on the deal: in the lead vendor's form (deals.lead_qual) or
// in the call notes (deals.underwriting_context).
//
// Everything returned here is STATED, never verified, and carries its source so the
// screen can attribute it. The notes reader is deliberately narrow: it takes a figure
// only from a phrase that names it, and returns null when unsure. Null = not known.
// Pure. Part of the lockstep edge copy.
// ─────────────────────────────────────────────────────────────────────────────

export type StatedFact<T> = { value: T; source: string };
export type StatedFacts = {
  /** "650+", "Under 600", "640" — same free text parseCredit reads. */
  credit: StatedFact<string> | null;
  /** Combined balance on the merchant's open advances, in dollars. */
  advanceBalance: StatedFact<number> | null;
};

const NOTES = "the call notes";
const LEAD = "the lead form";

const sentences = (t: string) => t.split(/(?:\.(?!\d)|[\n;!?])+/).map((s) => s.trim()).filter(Boolean);

export function creditFromNotes(text: string | null | undefined): string | null {
  for (const s of sentences(text ?? "")) {
    const m = s.match(/\b(?:credit(?:\s+score)?|fico(?:\s+score)?|score)\b([^\d$]{0,40})(\d{3})(?![\d,%]|\s*(?:k\b|m\b|dollars|\/))\s*(\+|(?:or|and)\s+(?:above|up|higher|better|more))?/i);
    if (!m) continue;
    const gap = m[1].toLowerCase();
    const score = Number(m[2]);
    if (score < 300 || score > 850) continue;
    // "credit card", "line of credit", "credit limit" are not a score; a negation is not a figure we can use.
    if (/\b(card|line|limit|need|require|minimum|want)/.test(gap) || /\bnot\b|n't\b/.test(gap) || /line of $/i.test(s.slice(0, m.index))) continue;
    if (/\b(below|under|less than|lower than)\b/.test(gap)) return `Under ${score}`;
    if (m[3] || /\b(above|over|at least|higher than|better than|more than|north of)\b/.test(gap)) return `${score}+`;
    return String(score);
  }
  return null;
}

export function advanceBalanceFromNotes(text: string | null | undefined): number | null {
  for (const s of sentences(text ?? "")) {
    // Only a COMBINED figure: one position's balance must not pass for the whole stack.
    if (!/\b(all|total|totals|combined|altogether|across)\b/i.test(s) || !/\b(positions?|mcas?|advances?)\b/i.test(s)) continue;
    if (/\b(bank|daily|account|ending)\s+balance/i.test(s)) continue;
    const m = s.match(/\b(?:balances?|owes?|owed|owing)\b[^\d$]{0,60}\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b/i);
    if (!m) continue;
    const v = Number(m[1].replace(/,/g, "")) * (m[2] ? (m[2].toLowerCase() === "m" ? 1_000_000 : 1_000) : 1);
    if (Number.isFinite(v) && v >= 1_000 && v <= 20_000_000) return v;
  }
  return null;
}

/** `lead_qual` values are vendor text: "650", "$45,000", "N/A", "No". Only a real figure counts. */
const figure = (v: unknown): number | null => {
  const m = String(v ?? "").match(/\d[\d,]*(?:\.\d+)?/);
  const x = m ? Number(m[0].replace(/,/g, "")) : NaN;
  return Number.isFinite(x) && x > 0 ? x : null;
};

/** Call notes win over the lead form: a person asked, more recently. */
export function readStatedFacts(a: { leadQual?: unknown; notes?: string | null }): StatedFacts {
  const lq = (a.leadQual && typeof a.leadQual === "object" ? a.leadQual : {}) as Record<string, unknown>;
  const nc = creditFromNotes(a.notes);
  const lf = figure(lq["fico"]);
  const nb = advanceBalanceFromNotes(a.notes);
  const lb = figure(lq["positions_balance"]);
  return {
    credit: nc ? { value: nc, source: NOTES } : lf !== null && lf >= 300 && lf <= 850 ? { value: String(lq["fico"]).trim(), source: LEAD } : null,
    advanceBalance: nb !== null ? { value: nb, source: NOTES } : lb !== null && lb >= 1_000 ? { value: lb, source: LEAD } : null,
  };
}
