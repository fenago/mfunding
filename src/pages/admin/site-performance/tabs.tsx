// One tab per site tool for /admin/site-performance. Every figure on these tabs
// is rendered inside a ToolGate / PartGate, so it exists only when that tool (or
// that section of it) was actually read.

import { useEffect } from "react";
import { CheckCircleIcon, ExclamationTriangleIcon, QuestionMarkCircleIcon, XCircleIcon } from "@heroicons/react/24/outline";
import type {
  BingRowSet,
  CheckStatus,
  ClarityCell,
  FieldMetric,
  LighthousePage,
  LighthouseStrategy,
  ToolDataMap,
  ToolName,
  ToolParams,
  ToolResult,
} from "../../../services/sitePerformanceService";
import { fmtDuration, fmtInt, fmtMs, fmtPct, fmtWhen } from "./format";
import { Card, DataTable, DaysToggle, EmptyBanner, ExternalLink, PartGate, ReadStamp, RefreshButton, Stat, ToolGate, Trend } from "./shared";

export interface Store {
  get<K extends ToolName>(tool: K, params?: ToolParams): ToolResult<ToolDataMap[K]> | undefined;
  busy(tool: ToolName, params?: ToolParams): boolean;
  /** Ask (again). `force` skips the server's short cache. */
  load(tool: ToolName, params?: ToolParams, force?: boolean): void;
  /** Ask only if this has not been asked in this session. */
  ensure(tool: ToolName, params?: ToolParams): void;
}

function useTool<K extends ToolName>(store: Store, tool: K, params?: ToolParams) {
  const days = params?.days;
  const page = params?.page;
  const strategy = params?.strategy;
  useEffect(() => {
    store.ensure(tool, { days, page, strategy });
    // `store.ensure` is stable for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, days, page, strategy]);
  return { result: store.get(tool, params), busy: store.busy(tool, params), reload: () => store.load(tool, params, true) };
}

function TabHead({ children, result, busy, reload }: { children?: React.ReactNode; result: ToolResult | undefined; busy: boolean; reload: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">{children}</div>
      <div className="flex items-center gap-3">
        <ReadStamp result={result} />
        <RefreshButton onClick={reload} busy={busy} />
      </div>
    </div>
  );
}

// ── Google Analytics ──────────────────────────────────────────────────────────

export function Ga4Tab({ store, days, setDays }: { store: Store; days: 7 | 28; setDays: (d: 7 | 28) => void }) {
  const { result, busy, reload } = useTool(store, "ga4", { days });
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload}>
        <DaysToggle days={days} onChange={setDays} />
      </TabHead>
      <ToolGate
        name="Google Analytics"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>Google Analytics is connected and answered, and it reports no sessions, pageviews or events for this window. If the tag was only just installed, the first numbers can take a day to appear.</>}
      >
        {(d) => (
          <>
            <p className="text-xs text-gray-400">
              Property {d.property_id} · {d.range.start} to {d.range.end} (includes today so far)
            </p>
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              <Stat label="Visitors" value={fmtInt(d.totals.visitors)} sub={`${fmtInt(d.totals.new_visitors)} new`} />
              <Stat label="Sessions" value={fmtInt(d.totals.sessions)} />
              <Stat label="Pageviews" value={fmtInt(d.totals.pageviews)} />
              <Stat label="Engagement rate" value={fmtPct(d.totals.engagement_rate)} sub={d.totals.engagement_rate === null ? "Google returned no totals row" : undefined} />
              <Stat
                label="generate_lead"
                value={d.generate_lead === null ? "Unknown" : fmtInt(d.generate_lead)}
                sub={d.generate_lead === null ? "Not among the 50 most frequent events that were read" : "Key event: a lead form was submitted"}
              />
            </div>
            <Card title="Visitors per day">
              <div className="p-4">
                <Trend data={d.daily.map((x) => ({ date: x.date, value: x.visitors }))} label="Visitors" />
              </div>
            </Card>
            <div className="grid lg:grid-cols-2 gap-5">
              <Card title="Top pages">
                <DataTable
                  rows={d.pages}
                  rowKey={(r) => r.path}
                  empty="Google Analytics returned no pages for this window."
                  columns={[
                    { head: "Page", cell: (r) => <span className="font-mono text-xs">{r.path}</span> },
                    { head: "Views", right: true, cell: (r) => fmtInt(r.views) },
                    { head: "Visitors", right: true, cell: (r) => fmtInt(r.visitors) },
                  ]}
                />
              </Card>
              <Card title="Top source / medium">
                <DataTable
                  rows={d.sources}
                  rowKey={(r) => r.source_medium}
                  empty="Google Analytics returned no sources for this window."
                  columns={[
                    { head: "Source / medium", cell: (r) => r.source_medium },
                    { head: "Sessions", right: true, cell: (r) => fmtInt(r.sessions) },
                    { head: "Visitors", right: true, cell: (r) => fmtInt(r.visitors) },
                  ]}
                />
              </Card>
            </div>
            <Card title="Events">
              <DataTable
                rows={d.events}
                rowKey={(r) => r.name}
                empty="Google Analytics returned no events for this window."
                columns={[
                  { head: "Event", cell: (r) => <span className="font-mono text-xs">{r.name}</span> },
                  { head: "Count", right: true, cell: (r) => fmtInt(r.count) },
                ]}
              />
              {d.events_truncated && <p className="px-4 pb-3 text-xs text-gray-400">Only the 50 most frequent events were read.</p>}
            </Card>
          </>
        )}
      </ToolGate>
    </div>
  );
}

// ── Search Console ────────────────────────────────────────────────────────────

export function GscTab({ store, days, setDays }: { store: Store; days: 7 | 28; setDays: (d: 7 | 28) => void }) {
  const { result, busy, reload } = useTool(store, "gsc", { days });
  const rowCols = (head: string) => [
    { head, cell: (r: { key: string }) => <span className="break-all">{r.key}</span> },
    { head: "Clicks", right: true, cell: (r: { clicks: number }) => fmtInt(r.clicks) },
    { head: "Impressions", right: true, cell: (r: { impressions: number }) => fmtInt(r.impressions) },
    { head: "CTR", right: true, cell: (r: { ctr: number }) => fmtPct(r.ctr) },
    { head: "Position", right: true, cell: (r: { position: number }) => r.position.toFixed(1) },
  ];
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload}>
        <DaysToggle days={days} onChange={setDays} />
      </TabHead>
      <ToolGate
        name="Search Console"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>Search Console is connected and answered, and it has no search rows for this window. A newly verified property shows nothing for the first few days — that is Google not having a report yet, not proof that nobody searched.</>}
      >
        {(d) => (
          <>
            <p className="text-xs text-gray-400">
              {d.site} · {d.range.start} to {d.range.end} (Search Console runs about two days behind)
            </p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Clicks" value={fmtInt(d.totals.clicks)} />
              <Stat label="Impressions" value={fmtInt(d.totals.impressions)} />
              <Stat label="CTR" value={fmtPct(d.totals.ctr)} sub={d.totals.ctr === null ? "No impressions to divide by" : undefined} />
              <Stat label="Average position" value={d.totals.position === null ? "—" : d.totals.position.toFixed(1)} sub={d.totals.position === null ? "No impressions in this window" : undefined} />
            </div>
            <Card title="Clicks per day">
              <div className="p-4">
                <Trend data={d.daily.map((x) => ({ date: x.date, value: x.clicks }))} label="Clicks" />
              </div>
            </Card>
            <Card title="Sitemaps">
              <PartGate label="The sitemap list" part={d.sitemaps}>
                {(rows) => (
                  <DataTable
                    rows={rows}
                    rowKey={(r) => r.path}
                    empty="Search Console lists no submitted sitemap for this property."
                    columns={[
                      { head: "Sitemap", cell: (r) => <span className="break-all">{r.path}</span> },
                      { head: "Submitted", cell: (r) => fmtWhen(r.last_submitted) },
                      { head: "Last read by Google", cell: (r) => (r.is_pending ? "Pending" : fmtWhen(r.last_downloaded)) },
                      { head: "Discovered pages", right: true, cell: (r) => (r.discovered === null ? "Not reported" : fmtInt(r.discovered)) },
                      { head: "Errors", right: true, cell: (r) => fmtInt(r.errors) },
                      { head: "Warnings", right: true, cell: (r) => fmtInt(r.warnings) },
                    ]}
                  />
                )}
              </PartGate>
            </Card>
            <div className="grid lg:grid-cols-2 gap-5">
              <Card title="Top queries">
                <PartGate label="Top queries" part={d.queries}>
                  {(rows) => <DataTable rows={rows} rowKey={(r) => r.key} empty="Search Console returned no queries for this window." columns={rowCols("Query")} />}
                </PartGate>
              </Card>
              <Card title="Top pages">
                <PartGate label="Top pages" part={d.pages}>
                  {(rows) => <DataTable rows={rows} rowKey={(r) => r.key} empty="Search Console returned no pages for this window." columns={rowCols("Page")} />}
                </PartGate>
              </Card>
            </div>
          </>
        )}
      </ToolGate>
    </div>
  );
}

// ── Bing Webmaster Tools ──────────────────────────────────────────────────────

function BingRows({ set, head, what }: { set: BingRowSet; head: string; what: string }) {
  const note =
    set.returned === 0
      ? null
      : set.rows_from === null
        ? `Bing returned ${fmtInt(set.returned)} rows, none dated inside this window (its newest is ${set.newest_row}).`
        : `Sum of the rows Bing dated ${set.rows_from} to ${set.rows_to}. Microsoft says this report is updated weekly, so it can trail the daily totals above.`;
  return (
    <>
      <DataTable
        rows={set.rows}
        rowKey={(r) => r.key}
        empty={set.returned === 0 ? `Bing returned no ${what} for this site.` : `No ${what} inside this window.`}
        columns={[
          { head, cell: (r) => <span className="break-all">{r.key || "(blank)"}</span> },
          { head: "Clicks", right: true, cell: (r) => fmtInt(r.clicks) },
          { head: "Impressions", right: true, cell: (r) => fmtInt(r.impressions) },
          { head: "Avg position", right: true, cell: (r) => (r.position === null ? "—" : r.position.toFixed(1)) },
        ]}
      />
      {note && <p className="px-4 pb-3 text-xs text-gray-400">{note}</p>}
    </>
  );
}

export function BingTab({ store, days, setDays }: { store: Store; days: 7 | 28; setDays: (d: 7 | 28) => void }) {
  const { result, busy, reload } = useTool(store, "bing", { days });
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload}>
        <DaysToggle days={days} onChange={setDays} />
      </TabHead>
      <ToolGate
        name="Bing Webmaster Tools"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>Bing Webmaster Tools is connected and answered, and it has no traffic days for this site. A newly added site shows nothing at first — that is Bing not having a report yet, not proof that nobody searched.</>}
      >
        {(d) => (
          <>
            <p className="text-xs text-gray-400">
              {d.site} · {d.range.start} to {d.range.end}
              {d.newest_day ? ` — the ${d.days} days ending on the newest day Bing has reported` : " — Bing has reported no day yet"} · <ExternalLink href={d.dashboard_url}>Open Bing Webmaster Tools</ExternalLink>
            </p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Clicks" value={fmtInt(d.totals.clicks)} />
              <Stat label="Impressions" value={fmtInt(d.totals.impressions)} />
              <Stat label="CTR" value={fmtPct(d.totals.ctr)} sub={d.totals.ctr === null ? "No impressions to divide by" : undefined} />
            </div>
            <Card title="Clicks per day">
              <div className="p-4">
                <Trend data={d.daily.map((x) => ({ date: x.date, value: x.clicks }))} label="Clicks" />
              </div>
              <p className="px-4 pb-3 text-xs text-gray-400">A day Bing sent no row for is drawn as 0. Microsoft says these figures count every Bing surface — web, chat, news, images, videos.</p>
            </Card>
            <Card title="Sitemaps and feeds">
              <PartGate label="The sitemap list" part={d.feeds}>
                {(rows) => (
                  <DataTable
                    rows={rows}
                    rowKey={(r, i) => `${r.url}-${i}`}
                    empty="Bing lists no submitted sitemap or feed for this site."
                    columns={[
                      { head: "Sitemap", cell: (r) => <span className="break-all">{r.url}</span> },
                      { head: "Type", cell: (r) => r.type || "—" },
                      { head: "Status (Bing's word)", cell: (r) => r.status || "—" },
                      { head: "Submitted", cell: (r) => fmtWhen(r.submitted) },
                      { head: "Last read by Bing", cell: (r) => fmtWhen(r.last_crawled) },
                      { head: "URLs", right: true, cell: (r) => (r.url_count === null ? "Not reported" : fmtInt(r.url_count)) },
                    ]}
                  />
                )}
              </PartGate>
            </Card>
            <div className="grid lg:grid-cols-2 gap-5">
              <Card title="Top queries">
                <PartGate label="Top queries" part={d.queries}>
                  {(set) => <BingRows set={set} head="Query" what="queries" />}
                </PartGate>
              </Card>
              <Card title="Top pages">
                <PartGate label="Top pages" part={d.pages}>
                  {(set) => <BingRows set={set} head="Page" what="pages" />}
                </PartGate>
              </Card>
            </div>
            <Card title="Crawl — one row per day, newest first">
              <PartGate label="Crawl statistics" part={d.crawl}>
                {(rows) => (
                  <>
                    <DataTable
                      rows={rows}
                      rowKey={(r) => r.date}
                      empty="Bing returned no crawl statistics for this site."
                      columns={[
                        { head: "Day", cell: (r) => <span className="whitespace-nowrap">{r.date}</span> },
                        { head: "Crawled pages", right: true, cell: (r) => fmtInt(r.crawled_pages) },
                        { head: "Crawl errors", right: true, cell: (r) => fmtInt(r.crawl_errors) },
                        { head: "In index", right: true, cell: (r) => fmtInt(r.in_index) },
                        { head: "Inbound links", right: true, cell: (r) => fmtInt(r.in_links) },
                        { head: "2xx", right: true, cell: (r) => fmtInt(r.code_2xx) },
                        { head: "301", right: true, cell: (r) => fmtInt(r.code_301) },
                        { head: "302", right: true, cell: (r) => fmtInt(r.code_302) },
                        { head: "4xx", right: true, cell: (r) => fmtInt(r.code_4xx) },
                        { head: "5xx", right: true, cell: (r) => fmtInt(r.code_5xx) },
                        { head: "Blocked by robots.txt", right: true, cell: (r) => fmtInt(r.blocked_by_robots) },
                      ]}
                    />
                    <p className="px-4 pb-3 text-xs text-gray-400">Each row is shown as Bing sent it; nothing is added up across days.</p>
                  </>
                )}
              </PartGate>
            </Card>
          </>
        )}
      </ToolGate>
    </div>
  );
}

// ── PostHog ───────────────────────────────────────────────────────────────────

export function PosthogTab({ store, days, setDays }: { store: Store; days: 7 | 28; setDays: (d: 7 | 28) => void }) {
  const { result, busy, reload } = useTool(store, "posthog", { days });
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload}>
        <DaysToggle days={days} onChange={setDays} />
      </TabHead>
      <ToolGate
        name="PostHog"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>PostHog is connected and answered, and it holds no pageviews for this window and no session replays. That is what PostHog has received — it does not tell us whether the site is sending.</>}
      >
        {(d) => (
          <>
            <p className="text-xs text-gray-400">
              Project {d.project_id} on {d.host} · last {d.days} days
            </p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Pageviews" value={fmtInt(d.totals.pageviews)} />
              <Stat label="Unique visitors" value={fmtInt(d.totals.visitors)} />
            </div>
            <Card title="Pageviews per day">
              <PartGate label="The daily series" part={d.daily}>
                {(rows) => (
                  <div className="p-4">
                    <Trend data={rows.map((x) => ({ date: x.date, value: x.pageviews }))} label="Pageviews" />
                  </div>
                )}
              </PartGate>
            </Card>
            <div className="grid lg:grid-cols-2 gap-5">
              <Card title="Top pages">
                <PartGate label="Top pages" part={d.pages}>
                  {(rows) => (
                    <DataTable
                      rows={rows}
                      rowKey={(r) => r.path}
                      empty="PostHog returned no pages for this window."
                      columns={[
                        { head: "Page", cell: (r) => <span className="font-mono text-xs">{r.path || "(no path)"}</span> },
                        { head: "Pageviews", right: true, cell: (r) => fmtInt(r.pageviews) },
                        { head: "Visitors", right: true, cell: (r) => fmtInt(r.visitors) },
                      ]}
                    />
                  )}
                </PartGate>
              </Card>
              <Card title="Recent session replays" right={<ExternalLink href={d.replays_url}>Open all in PostHog</ExternalLink>}>
                <PartGate label="The replay list" part={d.replays}>
                  {(rows) => (
                    <DataTable
                      rows={rows}
                      rowKey={(r) => r.id}
                      empty="PostHog returned no session replays."
                      columns={[
                        { head: "Started", cell: (r) => <ExternalLink href={r.url}>{fmtWhen(r.start_time)}</ExternalLink> },
                        { head: "First page", cell: (r) => <span className="break-all text-xs">{r.start_url ?? "—"}</span> },
                        { head: "Length", right: true, cell: (r) => fmtDuration(r.duration_seconds) },
                        { head: "Clicks", right: true, cell: (r) => (r.clicks === null ? "—" : fmtInt(r.clicks)) },
                      ]}
                    />
                  )}
                </PartGate>
              </Card>
            </div>
          </>
        )}
      </ToolGate>
    </div>
  );
}

// ── Microsoft Clarity ─────────────────────────────────────────────────────────

// Clarity's own names, spaced out for reading: "DeadClickCount" → "Dead click count".
const spaced = (k: string) => {
  const w = k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
};
const clarityCell = (v: ClarityCell | undefined) => {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  const n = typeof v === "number" ? v : v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
  return n === null ? String(v) : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
};

export function ClarityTab({ store }: { store: Store }) {
  const { result, busy, reload } = useTool(store, "clarity");
  const figure = (n: number | null) => (n === null ? "Not sent" : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload}>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Microsoft allows 10 export requests per project per day and only the last 3 days, so one reading is kept for 6 hours. Refresh inside that time shows the same reading — it does not ask Clarity again.
        </p>
      </TabHead>
      <ToolGate
        name="Microsoft Clarity"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>Clarity is connected and answered, and it reports no sessions for the last 3 days. That is what Clarity has received — it reads the same whether nobody visited, nobody said yes to the consent question, or the Clarity tag is not on the site.</>}
      >
        {(d) => (
          <>
            <p className="text-xs text-gray-400">
              Last {d.days} days (72 hours, UTC) — the longest window Clarity's export gives; heatmaps and recordings are only in Clarity itself · <ExternalLink href={d.dashboard_url}>Open Clarity</ExternalLink>
            </p>
            {d.quota && (
              <p className="text-xs text-gray-400">
                {d.quota.stale && "This is an older reading — the 6 hours have passed, but the day's call budget is used up. "}
                This page has asked Clarity {d.quota.calls_last_24h} time{d.quota.calls_last_24h === 1 ? "" : "s"} in the last 24 hours and stops itself at {d.quota.our_daily_budget} of Microsoft's {d.quota.provider_daily_limit}.
                {d.quota.next_fresh_at ? ` A fresh reading can be taken after ${fmtWhen(d.quota.next_fresh_at)}.` : ""}
              </p>
            )}
            {d.traffic ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Stat label="Sessions" value={figure(d.traffic.sessions)} sub="Clarity: totalSessionCount" />
                <Stat label="Flagged as bots" value={figure(d.traffic.bot_sessions)} sub="Clarity: totalBotSessionCount" />
                <Stat label="Distinct users" value={figure(d.traffic.users)} sub="Clarity: distantUserCount" />
                <Stat label="Pages per session" value={figure(d.traffic.pages_per_session)} sub="Clarity: PagesPerSessionPercentage" />
              </div>
            ) : (
              <EmptyBanner>Clarity did not send a single "Traffic" row, so no session total is shown. Everything it did send is below.</EmptyBanner>
            )}
            <p className="text-xs text-gray-400">Below: every other metric exactly as Clarity sent it — its names, its numbers, nothing renamed or worked out by us.</p>
            <div className="grid lg:grid-cols-2 gap-5">
              {d.metrics.map((m) => {
                const keys = [...new Set(m.rows.flatMap((r) => Object.keys(r)))];
                return (
                  <Card key={m.name} title={spaced(m.name)}>
                    <DataTable
                      rows={m.rows}
                      rowKey={(_, i) => `${m.name}-${i}`}
                      empty="Clarity sent this metric with no rows."
                      columns={keys.map((k) => ({
                        head: spaced(k),
                        right: m.rows.every((r) => typeof r[k] !== "string" || Number.isFinite(Number(r[k]))),
                        cell: (r: Record<string, ClarityCell>) => <span className="break-all">{clarityCell(r[k])}</span>,
                      }))}
                    />
                    {m.truncated && <p className="px-4 pb-3 text-xs text-gray-400">Only the first 50 rows are shown.</p>}
                  </Card>
                );
              })}
            </div>
          </>
        )}
      </ToolGate>
    </div>
  );
}

// ── Sentry ────────────────────────────────────────────────────────────────────

export function SentryTab({ store }: { store: Store }) {
  const { result, busy, reload } = useTool(store, "sentry");
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload} />
      <ToolGate
        name="Sentry"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>Sentry is connected and answered: 0 unresolved issues and 0 accepted error events in 7 days. That is what Sentry has received. It reads the same whether the site is error-free or is not sending errors to Sentry at all.</>}
      >
        {(d) => (
          <>
            <p className="text-xs text-gray-400">
              {d.org} / {d.project}
            </p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Unresolved issues" value={`${fmtInt(d.issues.length)}${d.issues_truncated ? "+" : ""}`} sub={d.issues_truncated ? "Only the 25 most frequent were read" : "Seen in the last 14 days"} />
              <Stat label="Error events, 24 hours" value={d.events_24h.ok ? fmtInt(d.events_24h.value) : "Unreadable"} sub={d.events_24h.ok ? "Accepted by Sentry" : "See below — this is not a zero"} />
              <Stat label="Error events, 7 days" value={d.events_7d.ok ? fmtInt(d.events_7d.value) : "Unreadable"} sub={d.events_7d.ok ? "Accepted by Sentry" : "See below — this is not a zero"} />
            </div>
            {!d.events_24h.ok && <PartGate label="The 24-hour event count" part={d.events_24h}>{() => null}</PartGate>}
            {!d.events_7d.ok && <PartGate label="The 7-day event count" part={d.events_7d}>{() => null}</PartGate>}
            <Card title="Unresolved issues" right={<ExternalLink href={d.issues_url}>Open in Sentry</ExternalLink>}>
              <DataTable
                rows={d.issues}
                rowKey={(r) => r.id}
                empty="Sentry returned no unresolved issues seen in the last 14 days."
                columns={[
                  {
                    head: "Issue",
                    cell: (r) => (
                      <>
                        <ExternalLink href={r.url}>{r.title || "(untitled)"}</ExternalLink>
                        {r.culprit && <span className="block text-xs text-gray-400 break-all">{r.culprit}</span>}
                      </>
                    ),
                  },
                  { head: "Events", right: true, cell: (r) => fmtInt(r.count) },
                  { head: "Users", right: true, cell: (r) => fmtInt(r.users) },
                  { head: "Last seen", cell: (r) => <span className="whitespace-nowrap text-xs">{fmtWhen(r.last_seen)}</span> },
                ]}
              />
            </Card>
          </>
        )}
      </ToolGate>
    </div>
  );
}

// ── Lighthouse / Speed ────────────────────────────────────────────────────────

const LH_PAGES: { id: LighthousePage; label: string }[] = [
  { id: "home", label: "Home page" },
  { id: "apply", label: "/apply" },
];
const LH_STRATEGIES: LighthouseStrategy[] = ["mobile", "desktop"];

// Lighthouse's own score bands: 90+ good, 50-89 needs work, below 50 poor.
const scoreCls = (n: number | null) =>
  n === null ? "text-gray-400" : n >= 90 ? "text-emerald-600 dark:text-emerald-400" : n >= 50 ? "text-amber-600 dark:text-amber-400" : "text-red-600 dark:text-red-400";
// Google's Core Web Vitals thresholds: [good up to, poor above].
const bandCls = (v: number | null, good: number, poor: number) =>
  v === null ? "text-gray-400" : v <= good ? "text-emerald-600 dark:text-emerald-400" : v <= poor ? "text-amber-600 dark:text-amber-400" : "text-red-600 dark:text-red-400";
// CrUX's own category words, shown as Google's labels.
const CRUX: Record<string, { text: string; cls: string }> = {
  FAST: { text: "Good", cls: "text-emerald-600 dark:text-emerald-400" },
  AVERAGE: { text: "Needs improvement", cls: "text-amber-600 dark:text-amber-400" },
  SLOW: { text: "Poor", cls: "text-red-600 dark:text-red-400" },
};

function Metric({ label, value, cls, sub }: { label: string; value: string; cls: string; sub?: string }) {
  return (
    <div>
      <p className="text-xs text-gray-400">{label}</p>
      <p className={`text-lg font-bold ${cls}`}>{value}</p>
      {sub && <p className="text-xs text-gray-500 dark:text-gray-400">{sub}</p>}
    </div>
  );
}

function FieldCell({ label, m, fmt }: { label: string; m: FieldMetric | null; fmt: (n: number) => string }) {
  if (!m) return <Metric label={label} value="Not reported" cls="text-gray-400" />;
  const c = CRUX[m.category];
  return <Metric label={label} value={fmt(m.percentile)} cls={c?.cls ?? "text-gray-700 dark:text-gray-200"} sub={`75th percentile · ${c?.text ?? m.category}`} />;
}

function LighthouseRun({ store, page, label, strategy }: { store: Store; page: LighthousePage; label: string; strategy: LighthouseStrategy }) {
  const { result, busy, reload } = useTool(store, "lighthouse", { page, strategy });
  return (
    <Card
      title={
        <>
          {label} <span className="font-normal text-gray-400">· {strategy}</span>
        </>
      }
      right={
        <div className="flex items-center gap-3">
          <ReadStamp result={result} />
          <RefreshButton onClick={reload} busy={busy} label={busy ? "Running (20-40 s)…" : "Run again"} />
        </div>
      }
    >
      <div className="p-4">
        <ToolGate name="PageSpeed Insights" result={result} loading={busy} onRetry={reload} emptyNote={null}>
          {(d) => (
            <div className="space-y-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Lab test — one simulated load by Google, not real visitors</p>
                <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-4">
                  {(
                    [
                      ["Performance", d.lab.scores.performance],
                      ["Accessibility", d.lab.scores.accessibility],
                      ["Best practices", d.lab.scores.best_practices],
                      ["SEO", d.lab.scores.seo],
                    ] as const
                  ).map(([name, n]) => (
                    <Metric key={name} label={name} value={n === null ? "No score" : String(n)} cls={`text-2xl ${scoreCls(n)}`} />
                  ))}
                </div>
                <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <Metric label="LCP (lab)" value={fmtMs(d.lab.lcp_ms)} cls={bandCls(d.lab.lcp_ms, 2500, 4000)} />
                  <Metric label="CLS (lab)" value={d.lab.cls === null ? "—" : d.lab.cls.toFixed(3)} cls={bandCls(d.lab.cls, 0.1, 0.25)} />
                  <Metric label="Total blocking time (lab)" value={fmtMs(d.lab.tbt_ms)} cls={bandCls(d.lab.tbt_ms, 200, 600)} sub="Lab stand-in for INP — INP needs real visitors" />
                  <Metric label="First contentful paint (lab)" value={fmtMs(d.lab.fcp_ms)} cls={bandCls(d.lab.fcp_ms, 1800, 3000)} />
                </div>
              </div>
              <div className="border-t border-gray-100 dark:border-gray-700 pt-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Field data — real Chrome visitors, last 28 days (Chrome UX Report)</p>
                {d.field === null ? (
                  <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                    Google returned no real-visitor data for this page or for the site. The Chrome UX Report only covers pages with enough Chrome traffic, so this means "not enough visits measured yet" — it is not a score of zero and says nothing about speed.
                  </p>
                ) : (
                  <>
                    <p className="mt-1 text-xs text-gray-400">
                      Covers: {d.field.scope}
                      {d.field.overall ? ` · Google's overall verdict: ${CRUX[d.field.overall]?.text ?? d.field.overall}` : ""}
                    </p>
                    <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <FieldCell label="LCP (field)" m={d.field.lcp_ms} fmt={fmtMs} />
                      <FieldCell label="INP (field)" m={d.field.inp_ms} fmt={fmtMs} />
                      <FieldCell label="CLS (field)" m={d.field.cls} fmt={(n) => n.toFixed(2)} />
                    </div>
                  </>
                )}
              </div>
              <p className="text-xs text-gray-400">
                {d.url} · analysed {fmtWhen(d.analysed_at)}
                {d.lighthouse_version ? ` · Lighthouse ${d.lighthouse_version}` : ""}
                {d.used_api_key ? "" : " · run without an API key (shared quota)"}
              </p>
            </div>
          )}
        </ToolGate>
      </div>
    </Card>
  );
}

export function LighthouseTab({ store }: { store: Store }) {
  return (
    <div className="space-y-5">
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Each card is its own PageSpeed Insights run (20-40 seconds). A finished run is kept for 30 minutes; "Run again" asks Google afresh. Lab scores vary a few points from run to run.
      </p>
      <div className="grid xl:grid-cols-2 gap-5">
        {LH_PAGES.flatMap((p) => LH_STRATEGIES.map((s) => <LighthouseRun key={`${p.id}-${s}`} store={store} page={p.id} label={p.label} strategy={s} />))}
      </div>
    </div>
  );
}

// ── Uptime ────────────────────────────────────────────────────────────────────

const UP_STATE: Record<string, { text: string; cls: string }> = {
  up: { text: "Up", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" },
  down: { text: "Down", cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
  paused: { text: "Paused", cls: "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200" },
  not_checked_yet: { text: "Not checked yet", cls: "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200" },
};

export function UptimeTab({ store }: { store: Store }) {
  const { result, busy, reload } = useTool(store, "uptime");
  const pct = (n: number | null) => (n === null ? "Not reported" : `${n.toFixed(2)}%`);
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload} />
      <ToolGate
        name="UptimeRobot"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>UptimeRobot is connected and answered, and the account has no monitors. Nothing is watching the site until one is created.</>}
      >
        {(d) => (
          <Card title="Monitors" right={<ExternalLink href={d.dashboard_url}>Open UptimeRobot</ExternalLink>}>
            <DataTable
              rows={d.monitors}
              rowKey={(r) => r.id}
              empty="UptimeRobot returned no monitors."
              columns={[
                {
                  head: "Monitor",
                  cell: (r) => (
                    <>
                      <span className="font-medium text-gray-900 dark:text-white">{r.name || "(unnamed)"}</span>
                      {r.url && <span className="block text-xs text-gray-400 break-all">{r.url}</span>}
                    </>
                  ),
                },
                {
                  head: "Now",
                  cell: (r) => {
                    const s = UP_STATE[r.state];
                    return <span className={`inline-block whitespace-nowrap text-xs font-medium px-2 py-0.5 rounded-full ${s?.cls ?? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"}`}>{s?.text ?? `Unrecognised status ${r.state}`}</span>;
                  },
                },
                { head: "Uptime 24h", right: true, cell: (r) => pct(r.uptime_1d) },
                { head: "7 days", right: true, cell: (r) => pct(r.uptime_7d) },
                { head: "30 days", right: true, cell: (r) => pct(r.uptime_30d) },
                { head: "Avg response", right: true, cell: (r) => (r.avg_response_ms === null ? "Not reported" : fmtMs(r.avg_response_ms)) },
                { head: "SSL expires", cell: (r) => (r.ssl_expires === null ? "Not reported" : new Date(r.ssl_expires).toLocaleDateString()) },
              ]}
            />
          </Card>
        )}
      </ToolGate>
    </div>
  );
}

// ── Live chat (Tawk.to) ───────────────────────────────────────────────────────

export function TawkTab({ store }: { store: Store }) {
  const { result, busy, reload } = useTool(store, "tawk");
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload} />
      <EmptyBanner>
        Tawk.to has no public API for reading chats, so this page cannot show chat counts, response times or transcripts — and it does not estimate them. What it can do is check, live, that the widget is on the site. Chats are read in the tawk.to inbox. Bringing chat history in here would need a tawk.to webhook writing into our database; that has not been built.
      </EmptyBanner>
      <ToolGate
        name="The home page (for the Tawk.to widget)"
        result={result}
        loading={busy}
        onRetry={reload}
        emptyNote={<>The home page was read and no Tawk.to loader was found in its HTML. A loader added later by a script would not be seen by this check.</>}
      >
        {(d) => (
          <Card title="Widget on the site" right={<ExternalLink href={d.inbox_url}>Open tawk.to inbox</ExternalLink>}>
            <dl className="p-4 grid sm:grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-gray-400">Widget loader in the home page HTML</dt>
                <dd className={`font-semibold ${d.installed ? "text-emerald-600 dark:text-emerald-400" : "text-gray-700 dark:text-gray-200"}`}>{d.installed ? "Found" : "Not found"}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-400">Page checked</dt>
                <dd className="break-all text-gray-700 dark:text-gray-200">{d.checked_url}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-400">Property id</dt>
                <dd className="font-mono text-xs text-gray-700 dark:text-gray-200">{d.property_id ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-400">Widget id</dt>
                <dd className="font-mono text-xs text-gray-700 dark:text-gray-200">{d.widget_id ?? "—"}</dd>
              </div>
            </dl>
            <p className="px-4 pb-4 text-xs text-gray-400">"Found" means the loader script is in the page. It does not confirm that an agent is online or that chats are being answered.</p>
          </Card>
        )}
      </ToolGate>
    </div>
  );
}

// ── Site checks ───────────────────────────────────────────────────────────────

const CHECK: Record<CheckStatus, { text: string; cls: string; Icon: typeof CheckCircleIcon }> = {
  pass: { text: "Pass", cls: "text-emerald-600 dark:text-emerald-400", Icon: CheckCircleIcon },
  warn: { text: "Warning", cls: "text-amber-600 dark:text-amber-400", Icon: ExclamationTriangleIcon },
  fail: { text: "Fail", cls: "text-red-600 dark:text-red-400", Icon: XCircleIcon },
  unreadable: { text: "Not checked", cls: "text-gray-500 dark:text-gray-400", Icon: QuestionMarkCircleIcon },
};

export function ChecksTab({ store }: { store: Store }) {
  const { result, busy, reload } = useTool(store, "checks");
  return (
    <div className="space-y-5">
      <TabHead result={result} busy={busy} reload={reload}>
        <p className="text-sm text-gray-500 dark:text-gray-400">Fetched live from our server, the way a visitor or a search engine sees the site. No account needed.</p>
      </TabHead>
      <ToolGate name="The site" result={result} loading={busy} onRetry={reload} emptyNote={null}>
        {(d) => (
          <Card title={`${d.site} — home page answered ${d.home_status} in ${fmtMs(d.home_ms)}`}>
            <ul className="divide-y divide-gray-100 dark:divide-gray-700">
              {d.checks.map((c) => {
                const s = CHECK[c.status];
                return (
                  <li key={c.id} className="flex items-start gap-3 p-4">
                    <s.Icon className={`w-5 h-5 shrink-0 mt-0.5 ${s.cls}`} />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 dark:text-white">
                        {c.label} <span className={`ml-1 text-xs font-medium ${s.cls}`}>{s.text}</span>
                      </p>
                      <p className="mt-0.5 text-sm text-gray-600 dark:text-gray-300 break-words">{c.detail}</p>
                      {c.id === "meta" && c.evidence && (
                        <dl className="mt-2 space-y-1 text-xs text-gray-500 dark:text-gray-400">
                          {(["title", "description", "canonical"] as const).map((k) => (
                            <div key={k}>
                              <dt className="inline font-semibold">{k}: </dt>
                              <dd className="inline break-words">{typeof c.evidence?.[k] === "string" ? (c.evidence[k] as string) : "missing"}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </ToolGate>
    </div>
  );
}
