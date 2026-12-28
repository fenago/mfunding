import { useCallback, useEffect, useMemo, useState } from "react";
import { loadBrokerRegistrations } from "@/lib/brokerRegistrationsClient";
import { Link } from "react-router-dom";
import { MagnifyingGlassIcon, ScaleIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import supabase from "@/supabase";
import { mustWrite } from "@/supabase/writes";
import {
  evaluateProductFit,
  fitSnapshot,
  inputFromMetrics,
  money,
  normalizeUseOfFunds,
  readUnderwriting,
  statementAgeDays,
  RULE_STALE_STATEMENT_DAYS,
  type FitInput,
  type FitResult,
  type UwRead,
} from "@/lib/productFit";
import ProductFitResult from "@/components/admin/productFit/ProductFitResult";
import ProductFitQuickCheck from "@/components/admin/productFit/ProductFitQuickCheck";

/**
 * /admin/product-fit — deep analysis (admins only).
 *
 * Pick one or more deals (default list: deals whose merchant has bank statements
 * on file, newest documents first) and the Product Fit engine runs on the
 * VERIFIED metrics in each deal's newest deal_underwriting row — the newest row
 * is the verdict. With no underwriting, it runs on the stated values and says so.
 *
 * Three read states are never collapsed into one: no underwriting yet, couldn't
 * read it, and read-but-broken (revenue inconsistent with balance — e.g. a
 * multi-account deal counting the merchant's own transfers). A broken read gets
 * a "rerun" flag and NO recommendation.
 */

type Cust = {
  id: string;
  business_name: string | null;
  first_name: string | null;
  last_name: string | null;
  monthly_revenue: number | null;
  annual_revenue: number | null;
  time_in_business: number | null;
  credit_score_range: string | null;
  industry: string | null;
  address_state: string | null;
};
type DealRow = {
  id: string;
  deal_number: string | null;
  status: string;
  deal_type: string | null;
  amount_requested: number | null;
  use_of_funds: string | null;
  existing_positions: number | null;
  lead_source: string | null;
  customer_id: string;
  recommended_line: string | null;
  product_fit_at: string | null;
  product_fit_source: string | null;
  customer: Cust | null;
};
type Candidate = DealRow & { docsAt: string | null; uwAt: string | null };

const DEAL_COLS =
  "id, deal_number, status, deal_type, amount_requested, use_of_funds, existing_positions, lead_source, customer_id, recommended_line, product_fit_at, product_fit_source, customer:customers!customer_id(id, business_name, first_name, last_name, monthly_revenue, annual_revenue, time_in_business, credit_score_range, industry, address_state)";

const nameOf = (d: DealRow) =>
  d.customer?.business_name || [d.customer?.first_name, d.customer?.last_name].filter(Boolean).join(" ") || d.deal_number || "Deal";

const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);

function statedInput(d: DealRow): FitInput {
  const c = d.customer;
  const monthly = c?.monthly_revenue && Number(c.monthly_revenue) > 0 ? Number(c.monthly_revenue) : c?.annual_revenue ? Number(c.annual_revenue) / 12 : null;
  return {
    monthlyRevenue: monthly,
    revenueSource: "stated",
    ask: d.amount_requested ? Number(d.amount_requested) : null,
    monthsInBusiness: c?.time_in_business ?? null,
    creditScore: c?.credit_score_range ?? null,
    state: c?.address_state ?? null,
    useOfFunds: normalizeUseOfFunds(d.use_of_funds),
    existingPositions: d.existing_positions,
    industry: c?.industry ?? null,
    industryTrusted: false,
  };
}

type Analysis = {
  deal: DealRow;
  uw: UwRead | { state: "error"; reason: string };
  uwAt: string | null;
  result: FitResult | null;
  input: FitInput | null;
  flags: { tone: "red" | "amber"; text: string }[];
  verifiedRevenue: number | null;
  adb: number | null;
  latestMonth: string | null;
  ageDays: number | null;
};

async function analyze(deal: DealRow): Promise<Analysis> {
  const flags: Analysis["flags"] = [];
  // OUR broker registrations (platform_settings.broker_registrations) — per state, per product.
  const reg = await loadBrokerRegistrations();
  if (reg.brokerRegistrationsUnread) flags.push({ tone: "amber", text: "Couldn't read our broker registrations — a state that needs one shows as “confirm”, not as blocked" });
  const stated: FitInput = { ...statedInput(deal), ...reg };
  const { data, error } = await supabase
    .from("deal_underwriting")
    .select("metrics, created_at")
    .eq("deal_id", deal.id)
    .order("created_at", { ascending: false })
    .limit(1);
  if (deal.customer?.industry) flags.push({ tone: "amber", text: `Industry on file "${deal.customer.industry}" may be from a scrambled list — confirm with the merchant` });

  if (error) {
    flags.unshift({ tone: "red", text: `Couldn't read underwriting (${error.message}) — showing STATED values only` });
    const result = evaluateProductFit(stated);
    return { deal, uw: { state: "error", reason: error.message }, uwAt: null, result, input: stated, flags, verifiedRevenue: null, adb: null, latestMonth: null, ageDays: null };
  }
  const row = (data ?? [])[0] as { metrics: unknown; created_at: string } | undefined;
  const uw = readUnderwriting(row?.metrics);
  const uwAt = row?.created_at ?? null;

  if (uw.state === "none") {
    flags.unshift({ tone: "amber", text: "No underwriting run yet — stated, unverified" });
    return { deal, uw, uwAt, result: evaluateProductFit(stated), input: stated, flags, verifiedRevenue: null, adb: null, latestMonth: null, ageDays: null };
  }
  if (uw.state === "unreadable") {
    flags.unshift({ tone: "red", text: `Couldn't read the underwriting result (${uw.reason}) — showing STATED values only` });
    return { deal, uw, uwAt, result: evaluateProductFit(stated), input: stated, flags, verifiedRevenue: null, adb: null, latestMonth: null, ageDays: null };
  }
  const v = inputFromMetrics(uw.metrics);
  const ageDays = statementAgeDays(v.latestStatementMonth);
  if (uw.state === "broken") {
    flags.unshift({ tone: "red", text: `Underwriting result looks broken — ${uw.reason}. Rerun it (multi-account deals can count the merchant's own transfers). No recommendation until it's rerun.` });
    return { deal, uw, uwAt, result: null, input: null, flags, verifiedRevenue: v.monthlyRevenue ?? null, adb: v.avgDailyBalance ?? null, latestMonth: v.latestStatementMonth, ageDays };
  }
  if (v.debtSettlement) flags.unshift({ tone: "red", text: `Debt-settlement servicer on the statements${v.collectionNote ? ` — ${v.collectionNote.slice(0, 220)}` : ""}` });
  if (ageDays !== null && ageDays > RULE_STALE_STATEMENT_DAYS)
    flags.push({ tone: "amber", text: `Statements are stale — latest is ${v.latestStatementMonth} (${ageDays} days old). Get fresh statements before submitting.` });
  if (ageDays === null) flags.push({ tone: "amber", text: "Couldn't tell how recent the statements are" });

  // Verified wins where it exists; stated fills only what the statements can't tell us (credit, TIB, state, ask, use).
  const input: FitInput = {
    ...stated,
    ...Object.fromEntries(Object.entries(v).filter(([, val]) => val !== null && val !== undefined)),
    revenueSource: "verified",
  } as FitInput;
  return { deal, uw, uwAt, result: evaluateProductFit(input), input, flags, verifiedRevenue: v.monthlyRevenue ?? null, adb: v.avgDailyBalance ?? null, latestMonth: v.latestStatementMonth, ageDays };
}

function AnalysisCard({ a }: { a: Analysis }) {
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const d = a.deal;
  const statedRev = d.customer?.monthly_revenue ? Number(d.customer.monthly_revenue) : null;

  async function save() {
    if (!a.result || !a.input) return;
    setSaving(true);
    setMsg(null);
    try {
      const now = new Date().toISOString();
      const rows = await mustWrite<{ recommended_line: string | null; product_fit_source: string | null }>(
        "save product fit",
        supabase
          .from("deals")
          .update({
            recommended_line: a.result.best?.id ?? null,
            product_fit: fitSnapshot(a.result, a.input),
            product_fit_at: now,
            product_fit_source: a.result.source,
            updated_at: now,
          })
          .eq("id", d.id),
      );
      setMsg({ tone: "ok", text: `Saved ✓ — record now says ${rows[0]?.recommended_line ?? (a.result.catchAll ? "no line fits → 1 West Lead" : "no line fits")} (${rows[0]?.product_fit_source}).` });
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof Error ? e.message : "Save failed" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Link to={`/admin/deals/${d.id}`} className="text-base font-bold text-gray-900 hover:text-ocean-blue dark:text-white">
          {nameOf(d)}
        </Link>
        <span className="text-xs text-gray-500 dark:text-gray-400">{d.deal_number} · {d.status}</span>
        {a.verifiedRevenue !== null && (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-700 dark:bg-gray-700 dark:text-gray-200">
            stated <b>{statedRev ? `${money(statedRev)}/mo` : "—"}</b> · verified <b>{money(a.verifiedRevenue)}/mo</b>
          </span>
        )}
        {a.adb !== null && (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-700 dark:bg-gray-700 dark:text-gray-200">
            avg daily balance <b>{money(a.adb)}</b>
          </span>
        )}
        {a.latestMonth && (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              a.ageDays !== null && a.ageDays > RULE_STALE_STATEMENT_DAYS
                ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
                : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
            }`}
          >
            statements thru {a.latestMonth}
          </span>
        )}
        {d.product_fit_at && (
          <span className="text-[11px] text-gray-400 dark:text-gray-500">
            last saved: {d.recommended_line ?? "no fit"} ({d.product_fit_source}) {new Date(d.product_fit_at).toLocaleDateString()}
          </span>
        )}
      </div>

      {a.flags.length > 0 && (
        <ul className="mb-3 space-y-1">
          {a.flags.map((f, i) => (
            <li
              key={i}
              className={`flex gap-1.5 rounded-md px-2 py-1 text-xs ${
                f.tone === "red" ? "bg-red-50 text-red-800 dark:bg-red-900/30 dark:text-red-200" : "bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
              }`}
            >
              <ExclamationTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {f.text}
            </li>
          ))}
        </ul>
      )}

      {a.result ? (
        <>
          <ProductFitResult result={a.result} />
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-200 pt-3 dark:border-gray-700">
            <button
              type="button"
              disabled={saving}
              onClick={() => void save()}
              className="rounded-lg bg-ocean-blue px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving…" : `Save this fit to the deal (${a.result.source})`}
            </button>
            {msg && <span className={`text-xs font-medium ${msg.tone === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>{msg.text}</span>}
          </div>
        </>
      ) : (
        <div className="text-sm font-semibold text-red-700 dark:text-red-300">No recommendation — rerun the underwriting first.</div>
      )}
    </div>
  );
}

export default function ProductFitPage() {
  const [cands, setCands] = useState<Candidate[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [searchHits, setSearchHits] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [analyses, setAnalyses] = useState<Analysis[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr(null);
    const [docs, uws] = await Promise.all([
      supabase.from("customer_documents").select("customer_id, created_at").eq("document_type", "bank_statement").order("created_at", { ascending: false }).limit(1000),
      supabase.from("deal_underwriting").select("deal_id, created_at").order("created_at", { ascending: false }).limit(1000),
    ]);
    if (docs.error || uws.error) {
      setLoadErr((docs.error ?? uws.error)!.message);
      setLoading(false);
      return;
    }
    const docAt = new Map<string, string>();
    for (const r of (docs.data ?? []) as { customer_id: string; created_at: string }[]) if (!docAt.has(r.customer_id)) docAt.set(r.customer_id, r.created_at);
    const uwAt = new Map<string, string>();
    for (const r of (uws.data ?? []) as { deal_id: string; created_at: string }[]) if (!uwAt.has(r.deal_id)) uwAt.set(r.deal_id, r.created_at);

    const [byCust, byDeal] = await Promise.all([
      docAt.size ? supabase.from("deals").select(DEAL_COLS).in("customer_id", Array.from(docAt.keys())) : Promise.resolve({ data: [], error: null }),
      uwAt.size ? supabase.from("deals").select(DEAL_COLS).in("id", Array.from(uwAt.keys())) : Promise.resolve({ data: [], error: null }),
    ]);
    if (byCust.error || byDeal.error) {
      setLoadErr((byCust.error ?? byDeal.error)!.message);
      setLoading(false);
      return;
    }
    const map = new Map<string, Candidate>();
    for (const raw of [...((byCust.data ?? []) as unknown[]), ...((byDeal.data ?? []) as unknown[])]) {
      const r = raw as DealRow & { customer: Cust | Cust[] | null };
      const d: DealRow = { ...r, customer: one(r.customer) };
      map.set(d.id, { ...d, docsAt: docAt.get(d.customer_id) ?? null, uwAt: uwAt.get(d.id) ?? null });
    }
    const list = Array.from(map.values()).sort((a, b) => (b.docsAt ?? b.uwAt ?? "").localeCompare(a.docsAt ?? a.uwAt ?? ""));
    setCands(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Server search across ALL deals, so any deal can be analyzed — not only ones with statements.
  useEffect(() => {
    const term = q.trim();
    if (term.length < 3) {
      setSearchHits([]);
      return;
    }
    const t = setTimeout(async () => {
      const like = `%${term.replace(/[%_,()]/g, " ")}%`;
      const [byNum, byBiz] = await Promise.all([
        supabase.from("deals").select(DEAL_COLS).ilike("deal_number", like).limit(20),
        supabase.from("customers").select("id").ilike("business_name", like).limit(20),
      ]);
      let rows: unknown[] = (byNum.data ?? []) as unknown[];
      const custIds = ((byBiz.data ?? []) as { id: string }[]).map((c) => c.id);
      if (custIds.length) {
        const r = await supabase.from("deals").select(DEAL_COLS).in("customer_id", custIds).limit(40);
        rows = [...rows, ...((r.data ?? []) as unknown[])];
      }
      const seen = new Set<string>();
      setSearchHits(
        rows
          .map((raw) => {
            const r = raw as DealRow & { customer: Cust | Cust[] | null };
            return { ...r, customer: one(r.customer), docsAt: null, uwAt: null } as Candidate;
          })
          .filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true))),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    const local = term ? cands.filter((c) => `${nameOf(c)} ${c.deal_number ?? ""}`.toLowerCase().includes(term)) : cands;
    const ids = new Set(local.map((c) => c.id));
    const known = new Map(cands.map((c) => [c.id, c]));
    return [...local, ...searchHits.filter((h) => !ids.has(h.id)).map((h) => known.get(h.id) ?? h)];
  }, [cands, q, searchHits]);

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function run() {
    const all = new Map([...cands, ...searchHits].map((c) => [c.id, c]));
    const deals = Array.from(selected).map((id) => all.get(id)).filter((d): d is Candidate => !!d);
    setRunning(true);
    try {
      setAnalyses(await Promise.all(deals.map(analyze)));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900 dark:text-white">
          <ScaleIcon className="h-6 w-6 text-ocean-blue" /> Product Fit
        </h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Which line is <b>best</b> for the merchant — the <b>cheapest</b> product they can actually qualify for at the amount they need. Gates come from{" "}
          <Link to="/admin/products" className="text-ocean-blue underline">Product Lines</Link>; sizing rules are ours.
        </p>
      </div>

      <ProductFitQuickCheck />

      <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-bold uppercase tracking-wide text-gray-700 dark:text-gray-200">Deep analysis — pick deals</h2>
          <div className="relative min-w-[220px] flex-1">
            <MagnifyingGlassIcon className="absolute left-2 top-2 h-4 w-4 text-gray-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search business or MF-number (searches all deals)"
              className="w-full rounded-md border border-gray-300 bg-white py-1.5 pl-8 pr-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            />
          </div>
          <button
            type="button"
            disabled={!selected.size || running}
            onClick={() => void run()}
            className="rounded-lg bg-ocean-blue px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {running ? "Analyzing…" : `Analyze ${selected.size || ""} deal${selected.size === 1 ? "" : "s"}`}
          </button>
          {selected.size > 0 && (
            <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-gray-500 hover:text-ocean-blue dark:text-gray-400">
              clear
            </button>
          )}
        </div>

        {loadErr ? (
          <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-900/30 dark:text-red-200">Couldn't load the deal list: {loadErr}</div>
        ) : loading ? (
          <div className="py-6 text-center text-sm text-gray-500 dark:text-gray-400">
            <span className="loading loading-spinner loading-sm" /> Loading deals with statements…
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-gray-50 text-left text-[10px] uppercase tracking-wide text-gray-500 dark:bg-gray-900 dark:text-gray-400">
                <tr>
                  <th className="w-8 px-2 py-1.5" />
                  <th className="px-2 py-1.5">Merchant</th>
                  <th className="px-2 py-1.5">Ask</th>
                  <th className="px-2 py-1.5">Statements</th>
                  <th className="px-2 py-1.5">Underwritten</th>
                  <th className="px-2 py-1.5">Saved fit</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <tr key={c.id} onClick={() => toggle(c.id)} className="cursor-pointer border-t border-gray-100 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-700/40">
                    <td className="px-2 py-1.5">
                      <input type="checkbox" className="checkbox checkbox-xs" checked={selected.has(c.id)} readOnly />
                    </td>
                    <td className="px-2 py-1.5">
                      <span className="font-medium text-gray-900 dark:text-white">{nameOf(c)}</span>{" "}
                      <span className="text-xs text-gray-400">{c.deal_number}</span>
                    </td>
                    <td className="px-2 py-1.5 text-gray-700 dark:text-gray-300">{c.amount_requested ? <b>{money(Number(c.amount_requested))}</b> : "—"}</td>
                    <td className="px-2 py-1.5 text-xs text-gray-600 dark:text-gray-400">{c.docsAt ? new Date(c.docsAt).toLocaleDateString() : "—"}</td>
                    <td className="px-2 py-1.5 text-xs">
                      {c.uwAt ? <span className="text-emerald-700 dark:text-emerald-300">✓ {new Date(c.uwAt).toLocaleDateString()}</span> : <span className="text-gray-400">not run</span>}
                    </td>
                    <td className="px-2 py-1.5 text-xs text-gray-600 dark:text-gray-400">{c.recommended_line ? `${c.recommended_line} · ${c.product_fit_source}` : "—"}</td>
                  </tr>
                ))}
                {!visible.length && (
                  <tr>
                    <td colSpan={6} className="px-2 py-4 text-center text-sm text-gray-500 dark:text-gray-400">
                      {q ? "No deals match." : "No deals with bank statements yet."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {analyses.map((a) => (
        <AnalysisCard key={a.deal.id} a={a} />
      ))}
    </div>
  );
}
