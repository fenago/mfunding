// ─────────────────────────────────────────────────────────────────────────────
// Invariants every saved Product Fit (deal_underwriting.product_fit) must hold,
// checked against the SAME run's metrics. Deliberately independent of the engine:
// it reads only the saved snapshot JSON, the run's metrics and the lines.ts data,
// so it can judge a v1 snapshot, a v2 snapshot, or one from an engine that does
// not exist yet. Used by the tests and by scripts/uw-fit-sweep.ts (read-only).
//
//   1. amount_over_ceiling     — no line's amount may exceed what the run supports.
//        advance lines: the best STRUCTURED figure the run printed (as-is scenario,
//        affordability.max_advance_daily / _weekly). The engine quotes the tighter
//        as-is figure, so this is the loosest bound the run itself could defend.
//        credit lines:  metrics.max_affordable_advance (the run's broad ceiling).
//   2. funder_excluded_by_run  — the recommended funder must not be in
//        metrics.profile.excluded_note (a "deprioritized" entry is not an exclusion).
//   3. state_violation         — the recommended funder must not be known (lines.ts
//        STATE_COVERAGE) not to fund the merchant's state.
// ─────────────────────────────────────────────────────────────────────────────
import { LINES, STATE_COVERAGE, BROKER_FILING, brokerClassOf, type BrokerRegistrations, type FunderSlot, type ProductLine } from "./productFit/lines.ts";

export type UwFitViolation = {
  rule: "amount_over_ceiling" | "funder_excluded_by_run" | "state_violation" | "registration_violation" | "no_closest_path" | "no_one_west_backup" | "backup_violation" | "payoff_violation";
  detail: string;
};

type Snap = {
  status?: string;
  rows?: { id: string; funder?: string; verdict?: string; amount?: number | null; note?: string }[];
  recommendation?: {
    kind?: string; line_id?: string | null; funder?: string | null; amount?: number | null; product?: string | null; headline?: string; detail?: string; confirm?: string[];
    payoff?: { balance?: number; estimate?: number | null; supports?: number } | null;
    closest?: { line?: string; funder?: string; opens?: string[] } | null;
    one_west_backup?: {
      kind?: string; product_id?: string | null; our_words?: string | null; why?: string; headline?: string;
      documents?: unknown[]; minimums?: { status?: string }[]; how_to_send?: { route?: string; text?: string };
    } | null;
  };
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** What the run supports, per kind of money. Null when the run printed no figure (then nothing is asserted). */
export function runCeilings(metrics: Record<string, unknown>): { advance: number | null; credit: number | null } {
  const aff = (metrics.affordability ?? null) as Record<string, unknown> | null;
  const sc = Array.isArray(metrics.scenarios) ? (metrics.scenarios as { key?: string; max_affordable_advance?: unknown }[]) : [];
  const asIs = num(sc.find((s) => s?.key === "as_is")?.max_affordable_advance);
  const structured = [asIs, num(aff?.max_advance_daily), num(aff?.max_advance_weekly)].filter((x): x is number => x !== null);
  const broad = num(metrics.max_affordable_advance);
  return { advance: structured.length ? Math.max(...structured) : broad, credit: broad };
}

const SLOTS = ["primary", "secondary", "secondary2", "last"] as const;
function slotsOf(line: ProductLine): { slot: (typeof SLOTS)[number]; f: FunderSlot }[] {
  const out: { slot: (typeof SLOTS)[number]; f: FunderSlot }[] = [];
  if (line.primary) out.push({ slot: "primary", f: line.primary });
  if (line.secondary) out.push({ slot: "secondary", f: line.secondary });
  if (line.secondary2) out.push({ slot: "secondary2", f: line.secondary2 });
  if (line.lastResort) out.push({ slot: "last", f: line.lastResort });
  return out;
}

export function checkUwFitInvariants(
  snapshot: unknown,
  metrics: unknown,
  opts: { state?: string | null; product?: string | null; registrations?: BrokerRegistrations | null; today?: string } = {},
): UwFitViolation[] {
  const out: UwFitViolation[] = [];
  const s = (snapshot ?? {}) as Snap;
  const m = (metrics ?? {}) as Record<string, unknown>;
  const rec = s.recommendation;
  const profile = (m.profile ?? null) as Record<string, unknown> | null;
  const state = String(profile?.merchant_state ?? opts.state ?? "").trim().toUpperCase() || null;
  const ceil = runCeilings(m);
  const vocabOf = (id: string | null | undefined) => LINES.find((l) => l.id === id)?.vocab ?? null;
  // $1 of slack: the engine rounds DOWN, the run's figures carry cents.
  const over = (amount: number | null | undefined, lineId: string | null | undefined, where: string) => {
    if (amount === null || amount === undefined) return;
    const v = vocabOf(lineId);
    const c = v === "credit" ? ceil.credit : v === "advance" ? ceil.advance : null;
    if (c !== null && amount > c + 1)
      out.push({ rule: "amount_over_ceiling", detail: `${where}: ${lineId} at $${Math.round(amount)} exceeds the run's ${v} ceiling $${Math.round(c)}` });
  };
  // A PAYOFF replaces the advance payments, so the run's ceiling (which subtracts them) is not its bound.
  // Its own bound, written independently of the engine: 1.45x payback over 24 months within 15% of revenue.
  const isPayoffRow = (r: { note?: string }) => /payoff required/.test(r.note ?? "");
  const rev = num(m.true_avg_monthly_revenue);
  const payoffCap = rev !== null ? (rev * 0.15 * 24) / 1.45 : null;
  const payoffOver = (amount: number | null | undefined, where: string) => {
    if (amount != null && (payoffCap === null || amount > payoffCap + 1))
      out.push({ rule: "payoff_violation", detail: `${where}: payoff at $${Math.round(amount)} is above what revenue carries ($${Math.round(payoffCap ?? 0)})` });
  };
  if (rec?.payoff) {
    payoffOver(rec.amount, "recommendation");
    if ((num(m.est_open_positions) ?? 0) <= 0) out.push({ rule: "payoff_violation", detail: "payoff recommended with no open positions" });
    if (rec.amount != null && rec.amount + 1 < (num(m.est_outstanding_mid) ?? 0)) out.push({ rule: "payoff_violation", detail: "the payoff amount does not clear our own balance estimate" });
    if (rec.kind === "line" && !/^Possible: payoff required/.test(rec.headline ?? "")) out.push({ rule: "payoff_violation", detail: "a payoff pick is not worded as 'Possible: payoff required'" });
    if (!(rec.confirm ?? []).some((c) => /payoff letter/i.test(c)) || !(rec.confirm ?? []).some((c) => /pay them off/i.test(c))) out.push({ rule: "payoff_violation", detail: "a payoff pick does not list payoff letters and the funder's yes" });
  } else if (rec && rec.kind !== "none") over(rec.amount, rec.line_id, "recommendation");
  for (const r of s.rows ?? []) {
    if (!r.verdict || r.verdict === "no") continue;
    if (isPayoffRow(r)) {
      payoffOver(r.amount, "row");
      if (r.verdict === "fits") out.push({ rule: "payoff_violation", detail: "a payoff row reads as a clean fit" });
    } else over(r.amount, r.id, "row");
  }
  if (/United Capital/i.test(JSON.stringify([s.rows ?? [], rec ?? null])) && (s as { engine?: string }).engine === "uwFit/v3")
    out.push({ rule: "payoff_violation", detail: "United Capital Source is out of the routing (owner, 2026-12-29)" });

  // 4. BROKER REGISTRATION (lines.ts BROKER_FILING): no recommendable line may sit in a
  //    state × product class that needs a filing we do not hold, at an amount the
  //    filing applies to. Written independently of the engine's gate.
  if (state) {
    const today = opts.today ?? new Date().toISOString().slice(0, 10);
    const held = (cls: string) => {
      const on = (opts.registrations?.[state] as Record<string, { registered_on?: string | null }> | undefined)?.[cls]?.registered_on;
      return typeof on === "string" && on.slice(0, 10) <= today;
    };
    const unfiled = (lineId: string | null | undefined, product: string | null | undefined, amount: number | null | undefined, where: string) => {
      if (!lineId) return;
      const cls = brokerClassOf(lineId, product);
      const row = BROKER_FILING.find((r) => r.state === state && r.product === cls && r.status === "filing_needed");
      if (!row || held(cls)) return;
      if (row.upTo && amount !== null && amount !== undefined && (row.upTo.inclusive ? amount > row.upTo.amount : amount >= row.upTo.amount)) return;
      out.push({ rule: "registration_violation", detail: `${where}: ${lineId} (${cls}) in ${state} needs a broker filing we do not hold (${row.cite})` });
    };
    if (rec && (rec.kind === "line" || rec.kind === "line_if")) unfiled(rec.line_id, rec.product ?? opts.product, rec.amount, "recommendation");
    for (const r of s.rows ?? [])
      if (r.verdict && r.verdict !== "no") unfiled(r.id, r.id === rec?.line_id ? rec?.product ?? opts.product : null, r.amount, "row");
  }

  // 5. A no-fit answer names the closest path and what would open it (owner's rule).
  if (s.status === "ok" && rec && rec.kind === "none" && !(rec.closest && rec.closest.line && rec.closest.funder && (rec.closest.opens ?? []).length > 0))
    out.push({ rule: "no_closest_path", detail: "\"No product fits\" names no closest path / what would open it" });

  // 6. 1 WEST IS ALWAYS THE BACKUP (owner, 2026-12-28): every answer carries the block, and it is never
  //    Home Equity, never a product with a failed minimum, never an advance in a state whose advance
  //    filing we do not hold. Written independently of the engine's own picking.
  if (s.status === "ok" && rec) {
    const b = rec.one_west_backup;
    if (!b || !b.kind || !b.headline || !b.why || !b.how_to_send?.text) out.push({ rule: "no_one_west_backup", detail: "the recommendation carries no 1 West backup block" });
    else {
      if (b.product_id === "home_equity") out.push({ rule: "backup_violation", detail: "Home Equity is not cleared to offer and may never be the backup" });
      if (b.kind === "product") {
        if (!(b.documents ?? []).length) out.push({ rule: "backup_violation", detail: "a product backup lists no documents" });
        if ((b.minimums ?? []).some((c) => c.status === "fail")) out.push({ rule: "backup_violation", detail: "the backup product has a failed minimum" });
        if (b.how_to_send?.route !== "Package") out.push({ rule: "backup_violation", detail: "a product backup must be sent as a Package" });
        const cls = b.our_words === "advance" ? "advance" : b.product_id === "sba" ? "sba" : b.product_id === "equipment" ? "equipment" : b.product_id === "receivables" ? null : "loan";
        const today = opts.today ?? new Date().toISOString().slice(0, 10);
        const on = state && cls ? (opts.registrations?.[state] as Record<string, { registered_on?: string | null }> | undefined)?.[cls]?.registered_on : null;
        const row = state && cls ? BROKER_FILING.find((r) => r.state === state && r.product === cls && r.status === "filing_needed" && !r.upTo) : null;
        if (row && !(typeof on === "string" && on.slice(0, 10) <= today))
          out.push({ rule: "backup_violation", detail: `backup ${b.product_id} (${cls}) in ${state} needs a broker filing we do not hold (${row.cite})` });
      }
    }
  }

  if (!rec || !rec.funder || !rec.line_id || rec.kind === "none" || rec.kind === "relief") return out;
  const line = LINES.find((l) => l.id === rec.line_id);
  const hit = line ? slotsOf(line).find(({ f }) => norm(f.shortName ?? f.name) === norm(rec.funder!) || norm(f.name) === norm(rec.funder!)) : undefined;

  const excluded = Array.isArray(profile?.excluded_note)
    ? (profile!.excluded_note as { lender_id?: string; company_name?: string; reason?: string; deprioritized?: boolean }[])
    : [];
  const ex = excluded.find(
    (e) => !e.deprioritized && ((hit && e.lender_id === hit.f.lenderId) || (e.company_name && norm(e.company_name) === norm(rec.funder!))),
  );
  if (ex) out.push({ rule: "funder_excluded_by_run", detail: `${rec.funder} is in this run's excluded_note: "${ex.reason ?? ""}"` });

  if (hit && state) {
    const product = rec.product ?? opts.product ?? null;
    // Same row choice as the engine: the product's own row, else the slot-wide row.
    const mine = STATE_COVERAGE.filter((c) => c.line === rec.line_id && c.slot === hit.slot);
    const specific = mine.filter((c) => c.product && c.product === product);
    const rows = specific.length ? specific : mine.filter((c) => !c.product);
    for (const c of rows) {
      if (c.rule.kind === "excludes" && [...c.rule.states, ...(c.rule.ours ?? [])].includes(state))
        out.push({ rule: "state_violation", detail: `${rec.funder} excludes ${state} (${c.citeKey})` });
      if (c.rule.kind === "only" && !c.rule.states.includes(state))
        out.push({ rule: "state_violation", detail: `${rec.funder} ${c.product ?? ""} is offered in ${c.rule.states.length} states and ${state} is not one (${c.source ?? c.citeKey})`.replace(/\s+/g, " ") });
    }
  }
  return out;
}
