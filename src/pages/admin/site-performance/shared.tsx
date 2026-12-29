// Shared pieces for /admin/site-performance.
//
// THE RULE THESE ENFORCE: a tool is in exactly one of four states and each one
// looks different. `ToolGate` renders its children — the only place a number can
// appear — ONLY for `ok` and `ok_empty`. A tool that is not connected or could
// not be read shows the reason and no figures at all.

import type { ReactNode } from "react";
import { ArrowPathIcon, ExclamationTriangleIcon, LinkSlashIcon, InformationCircleIcon } from "@heroicons/react/24/outline";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Part, ProviderError, ToolResult, ToolStatus } from "../../../services/sitePerformanceService";
import { fmtWhen } from "./format";

// ── Status ────────────────────────────────────────────────────────────────────

export type RowStatus = ToolStatus | "loading" | "not_run" | "no_integration";

const PILL: Record<RowStatus, { text: string; cls: string }> = {
  ok: { text: "Connected", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" },
  ok_empty: { text: "Connected · no data", cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300" },
  not_connected: { text: "Not connected", cls: "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200" },
  error: { text: "Could not be read", cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
  loading: { text: "Reading…", cls: "bg-gray-100 text-gray-500 dark:bg-gray-700/60 dark:text-gray-400" },
  not_run: { text: "Not run yet", cls: "bg-gray-100 text-gray-500 dark:bg-gray-700/60 dark:text-gray-400" },
  no_integration: { text: "Not set up", cls: "bg-gray-100 text-gray-500 dark:bg-gray-700/60 dark:text-gray-400" },
};

export function StatusPill({ status }: { status: RowStatus }) {
  const p = PILL[status];
  return <span className={`inline-block whitespace-nowrap text-xs font-medium px-2 py-0.5 rounded-full ${p.cls}`}>{p.text}</span>;
}

// ── Layout ────────────────────────────────────────────────────────────────────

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

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-4">
      <p className="text-xs uppercase tracking-wide text-gray-400">{label}</p>
      <p className="mt-1 text-2xl font-bold text-gray-900 dark:text-white">{value}</p>
      {sub && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{sub}</p>}
    </div>
  );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-ocean-blue hover:underline">
      {children}
    </a>
  );
}

export function DaysToggle({ days, onChange }: { days: 7 | 28; onChange: (d: 7 | 28) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden text-sm">
      {([7, 28] as const).map((d) => (
        <button
          key={d}
          onClick={() => onChange(d)}
          className={`px-3 py-1.5 ${days === d ? "bg-ocean-blue text-white" : "bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"}`}
        >
          Last {d} days
        </button>
      ))}
    </div>
  );
}

export function RefreshButton({ onClick, busy, label = "Refresh" }: { onClick: () => void; busy: boolean; label?: string }) {
  return (
    <button onClick={onClick} disabled={busy} className="inline-flex items-center gap-2 text-sm text-ocean-blue hover:underline disabled:opacity-50">
      <ArrowPathIcon className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} /> {label}
    </button>
  );
}

/** "Read at … · cached copy" — so a number always carries when it was read. */
export function ReadStamp({ result }: { result: ToolResult | undefined }) {
  if (!result || (result.status !== "ok" && result.status !== "ok_empty")) return null;
  return (
    <span className="text-xs text-gray-400">
      Read {fmtWhen(result.fetched_at)}
      {result.cached ? " · cached copy" : ""}
    </span>
  );
}

// ── The error and not-connected panels ────────────────────────────────────────

/** Attribution is explicit: the provider's words are quoted and named as theirs;
 *  our own words are labelled as ours. They are never blended. */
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
          <blockquote className="mt-1 border-l-4 border-red-300 dark:border-red-700 pl-3 py-1 font-mono text-xs text-gray-800 dark:text-gray-100 whitespace-pre-wrap break-words">
            {error.message}
          </blockquote>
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

function ErrorPanel({ name, error, onRetry, busy }: { name: string; error: ProviderError; onRetry?: () => void; busy: boolean }) {
  return (
    <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-red-500" />
          <h2 className="font-bold text-gray-900 dark:text-white">{name} could not be read</h2>
        </div>
        {onRetry && <RefreshButton onClick={onRetry} busy={busy} label="Try again" />}
      </div>
      <p className="mt-1 mb-3 text-sm text-gray-600 dark:text-gray-300">Nothing is shown for this tool, because nothing was read. This is not a zero.</p>
      <ErrorDetail error={error} />
    </div>
  );
}

function NotConnectedPanel({ name, result, onRetry, busy }: { name: string; result: ToolResult; onRetry?: () => void; busy: boolean }) {
  return (
    <div className="rounded-xl border border-dashed border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <LinkSlashIcon className="w-5 h-5 text-gray-500" />
          <h2 className="font-bold text-gray-900 dark:text-white">{name} is not connected</h2>
        </div>
        {onRetry && <RefreshButton onClick={onRetry} busy={busy} label="Check again" />}
      </div>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
        {(result.missing?.length ?? 0) === 1 ? "One secret is" : "These secrets are"} not set, so nothing was asked of {name} and no numbers are shown.
      </p>
      <ul className="mt-3 space-y-3">
        {(result.missing ?? []).map((m) => (
          <li key={m.name} className="text-sm">
            <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-gray-100">{m.name}</code>
            {m.where && <p className="mt-1 text-gray-600 dark:text-gray-300">{m.where}</p>}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
        Secrets are stored in the Supabase vault under exactly these names (or as edge-function secrets). They are never put in code or in the browser.
      </p>
    </div>
  );
}

export function EmptyBanner({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 p-4 text-sm text-gray-700 dark:text-gray-200">
      <InformationCircleIcon className="w-5 h-5 shrink-0 text-sky-500" />
      <div>{children}</div>
    </div>
  );
}

/** Renders `children` only when the tool was actually read. */
export function ToolGate<T>({
  name,
  result,
  loading,
  onRetry,
  emptyNote,
  children,
}: {
  name: string;
  result: ToolResult<T> | undefined;
  loading: boolean;
  onRetry?: () => void;
  /** Shown above the body when the provider answered with nothing. */
  emptyNote: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (!result) {
    return <p className="text-sm text-gray-400 p-6">{loading ? `Reading ${name}…` : `${name} has not been asked yet.`}</p>;
  }
  if (result.status === "not_connected") return <NotConnectedPanel name={name} result={result} onRetry={onRetry} busy={loading} />;
  if (result.status === "error") {
    return (
      <ErrorPanel
        name={name}
        error={result.error ?? { provider: name, said_by: "us", step: "read the result", http_status: null, message: "The result was marked as an error without any detail." }}
        onRetry={onRetry}
        busy={loading}
      />
    );
  }
  if (result.data === undefined) {
    return <ErrorPanel name={name} error={{ provider: name, said_by: "us", step: "read the result", http_status: null, message: "The result carried no data." }} onRetry={onRetry} busy={loading} />;
  }
  return (
    <div className="space-y-5">
      {result.status === "ok_empty" && <EmptyBanner>{emptyNote}</EmptyBanner>}
      {children(result.data)}
    </div>
  );
}

/** One section of a tool. A section that could not be read shows why, in place
 *  of its table — never an empty table. */
export function PartGate<T>({ label, part, children }: { label: string; part: Part<T>; children: (value: T) => ReactNode }) {
  if (part.ok) return <>{children(part.value)}</>;
  return (
    <div className="m-4 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
        <ExclamationTriangleIcon className="w-4 h-4 text-red-500" /> {label} could not be read — this is not a zero
      </p>
      <ErrorDetail error={part.error} />
    </div>
  );
}

// ── Table ─────────────────────────────────────────────────────────────────────

export interface Column<R> {
  head: string;
  cell: (row: R) => ReactNode;
  right?: boolean;
}

export function DataTable<R>({ rows, columns, empty, rowKey }: { rows: R[]; columns: Column<R>[]; empty: string; rowKey: (row: R, i: number) => string }) {
  if (rows.length === 0) return <p className="text-sm text-gray-500 dark:text-gray-400 p-4">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-gray-400 border-b border-gray-100 dark:border-gray-700">
            {columns.map((c) => (
              <th key={c.head} className={`py-2.5 px-4 font-medium ${c.right ? "text-right" : ""}`}>
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r, i)} className="border-b border-gray-50 dark:border-gray-800 last:border-0">
              {columns.map((c) => (
                <td key={c.head} className={`py-2 px-4 text-gray-700 dark:text-gray-200 ${c.right ? "text-right tabular-nums" : ""}`}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Trend chart (same styling as components/analytics/TrendLineChart) ─────────

export function Trend({ data, label, color = "#007EA7", height = 220 }: { data: { date: string; value: number }[]; label: string; color?: string; height?: number }) {
  // Dates arrive as YYYY-MM-DD; format by hand so a timezone shift cannot move the day.
  const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 5, right: 20, left: 10, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#374151" opacity={0.2} />
        <XAxis dataKey="date" tickFormatter={short} tick={{ fontSize: 11, fill: "#9CA3AF" }} axisLine={{ stroke: "#374151", opacity: 0.3 }} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#9CA3AF" }} axisLine={{ stroke: "#374151", opacity: 0.3 }} tickFormatter={(v) => Number(v).toLocaleString()} />
        <Tooltip
          contentStyle={{ backgroundColor: "#21262D", border: "1px solid #30363D", borderRadius: "8px", fontSize: "12px", color: "#F0F6FC" }}
          labelFormatter={(l) => String(l)}
          formatter={(value) => [(Number(value) || 0).toLocaleString(), label]}
        />
        <Line type="monotone" dataKey="value" stroke={color} strokeWidth={2} dot={{ r: 2, fill: color }} activeDot={{ r: 5 }} />
      </LineChart>
    </ResponsiveContainer>
  );
}
