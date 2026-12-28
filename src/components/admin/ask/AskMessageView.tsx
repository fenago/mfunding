// AskMessageView — one message in the Ask thread.
//
// An assistant answer is three layers, in the order the owner reads them:
//   1. the answer (markdown — tables, bold figures, bullets)
//   2. ground truth as CHIPS: where it came from (links), and — loudly — any
//      source that could NOT be read, so a figure built on a partial read is
//      never mistaken for a complete one
//   3. "How I got this", folded shut: each lookup and its stated basis
//
// Internal links (sources and links inside the answer) navigate in-app.

import type { MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowTopRightOnSquareIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  LinkIcon,
} from "@heroicons/react/24/outline";
import MarkdownDoc from "@/components/shared/MarkdownDoc";
import type { AskThreadMessage } from "@/hooks/useAsk";
import type { AskSource, AskToolTraceEntry } from "@/services/askService";

const isInternal = (href: string) => href.startsWith("/") && !href.startsWith("//");
const isExternal = (href: string) => /^https?:\/\//i.test(href);

function SourceChip({ source }: { source: AskSource }) {
  const cls =
    "inline-flex max-w-full items-center gap-1 rounded-full border border-ocean-blue/40 bg-white dark:bg-gray-800 px-2.5 py-1 text-xs font-medium text-ocean-blue dark:text-sky-300 hover:bg-ocean-blue hover:text-white dark:hover:bg-ocean-blue dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue transition";
  if (isInternal(source.href)) {
    return (
      <Link to={source.href} className={cls}>
        <LinkIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="truncate">{source.label}</span>
      </Link>
    );
  }
  if (isExternal(source.href)) {
    return (
      <a href={source.href} target="_blank" rel="noreferrer noopener" className={cls}>
        <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="truncate">{source.label}</span>
      </a>
    );
  }
  // Not a URL we will follow (no javascript: etc.) — show it, do not link it.
  return (
    <span className="inline-flex items-center rounded-full border border-gray-300 dark:border-gray-600 px-2.5 py-1 text-xs text-gray-600 dark:text-gray-300">
      {source.label}
    </span>
  );
}

function inputSummary(input: Record<string, unknown> | null): string | null {
  if (!input) return null;
  const parts = Object.entries(input)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  return parts.length ? parts.join(" · ") : null;
}

function TraceRow({ entry }: { entry: AskToolTraceEntry }) {
  const filters = inputSummary(entry.input);
  return (
    <li className="flex gap-2 py-2">
      {entry.ok ? (
        <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-mint-green" aria-hidden />
      ) : (
        <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden />
      )}
      <div className="min-w-0 flex-1 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold text-gray-800 dark:text-gray-100">{entry.label}</span>
          {entry.ok ? (
            <span className="rounded-full bg-mint-green/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-mint-green">
              read ✓
            </span>
          ) : (
            <span className="rounded-full bg-amber-100 dark:bg-amber-900/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
              {entry.skipped ? "not run" : "could not be read ✗"}
            </span>
          )}
          {entry.truncated && (
            <span
              className="rounded-full bg-amber-100 dark:bg-amber-900/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200"
              title="This lookup hit its row cap, so its figure is a floor, not a total."
            >
              ⚠ partial — row cap hit
            </span>
          )}
          {entry.ms !== null && (
            <span className="text-[10px] text-gray-400 dark:text-gray-500">{(entry.ms / 1000).toFixed(1)}s</span>
          )}
        </div>
        {entry.ok && entry.basis && (
          <p className="mt-1 text-gray-600 dark:text-gray-300">
            <span className="font-medium text-gray-500 dark:text-gray-400">Basis: </span>
            {entry.basis}
          </p>
        )}
        {entry.ok && !entry.basis && (
          <p className="mt-1 text-gray-400 dark:text-gray-500">This lookup did not state its basis.</p>
        )}
        {!entry.ok && (
          <p className="mt-1 text-amber-800 dark:text-amber-200">
            <span className="font-medium">{entry.skipped ? "Why it was not run: " : "Reason given: "}</span>
            {entry.reason ?? "none recorded"}
          </p>
        )}
        {filters && <p className="mt-1 break-words font-mono text-[11px] text-gray-400 dark:text-gray-500">{filters}</p>}
      </div>
    </li>
  );
}

function HowIGotThis({ trace }: { trace: AskToolTraceEntry[] }) {
  const unread = trace.filter((t) => !t.ok && !t.skipped).length;
  const notRun = trace.filter((t) => t.skipped).length;
  return (
    <details className="group mt-3 rounded-lg border border-gray-200 dark:border-gray-700">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue [&::-webkit-details-marker]:hidden">
        <span className="transition-transform group-open:rotate-90" aria-hidden>
          ▸
        </span>
        <span>How I got this</span>
        <span className="text-gray-400 dark:text-gray-500">
          · {trace.length} lookup{trace.length === 1 ? "" : "s"}
        </span>
        {unread > 0 && (
          <span className="text-amber-700 dark:text-amber-300">· {unread} could not be read</span>
        )}
        {notRun > 0 && (
          <span className="text-amber-700 dark:text-amber-300">· {notRun} not run</span>
        )}
      </summary>
      <ul className="divide-y divide-gray-100 dark:divide-gray-700/70 border-t border-gray-200 dark:border-gray-700 px-3">
        {trace.map((t, i) => (
          <TraceRow key={i} entry={t} />
        ))}
      </ul>
    </details>
  );
}

export default function AskMessageView({
  message,
  status,
  onRetry,
}: {
  message: AskThreadMessage;
  /** The live working line, shown only on the message that is streaming. */
  status?: string | null;
  /** Ask the same question again (only offered on a failed/stopped reply). */
  onRetry?: () => void;
}) {
  const navigate = useNavigate();

  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-ocean-blue px-4 py-2.5 text-sm text-white">
          {message.content}
        </div>
      </div>
    );
  }

  // Links inside the answer are plain <a>s from MarkdownDoc. Catch in-app ones
  // here so they route without a full page reload.
  const onAnswerClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest("a");
    const href = a?.getAttribute("href");
    if (!href || !isInternal(href)) return;
    e.preventDefault();
    navigate(href);
  };

  const unread = message.toolTrace.filter((t) => !t.ok);
  const partial = message.toolTrace.filter((t) => t.ok && t.truncated);
  const hasText = message.content.trim().length > 0;

  return (
    <div className="flex justify-start">
      <div className="w-full min-w-0 rounded-2xl rounded-bl-sm border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3">
        {hasText && (
          <div onClick={onAnswerClick} className="min-w-0 [&>div>*:first-child]:mt-0 [&>div>*:last-child]:mb-0">
            <MarkdownDoc source={message.content} underline />
          </div>
        )}

        {message.streaming && (
          <div
            role="status"
            aria-live="polite"
            className={`flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 ${hasText ? "mt-2" : ""}`}
          >
            <span className="flex gap-1" aria-hidden>
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ocean-blue [animation-delay:-0.3s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ocean-blue [animation-delay:-0.15s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ocean-blue" />
            </span>
            <span>{status ?? (hasText ? "Writing…" : "Working…")}</span>
          </div>
        )}

        {message.stopped && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            <span className="rounded-full bg-gray-100 dark:bg-gray-700 px-2 py-0.5 font-semibold text-gray-700 dark:text-gray-200">
              Stopped
            </span>
            <span>
              You stopped this reply{hasText ? " — the text above is incomplete" : " before any text arrived"}.
            </span>
            {onRetry && <RetryButton onRetry={onRetry} />}
          </div>
        )}

        {message.error && (
          <div
            role="alert"
            className={`rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-xs text-red-800 dark:text-red-200 ${hasText ? "mt-3" : ""}`}
          >
            <p className="font-semibold">
              {message.unreachable
                ? "The Ask service could not be reached — this question was not answered."
                : hasText
                  ? "This reply failed partway — the text above is incomplete."
                  : "This question was not answered."}
            </p>
            <p className="mt-1 break-words">{message.error}</p>
            {onRetry && (
              <div className="mt-2">
                <RetryButton onRetry={onRetry} />
              </div>
            )}
          </div>
        )}

        {(unread.length > 0 || partial.length > 0) && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {unread.map((t, i) => (
              <span
                key={`u${i}`}
                title={t.reason ?? undefined}
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-900/40 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:text-amber-200"
              >
                <ExclamationTriangleIcon className="h-3.5 w-3.5" aria-hidden />
                {t.skipped ? "Not run" : "Could not read"}: {t.label}
              </span>
            ))}
            {partial.map((t, i) => (
              <span
                key={`p${i}`}
                title="This lookup hit its row cap, so its figure is a floor, not a total."
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-900/40 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:text-amber-200"
              >
                ⚠ Partial: {t.label}
              </span>
            ))}
          </div>
        )}

        {message.sources.length > 0 && (
          <div className="mt-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
              Sources
            </div>
            <div className="flex flex-wrap gap-1.5">
              {message.sources.map((s, i) => (
                <SourceChip key={`${s.href}-${i}`} source={s} />
              ))}
            </div>
          </div>
        )}

        {message.toolTrace.length > 0 && <HowIGotThis trace={message.toolTrace} />}

        {message.traceUnreadable && (
          <p className="mt-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            <span className="font-semibold">"How I got this" could not be loaded</span> for this answer (
            {message.traceUnreadable}). That is not the same as no lookups having run.
          </p>
        )}
      </div>
    </div>
  );
}

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      type="button"
      onClick={onRetry}
      className="inline-flex items-center gap-1 rounded-md border border-current px-2 py-1 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue"
    >
      <ArrowPathIcon className="h-3.5 w-3.5" aria-hidden />
      Ask again
    </button>
  );
}
