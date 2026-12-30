// "Indexed pages" tab for /admin/site-performance — for every page in the live
// sitemap: is it in Google's index, and what does Bing hold on it?
//
// Three rules shape this file:
//   1. A page that could not be read is shown as "Could not be read" with the
//      reason and who said it. It is never shown as "Not indexed" and never counted.
//   2. What Google or Bing said is quoted and named as theirs. What we conclude
//      from it is labelled as ours.
//   3. Bing's API has no per-page "indexed" flag, so the Bing column shows Bing's
//      own fields and says so — it does not pretend to be a yes/no.

import { useEffect, useMemo, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, ExclamationTriangleIcon, LinkSlashIcon } from "@heroicons/react/24/outline";
import type { BingUrl, BingVerdict, EngineState, GoogleUrl, GoogleVerdict, IndexingData, IndexingRow, ProviderError } from "../../../services/sitePerformanceService";
import { fmtInt, fmtWhen } from "./format";
import { bingAnswered, bingCrawled, bingSearchRead, googleAnswered, sameAddress } from "./indexingSummary";
import { Card, EmptyBanner, ErrorDetail, ExternalLink, PartGate, ReadStamp, Stat, ToolGate } from "./shared";
import type { Store } from "./tabs";

// ── Words and colours for each verdict ────────────────────────────────────────

const GREEN = "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300";
const AMBER = "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300";
const BLUE = "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300";
const GREY = "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200";
const RED = "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300";
const FAINT = "bg-gray-100 text-gray-500 dark:bg-gray-700/60 dark:text-gray-400";

const GOOGLE_PILL: Record<GoogleVerdict, { text: string; cls: string; order: number }> = {
  indexed: { text: "Indexed", cls: GREEN, order: 0 },
  not_indexed: { text: "Not indexed", cls: AMBER, order: 1 },
  unknown: { text: "Unknown to Google", cls: GREY, order: 2 },
  unreadable: { text: "Could not be read", cls: RED, order: 3 },
  not_checked: { text: "Not checked yet", cls: FAINT, order: 4 },
};
const BING_PILL: Record<BingVerdict, { text: string; cls: string; order: number }> = {
  in_search: { text: "Shown in Bing search", cls: GREEN, order: 0 },
  crawled: { text: "Crawled by Bing", cls: BLUE, order: 1 },
  discovered: { text: "Discovered, not crawled", cls: AMBER, order: 2 },
  no_record: { text: "No record at Bing", cls: GREY, order: 3 },
  unreadable: { text: "Could not be read", cls: RED, order: 4 },
  not_checked: { text: "Not checked yet", cls: FAINT, order: 5 },
};

function Pill({ text, cls }: { text: string; cls: string }) {
  return <span className={`inline-block whitespace-nowrap text-xs font-medium px-2 py-0.5 rounded-full ${cls}`}>{text}</span>;
}

/** "3 h ago" — how old one row's answer is. */
function ago(iso: string | null, now: number): string {
  if (!iso) return "never asked";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  if (ms < 90_000) return "just now";
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < 48 * 3_600_000) return `${Math.round(ms / 3_600_000)} h ago`;
  return `${Math.round(ms / 86_400_000)} days ago`;
}
const day = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

// ── Pieces ────────────────────────────────────────────────────────────────────

function EngineNotice({ name, state, kept }: { name: string; state: EngineState; kept: number }) {
  if (state.status === "ok") return null;
  if (state.status === "not_connected") {
    return (
      <div className="rounded-xl border border-dashed border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800/60 p-4 text-sm">
        <p className="flex items-center gap-2 font-semibold text-gray-900 dark:text-white">
          <LinkSlashIcon className="w-4 h-4 text-gray-500" /> {name} is not connected, so it was not asked about any page
        </p>
        <ul className="mt-2 space-y-2">
          {state.missing.map((m) => (
            <li key={m.name}>
              <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-gray-100">{m.name}</code>
              {m.where && <p className="mt-1 text-gray-600 dark:text-gray-300">{m.where}</p>}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
        <ExclamationTriangleIcon className="w-4 h-4 text-red-500" /> {name} could not be read for every page — this is not "not indexed"
      </p>
      <ErrorDetail error={state.error} />
      {kept > 0 && <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">Our note: {kept} page{kept === 1 ? " keeps its" : "s keep their"} earlier answer below, each with the date it was given.</p>}
    </div>
  );
}

/** One failure, attributed, small enough for a table cell. */
function CellError({ error }: { error: ProviderError }) {
  return error.said_by === "provider" ? (
    <span>
      {error.provider}
      {error.http_status !== null ? ` (HTTP ${error.http_status})` : ""} said: <q className="font-mono text-xs break-words">{error.message}</q>
    </span>
  ) : (
    <span>
      Our description{error.http_status !== null ? ` (HTTP ${error.http_status})` : ""}: {error.message}
    </span>
  );
}

function GoogleSaid({ g, url }: { g: GoogleUrl; url: string }) {
  if (g.verdict === "not_checked") return <span className="text-gray-400">Google has not been asked about this page yet.</span>;
  const extras: string[] = [];
  if (g.page_fetch_state && g.page_fetch_state !== "SUCCESSFUL" && g.page_fetch_state !== "PAGE_FETCH_STATE_UNSPECIFIED") extras.push(`pageFetchState: ${g.page_fetch_state}`);
  if (g.robots_txt_state === "DISALLOWED") extras.push("robotsTxtState: DISALLOWED");
  if (g.indexing_state && g.indexing_state !== "INDEXING_ALLOWED" && g.indexing_state !== "INDEXING_STATE_UNSPECIFIED") extras.push(`indexingState: ${g.indexing_state}`);
  const said = g.coverage_state ? (
    <>
      Google's coverageState: <q className="font-medium text-gray-900 dark:text-white">{g.coverage_state}</q>
      {extras.length > 0 && <span className="font-mono text-xs"> · {extras.join(" · ")}</span>}
    </>
  ) : g.checked_at ? (
    <>Google answered without a coverageState{extras.length > 0 && <span className="font-mono text-xs"> · {extras.join(" · ")}</span>}.</>
  ) : null;
  return (
    <>
      {g.error && (
        <span className="block text-red-700 dark:text-red-300">
          <CellError error={g.error} />
        </span>
      )}
      {said && (
        <span className="block">
          {g.error && <span className="text-xs text-gray-400">Last answer, {day(g.checked_at)} — </span>}
          {said}
        </span>
      )}
      {g.google_canonical && !sameAddress(g.google_canonical, url) && (
        <span className="block text-amber-700 dark:text-amber-300">
          Google's googleCanonical is a different page: <span className="font-mono text-xs break-all">{g.google_canonical}</span>
        </span>
      )}
      {g.user_canonical && !sameAddress(g.user_canonical, url) && (
        <span className="block text-gray-500 dark:text-gray-400">
          The canonical Google last saw on our page (its userCanonical): <span className="font-mono text-xs break-all">{g.user_canonical}</span>
          <span className="block text-xs">
            Our note: that is what the page declared when Google last crawled it ({day(g.last_crawl_time) ?? "Google gave no crawl date"}), not necessarily what it declares today. It updates only when Google crawls the page again.
          </span>
        </span>
      )}
    </>
  );
}

function BingSaid({ b }: { b: BingUrl }) {
  if (b.verdict === "not_checked") return <span className="text-gray-400">Bing has not been asked about this page yet.</span>;
  const fields: string[] = [];
  if (b.checked_at) {
    fields.push(`LastCrawledDate ${day(b.last_crawled_date) ?? "none"}`);
    fields.push(`DiscoveryDate ${day(b.discovery_date) ?? "none"}`);
    if (b.http_status !== null) fields.push(`HttpStatus ${b.http_status}`);
    if (b.traffic?.ok) fields.push(`Impressions ${fmtInt(b.traffic.value.impressions)}`, `Clicks ${fmtInt(b.traffic.value.clicks)}`);
  }
  return (
    <>
      {b.error && (
        <span className="block text-red-700 dark:text-red-300">
          <CellError error={b.error} />
        </span>
      )}
      {fields.length > 0 && (
        <span className="block">
          {b.error ? <span className="text-xs text-gray-400">Last answer, {day(b.checked_at)} — </span> : "Bing's fields: "}
          <span className="font-mono text-xs">{fields.join(" · ")}</span>
        </span>
      )}
      {b.traffic && !b.traffic.ok && (
        <span className="block text-xs text-red-700 dark:text-red-300">
          Search data could not be read (this is not zero impressions): <CellError error={b.traffic.error} />
          {b.traffic.error.hint && <span className="block text-gray-500 dark:text-gray-400">Our note: {b.traffic.error.hint}</span>}
        </span>
      )}
      {!b.traffic && b.checked_at && !b.error && <span className="block text-xs text-gray-400">Our note: Bing has not been asked for this page's search data yet — it is asked one page at a time, and this page is first in line at the next reading.</span>}
    </>
  );
}

// ── Filter and sort ───────────────────────────────────────────────────────────

type Filter = "all" | "google_not" | "bing_not" | "unread";
type SortKey = "page" | "google" | "bing" | "crawled" | "age";

const FILTERS: { id: Filter; label: string; keep: (r: IndexingRow) => boolean }[] = [
  { id: "all", label: "All pages", keep: () => true },
  { id: "google_not", label: "Not indexed in Google", keep: (r) => r.google.verdict === "not_indexed" || r.google.verdict === "unknown" },
  { id: "bing_not", label: "Not shown in Bing search", keep: (r) => r.bing.verdict === "crawled" || r.bing.verdict === "discovered" || r.bing.verdict === "no_record" },
  { id: "unread", label: "Could not be read / not checked", keep: (r) => ["unreadable", "not_checked"].includes(r.google.verdict) || ["unreadable", "not_checked"].includes(r.bing.verdict) },
];

const time = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);
const SORTS: Record<SortKey, (a: IndexingRow, b: IndexingRow) => number> = {
  page: (a, b) => a.path.localeCompare(b.path),
  google: (a, b) => GOOGLE_PILL[a.google.verdict].order - GOOGLE_PILL[b.google.verdict].order || a.path.localeCompare(b.path),
  bing: (a, b) => BING_PILL[a.bing.verdict].order - BING_PILL[b.bing.verdict].order || a.path.localeCompare(b.path),
  // Newest crawl first; a page neither engine has crawled sorts last.
  crawled: (a, b) => Math.max(time(b.google.last_crawl_time), time(b.bing.last_crawled_date)) - Math.max(time(a.google.last_crawl_time), time(a.bing.last_crawled_date)) || a.path.localeCompare(b.path),
  // Oldest answer first — the rows most in need of a fresh check.
  age: (a, b) => Math.min(time(a.google.checked_at), time(a.bing.checked_at)) - Math.min(time(b.google.checked_at), time(b.bing.checked_at)) || a.path.localeCompare(b.path),
};

function PagesTable({ d }: { d: IndexingData }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "page", desc: false });
  // Ages are relative to when this table was first drawn; the tab re-mounts it for every new reading.
  const [now] = useState(() => Date.now());
  const rows = useMemo(() => {
    const keep = FILTERS.find((f) => f.id === filter)!.keep;
    const out = d.rows.filter(keep).sort(SORTS[sort.key]);
    return sort.desc ? out.reverse() : out;
  }, [d.rows, filter, sort]);

  const Th = ({ k, children }: { k: SortKey; children: React.ReactNode }) => (
    <th className="py-2.5 px-4 font-medium">
      <button onClick={() => setSort((s) => ({ key: k, desc: s.key === k ? !s.desc : false }))} className="inline-flex items-center gap-1 hover:text-gray-700 dark:hover:text-gray-200">
        {children}
        {sort.key === k && (sort.desc ? <ChevronDownIcon className="w-3 h-3" /> : <ChevronUpIcon className="w-3 h-3" />)}
      </button>
    </th>
  );

  return (
    <Card
      title={`${d.totals.pages} page${d.totals.pages === 1 ? "" : "s"} in the sitemap`}
      right={
        <div className="flex flex-wrap gap-1 text-xs">
          {FILTERS.map((f) => {
            const n = d.rows.filter(f.keep).length;
            return (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={`px-2.5 py-1 rounded-full border ${filter === f.id ? "bg-ocean-blue border-ocean-blue text-white" : "border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"}`}
              >
                {f.label} ({n})
              </button>
            );
          })}
        </div>
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 p-4">No page matches this filter.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-400 border-b border-gray-100 dark:border-gray-700">
                <Th k="page">Page</Th>
                <Th k="google">Google</Th>
                <Th k="bing">Bing</Th>
                <Th k="crawled">Last crawled</Th>
                <Th k="age">What they said</Th>
                <th className="py-2.5 px-4 font-medium">Open in</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.url} className="align-top border-b border-gray-50 dark:border-gray-800 last:border-0">
                  <td className="py-2.5 px-4">
                    <a href={r.url} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-ocean-blue hover:underline break-all">
                      {r.path}
                    </a>
                  </td>
                  <td className="py-2.5 px-4">
                    <Pill {...GOOGLE_PILL[r.google.verdict]} />
                    <span className="block mt-1 text-xs text-gray-400 whitespace-nowrap">{r.google.error ? `failed ${ago(r.google.error_at ?? null, now)}` : `answered ${ago(r.google.checked_at, now)}`}</span>
                  </td>
                  <td className="py-2.5 px-4">
                    <Pill {...BING_PILL[r.bing.verdict]} />
                    <span className="block mt-1 text-xs text-gray-400 whitespace-nowrap">{r.bing.error ? `failed ${ago(r.bing.error_at ?? null, now)}` : `answered ${ago(r.bing.checked_at, now)}`}</span>
                  </td>
                  <td className="py-2.5 px-4 text-xs text-gray-600 dark:text-gray-300 whitespace-nowrap">
                    <span className="block">Google: {r.google.checked_at ? day(r.google.last_crawl_time) ?? "never (Google sent no lastCrawlTime)" : "—"}</span>
                    <span className="block">Bing: {r.bing.checked_at ? day(r.bing.last_crawled_date) ?? "never (no LastCrawledDate)" : "—"}</span>
                  </td>
                  <td className="py-2.5 px-4 text-sm text-gray-700 dark:text-gray-200 min-w-[18rem] space-y-1">
                    <div>
                      <GoogleSaid g={r.google} url={r.url} />
                    </div>
                    <div className="text-gray-600 dark:text-gray-300">
                      <BingSaid b={r.bing} />
                    </div>
                  </td>
                  <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                    <span className="block">
                      <ExternalLink href={r.google.inspection_link ?? `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(d.gsc_site)}&id=${encodeURIComponent(r.url)}`}>Search Console</ExternalLink>
                    </span>
                    <span className="block mt-1">
                      <ExternalLink href={`https://www.bing.com/webmasters/urlinspection?siteUrl=${encodeURIComponent(d.bing_site)}&url=${encodeURIComponent(r.url)}`}>Bing Webmaster</ExternalLink>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ── The tab ───────────────────────────────────────────────────────────────────

export function IndexingTab({ store }: { store: Store }) {
  useEffect(() => {
    store.ensure("indexing");
    // `store.ensure` is stable for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const result = store.get("indexing");
  const busy = store.busy("indexing");
  // "Check now" spends one of the day's refreshes, so it asks first — inline, no popup.
  const [armed, setArmed] = useState(false);
  const check = () => {
    setArmed(false);
    store.load("indexing", {}, true);
  };
  const budget = result?.data?.budget ?? null;
  const waitUntil = budget?.next_check_at ?? null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-gray-500 dark:text-gray-400">
          Every page in the live sitemap, and what Google and Bing each hold on it. A reading is kept for {budget ? budget.reuse_hours : 12} hours, because each one asks Google once per page. The first reading, and every "Check now", takes up to a minute or two.
        </p>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <ReadStamp result={result} />
          {busy ? (
            <span className="text-gray-400">Asking Google and Bing…</span>
          ) : !result || (result.status !== "ok" && result.status !== "ok_empty") ? (
            <button onClick={() => store.load("indexing")} className="text-ocean-blue hover:underline">
              Try again
            </button>
          ) : waitUntil ? (
            <span className="text-xs text-gray-400">Next check possible after {fmtWhen(waitUntil)}</span>
          ) : armed ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="text-gray-600 dark:text-gray-300">
                Ask Google and Bing about every page again? Uses 1 of the {budget ? budget.our_daily_refreshes - budget.refreshes_last_24h : "remaining"} checks left today.
              </span>
              <button onClick={check} className="px-2.5 py-1 rounded-lg bg-ocean-blue text-white hover:opacity-90">
                Yes, check now
              </button>
              <button onClick={() => setArmed(false)} className="text-gray-500 hover:underline">
                Cancel
              </button>
            </span>
          ) : (
            <button onClick={() => setArmed(true)} className="text-ocean-blue hover:underline">
              Check now
            </button>
          )}
        </div>
      </div>

      <ToolGate name="Indexed pages" result={result} loading={busy} onRetry={() => store.load("indexing")} emptyNote={<>The sitemap was read and lists no pages, so there was nothing to ask about.</>}>
        {(d) => {
          const m = d.totals.pages;
          const gAns = googleAnswered(d);
          const bAns = bingAnswered(d);
          const gUnread = d.totals.google.unreadable + d.totals.google.not_checked;
          const allIndexed = gAns === m && d.totals.google.indexed === m;
          const searchRead = bingSearchRead(d);
          return (
            <>
              {!allIndexed && (
                <EmptyBanner>
                  <span className="font-semibold">Our note — expect "Not indexed" and "Unknown" for now.</span> mfunding.net is new to search engines: until the deploy of 29 December 2026 every page gave crawlers an empty shell with nothing to index. Google and Bing each have to find a page, fetch it and decide to keep it, and for a new site that normally takes days to a few weeks per page. A page moving from "Unknown to Google" to "Not indexed" to "Indexed" is the usual order. Worth a closer look: a page still "Unknown" after about two weeks, or any page whose reason mentions a redirect, a 404, noindex, or a different canonical.
                </EmptyBanner>
              )}

              {!d.sitemap.ok && (
                <PartGate label={`The sitemap (${d.sitemap_url})`} part={d.sitemap}>
                  {() => null}
                </PartGate>
              )}
              <EngineNotice name="Google (Search Console)" state={d.google} kept={d.rows.filter((r) => r.google.checked_at).length} />
              <EngineNotice name="Bing Webmaster Tools" state={d.bing} kept={d.rows.filter((r) => r.bing.checked_at).length} />

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Stat
                  label="Indexed in Google"
                  value={gAns === 0 ? "Not read" : `${d.totals.google.indexed} of ${m}`}
                  sub={
                    gAns === 0
                      ? "Google has not answered for any page — this is not a zero."
                      : `Google's verdict PASS. ${d.totals.google.not_indexed} not indexed · ${d.totals.google.unknown} unknown to Google${gUnread ? ` · ${gUnread} could not be read or not checked (not counted)` : ""}`
                  }
                />
                <Stat
                  label="Shown in Bing search"
                  value={searchRead === 0 ? "Not read" : `${d.totals.bing.in_search} of ${searchRead}`}
                  sub={
                    searchRead === 0
                      ? "Bing's search data (GetUrlTrafficInfo) has not been read for any page — this is not a zero."
                      : `Our count of pages Bing reports impressions for, out of the ${searchRead} whose search data was read.${m - searchRead ? ` For the other ${m - searchRead} it was not read or not asked yet (not counted).` : ""} Bing's API has no per-page "indexed" flag.`
                  }
                />
                <Stat
                  label="Crawled by Bing"
                  value={bAns === 0 ? "Not read" : `${bingCrawled(d)} of ${m}`}
                  sub={bAns === 0 ? "Bing has not answered for any page." : `Pages with a LastCrawledDate (GetUrlInfo). ${d.totals.bing.discovered} discovered but not crawled · ${d.totals.bing.no_record} with no record.`}
                />
                <Stat
                  label="Bing's own index count"
                  value={d.bing_site_index === null ? "Not asked" : !d.bing_site_index.ok ? "Not read" : d.bing_site_index.value === null ? "Not sent" : fmtInt(d.bing_site_index.value.in_index)}
                  sub={
                    d.bing_site_index === null
                      ? "Bing was not asked for its site-wide count in this reading."
                      : !d.bing_site_index.ok
                        ? "GetCrawlStats could not be read — this is not a zero. The reason is below."
                        : d.bing_site_index.value === null
                          ? "Bing answered GetCrawlStats with no days yet."
                          : `Bing: GetCrawlStats → InIndex for ${d.bing_site_index.value.date}. Site-wide; Bing does not say which pages.`
                  }
                />
              </div>
              {d.bing_site_index && !d.bing_site_index.ok && (
                <PartGate label="Bing's site-wide index count (GetCrawlStats)" part={d.bing_site_index}>
                  {() => null}
                </PartGate>
              )}

              <PagesTable key={`${result?.fetched_at}|${result?.cached}`} d={d} />

              <div className="space-y-2 text-xs text-gray-400">
                <p>
                  <span className="font-semibold">Google column.</span> From the Search Console URL Inspection API for the property <code className="font-mono">{d.gsc_site}</code>. "Indexed" is Google's verdict PASS; "Not indexed" is its verdict NEUTRAL or FAIL, with Google's own coverageState quoted as the reason; "Unknown to Google" is Google's coverageState saying exactly that. It describes the copy in Google's index, not a live test of the page. · <ExternalLink href={d.links.search_console}>Open the Pages report in Search Console</ExternalLink>
                </p>
                <p>
                  <span className="font-semibold">Bing column.</span> Bing's API does not say "indexed: yes or no" for a page. It gives a crawl record (GetUrlInfo: DiscoveryDate, LastCrawledDate, HttpStatus) and a traffic record (GetUrlTrafficInfo: Impressions, Clicks), and Microsoft documents no meaning for those fields beyond their names. The labels are our reading of them: "Shown in Bing search" = Bing reports impressions for the page, so it has appeared in Bing results; "Crawled by Bing" = it has a LastCrawledDate, which does not prove it was kept; "Discovered" = only a DiscoveryDate; "No record" = neither. For a definite answer on one page, use the Bing Webmaster link in its row (URL Inspection). · <ExternalLink href={d.links.bing_webmaster}>Open Bing Webmaster Tools</ExternalLink>
                </p>
                <p>
                  <span className="font-semibold">Page list.</span> <ExternalLink href={d.sitemap_url}>{d.sitemap_url}</ExternalLink>, read live at each check, so a new page appears here on its own. A page that is not in the sitemap is not on this list.
                </p>
                {budget && (
                  <p>
                    <span className="font-semibold">Call budget.</span> {budget.stale && "This is an older reading — today's checks are used up. "}
                    This reading asked Google {d.calls.google} time{d.calls.google === 1 ? "" : "s"} and Bing {d.calls.bing} time{d.calls.bing === 1 ? "" : "s"}. Google allows {fmtInt(budget.google_daily_limit)} URL inspections per property per day ({fmtInt(budget.google_per_minute_limit)} per minute). This page has checked {budget.refreshes_last_24h} time{budget.refreshes_last_24h === 1 ? "" : "s"} in the last 24 hours and stops itself at {budget.our_daily_refreshes}, at most {budget.max_urls_per_refresh} pages per check (oldest answers first), and never sooner than {budget.min_gap_minutes} minutes after the last one.
                    {d.google.status === "ok" && d.calls.google_deferred > 0 ? ` ${d.calls.google_deferred} page${d.calls.google_deferred === 1 ? " was" : "s were"} not reached for Google this time and keep their earlier answer.` : ""}
                    {d.bing.status === "ok" && d.calls.bing_deferred > 0 ? ` ${d.calls.bing_deferred} page${d.calls.bing_deferred === 1 ? " was" : "s were"} not reached for Bing this time.` : ""}
                    {d.bing.status === "ok" && (d.calls.bing_traffic_deferred ?? 0) > 0 ? ` Bing's search data was not reached for ${d.calls.bing_traffic_deferred} page${d.calls.bing_traffic_deferred === 1 ? "" : "s"} this time; they go first at the next reading.` : ""}
                    {" "}Bing is asked one call at a time with a pause before each, because it throttles and publishes no limit; a reading therefore takes a minute or two.
                  </p>
                )}
              </div>
            </>
          );
        }}
      </ToolGate>
    </div>
  );
}
