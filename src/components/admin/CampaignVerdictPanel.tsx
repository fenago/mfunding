// "What's working / what's not" — one verdict card per campaign on the
// Campaign Scorecard. DETERMINISTIC from the campaign_scorecard RPC row: no AI,
// nothing invented. Every projection is labelled projected; a stage with no
// denominator prints "—", never 0%. Read-only.
import { STAGES, TRANSITIONS, conversion, type ScorecardRow, type StageKey } from "@/services/scorecardService";
import { CAMPAIGN_TYPE_META } from "@/services/campaignTypes";

// Owner's benchmark (CLAUDE.md): cost per FUNDED deal < $1,500.
const TARGET_CPF = 1500;
const KILL_CPF = 4000;
// Planning fund rate (submissions → funded) used only while nothing has funded.
const PLAN_FUND_RATE = 0.39;
// ~8 points × $50K average deal.
const REV_PER_FUNDED = 4000;

type Verdict = "keep" | "fix" | "kill" | "no_cost" | "too_early" | "not_started";

const VERDICT_META: Record<Verdict, { label: string; badge: string; ring: string }> = {
  keep: { label: "KEEP / SCALE", badge: "bg-green-600 text-white", ring: "border-green-300 dark:border-green-800" },
  fix: { label: "FIX", badge: "bg-amber-500 text-white", ring: "border-amber-300 dark:border-amber-700" },
  kill: { label: "KILL", badge: "bg-red-600 text-white", ring: "border-red-300 dark:border-red-800" },
  no_cost: { label: "NO COST ENTERED", badge: "bg-gray-400 text-white dark:bg-gray-600", ring: "border-gray-200 dark:border-gray-700" },
  too_early: { label: "TOO EARLY", badge: "bg-gray-400 text-white dark:bg-gray-600", ring: "border-gray-200 dark:border-gray-700" },
  not_started: { label: "NOT STARTED", badge: "bg-gray-300 text-gray-700 dark:bg-gray-700 dark:text-gray-300", ring: "border-gray-200 dark:border-gray-700" },
};

const ORDER: Verdict[] = ["keep", "fix", "kill", "no_cost", "too_early", "not_started"];

/** What a leak at each transition usually means. Keyed by the transition's `to` stage. */
const LEAK_HINT: Record<StageKey, string> = {
  leads: "",
  qualified: "the list/source is sending merchants outside the funder box",
  applications: "setters aren't getting the app sent on the call",
  signed: "follow-up / signing friction after the app goes out",
  signed_with_statements: "statement chasing — signed files stall waiting on bank statements",
  submitted: "files aren't funder-ready after underwriting — see Product Fit",
  funded: "funder declines or no answer",
};

const money = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const nameOf = (r: ScorecardRow) => r.code ?? (r.campaign_id ? r.name : "Unattributed");
const keyOf = (r: ScorecardRow) => r.campaign_id ?? "none";

interface Leak { idx: number; rate: number }
interface Assessment {
  row: ScorecardRow;
  verdict: Verdict;
  /** cost per funded deal — observed when funded > 0, else projected from submissions */
  cpf: number | null;
  cpfObserved: boolean;
  leak: Leak | null;
  reasons: React.ReactNode[];
}

/** Lowest stage-to-stage conversion — same rule as the heatmap's red ring (first strict minimum). */
function findLeak(r: ScorecardRow): Leak | null {
  let best: Leak | null = null;
  TRANSITIONS.forEach((t, i) => {
    const c = conversion(r, t.from, t.to);
    if (c != null && (best == null || c < best.rate)) best = { idx: i, rate: c };
  });
  return best;
}

function assess(r: ScorecardRow): Assessment {
  const leak = findLeak(r);
  const base = { row: r, leak, cpf: null as number | null, cpfObserved: false };
  const cost = r.total_cost;
  const hasCost = r.cost_source !== "none" && cost > 0;

  if (r.leads === 0) {
    return { ...base, verdict: "not_started", reasons: [<>No leads recorded yet.</>] };
  }
  if (!hasCost) {
    return {
      ...base, verdict: "no_cost",
      reasons: [
        <><b>{r.leads}</b> leads · <b>{r.submitted}</b> submitted · <b>{r.funded}</b> funded</>,
        <>Verdict needs a cost — add cost lines in Campaign setup below.</>,
      ],
    };
  }
  if (r.leads < 20) {
    return {
      ...base, verdict: "too_early",
      reasons: [<>Only <b>{r.leads}</b> leads — judged at 20+.</>, <>Spent <b>{money(cost)}</b> so far.</>],
    };
  }

  const cpSub = r.submitted > 0 ? cost / r.submitted : null;
  const cpFile = r.signed_with_statements > 0 ? cost / r.signed_with_statements : null;
  const cpfObserved = r.funded > 0;
  const cpf = cpfObserved ? cost / r.funded : cpSub != null ? cpSub / PLAN_FUND_RATE : null;
  const revPer = cpfObserved && r.revenue > 0 ? r.revenue / r.funded : REV_PER_FUNDED;
  const a = { ...base, cpf, cpfObserved };

  const cpfLine = cpf != null && (
    <>
      <b>{money(cpf)}</b> {cpfObserved ? "observed" : "projected"} per funded deal vs <b>{money(TARGET_CPF)}</b> target
      {!cpfObserved && <span className="text-gray-400"> ({money(cpSub)}/submission ÷ {Math.round(PLAN_FUND_RATE * 100)}% fund rate — benchmark, not observed)</span>}
    </>
  );
  const profit = cpf != null ? revPer - cpf : null;
  const profitLine = profit != null && (
    <>
      {cpfObserved ? "Profit" : "Projected profit"} per funded deal:{" "}
      <b className={profit >= 0 ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}>{money(profit)}</b>
      <span className="text-gray-400"> ({money(revPer)} revenue{cpfObserved && r.revenue > 0 ? "" : " est."})</span>
    </>
  );
  const fileLine = cpFile != null ? <><b>{money(cpFile)}</b> per signed + statements file ({r.signed_with_statements} files)</> : null;

  if (cpf != null) {
    const verdict: Verdict = cpf <= TARGET_CPF ? "keep" : cpf <= KILL_CPF ? "fix" : "kill";
    return { ...a, verdict, reasons: [cpfLine, profitLine, fileLine].filter(Boolean) as React.ReactNode[] };
  }
  // Nothing submitted and nothing funded from here on.
  if (r.signed_with_statements >= 1 && r.leads < 100) {
    return {
      ...a, verdict: "fix",
      reasons: [
        <><b>{r.signed_with_statements}</b> signed + statements file(s) but <b>0 submitted</b> — leaking at underwriting.</>,
        fileLine,
        <>Small sample (<b>{r.leads}</b> leads) — fix before judging.</>,
      ].filter(Boolean) as React.ReactNode[],
    };
  }
  if (r.leads >= 100) {
    return {
      ...a, verdict: "kill",
      reasons: [
        <><b>{r.leads}</b> leads, <b>{money(cost)}</b> spent, <b>0 submitted</b>.</>,
        fileLine ?? <>No signed + statements file yet.</>,
      ],
    };
  }
  if (r.leads >= 50) {
    return {
      ...a, verdict: "kill",
      reasons: [<><b>{r.leads}</b> leads, <b>{money(cost)}</b> spent, <b>0 signed + statements</b> files.</>],
    };
  }
  return {
    ...a, verdict: "too_early",
    reasons: [<><b>{r.leads}</b> leads, nothing signed with statements yet — judged at 50+.</>, <>Spent <b>{money(cost)}</b> so far.</>],
  };
}

export default function CampaignVerdictPanel({ rows }: { rows: ScorecardRow[] }) {
  const items = rows.map(assess).sort((x, y) => {
    const d = ORDER.indexOf(x.verdict) - ORDER.indexOf(y.verdict);
    return d !== 0 ? d : y.row.leads - x.row.leads;
  });

  // Portfolio headline
  const ranked = items.filter((i) => i.cpf != null && i.verdict !== "too_early").sort((a, b) => a.cpf! - b.cpf!);
  const best = ranked[0];
  const worst = ranked.length > 1 ? ranked[ranked.length - 1] : null;
  const leakCounts = new Map<number, number>();
  items.forEach((i) => { if (i.leak && i.row.leads > 0) leakCounts.set(i.leak.idx, (leakCounts.get(i.leak.idx) ?? 0) + 1); });
  const topCount = Math.max(0, ...leakCounts.values());
  const topLeaks = [...leakCounts.entries()].filter(([, n]) => n === topCount && n > 0).map(([idx]) => idx).sort((a, b) => a - b);
  const noSubmissionWithCost = items.filter((i) => i.verdict === "kill" && i.cpf == null).length;

  return (
    <section className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
      <div className="mb-3">
        <h2 className="text-sm font-bold text-gray-900 dark:text-white">What's working / what's not</h2>
        <p className="text-[11px] text-gray-400">
          Every campaign, regardless of the selection above. Target: cost per funded deal under <b>{money(TARGET_CPF)}</b>. Rule-based — same numbers as the scorecard, nothing estimated by AI.
        </p>
      </div>

      {/* Portfolio headline */}
      <div className="flex flex-wrap items-center gap-1.5 mb-4 text-[11px]">
        {best ? (
          <span className="px-2 py-1 rounded-full bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200">
            Best: <b>{nameOf(best.row)}</b> · <b>{money(best.cpf)}</b> {best.cpfObserved ? "observed" : "projected"} / funded
          </span>
        ) : (
          <span className="px-2 py-1 rounded-full bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300">No campaign has a submission yet — nothing to rank on cost per funded</span>
        )}
        {worst && (
          <span className="px-2 py-1 rounded-full bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200">
            Worst ranked: <b>{nameOf(worst.row)}</b> · <b>{money(worst.cpf)}</b> {worst.cpfObserved ? "observed" : "projected"} / funded
          </span>
        )}
        {noSubmissionWithCost > 0 && (
          <span className="px-2 py-1 rounded-full bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200">
            <b>{noSubmissionWithCost}</b> paid campaign{noSubmissionWithCost > 1 ? "s" : ""} with <b>0 submitted</b>
          </span>
        )}
        {topLeaks.length > 0 && (
          <span className="px-2 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
            Most common leak{topLeaks.length > 1 ? " (tie)" : ""}: <b>{topLeaks.map((i) => TRANSITIONS[i].label).join(" / ")}</b> ({topCount} of {items.filter((i) => i.leak && i.row.leads > 0).length} campaigns{topLeaks.length > 1 ? " each" : ""})
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {items.map((a) => <VerdictCard key={keyOf(a.row)} a={a} />)}
      </div>
      <p className="text-[10px] text-gray-400 mt-2">
        KEEP ≤ {money(TARGET_CPF)} per funded · FIX {money(TARGET_CPF)}–{money(KILL_CPF)} · KILL &gt; {money(KILL_CPF)}, or 50+ leads with no signed + statements file, or 100+ leads with nothing submitted.
        While nothing has funded, cost per funded is PROJECTED as cost per submission ÷ {Math.round(PLAN_FUND_RATE * 100)}% (planning fund rate — benchmark, not observed). Revenue per funded ≈ {money(REV_PER_FUNDED)} (8 pts × $50K) until real funded revenue exists.
      </p>
    </section>
  );
}

function VerdictCard({ a }: { a: Assessment }) {
  const m = VERDICT_META[a.verdict];
  const r = a.row;
  const grey = a.verdict === "not_started";
  return (
    <div className={`rounded-xl border-2 ${m.ring} p-3 bg-white dark:bg-gray-900/40`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-bold text-gray-900 dark:text-white truncate" title={r.name}>{nameOf(r)}</div>
          <div className="text-[10px] text-gray-400 truncate">{r.name}</div>
          {(r.campaign_type || r.worked_by) && (
            <div className="flex flex-wrap gap-1 mt-0.5">
              {r.campaign_type && CAMPAIGN_TYPE_META[r.campaign_type] && (
                <span className={`text-[9px] px-1 rounded font-semibold ${CAMPAIGN_TYPE_META[r.campaign_type].chip}`} title={CAMPAIGN_TYPE_META[r.campaign_type].label}>
                  {CAMPAIGN_TYPE_META[r.campaign_type].label}
                </span>
              )}
              {r.worked_by && <span className="text-[9px] px-1 rounded bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300">{r.worked_by}</span>}
            </div>
          )}
        </div>
        <span className={`shrink-0 px-2.5 py-1 rounded-lg text-xs font-extrabold tracking-wide ${m.badge}`}>{m.label}</span>
      </div>

      {!grey && <MiniFunnel r={r} leak={a.leak} />}

      {a.leak && !grey && (
        <div className="mt-1.5 text-[11px] text-red-700 dark:text-red-300">
          <b>Leak: {TRANSITIONS[a.leak.idx].label} ({pct(a.leak.rate)})</b>
          <span className="text-gray-500 dark:text-gray-400"> — usually {LEAK_HINT[TRANSITIONS[a.leak.idx].to]}</span>
        </div>
      )}

      <ul className="mt-2 space-y-0.5 text-[11px] text-gray-700 dark:text-gray-300 list-disc pl-4">
        {a.reasons.map((x, i) => <li key={i}>{x}</li>)}
      </ul>
    </div>
  );
}

/** Seven stage bars (log-scaled so a 5 is still visible next to a 200), leak gap in red. */
function MiniFunnel({ r, leak }: { r: ScorecardRow; leak: Leak | null }) {
  const max = Math.max(r.leads, 1);
  const h = (v: number) => (v > 0 ? 6 + (34 * Math.log(v + 1)) / Math.log(max + 1) : 2);
  return (
    <div className="mt-2 flex items-end gap-0.5">
      {STAGES.map((s, i) => {
        const v = r[s.key] as number;
        const t = i > 0 ? TRANSITIONS[i - 1] : null;
        const isLeak = leak != null && i - 1 === leak.idx;
        const conv = t ? conversion(r, t.from, t.to) : null;
        return (
          <div key={s.key} className="flex items-end gap-0.5 flex-1 min-w-0">
            {t && (
              <div className={`text-[9px] leading-none pb-3 w-6 text-center shrink-0 ${isLeak ? "text-red-600 dark:text-red-400 font-bold" : "text-gray-400"}`}
                title={`${t.label}: ${pct(conv)}`}>
                {isLeak ? "▼" : "›"}<br />{pct(conv)}
              </div>
            )}
            <div className="flex-1 min-w-0 flex flex-col items-center" title={`${s.label}: ${v}`}>
              <div className={`w-full rounded-sm ${isLeak ? "bg-red-500" : s.key === "funded" && v > 0 ? "bg-green-600" : "bg-blue-500 dark:bg-blue-400"}`} style={{ height: h(v) }} />
              <div className="text-[10px] font-semibold tabular-nums text-gray-800 dark:text-gray-100 leading-tight">{v}</div>
              <div className="text-[8px] text-gray-400 leading-tight truncate w-full text-center">{s.label.replace("Signed + statements", "Sig+stmt").replace("Applications", "Apps").replace("Qualified", "Qual").replace("Submitted", "Sub")}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
