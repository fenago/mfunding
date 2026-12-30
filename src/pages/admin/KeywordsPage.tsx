// /admin/keywords — what people search for, where we stand, and what is rising.
//
// Everything is read through the `search-demand` edge function; no provider key
// reaches the browser. A number is shown only when a provider gave it: "could
// not be read", "not connected", "not read yet" and "the provider had nothing"
// are each drawn differently and never as 0. See keywords/parts.tsx.

import { useCallback, useEffect, useMemo, useState } from "react";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { fetchOverview, runRefresh, trackPhrase, untrackPhrase } from "../../services/searchDemandService";
import type { Answer, Overview, ProviderError, RunSummary } from "../../services/searchDemandService";
import { fmtWhen } from "./keywords/format";
import { ErrorDetail, ErrorPanel, Note, TwoStep } from "./keywords/parts";
import { HotTab, IdeasTab, LookupTab, SourcesTab, TrackedTab } from "./keywords/tabs";
import type { Actions } from "./keywords/tabs";

type TabId = "tracked" | "lookup" | "hot" | "ideas" | "sources";
const TABS: { id: TabId; label: string }[] = [
  { id: "tracked", label: "Tracked keywords" },
  { id: "lookup", label: "Look up a phrase" },
  { id: "hot", label: "What's hot" },
  { id: "ideas", label: "Ideas" },
  { id: "sources", label: "Sources" },
];

const RUN_WORDS: Record<string, string> = { ok: "read", ok_empty: "read, nothing to report", partial: "partly read", error: "could not be read", not_connected: "not connected", not_attempted: "not asked" };
const RUN_NAMES: Record<string, string> = { bing_keywords: "Bing searches", bing_related: "Bing related phrases", bing_site: "our Bing queries", gsc: "Search Console" };

export default function KeywordsPage() {
  const [tab, setTab] = useState<TabId>("tracked");
  const [answer, setAnswer] = useState<Answer<{ view: Overview }> | null>(null);
  const [loading, setLoading] = useState(true);
  const [armed, setArmed] = useState(false);
  const [reading, setReading] = useState(false);
  const [run, setRun] = useState<{ summary: RunSummary } | { error: ProviderError } | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    return fetchOverview().then((a) => {
      setAnswer(a);
      setLoading(false);
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const actions: Actions = useMemo(
    () => ({
      track: async (phrase, language, from) => {
        const r = await trackPhrase(phrase, language, from);
        if (!r.ok) return r.error;
        void load();
        return null;
      },
      untrack: async (id) => {
        const r = await untrackPhrase(id);
        if (!r.ok) return r.error;
        void load();
        return null;
      },
    }),
    [load],
  );

  const readNow = () => {
    setReading(true);
    setRun(null);
    void runRefresh().then((r) => {
      setRun(r.ok ? { summary: r.summary } : { error: r.error });
      setReading(false);
      setArmed(false);
      void load();
    });
  };

  const view = answer?.ok ? answer.view : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <MagnifyingGlassIcon className="w-8 h-8 text-ocean-blue shrink-0" />
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Keywords</h1>
            <p className="text-sm text-gray-600 dark:text-gray-300">What business owners type into search, how often, where our site shows up for it, and what is rising — so you know which pages to write, which tools to build and which phrases to test with ads.</p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <button onClick={() => void load()} disabled={loading} className="text-sm text-ocean-blue hover:underline disabled:opacity-50">
            {loading ? "Loading…" : "Reload page data"}
          </button>
          {view && (
            <TwoStep
              label="Read Bing and Search Console now"
              confirmLabel={`Yes — use up to ${view.budget.bing_calls_per_run} Bing requests`}
              armed={armed}
              busy={reading}
              onArm={() => setArmed(true)}
              onCancel={() => setArmed(false)}
              onFire={readNow}
            />
          )}
        </div>
      </div>

      <Note>
        <span className="font-semibold">Read this first:</span> search counts here come from <span className="font-semibold">Bing</span>, not Google, unless a column says “Google”. Google's number for the same phrase is typically several times larger. The useful signal is the
        ranking — which phrase is searched more than which, and which are rising. The Google columns are ranges someone looked up by hand in Google Keyword Planner, and each shows its date.
      </Note>

      {reading && <Note>Reading Bing and Search Console. This can take up to two minutes; the page will reload when it finishes.</Note>}
      {run && "error" in run && <ErrorPanel title="The reading did not run" error={run.error} />}
      {run && "summary" in run && (
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 text-sm text-gray-700 dark:text-gray-200 space-y-2">
          <p className="font-semibold">
            Reading finished {fmtWhen(run.summary.finished_at ?? run.summary.started_at)} — {run.summary.bing_calls} Bing request{run.summary.bing_calls === 1 ? "" : "s"} made.
          </p>
          <ul className="list-disc pl-5">
            {Object.entries(run.summary.sources).map(([name, s]) =>
              s ? (
                <li key={name}>
                  {RUN_NAMES[name] ?? name}: {RUN_WORDS[s.status] ?? s.status}
                  {s.status !== "not_connected" && s.status !== "not_attempted" ? ` — ${s.read} with figures, ${s.empty} with nothing, ${s.failed} could not be read, ${s.not_attempted} not asked` : ""}
                  {s.error && (
                    <div className="mt-1">
                      <ErrorDetail error={s.error} />
                    </div>
                  )}
                </li>
              ) : null,
            )}
          </ul>
          {run.summary.record_error && (
            <div>
              <p className="font-semibold text-red-600 dark:text-red-400">The reading ran but its record could not be saved:</p>
              <ErrorDetail error={run.summary.record_error} />
            </div>
          )}
        </div>
      )}

      {!answer && <p className="text-sm text-gray-500">Loading…</p>}
      {answer && !answer.ok && <ErrorPanel title="The Keywords page could not be read" error={answer.error} />}

      {view && (
        <>
          <div className="flex flex-wrap gap-1 border-b border-gray-200 dark:border-gray-700">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${tab === t.id ? "border-ocean-blue text-ocean-blue" : "border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-200"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === "tracked" && <TrackedTab view={view} actions={actions} />}
          {tab === "lookup" && <LookupTab view={view} actions={actions} />}
          {tab === "hot" && <HotTab view={view} actions={actions} />}
          {tab === "ideas" && <IdeasTab view={view} actions={actions} />}
          {tab === "sources" && <SourcesTab view={view} />}
          <p className="text-xs text-gray-400">Page data put together {fmtWhen(view.generated_at)}.</p>
        </>
      )}
    </div>
  );
}
