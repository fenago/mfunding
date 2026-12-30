// Counting helpers and the Overview headline for "Indexed pages". Kept apart from
// indexing.tsx so that file exports components only.

import type { IndexingData } from "../../../services/sitePerformanceService";

export const googleAnswered = (d: IndexingData) => d.totals.google.indexed + d.totals.google.not_indexed + d.totals.google.unknown;
export const bingAnswered = (d: IndexingData) => d.totals.bing.in_search + d.totals.bing.crawled + d.totals.bing.discovered + d.totals.bing.no_record;
/** Pages whose Bing search data (GetUrlTrafficInfo) was actually read. Only these can be counted as shown / not shown. */
export const bingSearchRead = (d: IndexingData) => d.rows.filter((r) => r.bing.verdict !== "unreadable" && r.bing.verdict !== "not_checked" && r.bing.traffic?.ok).length;
/** Is this the same web address, ignoring a trailing slash and the host's letter case? */
export const sameAddress = (a: string, b: string): boolean => {
  const norm = (u: string) => {
    try {
      const p = new URL(u);
      return `${p.protocol}//${p.host.toLowerCase()}${p.pathname.replace(/\/+$/, "") || "/"}${p.search}`;
    } catch {
      return u.trim();
    }
  };
  return norm(a) === norm(b);
};
export const bingCrawled = (d: IndexingData) => d.rows.filter((r) => r.bing.verdict !== "unreadable" && r.bing.verdict !== "not_checked" && r.bing.last_crawled_date).length;

/** One line for the Overview. A search engine that answered for no page gets words, never "0 of N". */
export function indexingHeadline(d: IndexingData): string {
  const m = d.totals.pages;
  const unread = (n: number) => (n ? ` (${n} could not be read)` : "");
  const google =
    googleAnswered(d) === 0
      ? d.google.status === "not_connected"
        ? "Google: not connected"
        : "Google: no page could be read"
      : `Google ${d.totals.google.indexed} of ${m} indexed${unread(d.totals.google.unreadable + d.totals.google.not_checked)}`;
  const bing =
    bingAnswered(d) === 0
      ? d.bing.status === "not_connected"
        ? "Bing: not connected"
        : "Bing: no page could be read"
      : `Bing ${bingCrawled(d)} of ${m} crawled, ${bingSearchRead(d) === 0 ? "search data not read for any page" : `${d.totals.bing.in_search} shown in search of the ${bingSearchRead(d)} whose search data was read`}${unread(d.totals.bing.unreadable + d.totals.bing.not_checked)}`;
  return `${google} · ${bing}`;
}
