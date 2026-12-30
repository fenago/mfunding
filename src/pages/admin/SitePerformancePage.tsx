// /admin/site-performance — every site tool in one place: is the site measured,
// fast, found and up?
//
// All third-party reads go through the `site-performance` edge function; no key
// ever reaches the browser. Each tool is in exactly one of four states —
// not connected / could not be read / connected with no data / connected — and
// a figure is shown only for the last two. See site-performance/shared.tsx.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PresentationChartLineIcon } from "@heroicons/react/24/outline";
import { fetchTool } from "../../services/sitePerformanceService";
import type { ToolDataMap, ToolName, ToolParams, ToolResult } from "../../services/sitePerformanceService";
import { fmtInt, fmtWhen } from "./site-performance/format";
import { Card, ErrorDetail, RefreshButton, StatusPill } from "./site-performance/shared";
import type { RowStatus } from "./site-performance/shared";
import { BingTab, ChecksTab, ClarityTab, Ga4Tab, GscTab, LighthouseTab, PosthogTab, SentryTab, TawkTab, UptimeTab } from "./site-performance/tabs";
import type { Store } from "./site-performance/tabs";
import { IndexingTab } from "./site-performance/indexing";
import { indexingHeadline } from "./site-performance/indexingSummary";

type TabId = "overview" | "ga4" | "gsc" | "bing" | "indexing" | "posthog" | "clarity" | "sentry" | "lighthouse" | "uptime" | "tawk" | "checks";

const TABS: { id: TabId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "ga4", label: "Google Analytics" },
  { id: "gsc", label: "Search Console" },
  { id: "bing", label: "Bing" },
  { id: "indexing", label: "Indexed pages" },
  { id: "posthog", label: "PostHog" },
  { id: "clarity", label: "Clarity" },
  { id: "sentry", label: "Sentry" },
  { id: "lighthouse", label: "Lighthouse / Speed" },
  { id: "uptime", label: "Uptime" },
  { id: "tawk", label: "Live chat" },
  { id: "checks", label: "Site checks" },
];

// Mirrors cacheKey() in supabase/functions/site-performance/tools.ts.
function keyOf(tool: ToolName, p: ToolParams = {}): string {
  if (tool === "ga4" || tool === "gsc" || tool === "bing" || tool === "posthog") return `${tool}:${p.days === 7 ? 7 : 28}`;
  if (tool === "lighthouse") return `${tool}:${p.page ?? "home"}:${p.strategy ?? "mobile"}`;
  return tool;
}

function useStore(): Store {
  const [results, setResults] = useState<Record<string, ToolResult>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  // What has been asked this session — a ref, so `ensure` never re-asks on re-render.
  const asked = useRef(new Set<string>());

  const load = useCallback((tool: ToolName, params: ToolParams = {}, force = false) => {
    const key = keyOf(tool, params);
    asked.current.add(key);
    setBusy((b) => ({ ...b, [key]: true }));
    void fetchTool(tool, { ...params, ...(force ? { force: true } : {}) }).then((r) => {
      setResults((x) => ({ ...x, [key]: r }));
      setBusy((b) => ({ ...b, [key]: false }));
    });
  }, []);

  const ensure = useCallback(
    (tool: ToolName, params: ToolParams = {}) => {
      if (!asked.current.has(keyOf(tool, params))) load(tool, params);
    },
    [load],
  );

  return useMemo<Store>(
    () => ({
      get: <K extends ToolName>(tool: K, params?: ToolParams) => results[keyOf(tool, params)] as ToolResult<ToolDataMap[K]> | undefined,
      busy: (tool, params) => !!busy[keyOf(tool, params)],
      load,
      ensure,
    }),
    [results, busy, load, ensure],
  );
}

// ── Overview ──────────────────────────────────────────────────────────────────

const OVERVIEW_TOOLS: ToolName[] = ["ga4", "gsc", "bing", "posthog", "clarity", "sentry", "uptime", "tawk", "checks"];

/** The one-line headline for a tool that WAS read. Never called otherwise. */
function headline<K extends ToolName>(tool: K, r: ToolResult<ToolDataMap[K]>): string {
  const d = r.data as ToolDataMap[ToolName];
  switch (tool) {
    case "ga4": {
      const x = d as ToolDataMap["ga4"];
      if (r.status === "ok_empty") return "Google reports no sessions or events in the last 28 days.";
      return `${fmtInt(x.totals.visitors)} visitors · ${fmtInt(x.totals.sessions)} sessions · generate_lead ${x.generate_lead === null ? "unknown" : fmtInt(x.generate_lead)} — last 28 days`;
    }
    case "gsc": {
      const x = d as ToolDataMap["gsc"];
      const sm = x.sitemaps.ok ? `${x.sitemaps.value.length} sitemap${x.sitemaps.value.length === 1 ? "" : "s"} submitted` : "sitemap list could not be read";
      if (r.status === "ok_empty") return `Google has no search rows for the last 28 days yet · ${sm}`;
      return `${fmtInt(x.totals.clicks)} clicks · ${fmtInt(x.totals.impressions)} impressions — last 28 days · ${sm}`;
    }
    case "bing": {
      const x = d as ToolDataMap["bing"];
      const feeds = x.feeds.ok ? `${x.feeds.value.length} sitemap${x.feeds.value.length === 1 ? "" : "s"} submitted` : "sitemap list could not be read";
      if (r.status === "ok_empty") return `Bing has reported no traffic days for this site yet · ${feeds}`;
      return `${fmtInt(x.totals.clicks)} clicks · ${fmtInt(x.totals.impressions)} impressions — ${x.range.start} to ${x.range.end} (Bing's newest 28 days) · ${feeds}`;
    }
    case "indexing": {
      const x = d as ToolDataMap["indexing"];
      const notes = [x.sitemap.ok ? "" : " · sitemap could not be read just now, so this is the last page list", x.budget?.stale ? " · older reading, today's checks are used up" : ""].join("");
      return `${indexingHeadline(x)}${notes}`;
    }
    case "clarity": {
      const x = d as ToolDataMap["clarity"];
      const age = x.quota?.stale ? " · older reading, today's call budget is used up" : "";
      if (r.status === "ok_empty") return `Clarity reports no sessions in the last ${x.days} days.${age}`;
      if (!x.traffic || x.traffic.sessions === null) return `Clarity answered with ${x.metrics.length} metrics for the last ${x.days} days; it sent no single session total.${age}`;
      return `${fmtInt(x.traffic.sessions)} sessions${x.traffic.bot_sessions === null ? "" : ` (${fmtInt(x.traffic.bot_sessions)} flagged as bots)`} — last ${x.days} days, the most Clarity's export gives${age}`;
    }
    case "posthog": {
      const x = d as ToolDataMap["posthog"];
      if (r.status === "ok_empty") return "PostHog holds no pageviews for the last 28 days and no replays.";
      return `${fmtInt(x.totals.pageviews)} pageviews · ${fmtInt(x.totals.visitors)} visitors — last 28 days`;
    }
    case "sentry": {
      const x = d as ToolDataMap["sentry"];
      const day = x.events_24h.ok ? `${fmtInt(x.events_24h.value)} error events in 24 h` : "24-hour event count could not be read";
      return `${fmtInt(x.issues.length)}${x.issues_truncated ? "+" : ""} unresolved issues · ${day}`;
    }
    case "lighthouse": {
      const x = d as ToolDataMap["lighthouse"];
      const s = x.lab.scores;
      const n = (v: number | null) => (v === null ? "no score" : String(v));
      return `Home page, mobile, lab test: Performance ${n(s.performance)} · Accessibility ${n(s.accessibility)} · Best practices ${n(s.best_practices)} · SEO ${n(s.seo)}`;
    }
    case "uptime": {
      const x = d as ToolDataMap["uptime"];
      if (r.status === "ok_empty") return "The UptimeRobot account has no monitors.";
      const up = x.monitors.filter((m) => m.state === "up").length;
      const down = x.monitors.filter((m) => m.state === "down").length;
      return `${up} of ${x.monitors.length} monitors up${down ? ` · ${down} DOWN` : ""}`;
    }
    case "tawk": {
      const x = d as ToolDataMap["tawk"];
      return x.installed ? `Widget loader found on the home page (property ${x.property_id}). Chat numbers are not available — Tawk.to has no read API.` : "No Tawk.to loader found in the home page HTML.";
    }
    case "checks": {
      const x = d as ToolDataMap["checks"];
      const count = (s: string) => x.checks.filter((c) => c.status === s).length;
      const parts = [`${count("pass")} of ${x.checks.length} checks pass`];
      if (count("fail")) parts.push(`${count("fail")} fail`);
      if (count("warn")) parts.push(`${count("warn")} warning${count("warn") === 1 ? "" : "s"}`);
      if (count("unreadable")) parts.push(`${count("unreadable")} could not be checked`);
      return parts.join(" · ");
    }
    default:
      return "";
  }
}

const TOOL_LABEL: Record<ToolName, string> = {
  ga4: "Google Analytics (GA4)",
  gsc: "Search Console",
  bing: "Bing Webmaster Tools",
  indexing: "Indexed pages",
  posthog: "PostHog",
  clarity: "Microsoft Clarity",
  sentry: "Sentry",
  lighthouse: "Lighthouse / Speed",
  uptime: "Uptime (UptimeRobot)",
  tawk: "Live chat (Tawk.to)",
  checks: "Site checks",
};
const TOOL_ASKS: Record<ToolName, string> = {
  ga4: "Is the site measured?",
  gsc: "Is the site found?",
  bing: "Found on Bing, ChatGPT search, Copilot?",
  indexing: "Which pages are in Google and Bing?",
  posthog: "What do visitors do?",
  clarity: "Where do visitors get stuck?",
  sentry: "Is anything breaking?",
  lighthouse: "Is the site fast?",
  uptime: "Is the site up?",
  tawk: "Can visitors reach us?",
  checks: "Is the plumbing right?",
};

function OverviewRow({ name, asks, status, children, action }: { name: string; asks: string; status: RowStatus; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <li className="grid gap-2 p-4 md:grid-cols-[14rem_10rem_1fr_auto] md:items-start">
      <div>
        <p className="font-semibold text-gray-900 dark:text-white">{name}</p>
        <p className="text-xs text-gray-400">{asks}</p>
      </div>
      <div>
        <StatusPill status={status} />
      </div>
      <div className="min-w-0 text-sm text-gray-700 dark:text-gray-200">{children}</div>
      <div className="text-sm">{action}</div>
    </li>
  );
}

function Overview({ store, open }: { store: Store; open: (t: TabId) => void }) {
  useEffect(() => {
    for (const t of OVERVIEW_TOOLS) store.ensure(t, { days: 28 });
    // `store.ensure` is stable for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const anyBusy = OVERVIEW_TOOLS.some((t) => store.busy(t, { days: 28 }));
  // Indexed pages is read once (the server keeps it for 12 hours) and is left out of
  // "Refresh all": a fresh reading asks Google once per page, so it has its own button on its tab.
  useEffect(() => {
    store.ensure("indexing");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const ix = store.get("indexing");
  const ixBusy = store.busy("indexing");
  const lh = store.get("lighthouse", { page: "home", strategy: "mobile" });
  const lhBusy = store.busy("lighthouse", { page: "home", strategy: "mobile" });

  const body = (tool: ToolName, r: ToolResult | undefined, busy: boolean) => {
    if (!r) return <span className="text-gray-400">{busy ? "Reading…" : "Not asked yet."}</span>;
    if (r.status === "not_connected") {
      return (
        <span>
          Not set:{" "}
          {(r.missing ?? []).map((m, i) => (
            <span key={m.name}>
              {i > 0 && ", "}
              <code className="font-mono text-xs px-1 py-0.5 rounded bg-gray-200 dark:bg-gray-700">{m.name}</code>
            </span>
          ))}
          . No numbers until it is connected.
        </span>
      );
    }
    if (r.status === "error") {
      return r.error ? <ErrorDetail error={r.error} /> : <span>Marked as an error without detail. Nothing was read.</span>;
    }
    return (
      <>
        {headline(tool, r as ToolResult<ToolDataMap[ToolName]>)}
        <span className="block text-xs text-gray-400">
          Read {fmtWhen(r.fetched_at)}
          {r.cached ? " · cached copy" : ""}
        </span>
      </>
    );
  };

  return (
    <div className="space-y-5">
      <Card
        title="Every site tool, at a glance"
        right={
          <RefreshButton
            busy={anyBusy}
            label="Refresh all"
            onClick={() => {
              for (const t of OVERVIEW_TOOLS) store.load(t, { days: 28 }, true);
            }}
          />
        }
      >
        <ul className="divide-y divide-gray-100 dark:divide-gray-700">
          {(["ga4", "gsc", "bing"] as ToolName[]).map((t) => {
            const r = store.get(t, { days: 28 });
            const busy = store.busy(t, { days: 28 });
            return (
              <OverviewRow key={t} name={TOOL_LABEL[t]} asks={TOOL_ASKS[t]} status={r ? r.status : busy ? "loading" : "not_run"} action={<button onClick={() => open(t as TabId)} className="text-ocean-blue hover:underline">Open</button>}>
                {body(t, r, busy)}
              </OverviewRow>
            );
          })}
          <OverviewRow name={TOOL_LABEL.indexing} asks={TOOL_ASKS.indexing} status={ix ? ix.status : ixBusy ? "loading" : "not_run"} action={<button onClick={() => open("indexing")} className="text-ocean-blue hover:underline">Open</button>}>
            {!ix && ixBusy ? <span className="text-gray-400">Asking Google and Bing about each page — the first reading can take a minute or two…</span> : body("indexing", ix, ixBusy)}
          </OverviewRow>
          {(["posthog", "clarity", "sentry"] as ToolName[]).map((t) => {
            const r = store.get(t, { days: 28 });
            const busy = store.busy(t, { days: 28 });
            return (
              <OverviewRow key={t} name={TOOL_LABEL[t]} asks={TOOL_ASKS[t]} status={r ? r.status : busy ? "loading" : "not_run"} action={<button onClick={() => open(t as TabId)} className="text-ocean-blue hover:underline">Open</button>}>
                {body(t, r, busy)}
              </OverviewRow>
            );
          })}
          <OverviewRow
            name={TOOL_LABEL.lighthouse}
            asks={TOOL_ASKS.lighthouse}
            status={lh ? lh.status : lhBusy ? "loading" : "not_run"}
            action={
              <div className="flex flex-col items-start gap-1">
                <button onClick={() => open("lighthouse")} className="text-ocean-blue hover:underline">Open</button>
                <button onClick={() => store.load("lighthouse", { page: "home", strategy: "mobile" }, !!lh)} disabled={lhBusy} className="text-ocean-blue hover:underline disabled:opacity-50">
                  {lhBusy ? "Running…" : lh ? "Run again" : "Run now"}
                </button>
              </div>
            }
          >
            {lh || lhBusy ? body("lighthouse", lh, lhBusy) : <span className="text-gray-400">Not run in this session — a speed test takes 20-40 seconds, so it only runs when asked. No score is shown until it has.</span>}
            {lhBusy && lh && <span className="block text-xs text-gray-400">Running again (20-40 s)…</span>}
          </OverviewRow>
          {(["uptime", "tawk", "checks"] as ToolName[]).map((t) => {
            const r = store.get(t);
            const busy = store.busy(t);
            return (
              <OverviewRow key={t} name={TOOL_LABEL[t]} asks={TOOL_ASKS[t]} status={r ? r.status : busy ? "loading" : "not_run"} action={<button onClick={() => open(t as TabId)} className="text-ocean-blue hover:underline">Open</button>}>
                {body(t, r, busy)}
              </OverviewRow>
            );
          })}
        </ul>
      </Card>
      <p className="text-xs text-gray-400">
        "Connected" means the tool answered just now. "Connected · no data" means it answered and has nothing for the window. "Not connected" means a key is not set, so it was never asked. "Could not be read" means it was asked and refused or did not answer — the reason is shown, and no number is. Microsoft Clarity allows 10 export requests a day, so its reading is reused for 6 hours and "Refresh all" does not ask it again inside that time. "Indexed pages" asks Google once per page, so its reading is kept for 12 hours and is refreshed only from its own tab ("Check now").
      </p>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function SitePerformancePage() {
  const store = useStore();
  const [tab, setTab] = useState<TabId>("overview");
  const [days, setDays] = useState<7 | 28>(28);

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <PresentationChartLineIcon className="w-6 h-6 text-mint-green" /> Site Performance
        </h1>
        <p className="text-gray-500 dark:text-gray-400 mt-1">Is mfunding.net measured, fast, found and up? Every site tool, read live, without signing in to each one.</p>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-gray-200 dark:border-gray-700">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === t.id ? "border-mint-green text-mint-green" : "border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && <Overview store={store} open={setTab} />}
      {tab === "ga4" && <Ga4Tab store={store} days={days} setDays={setDays} />}
      {tab === "gsc" && <GscTab store={store} days={days} setDays={setDays} />}
      {tab === "bing" && <BingTab store={store} days={days} setDays={setDays} />}
      {tab === "indexing" && <IndexingTab store={store} />}
      {tab === "posthog" && <PosthogTab store={store} days={days} setDays={setDays} />}
      {tab === "clarity" && <ClarityTab store={store} />}
      {tab === "sentry" && <SentryTab store={store} />}
      {tab === "lighthouse" && <LighthouseTab store={store} />}
      {tab === "uptime" && <UptimeTab store={store} />}
      {tab === "tawk" && <TawkTab store={store} />}
      {tab === "checks" && <ChecksTab store={store} />}
    </div>
  );
}
