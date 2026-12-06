// Inline two-button picker shown when a send needs the user to choose the
// application (see src/lib/docLane.ts). Inline, never a browser popup.
import { DOC_LANE_LABEL, type DocLane } from "../../../lib/docLane";

export default function DocLanePicker({
  reason, busy, onPick, onCancel,
}: {
  reason: string;
  busy?: boolean;
  onPick: (lane: DocLane) => void;
  onCancel: () => void;
}) {
  return (
    <div className="mb-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
      <p className="font-semibold">Which application should the merchant get? Nothing was sent yet.</p>
      {reason && <p className="mt-0.5 text-xs">Why we&apos;re asking: {reason}.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {(["advance", "loan"] as DocLane[]).map((lane) => (
          <button
            key={lane}
            type="button"
            disabled={busy}
            onClick={() => onPick(lane)}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-ocean-blue text-white hover:opacity-90 disabled:opacity-50"
          >
            Send the {DOC_LANE_LABEL[lane]}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
