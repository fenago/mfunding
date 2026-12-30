// The five panels of /admin/keywords. Every panel ends with a SourceLine saying
// where its numbers come from and how old they are.

import { Fragment, useState } from "react";
import type { ReactNode } from "react";
import { lookupPhrase, phraseKey } from "../../../services/searchDemandService";
import type { Answer, HotItem, Idea, KeywordView, LookupAnswer, Overview, OwnSummary, ProviderError, RelatedView, SourceName, SourceSummary } from "../../../services/searchDemandService";
import { fmtDay, fmtInt, fmtWhen, fmtWindow, intentPlain } from "./format";
import { BingDemandCell, Card, ErrorDetail, ErrorPanel, GoogleAdsCellView, GoogleAdsFiguresView, Note, OwnPositionCell, SourceLine, Tags, Trend, TwoStep } from "./parts";

export interface Actions {
  /** Add a phrase to the tracked list. Resolves to an error to show, or null. */
  track: (phrase: string, language: "en" | "es", from?: string) => Promise<ProviderError | null>;
  untrack: (id: string) => Promise<ProviderError | null>;
}

const TH = "px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 align-bottom";
const TD = "px-3 py-2 align-top text-sm text-gray-700 dark:text-gray-200";
const ROW = "border-t border-gray-100 dark:border-gray-700";
const EMPTY = "px-4 py-6 text-sm text-gray-500 dark:text-gray-400";

const guessLanguage = (phrase: string): "en" | "es" => (/[áéíóúñ¿¡]|\b(para|negocios?|pr[eé]stamos?|cr[eé]dito|adelanto|financiamiento|dinero|r[aá]pido)\b/i.test(phrase) ? "es" : "en");

// ── Wording shared by the source lines ───────────────────────────────────────

function bingLine(view: Overview): string {
  const s = view.sources.bing_keywords;
  if (!s.latest) return "Bing has not been read yet — the first reading runs on the weekly schedule, or when you press “Read now”.";
  const anchor = view.bing.anchor ? ` Bing's newest figure is dated ${fmtDay(view.bing.anchor)}.` : "";
  const good = s.last_ok_at ? ` Last reading that got figures: ${fmtWhen(s.last_ok_at)}.` : " No reading has returned figures yet.";
  return `Bing Webmaster keyword research, United States. Last asked ${fmtWhen(s.latest.at)}.${good}${anchor}`;
}
function ownLine(name: string, o: OwnSummary): string {
  if (o.state === "ok") return `${name}: ${fmtWindow(o.window)}, read ${fmtWhen(o.at)}${o.truncated ? " (the list was cut at the provider's row limit)" : ""}.`;
  if (o.state === "unreadable") return `${name}: could not be read on ${fmtWhen(o.at)} — see Sources.`;
  if (o.state === "not_connected") return `${name}: not connected.`;
  return `${name}: not read yet.`;
}
function googleAdsLine(view: Overview): string {
  const k = view.keyword_planner;
  if (!k.loaded) return "Google Keyword Planner: no figures loaded.";
  return `Google Keyword Planner: ${k.loaded} phrases looked up by hand on ${k.looked_up.map(fmtDay).join(", ")} — ranges, not exact counts, and they change only when someone looks them up again.`;
}

// ── Tracked keywords ─────────────────────────────────────────────────────────

function PageCell({ k }: { k: KeywordView }) {
  if (k.page_state === "missing") {
    return (
      <div>
        <span className="inline-block text-[11px] font-medium px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">page missing</span>
        {k.target_url && <div className="text-xs text-gray-400 break-words">planned: {k.target_url.replace(/^new\s+/i, "")}</div>}
      </div>
    );
  }
  if (k.page_state === "exists" && k.target_url) return <span className="text-xs break-words">{k.target_url}</span>;
  return <span className="text-xs text-gray-400">No page chosen</span>;
}

function Detail({ k }: { k: KeywordView }) {
  const line = (label: string, value: ReactNode) =>
    value ? (
      <p>
        <span className="font-semibold">{label}: </span>
        {value}
      </p>
    ) : null;
  const d = k.bing.state === "ok" ? k.bing.demand : null;
  return (
    <div className="space-y-1.5 text-xs text-gray-600 dark:text-gray-300">
      {line("Also searched as", k.other_queries.join(" · "))}
      {line("What kind of page", k.page_type)}
      {line("Why we think people search this (our keyword map)", k.demand_evidence)}
      {line("How hard it looks (our keyword map)", [k.difficulty, k.difficulty_evidence].filter(Boolean).join(" — "))}
      {line("Risk the searcher never clicks (our keyword map)", k.click_risk)}
      {line("Note", k.map_note)}
      {d && (
        <p>
          <span className="font-semibold">Bing's two figures, four weeks to {fmtDay(d.anchor)}: </span>
          Impressions {d.recent === null ? "no figure" : fmtInt(d.recent)} · BroadImpressions {d.broad_recent === null ? "no figure" : fmtInt(d.broad_recent)}
          {d.prior !== null && <> · the four weeks before: Impressions {fmtInt(d.prior)}</>}. Microsoft's reference does not define the two; the page uses Impressions (the phrase itself).
          {d.no_trend_reason && <> {d.no_trend_reason}</>}
        </p>
      )}
      {k.bing.state === "unreadable" && <ErrorDetail error={k.bing.error} />}
      {k.google.state === "unreadable" && <ErrorDetail error={k.google.error} />}
      {k.bing_site.state === "unreadable" && <ErrorDetail error={k.bing_site.error} />}
    </div>
  );
}

function KeywordTable({ rows, actions, ruling }: { rows: KeywordView[]; actions: Actions; ruling?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; error: ProviderError } | null>(null);
  if (!rows.length) return <p className={EMPTY}>No phrases in this group.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full">
        <thead>
          <tr>
            <th className={TH}>Phrase people type</th>
            <th className={TH}>What the searcher wants</th>
            <th className={TH}>Our page</th>
            <th className={TH}>
              Bing searches
              <div className="font-normal">latest 4 weeks · change</div>
            </th>
            <th className={TH}>
              Google (looked up by hand)
              <div className="font-normal">monthly range · competition · bid</div>
            </th>
            <th className={TH}>
              Where we show in Google
              <div className="font-normal">average position</div>
            </th>
            <th className={TH}>Where we show in Bing</th>
            <th className={TH}>
              How hard
              <div className="font-normal">plan month</div>
            </th>
            <th className={TH} />
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => (
            <Fragment key={k.id}>
              <tr className={ROW}>
                <td className={TD}>
                  <button onClick={() => setOpen(open === k.id ? null : k.id)} className="text-left font-medium text-gray-900 dark:text-white hover:underline" aria-expanded={open === k.id}>
                    {k.phrase}
                  </button>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Tags flags={k.flags} language={k.language} />
                  </div>
                  {ruling && (k.ruling_option_a || k.ruling_option_b) && (
                    <div className="mt-2 space-y-1 text-xs text-gray-600 dark:text-gray-300 max-w-sm">
                      {k.ruling_option_a && (
                        <p>
                          <span className="font-semibold">Option A: </span>
                          {k.ruling_option_a}
                        </p>
                      )}
                      {k.ruling_option_b && (
                        <p>
                          <span className="font-semibold">Option B: </span>
                          {k.ruling_option_b}
                        </p>
                      )}
                    </div>
                  )}
                  {ruling && !k.ruling_option_a && !k.ruling_option_b && k.map_note && <p className="mt-2 text-xs text-gray-600 dark:text-gray-300 max-w-sm">{k.map_note}</p>}
                </td>
                <td className={TD}>{intentPlain(k.intent)}</td>
                <td className={TD}>
                  <PageCell k={k} />
                </td>
                <td className={TD}>
                  <BingDemandCell cell={k.bing} />
                </td>
                <td className={TD}>
                  <GoogleAdsCellView cell={k.google_ads} />
                </td>
                <td className={TD}>
                  <OwnPositionCell cell={k.google} who="Google" />
                </td>
                <td className={TD}>
                  <OwnPositionCell cell={k.bing_site} who="Bing" />
                </td>
                <td className={TD}>
                  {k.difficulty ?? <span className="text-xs text-gray-400">not rated</span>}
                  {k.plan_month && <div className="text-xs text-gray-400">{k.plan_month}</div>}
                </td>
                <td className={`${TD} whitespace-nowrap`}>
                  <TwoStep
                    label="Stop tracking"
                    confirmLabel="Yes, stop tracking"
                    tone="danger"
                    armed={armed === k.id}
                    busy={busy === k.id}
                    onArm={() => setArmed(k.id)}
                    onCancel={() => setArmed(null)}
                    onFire={() => {
                      setBusy(k.id);
                      void actions.untrack(k.id).then((e) => {
                        setBusy(null);
                        setArmed(null);
                        setFailed(e ? { id: k.id, error: e } : null);
                      });
                    }}
                  />
                </td>
              </tr>
              {(open === k.id || failed?.id === k.id) && (
                <tr className="bg-gray-50 dark:bg-gray-900/40">
                  <td colSpan={9} className="px-4 py-3">
                    {failed?.id === k.id && (
                      <div className="mb-3">
                        <p className="text-sm font-semibold text-red-600 dark:text-red-400">This phrase is still tracked — the change was not saved.</p>
                        <ErrorDetail error={failed.error} />
                      </div>
                    )}
                    {open === k.id && <Detail k={k} />}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TrackedTab({ view, actions }: { view: Overview; actions: Actions }) {
  const byDemand = (a: KeywordView, b: KeywordView) => {
    const n = (k: KeywordView) => (k.bing.state === "ok" && k.bing.demand.recent !== null ? k.bing.demand.recent : -1);
    return n(b) - n(a) || (b.map_score ?? -1) - (a.map_score ?? -1) || a.phrase.localeCompare(b.phrase);
  };
  const all = [...view.keywords].sort(byDemand);
  const ruling = all.filter((k) => k.flags.needs_ruling);
  const rest = all.filter((k) => !k.flags.needs_ruling);
  const groups: { title: string; blurb: string; rows: KeywordView[]; ruling?: boolean }[] = [
    { title: "On the keyword map", blurb: "The phrases our keyword map picked to go after, each tied to a page. Sorted by Bing searches where Bing gave a figure, then by the map's own score.", rows: rest.filter((k) => k.source === "map") },
    {
      title: "Needs your ruling",
      blurb:
        "People type the word “loan” here, but what we would usually offer them is an advance — a purchase of future receivables, which is not a loan. We do not describe an advance with that word, so these phrases wait for your decision. They are shown, not hidden, so you can see how much is searched before you rule.",
      rows: ruling,
      ruling: true,
    },
    { title: "Big general terms — the map says do not chase yet", blurb: "Tracked so you can see their size. Click a phrase for the map's reason and what to do instead.", rows: rest.filter((k) => k.source === "head_term") },
    { title: "Added with Google figures", blurb: "Phrases that are not on the keyword map but were looked up in Google Keyword Planner. Real loan products (SBA, term, line of credit, equipment, DSCR, construction, commercial mortgage) use lending words normally.", rows: rest.filter((k) => k.source === "google_planner") },
    { title: "Added by you", blurb: "Phrases added from the look-up or from Bing's related phrases.", rows: rest.filter((k) => k.source === "owner" || k.source === "related") },
  ];
  return (
    <div className="space-y-5">
      {groups.map((g) => (
        <Card key={g.title} title={`${g.title} (${g.rows.length})`}>
          <p className="px-4 pt-3 pb-2 text-sm text-gray-600 dark:text-gray-300">{g.blurb}</p>
          <KeywordTable rows={g.rows} actions={actions} ruling={g.ruling} />
          <SourceLine>
            {bingLine(view)} These are Bing's figures, not Google's. {googleAdsLine(view)} {ownLine("Where we show in Google (Search Console)", view.own.gsc)} {ownLine("Where we show in Bing (Bing Webmaster)", view.own.bing_site)} “How hard”, plan month and the
            searcher's intent are ours, from the keyword map — not a provider's.
          </SourceLine>
        </Card>
      ))}
    </div>
  );
}

// ── Look up a phrase ─────────────────────────────────────────────────────────

function AddButton({ phrase, language, from, tracked, actions }: { phrase: string; language: "en" | "es"; from?: string; tracked: boolean | null; actions: Actions }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<ProviderError | null>(null);
  if (tracked === true || state === "done") return <span className="text-xs text-gray-400">tracked</span>;
  return (
    <div>
      <button
        disabled={state === "busy"}
        onClick={() => {
          setState("busy");
          void actions.track(phrase, language, from).then((e) => {
            setError(e);
            setState(e ? "idle" : "done");
          });
        }}
        className="text-xs text-ocean-blue hover:underline disabled:opacity-50 whitespace-nowrap"
      >
        {state === "busy" ? "Adding…" : "Add to tracked"}
      </button>
      {tracked === null && <div className="text-[11px] text-gray-400">could not check whether it is already tracked</div>}
      {error && (
        <div className="mt-1 max-w-xs">
          <p className="text-xs font-semibold text-red-600 dark:text-red-400">Not added.</p>
          <ErrorDetail error={error} />
        </div>
      )}
    </div>
  );
}

export function LookupTab({ view, actions }: { view: Overview; actions: Actions }) {
  const [phrase, setPhrase] = useState("");
  const [language, setLanguage] = useState<"en" | "es">("en");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer<LookupAnswer> | null>(null);
  const run = () => {
    if (!phrase.trim() || busy) return;
    setBusy(true);
    void lookupPhrase(phrase, language).then((a) => {
      setAnswer(a);
      setBusy(false);
    });
  };
  const r = answer?.ok ? answer.result : null;
  const trackedKeys = answer?.ok ? answer.tracked_keys : null;
  const isTracked = (p: string): boolean | null => (trackedKeys ? trackedKeys.includes(phraseKey(p)) : null);
  const ads = answer?.ok ? answer.google_ads : null;
  return (
    <div className="space-y-5">
      <Card title="Look up any phrase">
        <div className="p-4 space-y-3">
          <p className="text-sm text-gray-600 dark:text-gray-300">
            Type what you think a business owner would search. We ask Bing how often it is searched and which phrases Bing lists beside it. Each look-up uses {view.budget.lookup_bing_calls} of the {view.budget.bing_calls_per_day} Bing requests we allow
            ourselves a day ({fmtInt(view.budget.bing_calls_last_24h)} used in the last 24 hours).
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && run()}
              maxLength={100}
              placeholder="for example: working capital for restaurants"
              className="flex-1 min-w-[16rem] px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-gray-900 dark:text-white"
              aria-label="Phrase to look up"
            />
            <select value={language} onChange={(e) => setLanguage(e.target.value === "es" ? "es" : "en")} className="px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-gray-900 dark:text-white" aria-label="Language">
              <option value="en">English</option>
              <option value="es">Spanish</option>
            </select>
            <button onClick={run} disabled={busy || !phrase.trim()} className="px-4 py-2 rounded-lg bg-ocean-blue text-white text-sm font-semibold disabled:opacity-50">
              {busy ? "Asking Bing…" : "Look up"}
            </button>
          </div>
        </div>
      </Card>

      {answer && !answer.ok && <ErrorPanel title="The look-up did not run" error={answer.error} />}
      {r?.refused && <ErrorPanel title="Bing was not asked" error={r.refused} />}
      {r && !r.refused && r.missing && (
        <Note>
          <p className="font-semibold">Bing is not connected, so nothing was looked up.</p>
          <ul className="mt-1 list-disc pl-5">
            {r.missing.map((m) => (
              <li key={m.name}>
                <span className="font-mono text-xs">{m.name}</span> — {m.where}
              </li>
            ))}
          </ul>
        </Note>
      )}

      {r && !r.refused && r.stats && (
        <Card title={`“${r.phrase}” — how often it is searched on Bing`} right={<AddButton phrase={r.phrase} language={r.language} tracked={isTracked(r.phrase)} actions={actions} />}>
          {!r.stats.ok ? (
            <div className="p-4">
              <p className="mb-2 text-sm font-semibold text-red-600 dark:text-red-400">Could not be read. This is not a zero.</p>
              <ErrorDetail error={r.stats.error} />
            </div>
          ) : r.stats.value.rows.length === 0 ? (
            <p className={EMPTY}>Bing answered with no figures for this phrase. Bing does not say whether that means nobody searches it or too few to report.</p>
          ) : (
            <div className="p-4 space-y-3">
              {r.stats.value.demand && r.stats.value.demand.recent !== null ? (
                <p className="text-sm text-gray-700 dark:text-gray-200">
                  <span className="text-2xl font-bold text-gray-900 dark:text-white">{fmtInt(r.stats.value.demand.recent)}</span> Bing searches in the four weeks to {fmtDay(r.stats.value.demand.anchor)}{" "}
                  <Trend ratio={r.stats.value.demand.change_ratio} change={r.stats.value.demand.change} />
                  {r.stats.value.demand.prior !== null && <span className="text-gray-500"> (the four weeks before: {fmtInt(r.stats.value.demand.prior)})</span>}
                </p>
              ) : (
                <p className="text-sm text-gray-500">Bing gave figures, but none in its latest four weeks.</p>
              )}
              {r.stats.value.demand?.no_trend_reason && <p className="text-xs text-gray-500">{r.stats.value.demand.no_trend_reason}</p>}
              <div className="overflow-x-auto">
                <table className="min-w-[20rem]">
                  <thead>
                    <tr>
                      <th className={TH}>Bing's date</th>
                      <th className={TH}>Impressions</th>
                      <th className={TH}>BroadImpressions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...r.stats.value.rows].reverse().map((row) => (
                      <tr key={row.date} className={ROW}>
                        <td className={TD}>{fmtDay(row.date)}</td>
                        <td className={TD}>{fmtInt(row.impressions)}</td>
                        <td className={TD}>{fmtInt(row.broad_impressions)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {ads === null ? (
            <p className="px-4 pb-3 text-xs text-red-600 dark:text-red-400">The saved Google figures could not be read, so none are shown.</p>
          ) : ads[phraseKey(r.phrase)] ? (
            <div className="px-4 pb-3">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400">Google, for this exact phrase:</p>
              <GoogleAdsFiguresView g={ads[phraseKey(r.phrase)]} />
            </div>
          ) : (
            <p className="px-4 pb-3 text-xs text-gray-500 dark:text-gray-400">
              No Google figure for this phrase: Google figures are looked up by hand in Keyword Planner ({answer?.ok ? (answer.google_ads_loaded ?? 0) : 0} phrases so far), and this one was not among them. That is not “no searches”.
            </p>
          )}
          <SourceLine>
            Bing Webmaster keyword research (GetKeywordStats), United States, asked just now ({fmtWhen(r.read_at)}). “Impressions” and “BroadImpressions” are Bing's own column names; Microsoft's reference does not define them — we read Impressions as searches
            for the phrase itself and BroadImpressions as including longer phrases that contain it. Bing's figures, not Google's.
          </SourceLine>
        </Card>
      )}

      {r && !r.refused && r.related && (
        <Card title="Phrases Bing lists beside it">
          {!r.related.ok ? (
            <div className="p-4">
              <p className="mb-2 text-sm font-semibold text-red-600 dark:text-red-400">Could not be read. This is not “no related phrases”.</p>
              <ErrorDetail error={r.related.error} />
            </div>
          ) : r.related.value.rows.length === 0 ? (
            <p className={EMPTY}>Bing answered with no related phrases.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full">
                <thead>
                  <tr>
                    <th className={TH}>Phrase</th>
                    <th className={TH}>Impressions</th>
                    <th className={TH}>BroadImpressions</th>
                    <th className={TH}>Google (looked up by hand)</th>
                    <th className={TH} />
                  </tr>
                </thead>
                <tbody>
                  {r.related.value.rows.map((row) => (
                    <tr key={row.phrase} className={ROW}>
                      <td className={TD}>{row.phrase}</td>
                      <td className={TD}>{fmtInt(row.impressions)}</td>
                      <td className={TD}>{fmtInt(row.broad_impressions)}</td>
                      <td className={TD}>{ads && ads[phraseKey(row.phrase)] ? <GoogleAdsFiguresView g={ads[phraseKey(row.phrase)]} /> : <span className="text-xs text-gray-400">{ads === null ? "could not be read" : "Not looked up"}</span>}</td>
                      <td className={TD}>
                        <AddButton phrase={row.phrase} language={r.language} from={r.phrase} tracked={isTracked(row.phrase)} actions={actions} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <SourceLine>
            Bing Webmaster keyword research (GetRelatedKeywords), United States{r.related.ok ? `, ${fmtWindow(r.related.value.window)}` : ""}, asked just now ({fmtWhen(r.read_at)}). Bing's figures, not Google's.
          </SourceLine>
        </Card>
      )}
    </div>
  );
}

// ── What's hot ───────────────────────────────────────────────────────────────

function HotRow({ h, actions }: { h: HotItem; actions: Actions }) {
  return (
    <tr className={ROW}>
      <td className={TD}>
        <span className="font-medium text-gray-900 dark:text-white">{h.phrase}</span>
        <div className="mt-1 flex flex-wrap gap-1">
          <Tags flags={h.flags} />
        </div>
        {h.related_to.length > 0 && <div className="text-xs text-gray-400">Bing lists it beside: {h.related_to.join(" · ")}</div>}
      </td>
      <td className={TD}>{fmtInt(h.prior)}</td>
      <td className={TD}>{fmtInt(h.recent)}</td>
      <td className={TD}>
        <Trend ratio={h.change_ratio} change={h.change} />
        <div className="text-xs text-gray-400">+{fmtInt(h.change)} searches</div>
      </td>
      <td className={`${TD} text-xs text-gray-500`}>{h.basis}</td>
      <td className={TD}>{h.kind === "related" && <AddButton phrase={h.phrase} language={guessLanguage(h.phrase)} from={h.related_to[0]} tracked={h.tracked} actions={actions} />}</td>
    </tr>
  );
}

function RelatedList({ rows, actions }: { rows: RelatedView[]; actions: Actions }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full">
        <thead>
          <tr>
            <th className={TH}>Phrase</th>
            <th className={TH}>Bing searches, recent period</th>
            <th className={TH}>Bing lists it beside</th>
            <th className={TH} />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.phrase} className={ROW}>
              <td className={TD}>
                <span className="font-medium text-gray-900 dark:text-white">{r.phrase}</span>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Tags flags={r.flags} />
                </div>
              </td>
              <td className={TD}>{r.recent === null ? <span className="text-xs text-gray-400">no figure</span> : fmtInt(r.recent)}</td>
              <td className={`${TD} text-xs`}>{r.related_to.join(" · ")}</td>
              <td className={TD}>
                <AddButton phrase={r.phrase} language={guessLanguage(r.phrase)} from={r.related_to[0]} tracked={r.tracked} actions={actions} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HotTab({ view, actions }: { view: Overview; actions: Actions }) {
  const rel = view.sources.bing_related;
  const w = view.related_windows;
  const nq = view.new_queries;
  return (
    <div className="space-y-5">
      <Card title={`Rising on Bing (${view.hot.rising.length})`}>
        <p className="px-4 pt-3 pb-2 text-sm text-gray-600 dark:text-gray-300">Tracked phrases, and the phrases Bing lists beside them, whose Bing searches went up from one period to the next. Biggest rise in searches first.</p>
        {view.hot.rising.length === 0 ? (
          <p className={EMPTY}>
            {view.sources.bing_keywords.latest
              ? "Nothing to show yet: a rise needs a Bing figure in two periods in a row, and no phrase has both with the later one higher."
              : "Bing has not been read yet, so there is nothing to compare."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full">
              <thead>
                <tr>
                  <th className={TH}>Phrase</th>
                  <th className={TH}>Before</th>
                  <th className={TH}>Now</th>
                  <th className={TH}>Change</th>
                  <th className={TH}>Which periods</th>
                  <th className={TH} />
                </tr>
              </thead>
              <tbody>
                {view.hot.rising.map((h) => (
                  <HotRow key={`${h.kind}:${h.phrase}`} h={h} actions={actions} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(view.sources.bing_keywords.latest?.error || rel.latest?.error) && (
          <div className="px-4 pb-3">
            <p className="text-xs font-semibold text-red-600 dark:text-red-400">Part of the latest Bing reading could not be read, so this list may be missing phrases:</p>
            <ErrorDetail error={(view.sources.bing_keywords.latest?.error ?? rel.latest?.error)!} />
          </div>
        )}
        <SourceLine>
          {bingLine(view)} Related phrases: {rel.latest ? `last asked ${fmtWhen(rel.latest.at)}${w ? `, comparing ${fmtWindow(w.prior)} with ${fmtWindow(w.recent)}` : ""}` : "not read yet"}. Refreshed {view.budget.schedule.toLowerCase()}; each reading asks about{" "}
          {view.budget.related_seeds_per_run} tracked phrases' neighbours, so the full list takes several weeks to cover. Bing's figures, not Google's.
        </SourceLine>
      </Card>

      <Card title={`Newly listed by Bing (${view.hot.newly_listed.length})`}>
        <p className="px-4 pt-3 pb-2 text-sm text-gray-600 dark:text-gray-300">
          Phrases in Bing's recent list that were not in its earlier one. Bing's lists can be cut short, so this is “new to the list” — we do not call it a rise, because there is no earlier figure to compare.
        </p>
        {view.hot.newly_listed.length === 0 ? <p className={EMPTY}>{rel.latest ? "None in the latest reading." : "Bing's related phrases have not been read yet."}</p> : <RelatedList rows={view.hot.newly_listed} actions={actions} />}
        <SourceLine>Bing Webmaster keyword research (GetRelatedKeywords), United States{w ? `, ${fmtWindow(w.recent)} against ${fmtWindow(w.prior)}` : ""}. {rel.latest ? `Last asked ${fmtWhen(rel.latest.at)}.` : "Not read yet."} Bing's figures, not Google's.</SourceLine>
      </Card>

      <Card title="New searches Google showed our site for">
        {nq.state === "ok" ? (
          nq.rows.length === 0 ? (
            <p className={EMPTY}>Google reported no query for our site that we had not already seen by {fmtDay(nq.since)}.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full">
                <thead>
                  <tr>
                    <th className={TH}>Search</th>
                    <th className={TH}>Times shown</th>
                    <th className={TH}>Clicks</th>
                    <th className={TH}>Average position</th>
                    <th className={TH} />
                  </tr>
                </thead>
                <tbody>
                  {nq.rows.map((q) => (
                    <tr key={q.phrase} className={ROW}>
                      <td className={TD}>{q.phrase}</td>
                      <td className={TD}>{fmtInt(q.impressions)}</td>
                      <td className={TD}>{fmtInt(q.clicks)}</td>
                      <td className={TD}>{q.position === null ? "—" : `#${q.position.toFixed(1)}`}</td>
                      <td className={TD}>
                        <AddButton phrase={q.phrase} language={guessLanguage(q.phrase)} tracked={q.tracked} actions={actions} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : nq.state === "first_reading" ? (
          <p className={EMPTY}>Search Console has been read once ({fmtWhen(nq.at)}). “New” needs a second reading at least five days later to compare against, so the first list appears after next week's reading.</p>
        ) : nq.state === "unreadable" ? (
          <div className="p-4">
            <p className="mb-2 text-sm font-semibold text-red-600 dark:text-red-400">Search Console could not be read on {fmtWhen(nq.at)}. This is not “no new searches”.</p>
            <ErrorDetail error={nq.error} />
          </div>
        ) : (
          <p className={EMPTY}>{nq.state === "not_connected" ? "Search Console is not connected — see Sources." : "Search Console has not been read yet. A new site can also take weeks before Google reports any query at all; that is no data yet, not a result."}</p>
        )}
        <SourceLine>{ownLine("Google Search Console, queries our own site was shown for", view.own.gsc)} Google leaves out queries searched by very few people.</SourceLine>
      </Card>
    </div>
  );
}

// ── Ideas ────────────────────────────────────────────────────────────────────

function IdeaList({ title, blurb, rows, actions, showBid }: { title: string; blurb: string; rows: Idea[]; actions: Actions; showBid?: boolean }) {
  return (
    <Card title={`${title} (${rows.length})`} right={<span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-200">our suggestion</span>}>
      <p className="px-4 pt-3 pb-1 text-sm text-gray-600 dark:text-gray-300">{blurb}</p>
      {rows.length === 0 ? (
        <p className={EMPTY}>Nothing to suggest yet.</p>
      ) : (
        <ul>
          {rows.map((i) => (
            <li key={i.phrase} className={`${ROW} px-4 py-3`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="font-medium text-gray-900 dark:text-white">{i.phrase}</span>{" "}
                  <span className="inline-flex flex-wrap gap-1 align-middle">
                    <Tags flags={i.flags} />
                  </span>
                  <p className="text-xs text-gray-500 dark:text-gray-400">Why we suggest it: {i.why}</p>
                </div>
                <div className="flex items-start gap-4">
                  {showBid && i.google_ads && <GoogleAdsFiguresView g={i.google_ads} />}
                  {i.origin === "related" && <AddButton phrase={i.phrase} language={guessLanguage(i.phrase)} tracked={i.tracked} actions={actions} />}
                </div>
              </div>
              <ul className="mt-1.5 list-disc pl-5 space-y-0.5 text-xs text-gray-600 dark:text-gray-300">
                {i.evidence.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function IdeasTab({ view, actions }: { view: Overview; actions: Actions }) {
  return (
    <div className="space-y-5">
      <Note>
        These three lists are <span className="font-semibold">our suggestions</span>, sorted by simple word rules — not a provider's recommendation and not a forecast. Every row lists the evidence it rests on, so you can check it. Phrases worded as debt relief are left
        out (the keyword map says those pages do not belong on this site), and loan-worded phrases where we would offer an advance keep their “needs your ruling” tag.
      </Note>
      <IdeaList title="Worth a blog post or guide" blurb="Someone wants something explained or has a problem to solve." rows={view.ideas.guide} actions={actions} />
      <IdeaList title="Worth a free tool" blurb="Someone wants to work out a number or check where they stand — a calculator or checker answers it better than an article." rows={view.ideas.tool} actions={actions} />
      <IdeaList
        title="Worth an ad test"
        blurb="Someone is ready to get funding or choosing a provider. Where Google figures were looked up, the bid range is shown: a high bid means advertisers pay a lot for each click on that phrase. It is Google's figure for what advertisers have paid — not a forecast of what we would pay."
        rows={view.ideas.ad}
        actions={actions}
        showBid
      />
      <Card>
        <SourceLine>
          {bingLine(view)} {googleAdsLine(view)} Intent, “page missing” and notes come from our keyword map. The sorting into three lists is ours.
        </SourceLine>
      </Card>
    </div>
  );
}

// ── Sources ──────────────────────────────────────────────────────────────────

const SOURCE_NAMES: Record<SourceName, { title: string; what: string }> = {
  bing_keywords: { title: "Bing — how often each tracked phrase is searched", what: "Bing Webmaster API, GetKeywordStats. One request per phrase." },
  bing_related: { title: "Bing — phrases listed beside our tracked phrases", what: "Bing Webmaster API, GetRelatedKeywords. Two requests per phrase (a recent period and the one before)." },
  bing_site: { title: "Bing — searches our own site was shown for", what: "Bing Webmaster API, GetQueryStats. One request." },
  gsc: { title: "Google Search Console — searches our own site was shown for", what: "Search Console API, searchAnalytics.query, last 28 days by query. One request." },
};

const STATUS_WORDS: Record<string, { label: string; cls: string }> = {
  ok: { label: "Read", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" },
  ok_empty: { label: "Read — provider had nothing to report", cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300" },
  partial: { label: "Partly read", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  error: { label: "Could not be read", cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
  not_connected: { label: "Not connected", cls: "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200" },
  not_attempted: { label: "Not asked this time", cls: "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200" },
};

function SourceCard({ name, s }: { name: SourceName; s: SourceSummary }) {
  const l = s.latest;
  const st = l ? STATUS_WORDS[l.status] : null;
  return (
    <Card title={SOURCE_NAMES[name].title} right={<span className={`text-xs font-medium px-2 py-0.5 rounded ${st ? st.cls : "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200"}`}>{st ? st.label : "Not read yet"}</span>}>
      <div className="p-4 space-y-2 text-sm text-gray-700 dark:text-gray-200">
        <p className="text-xs text-gray-500 dark:text-gray-400">{SOURCE_NAMES[name].what}</p>
        {!l ? (
          <p>No reading has asked this source yet.</p>
        ) : (
          <>
            <p>
              Last asked {fmtWhen(l.at)}
              {s.latest_run_kind ? ` (${s.latest_run_kind === "weekly" ? "weekly schedule" : "by hand"})` : ""}: {fmtInt(l.read)} read with figures, {fmtInt(l.empty)} answered with nothing, {fmtInt(l.failed)} could not be read, {fmtInt(l.not_attempted)} not asked ·{" "}
              {fmtInt(l.calls)} request{l.calls === 1 ? "" : "s"} made.
            </p>
            {l.window && <p className="text-xs text-gray-500">Period read: {fmtWindow(l.window)}</p>}
            {l.stopped && (
              <p className="text-xs">
                <span className="font-semibold">Stopped early (our rule): </span>
                {l.stopped}
              </p>
            )}
            {l.truncated && <p className="text-xs">The provider's list reached its row limit, so some rows are missing.</p>}
            {l.missing && l.missing.length > 0 && (
              <ul className="list-disc pl-5 text-xs">
                {l.missing.map((m) => (
                  <li key={m.name}>
                    Missing <span className="font-mono">{m.name}</span> — {m.where}
                  </li>
                ))}
              </ul>
            )}
            {l.error && <ErrorDetail error={l.error} />}
          </>
        )}
        <p className="text-xs text-gray-500 dark:text-gray-400">{s.last_ok_at ? `Last reading that got an answer: ${fmtWhen(s.last_ok_at)}.` : "No reading has got an answer from this source yet."}</p>
      </div>
    </Card>
  );
}

export function SourcesTab({ view }: { view: Overview }) {
  const b = view.budget;
  const kp = view.keyword_planner;
  return (
    <div className="space-y-5">
      <Card title="How the numbers are refreshed">
        <div className="p-4 space-y-2 text-sm text-gray-700 dark:text-gray-200">
          <p>
            <span className="font-semibold">{b.schedule}</span> the page reads Bing and Search Console by itself. One reading asks Bing about up to {b.stats_per_run} tracked phrases (longest-unread first) and {b.related_seeds_per_run} phrases' neighbours — at most{" "}
            {b.bing_calls_per_run} Bing requests. {b.tracked} phrases are tracked (limit {b.max_tracked}).
          </p>
          <p>
            Microsoft does not publish a request limit for these methods, so we set our own: {b.bing_calls_per_day} Bing requests in any 24 hours ({fmtInt(b.bing_calls_last_24h)} used), and a reading by hand at most once every {b.manual_gap_hours} hours. If the count cannot be
            read, Bing is not asked.
          </p>
          {view.last_run && (
            <p className="text-xs text-gray-500">
              Last full reading: {fmtWhen(view.last_run.started_at)} ({view.last_run.kind === "weekly" ? "weekly schedule" : "by hand"}), {fmtInt(view.last_run.bing_calls)} Bing requests{view.last_run.finished_at ? "" : " — it did not record a finish"}.
            </p>
          )}
        </div>
      </Card>

      {(Object.keys(SOURCE_NAMES) as SourceName[]).map((n) => (
        <SourceCard key={n} name={n} s={view.sources[n]} />
      ))}

      <Card title="Bing's figures are not Google's">
        <div className="p-4 space-y-2 text-sm text-gray-700 dark:text-gray-200">
          <p>
            Every search count on this page that is not in a “Google” column comes from Bing, for the United States. Far more searches happen on Google than on Bing, so the Google number for the same phrase is typically several times larger. What Bing's figures are good
            for is <span className="font-semibold">comparison</span>: which phrase is searched more than which, and which are rising.
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Bing returns two figures, “Impressions” and “BroadImpressions”. Microsoft's API reference names them without defining them, and does not say how long a period each dated row covers or whether an empty answer means no searches or too few to report. The page
            shows both under Bing's names, uses Impressions, and measures the spacing of Bing's dates itself{view.bing.grain_days ? ` (currently ${view.bing.grain_days} days apart)` : ""}.
          </p>
        </div>
      </Card>

      <Card title={kp.name} right={<span className="text-xs font-medium px-2 py-0.5 rounded bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200">Live connection: not connected</span>}>
        <div className="p-4 space-y-3 text-sm text-gray-700 dark:text-gray-200">
          <div>
            <p className="font-semibold">What we have now</p>
            <ul className="list-disc pl-5">
              {kp.have.map((x) => (
                <li key={x}>{x}</li>
              ))}
              <li>{kp.loaded ? `${kp.loaded} phrases have Google figures saved, looked up on ${kp.looked_up.map(fmtDay).join(", ")}.` : "No Google figures are saved yet."} A phrase without one was not looked up, or Google returned no data for it.</li>
            </ul>
          </div>
          <div>
            <p className="font-semibold">What a live connection would add</p>
            <ul className="list-disc pl-5">
              {kp.adds.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
          <div>
            <p className="font-semibold">What it still needs (from Google's documentation)</p>
            <ul className="list-disc pl-5">
              {kp.needs.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">{kp.limits}</p>
          <p className="text-xs text-gray-500 dark:text-gray-400 break-words">Google's pages: {kp.docs.join(" · ")}</p>
        </div>
      </Card>

      <Card title="What this page does not use, and why">
        <ul className="p-4 list-disc pl-9 space-y-1 text-sm text-gray-700 dark:text-gray-200">
          <li>Google's autocomplete, “People also ask” and results pages — these are not official data sources, and this page reads only official provider APIs.</li>
          <li>Google Trends — Google announced a Trends API in July 2025, but it is an alpha open to a limited set of testers, not generally available. Reading the Trends website by machine is not an official source, so it is left out until the API opens.</li>
          <li>Paid keyword tools — none is connected. No figure on this page is estimated or filled in.</li>
        </ul>
      </Card>
    </div>
  );
}
