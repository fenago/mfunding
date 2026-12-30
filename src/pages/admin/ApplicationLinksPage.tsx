// /admin/application-links — the worklist of OLD application links that are
// still signable in VibeReach and must be retired by a human.
//
// Why a human: retiring a GHL document ("Move To Draft") is PUT
// /proposals/document/status, and our Private Integration token gets 401 on it
// (migration 20261207a). So triggers fill application_doc_retirements with every
// superseded / already-signed-elsewhere / closed-merchant copy, and someone opens
// each one in VibeReach and moves it to draft. The hourly document index then
// sees it as draft and VERIFIES the retirement on its own; "Mark retired" here is
// the operator's record in the meantime.
//
// Admin / super_admin only (the view is security_invoker over an admin-read RLS
// policy; mark_application_doc_retired raises 'admin only' for anyone else).
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowPathIcon, LinkIcon } from "@heroicons/react/24/outline";
import supabase from "../../supabase";
import { useUserProfile } from "../../context/UserProfileContext";
import { fmtSentDay, RETIRE_REASON_LABEL, type PendingRetire } from "../../hooks/useApplicationDocState";

interface QueueRow {
  document_id: string;
  customer_id: string | null;
  deal_id: string | null;
  doc_name: string | null;
  doc_created_at: string | null;
  reason: PendingRetire["reason"];
  status: "pending" | "retired" | "skipped_signed" | "skipped_reactivated";
  requested_at: string;
  retired_at: string | null;
  retired_via: string | null;
  verified_at: string | null;
  deal_number: string | null;
  business_name: string | null;
  ghl_url: string;
}

type Status = QueueRow["status"];
const STATUSES: Status[] = ["pending", "retired", "skipped_signed", "skipped_reactivated"];
const STATUS_CHIP: Record<Status, { label: string; cls: string }> = {
  pending: { label: "still signable", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  retired: { label: "retired", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
  skipped_signed: { label: "merchant signed it — kept", cls: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200" },
  skipped_reactivated: { label: "re-sent after retiring", cls: "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200" },
};

const COLS =
  "document_id, customer_id, deal_id, doc_name, doc_created_at, reason, status, requested_at, retired_at, retired_via, verified_at, deal_number, business_name, ghl_url";

export default function ApplicationLinksPage() {
  const { profile } = useUserProfile();
  const canRead = profile?.role === "admin" || profile?.role === "super_admin";

  const [pending, setPending] = useState<QueueRow[] | null>(null);
  const [recent, setRecent] = useState<QueueRow[]>([]);
  const [counts, setCounts] = useState<Partial<Record<Status, number>>>({});
  // UNREADABLE is not "nothing to retire" — say which.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showRecent, setShowRecent] = useState(false);

  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowMsg, setRowMsg] = useState<Record<string, { ok: boolean; text: string }>>({});
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 5000);
    return () => clearTimeout(t);
  }, [armed]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const view = () => supabase.from("application_doc_retirement_queue");
    const [p, r, ...cs] = await Promise.all([
      view().select(COLS).eq("status", "pending").order("doc_created_at", { ascending: true }).limit(500),
      view().select(COLS).neq("status", "pending").order("requested_at", { ascending: false }).limit(25),
      ...STATUSES.map((st) => view().select("document_id", { count: "exact", head: true }).eq("status", st)),
    ]);
    const err = p.error ?? r.error ?? cs.find((c) => c.error)?.error;
    if (err) {
      setLoadError(err.message);
      setPending(null);
    } else {
      setPending((p.data ?? []) as QueueRow[]);
      setRecent((r.data ?? []) as QueueRow[]);
      const next: Partial<Record<Status, number>> = {};
      STATUSES.forEach((st, i) => { next[st] = cs[i].count ?? 0; });
      setCounts(next);
    }
    setLoading(false);
  }, []);

  useEffect(() => { if (canRead) void load(); }, [canRead, load]);

  async function markRetired(row: QueueRow) {
    if (armed !== row.document_id) { setArmed(row.document_id); return; }
    setArmed(null);
    setBusy(row.document_id);
    const { data, error } = await supabase.rpc("mark_application_doc_retired", { p_document_id: row.document_id });
    setBusy(null);
    if (error) {
      setRowMsg((m) => ({ ...m, [row.document_id]: { ok: false, text: error.message } }));
      return;
    }
    setRowMsg((m) => ({
      ...m,
      [row.document_id]: data === true
        ? { ok: true, text: "Recorded as retired." }
        // false = the row was no longer pending (signed meanwhile, or already retired).
        : { ok: false, text: "Not recorded — this link is no longer pending (it changed since the list loaded)." },
    }));
    await load();
  }

  if (!canRead) {
    return (
      <div className="p-6">
        <p className="text-sm text-gray-500 dark:text-gray-400">This worklist is for admins and super admins.</p>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <LinkIcon className="w-6 h-6 text-ocean-blue" /> Old Application Links
          </h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            Application documents from the <b>retired</b> ways of sending (blank, partial and pre-filled) that merchants can <b>still sign</b>.
            The team now sends one emailed application link from the <b>Application</b> button; retire each old copy here so no merchant is left holding one.
          </p>
        </div>
        <button onClick={() => void load()} className="inline-flex items-center gap-2 text-sm text-ocean-blue hover:underline">
          <ArrowPathIcon className="w-4 h-4" /> Refresh
        </button>
      </div>

      {/* Ground truth as chips */}
      <div className="flex flex-wrap gap-2">
        {STATUSES.map((st) => (
          <span key={st} className={`text-xs font-semibold px-2.5 py-1 rounded-full ${STATUS_CHIP[st].cls}`}>
            {STATUS_CHIP[st].label}: <b>{loadError ? "?" : counts[st] ?? "…"}</b>
          </span>
        ))}
      </div>

      <div className="rounded-lg border border-ocean-blue/30 bg-ocean-blue/5 dark:bg-ocean-blue/10 px-4 py-3 text-sm text-gray-700 dark:text-gray-200">
        <p className="font-semibold">How to retire one</p>
        <ul className="mt-1 list-disc pl-5 space-y-0.5 text-[13px]">
          <li><b>Open in GHL</b> → the document's <b>⋮</b> menu → <b>Move To Draft</b>.</li>
          <li>Never use <u>Mark as Declined</u>.</li>
          <li>Come back and click <b>Mark retired</b>. The hourly document check confirms it on its own (<b>verified</b>).</li>
        </ul>
      </div>

      {loadError ? (
        <p className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
          Couldn't read the worklist — {loadError}. This does <b>not</b> mean there is nothing to retire.
        </p>
      ) : loading && pending === null ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : pending && pending.length === 0 ? (
        <div className="text-center py-10 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
          <p className="text-gray-500 dark:text-gray-400">✓ No old application links waiting to be retired.</p>
        </div>
      ) : (
        <div className="overflow-x-auto bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-400 border-b border-gray-100 dark:border-gray-700">
                <th className="py-3 px-4">Deal</th>
                <th className="py-3 px-4">Business</th>
                <th className="py-3 px-4">Document</th>
                <th className="py-3 px-4">Sent</th>
                <th className="py-3 px-4">Why retire</th>
                <th className="py-3 px-4"></th>
              </tr>
            </thead>
            <tbody>
              {(pending ?? []).map((row) => (
                <tr key={row.document_id} className="border-b border-gray-50 dark:border-gray-700/50 align-top">
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {row.deal_id ? (
                      <Link to={`/admin/deals/${row.deal_id}`} className="text-ocean-blue hover:underline font-mono text-xs">
                        {row.deal_number ?? "deal"}
                      </Link>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-gray-900 dark:text-white">{row.business_name ?? "—"}</td>
                  <td className="py-2.5 px-4 text-gray-600 dark:text-gray-300">{row.doc_name ?? "application"}</td>
                  <td className="py-2.5 px-4 text-gray-500 dark:text-gray-400 whitespace-nowrap">{fmtSentDay(row.doc_created_at) || "—"}</td>
                  <td className="py-2.5 px-4 text-gray-600 dark:text-gray-300">{RETIRE_REASON_LABEL[row.reason] ?? row.reason}</td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap">
                    <div className="flex items-center justify-end gap-3">
                      <a
                        href={row.ghl_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-ocean-blue hover:underline font-semibold text-xs"
                        title="Opens the document in VibeReach. Use ⋮ → Move To Draft."
                      >
                        Open in GHL ↗ <span className="font-normal text-gray-500 dark:text-gray-400">(⋮ → Move To Draft)</span>
                      </a>
                      <button
                        type="button"
                        disabled={busy === row.document_id}
                        onClick={() => void markRetired(row)}
                        className={`text-xs font-semibold px-2.5 py-1 rounded-lg border disabled:opacity-50 ${
                          armed === row.document_id
                            ? "border-amber-500 bg-amber-500 text-white"
                            : "border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
                        }`}
                      >
                        {busy === row.document_id
                          ? "Saving…"
                          : armed === row.document_id
                          ? "Moved to draft? Click again"
                          : "Mark retired"}
                      </button>
                    </div>
                    {rowMsg[row.document_id] && (
                      <p className={`mt-1 text-[11px] ${rowMsg[row.document_id].ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
                        {rowMsg[row.document_id].text}
                      </p>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Reference — folded by default */}
      {!loadError && recent.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowRecent((v) => !v)}
            className="flex items-center gap-1.5 text-sm font-semibold text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
          >
            <span className={`inline-block transition-transform ${showRecent ? "rotate-90" : ""}`}>▸</span>
            Recently handled ({recent.length})
          </button>
          {showRecent && (
            <ul className="mt-2 space-y-1 text-[13px]">
              {recent.map((row) => (
                <li key={row.document_id} className="flex flex-wrap items-center gap-2 text-gray-600 dark:text-gray-300">
                  <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${STATUS_CHIP[row.status].cls}`}>
                    {STATUS_CHIP[row.status].label}
                  </span>
                  {row.status === "retired" && (
                    <span className={`text-[11px] px-2 py-0.5 rounded-full ${row.verified_at
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300"
                      : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300"}`}>
                      {row.verified_at ? "verified ✓" : "verified ✗ (awaiting check)"}
                    </span>
                  )}
                  <span className="font-mono text-xs">{row.deal_number ?? "—"}</span>
                  <span>{row.business_name ?? "—"}</span>
                  <span className="text-gray-400">· {row.doc_name ?? "application"} sent {fmtSentDay(row.doc_created_at) || "—"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
