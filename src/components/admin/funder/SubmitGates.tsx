// The submit gates, shown before the send button (new application only).
//
// The RULES are src/lib/submitGates.ts — the same file, byte for byte, that
// submit-to-funders enforces — so what this panel says and what the server
// refuses cannot disagree. The three reads are src/hooks/useSubmitGateReads.ts;
// this file is the panel and the two admin forms.
import { useEffect, useState } from "react";
import { CheckCircleIcon, ExclamationTriangleIcon, ShieldExclamationIcon } from "@heroicons/react/24/outline";
import supabase from "@/supabase";
import { mustWrite } from "@/supabase/writes";
import { useUserProfile } from "@/context/UserProfileContext";
import {
  KIND_MONTHS, KIND_NO_FIT, STATEMENT_MONTHS_REQUIRED,
  type SubmitGate, type SubmitGateResult,
} from "@/lib/submitGates";

const WHO_CAN = "Only an admin or super admin can do this — ask one of them.";

export default function SubmitGatesPanel({
  dealId, result, onRecorded, viewer,
}: {
  dealId: string;
  /** null while the reads are in flight. */
  result: SubmitGateResult | null;
  /** Called after a confirmation or override is saved, so the reads run again. */
  onRecorded: () => void;
  /** For tests and static renders: when given, the signed-in profile is not read. */
  viewer?: { id: string; name: string; isAdmin: boolean } | null;
}) {
  // The REAL signed-in user: RLS judges the insert on auth.uid(), not on whoever is being viewed-as.
  const { realProfile, isLoading } = useUserProfile();
  const profileLoading = viewer === undefined && isLoading;
  const me = viewer !== undefined ? viewer : realProfile ? {
    id: realProfile.id,
    name: (realProfile.display_name || [realProfile.first_name, realProfile.last_name].filter(Boolean).join(" ") || realProfile.email || "").trim(),
    isAdmin: realProfile.role === "admin" || realProfile.role === "super_admin",
  } : null;
  const isAdmin = me?.isAdmin === true;
  const myName = me?.name ?? "";

  const [months, setMonths] = useState("");
  const [monthsReason, setMonthsReason] = useState("");
  const [fitReason, setFitReason] = useState("");
  // Two-step, inline: the first tap arms, the second saves. No browser popups.
  const [armed, setArmed] = useState<"months" | "fit" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 6000);
    return () => clearTimeout(t);
  }, [armed]);

  if (result && !result.enforced) return null;

  const monthsN = /^\d{1,3}$/.test(months.trim()) ? parseInt(months.trim(), 10) : null;
  const monthsReady = monthsN !== null && monthsN >= 1 && monthsN <= 120 && monthsReason.trim() !== "";
  const fitReady = fitReason.trim() !== "";

  async function record(kind: typeof KIND_MONTHS | typeof KIND_NO_FIT) {
    if (!me?.id || !myName) { setErr("We could not read your name from your profile, so this cannot be recorded under it."); return; }
    setBusy(true);
    setErr(null);
    try {
      await mustWrite(kind === KIND_MONTHS ? "confirm statement months" : "override Product Fit", supabase.from("deal_submit_overrides").insert({
        deal_id: dealId, lender_id: null, kind, by_user: me.id, by_name: myName,
        reason: (kind === KIND_MONTHS ? monthsReason : fitReason).trim(),
        confirmed_months: kind === KIND_MONTHS ? monthsN : null,
      }));
      setMonths(""); setMonthsReason(""); setFitReason("");
      onRecorded();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That could not be saved.");
    } finally {
      setBusy(false);
      setArmed(null);
    }
  }
  const armOrFire = (key: "months" | "fit", kind: typeof KIND_MONTHS | typeof KIND_NO_FIT) => {
    if (armed === key) void record(kind);
    else setArmed(key);
  };

  const input = "w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-[12px] text-gray-900 dark:text-white";
  const btn = (on: boolean) => `text-[11px] font-semibold px-2.5 py-1 rounded text-white disabled:opacity-50 disabled:cursor-not-allowed ${on ? "bg-amber-600" : "bg-ocean-blue"} hover:opacity-90`;

  const adminForm = (g: SubmitGate) => {
    if (!g.adminAction) return null;
    if (profileLoading) return <p className="mt-1 text-[11px] text-gray-500">Checking your role…</p>;
    if (!me) return <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">We could not read your role, so the admin step is not shown. {WHO_CAN}</p>;
    if (!isAdmin) return <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-300">{WHO_CAN}</p>;
    if (g.adminAction === "confirm_months") {
      return (
        <div className="mt-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-2 space-y-1.5">
          <p className="text-[11px] font-semibold text-gray-800 dark:text-gray-100">Admin: confirm the months by hand</p>
          <p className="text-[11px] text-gray-500 dark:text-gray-400">
            Only for a file underwriting could not read. Count the months of business bank statements yourself and record
            what you counted. This does not waive the rule: fewer than {STATEMENT_MONTHS_REQUIRED} is still refused.
          </p>
          <div className="flex gap-2 flex-wrap">
            <label className="text-[11px] text-gray-600 dark:text-gray-300">
              Months on file
              <input type="number" min={1} max={120} inputMode="numeric" value={months} onChange={(e) => { setMonths(e.target.value); setArmed(null); }} className={`${input} w-24 block`} />
            </label>
            <label className="text-[11px] text-gray-600 dark:text-gray-300 flex-1 min-w-[12rem]">
              What you counted (which statements, which months)
              <input type="text" value={monthsReason} onChange={(e) => { setMonthsReason(e.target.value); setArmed(null); }} className={`${input} block`} />
            </label>
          </div>
          <button type="button" disabled={!monthsReady || busy} onClick={() => armOrFire("months", KIND_MONTHS)} className={btn(armed === "months")}>
            {busy ? "Saving…" : armed === "months" ? `Tap again — record ${monthsN} month${monthsN === 1 ? "" : "s"} under ${myName || "your name"} →` : "Confirm the months"}
          </button>
        </div>
      );
    }
    return (
      <div className="mt-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-2 space-y-1.5">
        <p className="text-[11px] font-semibold text-gray-800 dark:text-gray-100">Admin: override “nothing fits”</p>
        <p className="text-[11px] text-gray-500 dark:text-gray-400">
          Recorded under your name with your reason, for this Product Fit result and every funder on this deal. A new
          underwriting run needs its own.
        </p>
        <label className="text-[11px] text-gray-600 dark:text-gray-300 block">
          Why this should go to a funder anyway
          <input type="text" value={fitReason} onChange={(e) => { setFitReason(e.target.value); setArmed(null); }} className={`${input} block`} />
        </label>
        <button type="button" disabled={!fitReady || busy} onClick={() => armOrFire("fit", KIND_NO_FIT)} className={btn(armed === "fit")}>
          {busy ? "Saving…" : armed === "fit" ? `Tap again — override under ${myName || "your name"} →` : "Override with this reason"}
        </button>
      </div>
    );
  };

  return (
    <div className="rounded-md border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 px-3 py-2 space-y-2" data-testid="submit-gates">
      <p className="text-[12px] font-semibold text-gray-900 dark:text-white inline-flex items-center gap-1.5">
        <ShieldExclamationIcon className="w-4 h-4 text-ocean-blue" /> Before this goes to a funder
      </p>
      {!result ? (
        <p className="text-[11px] text-gray-500">Checking the statements and the Product Fit result…</p>
      ) : (
        <ul className="space-y-2">
          {result.gates.map((g) => (
            <li key={g.key} className="text-[12px]">
              <div className={`flex items-start gap-1.5 ${g.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
                {g.ok ? <CheckCircleIcon className="w-4 h-4 mt-px flex-shrink-0" /> : <ExclamationTriangleIcon className="w-4 h-4 mt-px flex-shrink-0" />}
                <span>{g.message}</span>
              </div>
              {(!g.ok || g.adminAction) && adminForm(g)}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-gray-500 dark:text-gray-400">
        Bank numbers, the voided check and photo ID are needed before funding — they do not hold up a submission.
      </p>
      {err && <p className="text-[11px] text-rose-600 dark:text-rose-400">{err}</p>}
    </div>
  );
}
