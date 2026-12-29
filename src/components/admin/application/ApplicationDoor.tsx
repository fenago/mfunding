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
// The mode is the `application_send_mode` setting; unreadable means legacy
// (src/lib/applicationSendMode.ts).
import { useState, type ReactNode } from "react";
import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { useApplicationSendMode } from "@/hooks/useApplicationSendMode";
import type { ApplicationSendMode } from "@/lib/applicationSendMode";
import UniversalApplication, { type OldOption } from "./UniversalApplication";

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
  mode?: ApplicationSendMode;
}) {
  const mode = useApplicationSendMode(modeOverride);
  const [showOld, setShowOld] = useState(false);
  if (mode === "legacy" || showOld) return <>{legacy}</>;
  return (
    <UniversalApplication
      dealId={dealId}
      onClose={onClose}
      onSaved={onSaved}
      onSent={onSent}
      oldOptions={mode === "both" ? [{ label: legacyLabel, onOpen: () => setShowOld(true) }, ...extraOld] : []}
    />
  );
}

/**
 * Stands around the old send buttons (blank / partial / pre-filled / resend).
 *   legacy     → the old buttons, untouched (no wrapper element).
 *   both       → `primary`, then the old buttons folded under "Old send options".
 *   universal  → `primary` only.
 */
export function OldSendOptions({ mode, primary, children, className = "" }: { mode: ApplicationSendMode; primary?: ReactNode; children: ReactNode; className?: string }) {
  if (mode === "legacy") return <>{children}</>;
  return (
    <>
      {primary}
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
