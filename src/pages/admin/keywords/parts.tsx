// Shared pieces for /admin/keywords.
//
// THE RULE: a number is shown only when a provider gave it. "Could not be
// read", "not connected", "not read yet" and "the provider answered with
// nothing" each look different, and none of them is ever drawn as 0.
//
// ErrorDetail and Card are copies of the components of the same name in
// ../site-performance/shared.tsx (that file had another change open on it when
// this page was written), kept identical in behaviour: the provider's words are
// quoted and named as theirs; ours are labelled as ours.

import type { ReactNode } from "react";
import type { BingCell, Flags, GoogleAdsCell, GoogleAdsFigures, OwnCell, ProviderError } from "../../../services/searchDemandService";
import { fmtDay, fmtInt, fmtWhen, fmtWindow, usd } from "./format";

export function Card({ title, right, children }: { title?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
      {(title || right) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-gray-100 dark:border-gray-700">
          <h2 className="font-bold text-gray-900 dark:text-white">{title}</h2>
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

/** The "where these numbers come from and how old they are" line every panel carries. */
export function SourceLine({ children }: { children: ReactNode }) {
  return (
    <p className="px-4 py-2 text-xs text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/40 border-t border-gray-100 dark:border-gray-700">
      <span className="font-semibold">Where these numbers come from: </span>
      {children}
    </p>
  );
}

export function ErrorDetail({ error }: { error: ProviderError }) {
  return (
    <div className="space-y-2 text-sm">
      <p className="text-gray-700 dark:text-gray-200">
        <span className="font-semibold">{error.provider}</span>
        {error.http_status !== null && (
          <span className="ml-2 font-mono text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">HTTP {error.http_status}</span>
        )}
        <span className="ml-2 text-xs text-gray-400">during: {error.step}</span>
      </p>
      {error.said_by === "provider" ? (
        <div>
          <p className="text-xs text-gray-500 dark:text-gray-400">{error.provider} said, word for word:</p>
          <blockquote className="mt-1 border-l-4 border-red-300 dark:border-red-700 pl-3 py-1 font-mono text-xs text-gray-800 dark:text-gray-100 whitespace-pre-wrap break-words">{error.message}</blockquote>
        </div>
      ) : (
        <div>
          <p className="text-xs text-gray-500 dark:text-gray-400">What happened (our description — {error.provider} did not say this):</p>
          <p className="mt-1 text-gray-800 dark:text-gray-100 break-words">{error.message}</p>
        </div>
      )}
      {error.hint && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          <span className="font-semibold">Our note:</span> {error.hint}
        </p>
      )}
    </div>
  );
}

export function ErrorPanel({ title, error, children }: { title: string; error: ProviderError; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-5">
      <h2 className="font-bold text-gray-900 dark:text-white">{title}</h2>
      <p className="mt-1 mb-3 text-sm text-gray-600 dark:text-gray-300">Nothing is shown here, because nothing was read. This is not a zero.</p>
      <ErrorDetail error={error} />
      {children}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 p-4 text-sm text-gray-700 dark:text-gray-200">{children}</div>;
}

const TAG = "inline-block whitespace-nowrap text-[11px] font-medium px-1.5 py-0.5 rounded";
export function Tags({ flags, language }: { flags: Flags; language?: "en" | "es" }) {
  return (
    <>
      {flags.needs_ruling && <span className={`${TAG} bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200`}>needs your ruling</span>}
      {flags.loan_worded_advance && !flags.needs_ruling && (
        <span className={`${TAG} bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200`} title="These are the searcher's words. An advance is a purchase of future receivables, not a loan.">
          searcher's wording — an advance is not a loan
        </span>
      )}
      {flags.debt_relief && (
        <span className={`${TAG} bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200`} title="The keyword map says debt-relief pages are not to be built on mfunding.net.">
          debt-relief wording — not for this site
        </span>
      )}
      {language === "es" && <span className={`${TAG} bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-200`}>Spanish</span>}
    </>
  );
}

const MUTED = "text-xs text-gray-400";
const BAD = "text-xs font-medium text-red-600 dark:text-red-400";

export function Trend({ ratio, change }: { ratio: number | null; change: number | null }) {
  if (change === null) return null;
  const cls = change > 0 ? "text-emerald-600 dark:text-emerald-400" : change < 0 ? "text-red-600 dark:text-red-400" : "text-gray-500";
  const arrow = change > 0 ? "▲" : change < 0 ? "▼" : "•";
  return (
    <span className={`text-xs font-medium ${cls}`}>
      {arrow} {ratio === null ? `${change > 0 ? "+" : ""}${fmtInt(change)}` : `${change > 0 ? "+" : ""}${Math.round(ratio * 100)}%`}
    </span>
  );
}

/** Bing searches for a phrase: the latest four weeks Bing reports, and the change on the four before. */
export function BingDemandCell({ cell }: { cell: BingCell }) {
  if (cell.state === "never_read") return <span className={MUTED}>Not read yet</span>;
  if (cell.state === "empty") {
    return (
      <span className={MUTED} title="Bing answered, with no figures for this phrase. It does not say whether that means no searches or too few to report.">
        Bing gave no figures
      </span>
    );
  }
  if (cell.state === "unreadable") {
    return (
      <div>
        <span className={BAD}>Could not be read</span>
        {cell.last_good && cell.last_good.demand.recent !== null && (
          <div className={MUTED}>
            last good reading {fmtDay(cell.last_good.at)}: {fmtInt(cell.last_good.demand.recent)}
          </div>
        )}
      </div>
    );
  }
  const d = cell.demand;
  if (d.recent === null) {
    return (
      <span className={MUTED} title={d.no_trend_reason ?? ""}>
        No figure in Bing's latest four weeks{d.newest_for_phrase ? ` (its last was ${fmtDay(d.newest_for_phrase)})` : ""}
      </span>
    );
  }
  return (
    <div title={d.no_trend_reason ?? `Four weeks to ${d.anchor}: ${fmtInt(d.recent)}. The four weeks before: ${d.prior === null ? "no figure" : fmtInt(d.prior)}.`}>
      <span className="font-semibold text-gray-900 dark:text-white">{fmtInt(d.recent)}</span> <Trend ratio={d.change_ratio} change={d.change} />
      {d.change === null && <div className={MUTED}>no earlier figure</div>}
    </div>
  );
}

/** Where WE show up for a phrase (Search Console or Bing Webmaster). */
export function OwnPositionCell({ cell, who }: { cell: OwnCell; who: "Google" | "Bing" }) {
  if (cell.state === "never_read") return <span className={MUTED}>Not read yet</span>;
  if (cell.state === "not_connected") return <span className={MUTED}>Not connected</span>;
  if (cell.state === "unreadable") return <span className={BAD}>Could not be read</span>;
  if (cell.state === "no_row") {
    return (
      <span className={MUTED} title={`${who} was read on ${fmtWhen(cell.at)} (${fmtWindow(cell.window)}) and reported nothing for this exact phrase. ${who === "Google" ? "Google leaves out queries searched by very few people. " : ""}That is no data yet — not a position.`}>
        No data yet
      </span>
    );
  }
  return (
    <div title={`${who}, ${fmtWindow(cell.window)}, read ${fmtWhen(cell.at)}`}>
      <span className="font-semibold text-gray-900 dark:text-white">{cell.position === null ? "—" : `#${cell.position.toFixed(1)}`}</span>
      <div className={MUTED}>
        shown {fmtInt(cell.impressions)} · {fmtInt(cell.clicks)} click{cell.clicks === 1 ? "" : "s"}
      </div>
    </div>
  );
}

export function GoogleAdsFiguresView({ g }: { g: GoogleAdsFigures }) {
  return (
    <div title={`${g.label}. United States, average over ${fmtWindow(g.period)}. The bid is Google's "top of page bid" — what advertisers have paid for a click, not a forecast of our cost.`}>
      <span className="font-semibold text-gray-900 dark:text-white">{g.volume_range}</span>
      <span className={MUTED}> / month</span>
      <div className={MUTED}>
        competition {g.competition ?? "not given"} · {g.bid_low !== null && g.bid_high !== null ? `bid ${usd(g.bid_low)}–${usd(g.bid_high)}` : "no bid given"}
      </div>
    </div>
  );
}

export function GoogleAdsCellView({ cell }: { cell: GoogleAdsCell }) {
  if (cell.state === "none_loaded") return <span className={MUTED}>No Google figures loaded</span>;
  if (cell.state === "no_row") {
    return (
      <span className={MUTED} title="Google figures are looked up by hand. This phrase was either not looked up, or Google returned no data for it. That is not 'no searches'.">
        Not looked up
      </span>
    );
  }
  return <GoogleAdsFiguresView g={cell} />;
}

/** A button that asks once more before it acts — no browser pop-up. */
export function TwoStep({ label, confirmLabel, armed, onArm, onCancel, onFire, busy, tone = "plain" }: { label: string; confirmLabel: string; armed: boolean; onArm: () => void; onCancel: () => void; onFire: () => void; busy?: boolean; tone?: "plain" | "danger" }) {
  if (!armed) {
    return (
      <button onClick={onArm} disabled={busy} className="text-xs text-ocean-blue hover:underline disabled:opacity-50">
        {label}
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-2">
      <button onClick={onFire} disabled={busy} className={`text-xs font-semibold px-2 py-1 rounded text-white disabled:opacity-50 ${tone === "danger" ? "bg-red-600 hover:bg-red-700" : "bg-ocean-blue hover:opacity-90"}`}>
        {busy ? "Working…" : confirmLabel}
      </button>
      <button onClick={onCancel} disabled={busy} className="text-xs text-gray-500 hover:underline">
        Cancel
      </button>
    </span>
  );
}
