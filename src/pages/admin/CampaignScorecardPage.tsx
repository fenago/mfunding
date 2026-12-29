// Campaign Scorecard — /admin/scorecard (admin + super_admin).
//
// The owner's single pane of glass: every lead channel judged against ONE
// funnel (Leads → Qualified → Applications → Signed → Signed + statements →
// Submitted → Funded), with cost per lead and PROFIT per lead as the headline.
//
// Every number comes from the `campaign_scorecard` RPC (migration
// 20261229a_campaign_scorecard.sql). Stages are recorded EVENTS — "signed" is a
// signature row in ghl_doc_completions, "statements" is a bank-statement FILE —
// never a status flag. Unknown qualification (no revenue / time-in-business on
// file) is its own bucket, never counted as "not qualified". When a read fails
// the section says "can't read" instead of drawing zeros.
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { useUserProfile } from "@/context/UserProfileContext";
import CampaignVerdictPanel from "@/components/admin/CampaignVerdictPanel";
import {
  CHANNEL_META, SELECTABLE_CHANNELS, listCampaigns, saveCampaign,
  type Campaign, type CampaignChannel, type CampaignStatus, type ServicingMode, STATUSES,
} from "@/services/campaignService";
import {
  COST_KIND_LABEL, MODE_LABEL, STAGES, TRANSITIONS, conversion, deleteCampaignCost, getScorecard,
  getScorecardHealth, getScorecardRule, listCampaignCosts, saveCampaignCost, saveScorecardRule, sumRows, taggedLink,
  type CampaignCost, type CostKind, type ScorecardHealth, type ScorecardRow, type ScorecardRule,
} from "@/services/scorecardService";

// ── palette (one system across every chart) ─────────────────────────────────
const C = {
  good: "#16a34a",
  bad: "#dc2626",
  proj: "#86efac",
  projBad: "#fca5a5",
  cost: "#f97316",
  neutral: "#94a3b8",
  bar: "#2563eb",
  unknown: "#cbd5e1",
  mode: { broker: "#2563eb", co_broker: "#7c3aed", referral: "#0891b2" } as Record<ServicingMode, string>,
};

const money = (v: number | null | undefined, digits = 0) =>
  v == null || Number.isNaN(v) ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits });
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const label = (r: Pick<ScorecardRow, "code" | "campaign_id" | "name">) =>
  r.campaign_id === "__all__" ? "All selected" : r.code ?? (r.campaign_id ? r.name : "Unattributed");

type Preset = "all" | "30" | "90" | "ytd" | "custom";
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

export default function CampaignScorecardPage() {
  const { isSuperAdmin } = useUserProfile();
  const [preset, setPreset] = useState<Preset>("all");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [rows, setRows] = useState<ScorecardRow[] | null>(null);
  const [rowsErr, setRowsErr] = useState<string | null>(null);
  const [health, setHealth] = useState<ScorecardHealth | null>(null);
  const [healthErr, setHealthErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null); // key = campaign_id ?? "none"
  const [focus, setFocus] = useState<string>("__all__");
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (preset === "all") { setFrom(""); setTo(""); }
    else if (preset === "30") { setFrom(isoDaysAgo(30)); setTo(""); }
    else if (preset === "90") { setFrom(isoDaysAgo(90)); setTo(""); }
    else if (preset === "ytd") { setFrom(`${new Date().getFullYear()}-01-01`); setTo(""); }
  }, [preset]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const r = await getScorecard(from || null, to || null);
        if (cancelled) return;
        setRows(r);
        setRowsErr(null);
        setSelected((prev) => prev ?? new Set(r.filter((x) => x.leads > 0).map(keyOf)));
      } catch (e) {
        if (!cancelled) { setRows(null); setRowsErr(e instanceof Error ? e.message : String(e)); }
      }
      try {
        const h = await getScorecardHealth();
        if (!cancelled) { setHealth(h); setHealthErr(null); }
      } catch (e) {
        if (!cancelled) { setHealth(null); setHealthErr(e instanceof Error ? e.message : String(e)); }
      }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [from, to, reloadKey]);

  const visible = useMemo(() => (rows ?? []).filter((r) => selected?.has(keyOf(r))), [rows, selected]);
  const combined = useMemo(() => sumRows(visible), [visible]);
  const focusRow = focus === "__all__" ? combined : visible.find((r) => keyOf(r) === focus) ?? combined;

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-[1500px] mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Campaign Scorecard</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Every campaign, one funnel. Headline: <b>cost per lead</b> and <b>profit per lead</b>.{" "}
            <Link to="/admin/campaigns" className="text-blue-600 hover:underline">Campaigns →</Link>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {(["all", "30", "90", "ytd", "custom"] as Preset[]).map((p) => (
            <button key={p} onClick={() => setPreset(p)}
              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${preset === p ? "bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900" : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300"}`}>
              {p === "all" ? "All time" : p === "ytd" ? "YTD" : p === "custom" ? "Custom" : `Last ${p}d`}
            </button>
          ))}
          {preset === "custom" && (
            <>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-xs" />
              <span className="text-gray-400">→</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-xs" />
            </>
          )}
        </div>
      </div>

      <HealthStrip health={health} err={healthErr} />

      {rowsErr ? (
        <CantRead what="the scorecard" err={rowsErr} />
      ) : !rows ? (
        <div className="text-sm text-gray-400 py-10 text-center">{loading ? "Loading scorecard…" : "—"}</div>
      ) : (
        <>
          {/* Campaign multi-select */}
          <div className="flex flex-wrap gap-1.5">
            {rows.map((r) => {
              const k = keyOf(r);
              const on = selected?.has(k);
              return (
                <button key={k}
                  onClick={() => setSelected((s) => { const n = new Set(s ?? []); if (n.has(k)) n.delete(k); else n.add(k); return n; })}
                  className={`px-2.5 py-1 rounded-full text-xs border ${on ? "bg-blue-600 text-white border-blue-600" : "border-gray-300 dark:border-gray-600 text-gray-500"}`}
                  title={r.name}>
                  {label(r)} <span className="opacity-70">· {r.leads}</span>
                </button>
              );
            })}
          </div>

          {visible.length === 0 ? (
            <div className="text-sm text-gray-400 py-10 text-center">Select at least one campaign.</div>
          ) : (
            <>
              <HeadlineStrip rows={visible} combined={combined} />
              <CampaignVerdictPanel rows={rows} />
              <div className="grid grid-cols-1 xl:grid-cols-5 gap-5">
                <Card className="xl:col-span-2" title="Funnel" right={
                  <select value={focus} onChange={(e) => setFocus(e.target.value)} className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900">
                    <option value="__all__">All selected combined</option>
                    {visible.map((r) => <option key={keyOf(r)} value={keyOf(r)}>{label(r)} — {r.name}</option>)}
                  </select>
                }>
                  <Funnel r={focusRow} />
                </Card>
                <Card className="xl:col-span-3" title="Who wins each stage" subtitle="Stage-to-stage conversion, then cost and profit per campaign. ★ best in column · red ring = that campaign's weakest stage">
                  <Heatmap rows={visible} />
                </Card>
              </div>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                <Card title="Revenue vs cost" subtitle="Actual revenue (green) and projected revenue (light) against total cost">
                  <RevenueVsCost rows={visible} />
                </Card>
                <Card title="Servicing-mode mix" subtitle="Broker 100% · Co-broker 50% · Referral 25% of the fee">
                  <ModeMix rows={visible} />
                </Card>
              </div>
            </>
          )}
        </>
      )}

      <SetupPanel canWrite={isSuperAdmin} onChanged={() => setReloadKey((k) => k + 1)} />
      <RuleEditor canWrite={isSuperAdmin} onChanged={() => setReloadKey((k) => k + 1)} />
    </div>
  );
}

const keyOf = (r: ScorecardRow) => r.campaign_id ?? "none";

// ── building blocks ─────────────────────────────────────────────────────────
function Card({ title, subtitle, right, children, className = "" }: { title: string; subtitle?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 ${className}`}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-bold text-gray-900 dark:text-white">{title}</h2>
          {subtitle && <p className="text-[11px] text-gray-400">{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

function CantRead({ what, err }: { what: string; err: string }) {
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm text-amber-800 dark:text-amber-200">
      <b>Can't read {what}.</b> Nothing below is a zero — the read failed. <span className="opacity-70">({err})</span>
    </div>
  );
}

function HealthStrip({ health, err }: { health: ScorecardHealth | null; err: string | null }) {
  if (err) return <CantRead what="the evidence health check" err={err} />;
  if (!health) return null;
  const ageH = health.signature_sweep_at ? (Date.now() - new Date(health.signature_sweep_at).getTime()) / 36e5 : null;
  const stale = ageH == null || ageH > 3;
  const chip = (t: string, warn = false) => (
    <span className={`px-2 py-0.5 rounded-full ${warn ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300"}`}>{t}</span>
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      {chip(stale ? `⚠ Signatures last swept ${ageH == null ? "never" : `${Math.round(ageH)}h ago`} — signed counts may be behind` : `Signatures swept ${Math.max(0, Math.round(ageH! * 60))} min ago`, stale)}
      {health.unattributed_app_signatures > 0 && chip(`${health.unattributed_app_signatures} signed application(s) not matched to any merchant — not counted`, true)}
      {health.phantom_application_sends > 0 && chip(`${health.phantom_application_sends} phantom app send(s) excluded`)}
      {health.statement_stamp_without_file > 0 && chip(`${health.statement_stamp_without_file} deal(s) stamped "statements" with no file — not counted`, true)}
      {health.signed_long_before_deal > 0 && chip(`${health.signed_long_before_deal} signature(s) predate the deal by 7+ days — not credited`)}
      {health.duplicate_deals_excluded > 0 && chip(`${health.duplicate_deals_excluded} duplicate deals excluded`)}
    </div>
  );
}

// ── Headline: CPL + profit per lead ─────────────────────────────────────────
function HeadlineStrip({ rows, combined }: { rows: ScorecardRow[]; combined: ScorecardRow }) {
  const costed = rows.filter((r) => r.cost_source !== "none" && r.leads > 0);
  const uncosted = rows.filter((r) => r.cost_source === "none" && r.leads > 0);
  const data = rows.filter((r) => r.leads > 0).map((r) => ({
    name: label(r),
    full: r.name,
    cpl: r.cost_source === "none" ? null : r.cost_per_lead,
    cpql: r.cost_source === "none" ? null : r.cost_per_qualified_lead,
    ppl: r.cost_source === "none" && r.revenue === 0 ? null : r.profit_per_lead,
    proj: r.funded > 0 ? null : r.projected_profit_per_lead,
    src: r.cost_source,
    basis: r.projection_basis,
  }));
  const anyFunded = rows.some((r) => r.funded > 0);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-2 grid grid-cols-2 lg:grid-cols-1 gap-3">
        <BigStat label="Cost per lead" value={money(combined.cost_per_lead, 2)} sub={`${money(combined.total_cost)} ÷ ${combined.leads} leads${uncosted.length ? ` · ${uncosted.length} with no cost recorded` : ""}`} />
        <BigStat label="Profit per lead" value={money(combined.profit_per_lead, 2)} tone={combined.profit_per_lead == null ? undefined : combined.profit_per_lead >= 0 ? "good" : "bad"}
          sub={anyFunded ? "actual" : "actual — nothing funded yet"} />
        <BigStat label="Projected profit / lead" value={money(combined.projected_profit_per_lead, 2)} tone={combined.projected_profit_per_lead == null ? undefined : combined.projected_profit_per_lead >= 0 ? "good" : "bad"} sub="PROJECTED — see basis on hover" muted />
        <BigStat label="Cost per qualified lead" value={money(combined.cost_per_qualified_lead, 2)} sub={`${combined.qualified} qualified`} />
      </div>
      <Card className="lg:col-span-5" title="Cost per lead" subtitle={uncosted.length ? `No cost recorded: ${uncosted.map(label).join(", ")} — add cost lines below` : "Total cost ÷ leads"}>
        <ResponsiveContainer width="100%" height={230}>
          <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e5e7eb" />
            <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={45} />
            <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `$${v}`} width={45} />
            <Tooltip formatter={(v, n) => [money(Number(v), 2), n === "cpl" ? "Cost / lead" : "Cost / qualified lead"]} labelFormatter={(l, p) => (p?.[0]?.payload?.full as string) ?? l} />
            <Legend formatter={(v) => (v === "cpl" ? "Cost / lead" : "Cost / qualified lead")} wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="cpl" fill={C.cost} radius={[4, 4, 0, 0]} />
            <Bar dataKey="cpql" fill="#fdba74" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
        {costed.some((r) => r.cost_source === "campaign_spent") && (
          <p className="text-[10px] text-gray-400 mt-1">Cost from the campaign's all-time <i>spent</i> field (no itemised cost lines yet): {costed.filter((r) => r.cost_source === "campaign_spent").map(label).join(", ")}.</p>
        )}
      </Card>
      <Card className="lg:col-span-5" title="Profit per lead" subtitle="(revenue − cost) ÷ leads. Solid = actual · pale = projected (no funded deals yet)">
        <ResponsiveContainer width="100%" height={230}>
          <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e5e7eb" />
            <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={45} />
            <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `$${v}`} width={50} />
            <ReferenceLine y={0} stroke="#64748b" />
            <Tooltip
              formatter={(v, n, p) => [money(Number(v), 2), n === "ppl" ? "Actual profit / lead" : `PROJECTED — ${(p?.payload as { basis: string })?.basis}`]}
              labelFormatter={(l, p) => (p?.[0]?.payload?.full as string) ?? l} />
            <Legend formatter={(v) => (v === "ppl" ? "Actual" : "Projected")} wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="ppl" fill={C.good} radius={[4, 4, 0, 0]}>
              {data.map((d, i) => <Cell key={i} fill={(d.ppl ?? 0) >= 0 ? C.good : C.bad} />)}
            </Bar>
            <Bar dataKey="proj" fill={C.proj} radius={[4, 4, 0, 0]}>
              {data.map((d, i) => <Cell key={i} fill={(d.proj ?? 0) >= 0 ? C.proj : C.projBad} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </Card>
    </div>
  );
}

function BigStat({ label: l, value, sub, tone, muted }: { label: string; value: string; sub?: string; tone?: "good" | "bad"; muted?: boolean }) {
  const color = tone === "good" ? "text-green-600" : tone === "bad" ? "text-red-600" : "text-gray-900 dark:text-white";
  return (
    <div className={`rounded-2xl border border-gray-200 dark:border-gray-700 p-3 ${muted ? "bg-gray-50 dark:bg-gray-900/40 border-dashed" : "bg-white dark:bg-gray-800"}`}>
      <div className="text-[10px] uppercase tracking-wide text-gray-400 font-semibold">{l}</div>
      <div className={`text-xl font-bold ${color}`}>{value}</div>
      {sub && <div className="text-[10px] text-gray-400">{sub}</div>}
    </div>
  );
}

// ── Funnel ──────────────────────────────────────────────────────────────────
function Funnel({ r }: { r: ScorecardRow }) {
  const max = Math.max(r.leads, 1);
  // the biggest drop = the lowest conversion among transitions that have a denominator
  let worst: number | null = null;
  let worstIdx = -1;
  TRANSITIONS.forEach((t, i) => {
    const c = conversion(r, t.from, t.to);
    if (c != null && (worst == null || c < worst)) { worst = c; worstIdx = i; }
  });
  return (
    <div className="space-y-0.5">
      {STAGES.map((s, i) => {
        const v = r[s.key] as number;
        const w = Math.max((v / max) * 100, v > 0 ? 1.5 : 0);
        const t = i > 0 ? TRANSITIONS[i - 1] : null;
        const conv = t ? conversion(r, t.from, t.to) : null;
        const isWorst = t && i - 1 === worstIdx;
        return (
          <div key={s.key}>
            {t && (
              <div className={`flex items-center gap-2 pl-2 text-[10px] ${isWorst ? "text-red-600 font-bold" : "text-gray-400"}`}>
                <span>↓ {pct(conv)}</span>
                {isWorst && <span className="px-1.5 rounded bg-red-100 dark:bg-red-900/40">biggest drop</span>}
                {s.key === "qualified" && r.unknown > 0 && <span>of known · {r.unknown} unknown not counted as "no"</span>}
                {s.key === "applications" && r.unknown > 0 && <span>of qualified + unknown</span>}
                {s.key === "submitted" && r.signed_with_statements > 0 && (
                  <span>· underwritten {r.underwritten}, UW found a product fit for {r.uw_fit}</span>
                )}
              </div>
            )}
            <div className="flex items-center gap-2">
              <div className="w-32 shrink-0 text-xs text-gray-600 dark:text-gray-300 text-right">{s.label}</div>
              <div className="flex-1 h-7 bg-gray-100 dark:bg-gray-700/50 rounded-md overflow-hidden flex">
                {s.key === "qualified" ? (
                  <>
                    <div style={{ width: `${(r.qualified / max) * 100}%`, background: C.good }} title={`Qualified ${r.qualified} (${r.qualified_unverified} on stated, not bank-verified, revenue)`} />
                    <div style={{ width: `${(r.unknown / max) * 100}%`, background: C.unknown, backgroundImage: "repeating-linear-gradient(45deg, transparent 0 4px, rgba(255,255,255,.6) 4px 8px)" }} title={`Unknown — can't tell yet: ${r.unknown}`} />
                    <div style={{ width: `${(r.unqualified / max) * 100}%`, background: "#fecaca" }} title={`Not qualified: ${r.unqualified}`} />
                  </>
                ) : (
                  <div style={{ width: `${w}%`, background: isWorst ? C.bad : s.key === "funded" ? C.good : C.bar }} />
                )}
              </div>
              <div className="w-24 shrink-0 text-xs font-semibold text-gray-900 dark:text-white tabular-nums">
                {v}
                {s.key === "qualified" && <span className="font-normal text-gray-400"> +{r.unknown}?</span>}
              </div>
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap gap-3 pt-2 text-[10px] text-gray-500">
        <span><i className="inline-block w-2.5 h-2.5 rounded-sm mr-1 align-middle" style={{ background: C.good }} />qualified (Bitty OR 1 West box)</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-sm mr-1 align-middle" style={{ background: C.unknown }} />unknown — can't tell yet</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-sm mr-1 align-middle" style={{ background: "#fecaca" }} />not qualified</span>
        <span>funded {money(r.funded_amount)} · revenue {money(r.revenue)}</span>
      </div>
    </div>
  );
}

// ── Heatmap ─────────────────────────────────────────────────────────────────
function heat(v: number | null): string {
  if (v == null) return "transparent";
  // sequential green: 0 → pale, 1 → deep
  const a = Math.min(1, Math.max(0, v));
  const light = 96 - a * 58;
  return `hsl(142 60% ${light}%)`;
}

function Heatmap({ rows }: { rows: ScorecardRow[] }) {
  const grid = rows.map((r) => TRANSITIONS.map((t) => conversion(r, t.from, t.to)));
  const best = TRANSITIONS.map((_, j) => {
    let b: number | null = null;
    grid.forEach((g) => { if (g[j] != null && (b == null || g[j]! > b)) b = g[j]; });
    return b;
  });
  const weakest = grid.map((g) => {
    let w: number | null = null; let idx = -1;
    g.forEach((v, j) => { if (v != null && (w == null || v < w)) { w = v; idx = j; } });
    return idx;
  });
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs border-separate" style={{ borderSpacing: 3 }}>
        <thead>
          <tr>
            <th className="text-left font-semibold text-gray-500 px-1">Campaign</th>
            {TRANSITIONS.map((t) => (
              <th key={t.to} className="font-semibold text-gray-500 px-1 text-center leading-tight" title={t.label}>
                <div className="text-[9px] text-gray-400">{STAGES.find((s) => s.key === t.from)?.label} →</div>{t.short}
              </th>
            ))}
            <th className="font-semibold text-gray-500 px-1 text-right leading-tight border-l border-gray-200 dark:border-gray-700 pl-2">Total<br />cost</th>
            <th className="font-semibold text-gray-500 px-1 text-right leading-tight">Cost /<br />lead</th>
            <th className="font-semibold text-gray-500 px-1 text-right leading-tight">Cost /<br />qualified</th>
            <th className="font-semibold text-gray-500 px-1 text-right leading-tight">Profit /<br />lead</th>
            <th className="font-semibold text-gray-500 px-1 text-left">Weakest stage</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={keyOf(r)}>
              <td className="px-1 py-1 whitespace-nowrap" title={r.name}>
                <div className="font-semibold text-gray-800 dark:text-gray-100">{label(r)}</div>
                <div className="text-[10px] text-gray-400">{r.leads} leads</div>
              </td>
              {grid[i].map((v, j) => {
                const isBest = v != null && best[j] != null && v === best[j] && v > 0 && rows.length > 1;
                const isWeak = weakest[i] === j;
                return (
                  <td key={j} className="text-center rounded-md tabular-nums px-1 py-1.5"
                    style={{ background: heat(v), outline: isWeak ? `2px solid ${C.bad}` : undefined, outlineOffset: -2 }}
                    title={`${TRANSITIONS[j].label}: ${pct(v)} (${r[TRANSITIONS[j].to]} of ${TRANSITIONS[j].from === "leads" ? r.qualified + r.unqualified + " known" : TRANSITIONS[j].from === "qualified" ? r.qualified + r.unknown + " qualified+unknown" : r[TRANSITIONS[j].from]})`}>
                    <span className={v != null && v > 0.6 ? "text-white font-semibold" : "text-gray-800 dark:text-gray-900"}>{v == null ? <span className="text-gray-300">—</span> : pct(v)}</span>
                    {isBest && <span className="ml-0.5 text-amber-500">★</span>}
                  </td>
                );
              })}
              {(() => {
                const noCost = r.cost_source === "none";
                const ppl = noCost && r.revenue === 0 ? null : r.profit_per_lead;
                const proj = r.funded > 0 ? null : r.projected_profit_per_lead;
                const na = <span className="text-gray-300" title="No cost recorded for this campaign — add cost lines below">no cost</span>;
                return (
                  <>
                    <td className="px-1 text-right tabular-nums whitespace-nowrap border-l border-gray-200 dark:border-gray-700 pl-2 text-gray-700 dark:text-gray-200">{noCost ? na : money(r.total_cost)}</td>
                    <td className="px-1 text-right tabular-nums whitespace-nowrap font-semibold text-gray-800 dark:text-gray-100">{noCost ? na : money(r.cost_per_lead, 2)}</td>
                    <td className="px-1 text-right tabular-nums whitespace-nowrap text-gray-700 dark:text-gray-200">{noCost ? na : money(r.cost_per_qualified_lead, 2)}</td>
                    <td className="px-1 text-right tabular-nums whitespace-nowrap" title={proj != null ? `Projected ${money(proj, 2)}/lead — ${r.projection_basis ?? "benchmark, not observed"}` : undefined}>
                      <div className={`font-semibold ${ppl == null ? "text-gray-300" : ppl >= 0 ? "text-green-600" : "text-red-600"}`}>{ppl == null ? "—" : money(ppl, 2)}</div>
                      {proj != null && <div className="text-[10px] text-gray-400">proj. {money(proj, 2)}</div>}
                    </td>
                  </>
                );
              })()}
              <td className="px-1 text-[11px] whitespace-nowrap">
                {weakest[i] >= 0 ? <span className="text-red-600 font-semibold">{TRANSITIONS[weakest[i]].label}</span> : <span className="text-gray-400">not enough data</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[10px] text-gray-400 mt-1">— = nobody reached the earlier stage (no denominator), not 0%. Leads → Qualified is measured over leads with a known verdict; Qualified → Applications over qualified + unknown.</p>
    </div>
  );
}

// ── Revenue vs cost ─────────────────────────────────────────────────────────
function RevenueVsCost({ rows }: { rows: ScorecardRow[] }) {
  const data = rows.filter((r) => r.leads > 0).map((r) => ({
    name: label(r), full: r.name,
    cost: r.total_cost, revenue: r.revenue, projected: r.funded > 0 ? 0 : r.projected_revenue ?? 0,
  }));
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e5e7eb" />
        <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={45} />
        <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `$${Math.round(v / 1000)}k`} width={45} />
        <Tooltip formatter={(v, n) => [money(Number(v)), n === "cost" ? "Total cost" : n === "revenue" ? "Actual revenue" : "Projected revenue"]} labelFormatter={(l, p) => (p?.[0]?.payload?.full as string) ?? l} />
        <Legend formatter={(v) => (v === "cost" ? "Cost" : v === "revenue" ? "Revenue (actual)" : "Revenue (projected)")} wrapperStyle={{ fontSize: 11 }} />
        <Bar dataKey="cost" fill={C.cost} radius={[4, 4, 0, 0]} />
        <Bar dataKey="revenue" stackId="rev" fill={C.good} />
        <Bar dataKey="projected" stackId="rev" fill={C.proj} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

// ── Mode mix ────────────────────────────────────────────────────────────────
function ModeMix({ rows }: { rows: ScorecardRow[] }) {
  const anyRev = rows.some((r) => r.revenue > 0);
  const metric = anyRev ? "revenue" : "leads";
  const data = rows.filter((r) => r.leads > 0).map((r) => ({
    name: label(r), full: r.name,
    broker: r.mode_mix.broker?.[metric] ?? 0,
    co_broker: r.mode_mix.co_broker?.[metric] ?? 0,
    referral: r.mode_mix.referral?.[metric] ?? 0,
  }));
  return (
    <>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, left: 4, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e5e7eb" />
          <XAxis type="number" tick={{ fontSize: 10 }} tickFormatter={(v) => (anyRev ? `$${v}` : String(v))} />
          <YAxis type="category" dataKey="name" tick={{ fontSize: 10 }} width={110} />
          <Tooltip formatter={(v, n) => [anyRev ? money(Number(v)) : `${v} leads`, MODE_LABEL[String(n) as ServicingMode]]} labelFormatter={(l, p) => (p?.[0]?.payload?.full as string) ?? l} />
          <Legend formatter={(v) => MODE_LABEL[v as ServicingMode]} wrapperStyle={{ fontSize: 11 }} />
          {(["broker", "co_broker", "referral"] as ServicingMode[]).map((m) => <Bar key={m} dataKey={m} stackId="m" fill={C.mode[m]} />)}
        </BarChart>
      </ResponsiveContainer>
      <p className="text-[10px] text-gray-400">{anyRev ? "Revenue by servicing mode." : "Nothing funded yet, so this shows LEADS by servicing mode (revenue mix appears once deals fund)."} Per-deal overrides (deals.servicing_mode_override) move a deal into its own mode.</p>
    </>
  );
}

// ── Setup panel: campaigns, UTMs, attribution, cost lines ───────────────────
const inputCls = "mt-0.5 w-full px-2 py-1.5 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 disabled:opacity-60";

type Form = {
  name: string; channel: CampaignChannel; partner: string; status: CampaignStatus; servicing_mode: ServicingMode; points: string;
  utm_source: string; utm_medium: string; utm_campaign: string; utm_content: string; attribution_tag: string; spent: string;
  start_date: string; end_date: string;
};
const blankForm: Form = {
  name: "", channel: "email", partner: "House", status: "planned", servicing_mode: "broker", points: "8",
  utm_source: "", utm_medium: "", utm_campaign: "", utm_content: "", attribution_tag: "", spent: "0", start_date: "", end_date: "",
};
const formOf = (c: Campaign): Form => ({
  name: c.name, channel: c.channel, partner: c.partner ?? "", status: c.status, servicing_mode: c.servicing_mode ?? "broker",
  points: String(c.points ?? 8), utm_source: c.utm_source ?? "", utm_medium: c.utm_medium ?? "", utm_campaign: c.utm_campaign ?? "",
  utm_content: c.utm_content ?? "", attribution_tag: c.attribution_tag ?? "", spent: String(c.spent ?? 0),
  start_date: c.start_date ?? "", end_date: c.end_date ?? "",
});

function SetupPanel({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [costs, setCosts] = useState<CampaignCost[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<Form>(blankForm);
  const [baseUrl, setBaseUrl] = useState("https://mfunding.net/apply");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState(true);

  async function load() {
    try {
      const [cs, cc] = await Promise.all([listCampaigns(), listCampaignCosts()]);
      setCampaigns(cs); setCosts(cc); setErr(null);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (sel === "new") setForm(blankForm);
    else if (sel && campaigns) { const c = campaigns.find((x) => x.id === sel); if (c) setForm(formOf(c)); }
  }, [sel, campaigns]);

  const current = sel && sel !== "new" ? campaigns?.find((c) => c.id === sel) ?? null : null;
  const myCosts = (costs ?? []).filter((c) => c.campaign_id === sel);
  const link = taggedLink(baseUrl, { source: form.utm_source, medium: form.utm_medium, campaign: form.utm_campaign, content: form.utm_content });
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    setSaving(true); setMsg(null);
    try {
      const pts = Number(form.points);
      if (!Number.isFinite(pts) || pts < 0 || pts > 30) throw new Error("Points must be between 0 and 30");
      const payload = {
        name: form.name.trim(), partner: form.partner.trim() || "House", status: form.status,
        servicing_mode: form.servicing_mode, points: pts,
        utm_source: form.utm_source.trim() || null, utm_medium: form.utm_medium.trim() || null,
        utm_campaign: form.utm_campaign.trim() || null, utm_content: form.utm_content.trim() || null,
        attribution_tag: form.attribution_tag.trim() || null, spent: Number(form.spent || 0),
        start_date: form.start_date || null, end_date: form.end_date || null,
      };
      if (!payload.name) throw new Error("Name is required");
      if (sel === "new") {
        const c = await saveCampaign(null, { ...payload, channel: form.channel, budget: 0, setup_checklist: [] });
        setSel(c.id);
        setMsg(`Created ${c.code ?? c.name}`);
      } else if (sel) {
        await saveCampaign(sel, payload);
        setMsg("Saved");
      }
      await load(); onChanged();
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }

  return (
    <Card title="Campaign setup" subtitle="Channel, partner, servicing mode, points, UTMs, attribution tag and itemised costs"
      right={<button onClick={() => setOpen((o) => !o)} className="text-xs text-blue-600">{open ? "Hide" : "Show"}</button>}>
      {!open ? null : err ? <CantRead what="campaigns / cost lines" err={err} /> : !campaigns ? <div className="text-xs text-gray-400">Loading…</div> : (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
          <div className="space-y-1 max-h-[520px] overflow-y-auto">
            {canWrite && (
              <button onClick={() => setSel("new")} className={`w-full text-left px-2 py-1.5 rounded-md text-xs font-semibold border border-dashed ${sel === "new" ? "border-blue-500 text-blue-600" : "border-gray-300 text-gray-500"}`}>
                + New campaign
              </button>
            )}
            {campaigns.map((c) => {
              const meta = CHANNEL_META[c.channel] ?? CHANNEL_META.other;
              return (
                <button key={c.id} onClick={() => setSel(c.id)}
                  className={`w-full text-left px-2 py-1.5 rounded-md text-xs ${sel === c.id ? "bg-blue-50 dark:bg-blue-900/30 ring-1 ring-blue-400" : "hover:bg-gray-50 dark:hover:bg-gray-700/40"}`}>
                  <div className="flex items-center gap-1.5">
                    <span className={`text-[9px] px-1 rounded ${meta.chip}`}>{meta.short}</span>
                    <span className="font-semibold text-gray-800 dark:text-gray-100">{c.code ?? "—"}</span>
                  </div>
                  <div className="text-[10px] text-gray-500 truncate">{c.name}</div>
                </button>
              );
            })}
            <Link to="/admin/campaigns" className="block text-[10px] text-blue-600 pt-1">Synergy purchase wizard &amp; dial setup → Campaigns</Link>
          </div>

          {!sel ? (
            <div className="lg:col-span-3 text-xs text-gray-400 flex items-center justify-center">Pick a campaign to edit its setup and costs.</div>
          ) : (
            <div className="lg:col-span-3 space-y-4">
              {!canWrite && <div className="text-[11px] text-amber-700 bg-amber-50 dark:bg-amber-900/20 rounded px-2 py-1">Read-only — only a super admin can change campaigns and costs (same rule as the Campaigns page).</div>}
              <fieldset disabled={!canWrite} className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <label className="col-span-2 text-[11px] text-gray-500">Name<input className={inputCls} value={form.name} onChange={set("name")} /></label>
                <label className="text-[11px] text-gray-500">Channel
                  <select className={inputCls} value={form.channel} onChange={set("channel")} disabled={sel !== "new"}>
                    {SELECTABLE_CHANNELS.map((ch) => <option key={ch} value={ch}>{CHANNEL_META[ch]?.label ?? ch}</option>)}
                    {!SELECTABLE_CHANNELS.includes(form.channel) && <option value={form.channel}>{CHANNEL_META[form.channel]?.label ?? form.channel}</option>}
                  </select>
                </label>
                <label className="text-[11px] text-gray-500">Partner<input className={inputCls} value={form.partner} onChange={set("partner")} /></label>
                <label className="text-[11px] text-gray-500">Status
                  <select className={inputCls} value={form.status} onChange={set("status")}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                </label>
                <label className="text-[11px] text-gray-500">Servicing mode
                  <select className={inputCls} value={form.servicing_mode} onChange={set("servicing_mode")}>
                    <option value="broker">Broker (100% of fee)</option>
                    <option value="co_broker">Co-broker (50%)</option>
                    <option value="referral">Referral (25%)</option>
                  </select>
                </label>
                <label className="text-[11px] text-gray-500">Points<input type="number" step="0.25" className={inputCls} value={form.points} onChange={set("points")} /></label>
                <label className="text-[11px] text-gray-500" title="Used only when the campaign has no cost lines">Spent (fallback)<input type="number" className={inputCls} value={form.spent} onChange={set("spent")} /></label>
                <label className="text-[11px] text-gray-500">Start<input type="date" className={inputCls} value={form.start_date} onChange={set("start_date")} /></label>
                <label className="text-[11px] text-gray-500">End<input type="date" className={inputCls} value={form.end_date} onChange={set("end_date")} /></label>
                <label className="col-span-2 text-[11px] text-gray-500">Attribution tag (GHL tag that marks a lead as this campaign's)<input className={inputCls} value={form.attribution_tag} onChange={set("attribution_tag")} placeholder="e.g. cmp-instantly-micro-jan" /></label>
              </fieldset>
              <p className="text-[10px] text-gray-400">Points default 8. <b>Bitty pays a buy/sell spread, not points</b> — for a Bitty-funded deal set the spread-equivalent on the deal (points_override) rather than assuming 8.</p>

              <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3 space-y-2">
                <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">UTMs &amp; tagged link</div>
                <fieldset disabled={!canWrite} className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <label className="text-[11px] text-gray-500">utm_source<input className={inputCls} value={form.utm_source} onChange={set("utm_source")} placeholder="instantly" /></label>
                  <label className="text-[11px] text-gray-500">utm_medium<input className={inputCls} value={form.utm_medium} onChange={set("utm_medium")} placeholder="email" /></label>
                  <label className="text-[11px] text-gray-500">utm_campaign<input className={inputCls} value={form.utm_campaign} onChange={set("utm_campaign")} placeholder={current?.code?.toLowerCase() ?? "campaign-code"} /></label>
                  <label className="text-[11px] text-gray-500">utm_content<input className={inputCls} value={form.utm_content} onChange={set("utm_content")} placeholder="variant-a" /></label>
                </fieldset>
                <label className="block text-[11px] text-gray-500">Landing URL<input className={inputCls} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></label>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-[11px] bg-gray-50 dark:bg-gray-900 rounded px-2 py-1.5 break-all text-gray-700 dark:text-gray-300">{link || "enter a valid URL"}</code>
                  {link && <button onClick={() => navigator.clipboard?.writeText(link)} className="text-[11px] px-2 py-1 rounded border border-gray-300 dark:border-gray-600">Copy</button>}
                </div>
                <p className="text-[10px] text-gray-400">UTMs are stored on the campaign. They are NOT yet captured from GHL form submissions onto deals — attribution today is deals.campaign_id set at intake.</p>
              </div>

              {canWrite && (
                <div className="flex items-center gap-2">
                  <button onClick={save} disabled={saving} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold disabled:opacity-50">{saving ? "Saving…" : sel === "new" ? "Create campaign" : "Save campaign"}</button>
                  {msg && <span className="text-[11px] text-gray-500">{msg}</span>}
                </div>
              )}

              {sel !== "new" && current && (
                <CostLines campaign={current} lines={myCosts} canWrite={canWrite} onChanged={async () => { await load(); onChanged(); }} />
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

type CostDraft = { kind: CostKind; description: string; quantity: string; unit: string; unit_cost: string; amount: string; incurred_on: string; period_end: string };
const blankCost = (): CostDraft => ({ kind: "per_lead", description: "", quantity: "", unit: "lead", unit_cost: "", amount: "", incurred_on: new Date().toISOString().slice(0, 10), period_end: "" });

function CostLines({ campaign, lines, canWrite, onChanged }: { campaign: Campaign; lines: CampaignCost[]; canWrite: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<CostDraft>(blankCost());
  const [armed, setArmed] = useState<string | null>(null); // two-step delete
  const [err, setErr] = useState<string | null>(null);
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const autoAmount = Number(draft.quantity) * Number(draft.unit_cost);

  function startEdit(l: CampaignCost) {
    setEditing(l.id);
    setDraft({ kind: l.kind, description: l.description ?? "", quantity: l.quantity?.toString() ?? "", unit: l.unit ?? "", unit_cost: l.unit_cost?.toString() ?? "", amount: String(l.amount), incurred_on: l.incurred_on, period_end: l.period_end ?? "" });
  }
  async function commit() {
    setErr(null);
    try {
      const amount = draft.amount !== "" ? Number(draft.amount) : autoAmount;
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter an amount (or quantity × unit cost)");
      await saveCampaignCost(editing === "new" ? null : editing, {
        campaign_id: campaign.id, kind: draft.kind, description: draft.description.trim() || null, amount,
        quantity: draft.quantity === "" ? null : Number(draft.quantity), unit: draft.unit.trim() || null,
        unit_cost: draft.unit_cost === "" ? null : Number(draft.unit_cost), incurred_on: draft.incurred_on,
        period_end: draft.period_end || null,
      });
      setEditing(null); setDraft(blankCost()); onChanged();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  async function remove(id: string) {
    if (armed !== id) { setArmed(id); setTimeout(() => setArmed((a) => (a === id ? null : a)), 4000); return; }
    setErr(null);
    try { await deleteCampaignCost(id); setArmed(null); onChanged(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  const dc = (k: keyof CostDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDraft((d) => ({ ...d, [k]: e.target.value }));

  const editor = (
    <tr className="bg-blue-50/50 dark:bg-blue-900/10">
      <td className="p-1"><select className={inputCls} value={draft.kind} onChange={dc("kind")}>{(Object.keys(COST_KIND_LABEL) as CostKind[]).map((k) => <option key={k} value={k}>{COST_KIND_LABEL[k]}</option>)}</select></td>
      <td className="p-1"><input className={inputCls} value={draft.description} onChange={dc("description")} placeholder="e.g. Synergy 100 real-time leads" /></td>
      <td className="p-1"><div className="flex gap-1"><input className={inputCls} value={draft.quantity} onChange={dc("quantity")} placeholder="qty" /><input className={inputCls} value={draft.unit} onChange={dc("unit")} placeholder="unit" /></div></td>
      <td className="p-1"><input className={inputCls} value={draft.unit_cost} onChange={dc("unit_cost")} placeholder="$/unit" /></td>
      <td className="p-1"><input className={inputCls} value={draft.amount} onChange={dc("amount")} placeholder={Number.isFinite(autoAmount) && autoAmount > 0 ? String(autoAmount) : "$ total"} /></td>
      <td className="p-1"><div className="flex gap-1"><input type="date" className={inputCls} value={draft.incurred_on} onChange={dc("incurred_on")} /><input type="date" className={inputCls} value={draft.period_end} onChange={dc("period_end")} title="period end (optional)" /></div></td>
      <td className="p-1 whitespace-nowrap">
        <button onClick={commit} className="text-[11px] px-2 py-1 rounded bg-blue-600 text-white">Save</button>
        <button onClick={() => { setEditing(null); setDraft(blankCost()); }} className="text-[11px] px-2 py-1 text-gray-500">Cancel</button>
      </td>
    </tr>
  );

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
          Cost lines · {money(total)} {lines.length === 0 && <span className="font-normal text-gray-400">— none yet, so the scorecard uses this campaign's "spent" ({money(Number(campaign.spent ?? 0))})</span>}
        </div>
        {canWrite && editing == null && <button onClick={() => { setEditing("new"); setDraft(blankCost()); }} className="text-[11px] px-2 py-1 rounded border border-gray-300 dark:border-gray-600">+ Add cost</button>}
      </div>
      <table className="w-full text-[11px]">
        <thead className="text-gray-400 text-left"><tr><th className="p-1">Kind</th><th className="p-1">Description</th><th className="p-1">Qty / unit</th><th className="p-1">Unit cost</th><th className="p-1">Amount</th><th className="p-1">Incurred / period end</th><th /></tr></thead>
        <tbody>
          {editing === "new" && editor}
          {lines.map((l) => editing === l.id ? <Fragment key={l.id}>{editor}</Fragment> : (
            <tr key={l.id} className="border-t border-gray-100 dark:border-gray-700">
              <td className="p-1">{COST_KIND_LABEL[l.kind]}</td>
              <td className="p-1">{l.description ?? "—"}</td>
              <td className="p-1">{l.quantity != null ? `${l.quantity} ${l.unit ?? ""}` : "—"}</td>
              <td className="p-1">{l.unit_cost != null ? money(l.unit_cost, 2) : "—"}</td>
              <td className="p-1 font-semibold">{money(l.amount, 2)}</td>
              <td className="p-1">{l.incurred_on}{l.period_end ? ` → ${l.period_end}` : ""}</td>
              <td className="p-1 whitespace-nowrap text-right">
                {canWrite && <>
                  <button onClick={() => startEdit(l)} className="text-blue-600 px-1">Edit</button>
                  <button onClick={() => remove(l.id)} className={`px-1 ${armed === l.id ? "text-white bg-red-600 rounded" : "text-red-600"}`}>{armed === l.id ? "Confirm delete" : "Delete"}</button>
                </>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {err && <div className="text-[11px] text-red-600 mt-1">{err}</div>}
      <p className="text-[10px] text-gray-400 mt-1">Examples: Instantly = list purchase + tooling (monthly); Synergy real-time = per-lead ($10 × 100); in-house telemarketing = monthly fixed ($2,000) + tooling (WAVV $1,000); Kyle's agents = hourly labor ($12 × hours).</p>
    </div>
  );
}

// ── Qualification rule editor ───────────────────────────────────────────────
function RuleEditor({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const [rule, setRule] = useState<ScorecardRule | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { getScorecardRule().then((r) => { setRule(r); setErr(r ? null : "no scorecard_settings row"); }).catch((e) => setErr(String(e?.message ?? e))); }, []);

  const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));
  function setFunder(i: number, k: "min_monthly_revenue" | "min_tib_months" | "min_fico", v: string) {
    setRule((r) => r && ({ ...r, funders: r.funders.map((f, j) => (j === i ? { ...f, [k]: numOrNull(v) } : f)) }));
  }
  async function save() {
    if (!rule) return;
    setMsg(null);
    try { await saveScorecardRule(rule); setMsg("Saved — scorecard recomputed"); onChanged(); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <Card title="Qualification rule" subtitle="A lead is QUALIFIED if it fits Bitty Advance OR 1 West. Missing revenue or time in business = UNKNOWN, never 'not qualified'."
      right={<button onClick={() => setOpen((o) => !o)} className="text-xs text-blue-600">{open ? "Hide" : "Show"}</button>}>
      {!open ? (
        rule && <div className="flex flex-wrap gap-2 text-[11px]">{rule.funders.map((f) => (
          <span key={f.key} className="px-2 py-1 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <b>{f.label}</b>: ≥{money(f.min_monthly_revenue)}/mo · ≥{f.min_tib_months ?? "—"} mo TIB · FICO {f.min_fico ?? "no floor"}
          </span>))}
          <span className="px-2 py-1 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">Shares: broker {pct(rule.shares.broker)} · co-broker {pct(rule.shares.co_broker)} · referral {pct(rule.shares.referral)}</span>
        </div>
      ) : err ? <CantRead what="the qualification rule" err={err} /> : !rule ? <div className="text-xs text-gray-400">Loading…</div> : (
        <fieldset disabled={!canWrite} className="space-y-3">
          {rule.funders.map((f, i) => (
            <div key={f.key} className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
              <div className="text-xs font-semibold text-gray-800 dark:text-gray-100 mb-1">{f.label}</div>
              <div className="grid grid-cols-3 gap-2 max-w-xl">
                <label className="text-[11px] text-gray-500">Min monthly revenue ($)<input className={inputCls} value={f.min_monthly_revenue ?? ""} onChange={(e) => setFunder(i, "min_monthly_revenue", e.target.value)} /></label>
                <label className="text-[11px] text-gray-500">Min time in business (months)<input className={inputCls} value={f.min_tib_months ?? ""} onChange={(e) => setFunder(i, "min_tib_months", e.target.value)} /></label>
                <label className="text-[11px] text-gray-500">Min FICO (blank = none)<input className={inputCls} value={f.min_fico ?? ""} onChange={(e) => setFunder(i, "min_fico", e.target.value)} /></label>
              </div>
              <p className="text-[10px] text-gray-400 mt-1">Source: {f.source}</p>
            </div>
          ))}
          <label className="flex items-center gap-2 text-[11px] text-gray-600 dark:text-gray-300">
            <input type="checkbox" checked={rule.fico_unknown_blocks} onChange={(e) => setRule({ ...rule, fico_unknown_blocks: e.target.checked })} />
            Treat an unknown FICO as "can't tell" (off = FICO only disqualifies when it is known and below the floor)
          </label>
          <div className="grid grid-cols-3 md:grid-cols-5 gap-2 max-w-3xl">
            {(["broker", "co_broker", "referral"] as ServicingMode[]).map((m) => (
              <label key={m} className="text-[11px] text-gray-500">{MODE_LABEL[m]} share (0–1)
                <input className={inputCls} value={rule.shares[m]} onChange={(e) => setRule({ ...rule, shares: { ...rule.shares, [m]: Number(e.target.value) } })} />
              </label>
            ))}
            <label className="text-[11px] text-gray-500">Projection submit→fund
              <input className={inputCls} value={rule.projection.submit_to_fund_rate} onChange={(e) => setRule({ ...rule, projection: { ...rule.projection, submit_to_fund_rate: Number(e.target.value) } })} />
            </label>
            <label className="text-[11px] text-gray-500">Default deal size ($)
              <input className={inputCls} value={rule.projection.default_deal_size} onChange={(e) => setRule({ ...rule, projection: { ...rule.projection, default_deal_size: Number(e.target.value) } })} />
            </label>
          </div>
          <p className="text-[10px] text-gray-400">Projection source: {rule.projection.source}</p>
          {canWrite ? (
            <div className="flex items-center gap-2">
              <button onClick={save} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold">Save rule</button>
              {msg && <span className="text-[11px] text-gray-500">{msg}</span>}
            </div>
          ) : <div className="text-[11px] text-amber-700">Read-only — super admin edits the rule.</div>}
        </fieldset>
      )}
    </Card>
  );
}

