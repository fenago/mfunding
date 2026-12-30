// search-demand / analysis — turns stored readings into what the Keywords page
// shows. Pure: no network, no database, no clock (callers pass every date).
//
// Nothing here makes a number up. A figure is a sum or a difference of figures a
// provider returned; when the inputs are missing the output is `null` plus a
// reason in words. The three "ideas" lists are OUR suggestions, made by the
// plain word rules below, and each one carries the evidence it came from.

import { phraseKey, type MissingSecret, type ProviderError, type Window } from "./providers.ts";

// ── Stored rows (mirror the tables in the search_demand migration) ───────────

export type KeywordSource = "map" | "ruling" | "head_term" | "google_planner" | "owner" | "related";

export interface KeywordRow {
  id: string;
  phrase: string;
  phrase_key: string;
  language: "en" | "es";
  source: KeywordSource;
  status: "tracked" | "archived";
  cluster: string | null;
  other_queries: string[];
  intent: string | null;
  page_type: string | null;
  target_url: string | null;
  page_state: "exists" | "missing" | "unknown";
  demand_evidence: string | null;
  difficulty: string | null;
  difficulty_evidence: string | null;
  click_risk: string | null;
  plan_month: string | null;
  map_score: number | null;
  map_note: string | null;
  needs_ruling: boolean;
  ruling_option_a: string | null;
  ruling_option_b: string | null;
  /** How the last Bing read of this phrase went. null = never asked. */
  bing_status: "ok" | "ok_empty" | "error" | null;
  bing_error: ProviderError | null;
  bing_read_at: string | null;
  /** When Bing was last read successfully for this phrase. */
  bing_ok_at: string | null;
  related_read_at: string | null;
  created_at: string;
}

export interface StatReading {
  phrase_key: string;
  period_start: string;
  impressions: number;
  broad_impressions: number;
}

// ── Bing demand for one phrase ───────────────────────────────────────────────

const DAY = 864e5;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** How far apart Bing's rows are, in days (the middle gap). null = fewer than two rows. We measure it; Bing does not state it. */
export function grainDays(dates: string[]): number | null {
  const d = [...new Set(dates)].sort();
  if (d.length < 2) return null;
  const gaps = d.slice(1).map((x, i) => Math.round((dayMs(x) - dayMs(d[i])) / DAY)).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

export const WINDOW_DAYS = 28;

export interface Demand {
  /** Newest date Bing reported for ANY tracked phrase — both windows are counted back from it. */
  anchor: string;
  /** The recent window covers dates after `recent_after` up to and including `anchor`. */
  recent_after: string;
  prior_after: string;
  /** Sum of Bing's Impressions over the recent window. null = Bing gave no row in it (NOT a zero). */
  recent: number | null;
  broad_recent: number | null;
  recent_rows: number;
  prior: number | null;
  prior_rows: number;
  change: number | null;
  /** (recent − prior) ÷ prior. null when either side is missing or prior is 0. */
  change_ratio: number | null;
  /** Why there is no trend, in our words. null when there is one. */
  no_trend_reason: string | null;
  newest_for_phrase: string | null;
  grain_days: number | null;
}

/** Recent 28 days vs the 28 before, counted back from `anchor`. */
export function demandFor(rows: { date: string; impressions: number; broad_impressions: number }[], anchor: string): Demand {
  const a = dayMs(anchor);
  const recentAfter = a - WINDOW_DAYS * DAY;
  const priorAfter = a - 2 * WINDOW_DAYS * DAY;
  const recent = rows.filter((r) => dayMs(r.date) > recentAfter && dayMs(r.date) <= a);
  const prior = rows.filter((r) => dayMs(r.date) > priorAfter && dayMs(r.date) <= recentAfter);
  const sum = (xs: typeof rows, f: (r: (typeof rows)[number]) => number) => (xs.length ? xs.reduce((t, r) => t + f(r), 0) : null);
  const r = sum(recent, (x) => x.impressions);
  const p = sum(prior, (x) => x.impressions);
  const dates = rows.map((x) => x.date).sort();
  let reason: string | null = null;
  if (r === null) reason = "Bing gave no figure for this phrase in the latest four weeks it reports.";
  else if (p === null) reason = "Bing gave no figure for the four weeks before, so there is nothing to compare with.";
  else if (p === 0) reason = "Bing's figure for the four weeks before is 0, so a percentage cannot be worked out.";
  return {
    anchor,
    recent_after: ymd(recentAfter),
    prior_after: ymd(priorAfter),
    recent: r,
    broad_recent: sum(recent, (x) => x.broad_impressions),
    recent_rows: recent.length,
    prior: p,
    prior_rows: prior.length,
    change: r !== null && p !== null ? r - p : null,
    change_ratio: r !== null && p !== null && p > 0 ? (r - p) / p : null,
    no_trend_reason: reason,
    newest_for_phrase: dates.at(-1) ?? null,
    grain_days: grainDays(dates),
  };
}

// ── Our own position (Search Console, Bing) ──────────────────────────────────

export interface OwnFigures {
  impressions: number;
  clicks: number;
  position: number | null;
}

/** One source of "our own" figures, as last successfully read (or why not). */
export type OwnSource =
  | { state: "ok"; at: string; window: Window | null; rows: Map<string, OwnFigures>; truncated: boolean }
  | { state: "unreadable"; at: string; error: ProviderError }
  | { state: "not_connected"; missing: MissingSecret[] }
  | { state: "never_read" };

export type OwnCell =
  | ({ state: "ok"; at: string; window: Window | null } & OwnFigures)
  /** The source was read, and it has no row for this exact phrase. */
  | { state: "no_row"; at: string; window: Window | null }
  | { state: "unreadable"; at: string; error: ProviderError }
  | { state: "not_connected" }
  | { state: "never_read" };

export function ownCell(src: OwnSource, key: string): OwnCell {
  if (src.state === "ok") {
    const row = src.rows.get(key);
    return row ? { state: "ok", at: src.at, window: src.window, ...row } : { state: "no_row", at: src.at, window: src.window };
  }
  if (src.state === "unreadable") return { state: "unreadable", at: src.at, error: src.error };
  return { state: src.state };
}

// ── Google Keyword Planner figures (looked up by hand, not through an API) ───

export interface GoogleAdsFigures {
  /** Google's own range, as it printed it (e.g. "1K-10K"). A range, not a count. */
  volume_range: string;
  competition: string | null;
  /** Google's "top of page bid" low and high, US dollars a click. null = Google gave none. */
  bid_low: number | null;
  bid_high: number | null;
  /** The months Google's average covers. */
  period: Window;
  /** The day a person looked the figures up. */
  looked_up: string;
  label: string;
}

export type GoogleAdsCell =
  | ({ state: "ok" } & GoogleAdsFigures)
  /** Google figures are loaded, but not for this phrase. That is not "no searches". */
  | { state: "no_row" }
  | { state: "none_loaded" };

export function googleAdsCell(all: Map<string, GoogleAdsFigures> | null, key: string): GoogleAdsCell {
  if (!all || all.size === 0) return { state: "none_loaded" };
  const row = all.get(key);
  return row ? { state: "ok", ...row } : { state: "no_row" };
}

/** The low end of Google's range as a number — used ONLY to put bigger ranges first, never shown. */
export function rangeFloor(range: string): number {
  const m = range.trim().match(/^([\d.]+)\s*([KM]?)/i);
  if (!m) return -1;
  return Number(m[1]) * (m[2].toUpperCase() === "M" ? 1e6 : m[2].toUpperCase() === "K" ? 1e3 : 1);
}

const usd = (n: number) => `$${n.toFixed(2)}`;
/** One sentence of evidence, in plain words, naming Google as the source. */
export function googleAdsSentence(g: GoogleAdsFigures): string {
  const bid =
    g.bid_low !== null && g.bid_high !== null
      ? `advertisers' top-of-page bid ${usd(g.bid_low)} to ${usd(g.bid_high)} a click${g.bid_high >= 50 ? " — a high bid means advertisers pay a lot for each click on this phrase" : ""} (Google's figure, not a forecast of what we would pay)`
      : "Google gave no bid figure";
  return `Google Keyword Planner, looked up by hand ${g.looked_up} (a range, not an exact count): ${g.volume_range} searches a month in the US; competition ${g.competition ?? "not given"}; ${bid}.`;
}

// ── Flags on a phrase (our word rules) ───────────────────────────────────────

const LOAN_WORDS = /\b(loans?|lend(?:ing|ers?)|pr[eé]stamos?)\b/i;
const ADVANCE_WORDS = /(merchant cash advance|\bmca\b|cash advance|\badelanto)/i;
const DEBT_RELIEF_WORDS = /\b(debt relief|debt settlement|settlement|consolidat\w*|restructur\w*|get out of|default(?:ed)?|lawsuit|sued)\b/i;

/** The searcher called an advance a loan. An advance is a purchase of future receivables, not a loan — the phrase is theirs, quoted. */
export const loanWordedAdvance = (phrase: string): boolean => LOAN_WORDS.test(phrase) && ADVANCE_WORDS.test(phrase);
/** Debt-relief wording. The keyword map says these are not to be built on mfunding.net. */
export const debtReliefWorded = (phrase: string): boolean => DEBT_RELIEF_WORDS.test(phrase);

export interface Flags {
  needs_ruling: boolean;
  loan_worded_advance: boolean;
  debt_relief: boolean;
}

// ── The tracked-keyword table ────────────────────────────────────────────────

export type BingCell =
  | { state: "ok"; at: string; demand: Demand }
  /** Bing answered with no rows at all for this phrase. Not a zero. */
  | { state: "empty"; at: string }
  /** The last attempt failed. `last_good` is the older saved figure, when there is one — shown as old, never as current. */
  | { state: "unreadable"; at: string | null; error: ProviderError; last_good: { at: string; demand: Demand } | null }
  | { state: "never_read" };

export interface KeywordView {
  id: string;
  phrase: string;
  language: "en" | "es";
  source: KeywordSource;
  cluster: string | null;
  other_queries: string[];
  intent: string | null;
  page_type: string | null;
  target_url: string | null;
  page_state: "exists" | "missing" | "unknown";
  demand_evidence: string | null;
  difficulty: string | null;
  difficulty_evidence: string | null;
  click_risk: string | null;
  plan_month: string | null;
  map_score: number | null;
  map_note: string | null;
  ruling_option_a: string | null;
  ruling_option_b: string | null;
  flags: Flags;
  bing: BingCell;
  google: OwnCell;
  bing_site: OwnCell;
  google_ads: GoogleAdsCell;
}

const flagsFor = (phrase: string, needsRuling = false): Flags => ({
  needs_ruling: needsRuling,
  loan_worded_advance: loanWordedAdvance(phrase),
  debt_relief: debtReliefWorded(phrase),
});

export function keywordViews(keywords: KeywordRow[], stats: StatReading[], anchor: string | null, gsc: OwnSource, bingSite: OwnSource, googleAds: Map<string, GoogleAdsFigures> | null = null): KeywordView[] {
  const by = new Map<string, { date: string; impressions: number; broad_impressions: number }[]>();
  for (const s of stats) {
    const list = by.get(s.phrase_key) ?? [];
    list.push({ date: s.period_start, impressions: s.impressions, broad_impressions: s.broad_impressions });
    by.set(s.phrase_key, list);
  }
  return keywords
    .filter((k) => k.status === "tracked")
    .map((k): KeywordView => {
      let bing: BingCell;
      const saved = by.get(k.phrase_key) ?? [];
      if (k.bing_status === null) bing = { state: "never_read" };
      else if (k.bing_status === "error") {
        bing = {
          state: "unreadable",
          at: k.bing_read_at,
          error: k.bing_error ?? { provider: "MFunding database", said_by: "us", step: "read the saved Bing answer", http_status: null, message: "The last Bing read of this phrase failed and its reason was not saved." },
          last_good: k.bing_ok_at && anchor && saved.length ? { at: k.bing_ok_at, demand: demandFor(saved, anchor) } : null,
        };
      } else if (k.bing_status === "ok_empty") bing = { state: "empty", at: k.bing_read_at ?? "" };
      else if (!anchor) bing = { state: "unreadable", at: k.bing_read_at, last_good: null, error: { provider: "MFunding database", said_by: "us", step: "read the saved Bing figures", http_status: null, message: "This phrase is marked as read from Bing, but no saved Bing figures were found." } };
      else bing = { state: "ok", at: k.bing_read_at ?? "", demand: demandFor(saved, anchor) };
      return {
        id: k.id,
        phrase: k.phrase,
        language: k.language,
        source: k.source,
        cluster: k.cluster,
        other_queries: k.other_queries ?? [],
        intent: k.intent,
        page_type: k.page_type,
        target_url: k.target_url,
        page_state: k.page_state,
        demand_evidence: k.demand_evidence,
        difficulty: k.difficulty,
        difficulty_evidence: k.difficulty_evidence,
        click_risk: k.click_risk,
        plan_month: k.plan_month,
        map_score: k.map_score,
        map_note: k.map_note,
        ruling_option_a: k.ruling_option_a,
        ruling_option_b: k.ruling_option_b,
        flags: flagsFor(k.phrase, k.needs_ruling),
        bing,
        google: ownCell(gsc, k.phrase_key),
        bing_site: ownCell(bingSite, k.phrase_key),
        google_ads: googleAdsCell(googleAds, k.phrase_key),
      };
    });
}

// ── Related phrases (GetRelatedKeywords, two windows) ────────────────────────

export interface RelatedReading {
  phrase: string;
  phrase_key: string;
  /** phrase_key of the tracked phrase Bing was asked about. */
  scope: string;
  period_start: string;
  period_end: string;
  impressions: number;
  broad_impressions: number;
}

export interface RelatedView {
  phrase: string;
  /** The tracked phrases Bing listed this one beside. */
  related_to: string[];
  recent: number | null;
  broad_recent: number | null;
  /** null = the phrase is not in Bing's list for the earlier window (Bing's lists may be cut short — not a zero). */
  prior: number | null;
  tracked: boolean;
  flags: Flags;
}

export function relatedViews(readings: RelatedReading[], recent: Window, prior: Window, seedNames: Map<string, string>, trackedKeys: Set<string>): RelatedView[] {
  const by = new Map<string, RelatedView & { seeds: Set<string> }>();
  for (const r of readings) {
    const isRecent = r.period_start === recent.start && r.period_end === recent.end;
    const isPrior = r.period_start === prior.start && r.period_end === prior.end;
    if (!isRecent && !isPrior) continue;
    const x = by.get(r.phrase_key) ?? { phrase: r.phrase, related_to: [], recent: null, broad_recent: null, prior: null, tracked: trackedKeys.has(r.phrase_key), flags: flagsFor(r.phrase), seeds: new Set<string>() };
    x.seeds.add(seedNames.get(r.scope) ?? r.scope);
    // The same phrase can be listed beside several seeds. Keep the largest figure Bing gave for the window.
    if (isRecent && (x.recent === null || r.impressions > x.recent)) {
      x.recent = r.impressions;
      x.broad_recent = r.broad_impressions;
    }
    if (isPrior && (x.prior === null || r.impressions > x.prior)) x.prior = r.impressions;
    by.set(r.phrase_key, x);
  }
  return [...by.values()].map(({ seeds, ...v }) => ({ ...v, related_to: [...seeds].sort() }));
}

// ── What's hot ───────────────────────────────────────────────────────────────

export interface HotItem {
  phrase: string;
  kind: "tracked" | "related";
  recent: number;
  prior: number;
  change: number;
  change_ratio: number | null;
  /** In words: which two periods were compared. */
  basis: string;
  related_to: string[];
  tracked: boolean;
  flags: Flags;
}

export interface Hot {
  /** Bing figure rose, biggest rise in searches first. */
  rising: HotItem[];
  /** In Bing's related list for the recent window but not the earlier one. */
  newly_listed: RelatedView[];
}

export function hot(keywords: KeywordView[], related: RelatedView[], windows: { recent: Window; prior: Window } | null, limit = 15): Hot {
  const rising: HotItem[] = [];
  for (const k of keywords) {
    if (k.bing.state !== "ok") continue;
    const d = k.bing.demand;
    if (d.recent === null || d.prior === null || d.change === null || d.change <= 0) continue;
    rising.push({
      phrase: k.phrase,
      kind: "tracked",
      recent: d.recent,
      prior: d.prior,
      change: d.change,
      change_ratio: d.change_ratio,
      basis: `Bing, four weeks to ${d.anchor} against the four weeks to ${d.recent_after}`,
      related_to: [],
      tracked: true,
      flags: k.flags,
    });
  }
  const trackedKeys = new Set(keywords.map((k) => phraseKey(k.phrase)));
  const newly: RelatedView[] = [];
  for (const r of related) {
    if (trackedKeys.has(phraseKey(r.phrase))) continue; // already counted from its own history
    if (r.recent === null) continue;
    if (r.prior === null) {
      newly.push(r);
      continue;
    }
    const change = r.recent - r.prior;
    if (change <= 0 || !windows) continue;
    rising.push({
      phrase: r.phrase,
      kind: "related",
      recent: r.recent,
      prior: r.prior,
      change,
      change_ratio: r.prior > 0 ? change / r.prior : null,
      basis: `Bing, ${windows.recent.start} to ${windows.recent.end} against ${windows.prior.start} to ${windows.prior.end}`,
      related_to: r.related_to,
      tracked: false,
      flags: r.flags,
    });
  }
  rising.sort((a, b) => b.change - a.change || b.recent - a.recent || a.phrase.localeCompare(b.phrase));
  newly.sort((a, b) => (b.recent ?? 0) - (a.recent ?? 0) || a.phrase.localeCompare(b.phrase));
  return { rising: rising.slice(0, limit), newly_listed: newly.slice(0, limit) };
}

// ── Ideas (OURS) ─────────────────────────────────────────────────────────────

const QUESTION = /^(how|what|why|can|is|are|do|does|which|when|where|should|qu[eé]|c[oó]mo|cu[aá]nto)\b/i;
const EXPLAIN = /\b(vs\.?|versus|difference|meaning|mean|explained|requirements?|requisitos)\b/i;
const TOOL = /\b(calculators?|calculate|calculadora|quiz|estimator|checker|template|scorecard|score|formula|how much)\b/i;
const BUYING = /\b(apply|get|best|rates?|companies|company|lenders?|funders?|providers?|near me|same day|fast|quick|bad credit|online)\b/i;

export type IdeaKind = "guide" | "tool" | "ad";

export interface Idea {
  phrase: string;
  /** Why we put it in this list — our words. */
  why: string;
  /** Where that came from: figures and notes, each naming its source. */
  evidence: string[];
  bing_recent: number | null;
  /** Google Keyword Planner figures for this exact phrase, when they were looked up. */
  google_ads: GoogleAdsFigures | null;
  /** The keyword map's own score, when the phrase is on the map. Used only to order phrases that have no Bing figure. */
  map_score: number | null;
  origin: "tracked" | "related";
  tracked: boolean;
  flags: Flags;
}

export type Ideas = Record<IdeaKind, Idea[]>;

function kindOf(phrase: string, intent: string | null, pageType: string | null, hasBid = false): { kind: IdeaKind; why: string } | null {
  const i = (intent ?? "").toLowerCase();
  const p = (pageType ?? "").toLowerCase();
  if (p.includes("tool") || TOOL.test(phrase)) {
    return { kind: "tool", why: p.includes("tool") ? "The keyword map marks this as a job for a tool." : "The phrase asks for a number, a score or a calculator." };
  }
  if (i.includes("buy")) return { kind: "ad", why: "The keyword map reads this as someone ready to get funding." };
  if (QUESTION.test(phrase) || EXPLAIN.test(phrase) || /learn|problem|compare|qualify/.test(i) || /guide|explainer|comparison|report/.test(p)) {
    return { kind: "guide", why: QUESTION.test(phrase) ? "The phrase is a question a page can answer." : "The searcher wants something explained or compared." };
  }
  if (!intent && BUYING.test(phrase)) return { kind: "ad", why: "The wording suggests someone choosing a provider." };
  if (hasBid) return { kind: "ad", why: "Advertisers already bid on this phrase in Google." };
  return null;
}

export function ideas(keywords: KeywordView[], related: RelatedView[], relatedWindow: Window | null, limit = 10): Ideas {
  const out: Ideas = { guide: [], tool: [], ad: [] };
  const seen = new Set<string>();
  const push = (kind: IdeaKind, idea: Idea) => {
    const k = phraseKey(idea.phrase);
    if (seen.has(k)) return;
    seen.add(k);
    out[kind].push(idea);
  };
  for (const k of keywords) {
    if (k.flags.debt_relief) continue;
    const g = k.google_ads.state === "ok" ? k.google_ads : null;
    const c = kindOf(k.phrase, k.intent, k.page_type, !!g && g.bid_high !== null);
    if (!c) continue;
    const d = k.bing.state === "ok" ? k.bing.demand : null;
    const evidence: string[] = [];
    if (g) evidence.push(googleAdsSentence(g));
    else if (c.kind === "ad") evidence.push(k.google_ads.state === "no_row" ? "No Google Keyword Planner figure was looked up for this phrase, so there is no bid range." : "No Google Keyword Planner figures are loaded, so there is no bid range.");
    if (d && d.recent !== null) evidence.push(`Bing: ${d.recent.toLocaleString("en-US")} searches in the four weeks to ${d.anchor}.`);
    else if (k.bing.state === "unreadable") evidence.push("Bing could not be read for this phrase, so there is no search figure.");
    else evidence.push("No Bing search figure for this phrase yet.");
    if (k.demand_evidence) evidence.push(`Keyword map: ${k.demand_evidence}`);
    if (k.page_state === "missing") evidence.push(`We have no page for it yet${k.target_url ? ` (planned: ${k.target_url})` : ""}.`);
    else if (k.page_state === "exists" && k.target_url) evidence.push(`Our page: ${k.target_url}`);
    if (k.google.state === "ok") evidence.push(`Google shows us for it: ${k.google.impressions.toLocaleString("en-US")} times, ${k.google.clicks.toLocaleString("en-US")} clicks.`);
    push(c.kind, { phrase: k.phrase, why: c.why, evidence, bing_recent: d?.recent ?? null, google_ads: g ? (({ state: _s, ...rest }) => rest)(g) : null, map_score: k.map_score, origin: "tracked", tracked: true, flags: k.flags });
  }
  for (const r of related) {
    if (r.tracked || r.flags.debt_relief || r.recent === null) continue;
    const c = kindOf(r.phrase, null, null);
    if (!c) continue;
    push(c.kind, {
      phrase: r.phrase,
      why: c.why,
      evidence: [
        `Bing: ${r.recent.toLocaleString("en-US")} searches${relatedWindow ? ` from ${relatedWindow.start} to ${relatedWindow.end}` : ""}.`,
        `Bing lists it beside: ${r.related_to.join("; ")}.`,
      ],
      bing_recent: r.recent,
      google_ads: null,
      map_score: null,
      origin: "related",
      tracked: false,
      flags: r.flags,
    });
  }
  const rank = (a: Idea, b: Idea) => (b.bing_recent ?? -1) - (a.bing_recent ?? -1) || (b.map_score ?? -1) - (a.map_score ?? -1) || a.phrase.localeCompare(b.phrase);
  // Ad tests: phrases with a Google range first, bigger range first (Google's range, our ordering).
  const adRank = (a: Idea, b: Idea) => (b.google_ads ? rangeFloor(b.google_ads.volume_range) : -1) - (a.google_ads ? rangeFloor(a.google_ads.volume_range) : -1) || rank(a, b);
  for (const kind of ["guide", "tool", "ad"] as const) out[kind] = out[kind].sort(kind === "ad" ? adRank : rank).slice(0, limit);
  return out;
}
