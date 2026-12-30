// The switch between today's application screens and the one application.
//
// Every staff entry point goes through one of these three pieces, and each of
// them does NOTHING in "legacy" mode: it returns exactly what it was handed, with
// no wrapper element, so the page is the same page it was.
//
//   legacy     today's screens. No new button, no new text, no new element.
//   both       the one application is the main button; the old buttons and
//              screens sit under a quiet "Old send options".
//   universal  only the one application.
//
// The mode is the `application_send_mode` setting. A setting that could not be
// read is NOT legacy (src/lib/applicationSendMode.ts): no old send control is
// drawn, the one application stays reachable (it does not depend on the mode),
// and the screen says the setting could not be read. While the read is still out
// nothing old is drawn either.
import { useState, type ReactNode } from "react";
import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { useApplicationSendModeRead } from "@/hooks/useApplicationSendMode";
import { sendModeUnreadableLine, type SendModeView } from "@/lib/applicationSendMode";
import UniversalApplication, { type OldOption } from "./UniversalApplication";

/**
 * The line a screen prints when the application setting could not be read.
 * Renders nothing in every other case — so it can sit next to any send control.
 * `mode` is for a caller that already holds the mode (and for static renders).
 */
export function SendModeNote({ mode, className = "" }: { mode?: SendModeView; className?: string }) {
  const read = useApplicationSendModeRead(mode);
  if (read.state !== "unreadable") return null;
  return (
    <span role="status" data-send-mode="unreadable" className={`text-[11px] font-semibold text-amber-700 dark:text-amber-300 ${className}`}>
      {sendModeUnreadableLine(read.why)}
    </span>
  );
}

/**
 * Stands where an application modal is rendered.
 *   legacy     → the old modal, untouched.
 *   both       → the one application, with "Old send options" that can open the old modal.
 *   universal  → the one application.
 */
export function ApplicationDoor({
  dealId,
  legacy,
  legacyLabel = "Old application form",
  extraOld = [],
  onClose,
  onSaved,
  onSent,
  mode: modeOverride,
}: {
  dealId: string;
  /** The old modal element, exactly as the page rendered it before. */
  legacy: ReactNode;
  legacyLabel?: string;
  /** Other old screens this page can open itself (it closes this one first). */
  extraOld?: OldOption[];
  onClose: () => void;
  onSaved?: () => void;
  /** Runs when the application closes after a send — the page's own "close, refresh, move the stage". */
  onSent?: () => void;
  mode?: SendModeView;
}) {
  const read = useApplicationSendModeRead(modeOverride);
  const mode: SendModeView = read.state === "ok" ? read.mode : read.state;
  const [showOld, setShowOld] = useState(false);
  // Still reading: neither modal yet (the old one must not open on a guess).
  if (mode === "checking") return null;
  if (mode === "legacy" || (mode === "both" && showOld)) return <>{legacy}</>;
  return (
    <>
    {read.state === "unreadable" && (
      <div role="status" data-send-mode="unreadable" className="fixed left-1/2 top-2 z-[1000] max-w-[92vw] -translate-x-1/2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 shadow dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
        {sendModeUnreadableLine(read.why)}
      </div>
    )}
    <UniversalApplication
      dealId={dealId}
      onClose={onClose}
      onSaved={onSaved}
      onSent={onSent}
      oldOptions={mode === "both" ? [{ label: legacyLabel, onOpen: () => setShowOld(true) }, ...extraOld] : []}
    />
    </>
  );
}

/**
 * Stands around the old send buttons (blank / partial / pre-filled / resend).
 *   legacy     → the old buttons, untouched (no wrapper element).
 *   both       → `primary`, then the old buttons folded under "Old send options".
 *   universal  → `primary` only.
 *   checking   → nothing yet (no old button on a guess).
 *   unreadable → `primary` and the could-not-read line; never the old buttons.
 */
export function OldSendOptions({ mode, primary, children, className = "" }: { mode: SendModeView; primary?: ReactNode; children: ReactNode; className?: string }) {
  if (mode === "legacy") return <>{children}</>;
  if (mode === "checking") return null;
  return (
    <>
      {primary}
      {mode === "unreadable" && <SendModeNote className="w-full" />}
      {mode === "both" && (
        <details className={`w-full ${className}`}>
          <summary className="cursor-pointer text-[11px] font-semibold text-gray-500 dark:text-gray-400">Old send options</summary>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">{children}</div>
        </details>
      )}
    </>
  );
}

/** The one button that opens the application. */
export function ApplicationButton({ onClick, size = "md", className = "", disabled, title }: { onClick: () => void; size?: "sm" | "md"; className?: string; disabled?: boolean; title?: string }) {
  const pad = size === "sm" ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title ?? "Open the application: fill in what you know on the call, then send the merchant one link to finish and sign."}
      className={`inline-flex items-center gap-1.5 rounded-lg bg-ocean-blue ${pad} font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      <DocumentTextIcon className="h-4 w-4" /> Application
    </button>
  );
}
