import { useState } from "react";
import { ArrowUturnLeftIcon, NoSymbolIcon } from "@heroicons/react/24/outline";
import { reactivateDeal, rememberedReviveStage } from "@/services/dealService";
import { DEAL_STATUS_CONFIG, isParkedStatus, type DealStatus } from "@/types/deals";

/**
 * BringBackButton — pull a PARKED deal (nurture / declined / dead) back into the
 * active pipeline from any setter/processor surface.
 *
 * ONE write path: reactivateDeal() — the same function the admin Deals pages
 * call. It restores the remembered stage (or infers it from funder submissions),
 * routes through updateDealStatus (clears nurture_at / lost_reason / closed_*,
 * pushes the stage to VibeReach and reopens a Lost opportunity), and logs a
 * "Reopened to pipeline" note with who did it.
 *
 * DO NOT CONTACT: a merchant flagged do_not_contact is not revivable here. The
 * button renders disabled with the reason. The UI is not the guarantee — the
 * zz_deals_refuse_dnd_revive trigger refuses the same write for any non-admin.
 *
 * Renders nothing for a deal that isn't parked. No confirm step: a revive is
 * reversible (park it again) and the admin pages treat it the same way.
 */
export default function BringBackButton({
  dealId,
  status,
  previousStatus,
  dealType,
  customerDnd,
  onRevived,
  variant = "chip",
}: {
  dealId: string;
  status: string | null | undefined;
  previousStatus?: string | null;
  dealType?: string | null;
  /** customers.do_not_contact for this deal's merchant. undefined = not read here
   *  (the server trigger still refuses a DND revive). */
  customerDnd?: boolean | null;
  /** Called after the revive is written, with the stage it landed in. */
  onRevived?: (newStatus: DealStatus) => void;
  /** chip = compact list-row pill; block = full-width drawer/console button. */
  variant?: "chip" | "block";
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (!status || !isParkedStatus(status as DealStatus)) return null;

  const target = rememberedReviveStage(previousStatus, dealType);
  const targetLabel = target ? DEAL_STATUS_CONFIG[target]?.label ?? target : null;
  const label = targetLabel ? `Bring back to ${targetLabel}` : "Bring back to pipeline";
  const dnd = customerDnd === true;

  const base =
    variant === "block"
      ? "w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border transition-colors"
      : "inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border transition-colors";

  if (dnd) {
    return (
      <span className="inline-flex flex-col gap-0.5">
        <button
          type="button"
          disabled
          title="This merchant is marked Do Not Contact. Clear the flag first if it's wrong, or ask an admin."
          className={`${base} border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 cursor-not-allowed opacity-80`}
        >
          <NoSymbolIcon className="w-3.5 h-3.5" /> Do Not Contact — can't bring back
        </button>
      </span>
    );
  }

  const fire = async () => {
    setBusy(true);
    setErr(null);
    try {
      const updated = await reactivateDeal(dealId);
      const s = updated.status as DealStatus;
      setDone(`Back in ${DEAL_STATUS_CONFIG[s]?.label ?? s}`);
      onRevived?.(s);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't bring this deal back.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={`inline-flex flex-col gap-0.5 ${variant === "block" ? "w-full" : ""}`}>
      <button
        type="button"
        disabled={busy || !!done}
        onClick={() => void fire()}
        title={
          targetLabel
            ? `Puts this deal back on the active board at ${targetLabel} — the stage it was parked from.`
            : "Puts this deal back on the active board at the stage its progress shows (funder submissions, application, docs)."
        }
        className={`${base} ${
          done
            ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300"
            : "border-emerald-500 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-900/20"
        } disabled:cursor-default`}
      >
        <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
        {busy ? "Bringing back…" : done ? `${done} ✓` : label}
      </button>
      {err && <span className="text-[11px] font-semibold text-red-600 dark:text-red-400">{err}</span>}
    </span>
  );
}
