// /admin/application-preview — admin + super_admin (AdminOnlyProtectedRoute).
//
// A click-through PREVIEW of the universal application, so the owner can test it
// before anything on the live site changes. The page sends nothing and saves
// nothing to a deal; its only database access is the optional read-only
// "load a copy of a real deal" (loadDealCopy — three SELECTs).
import ApplicationPreview from "@/components/admin/applicationPreview/ApplicationPreview";
import { loadDealCopy } from "@/components/admin/applicationPreview/loadDealCopy";
import { useUserProfile } from "@/context/UserProfileContext";
import { useState } from "react";
import { setThisBrowserMode, thisBrowserMode, useApplicationSendModeTeam } from "@/hooks/useApplicationSendMode";
import { sendModeUnreadableLine } from "@/lib/applicationSendMode";

/** Turns the new application on for real deals in THIS browser only, ahead of the team. */
function TryItHere() {
  const [on, setOn] = useState(thisBrowserMode() !== null);
  // The TEAM setting as read (never a guess) — it decides whether this switch still does anything.
  const team = useApplicationSendModeTeam();
  return (
    <div className="mx-auto mb-4 max-w-6xl rounded-xl border border-sky-300 bg-sky-50 p-4 text-sm text-sky-950 dark:border-sky-700 dark:bg-sky-900/20 dark:text-sky-100">
      <div className="font-semibold">Use the new application on real deals — this browser only</div>
      <p className="mt-1">
        {team === "universal"
          ? "The team setting reads “universal”: every application button already opens the new application and the old ways to send are retired. This switch changes nothing while that holds."
          : team === "checking"
          ? "Reading the team setting…"
          : team === "unreadable"
          ? sendModeUnreadableLine()
          : on
          ? "On. Wherever a deal shows an application button, it now opens the new application for you. The old ways to send are still there under “Old send options”. Nobody else's screen has changed."
          : "Off. Turn it on to use the new application on real deals from this browser, before it is switched on for the team."}
      </p>
      <button
        type="button"
        className="btn btn-sm mt-2"
        onClick={() => {
          setThisBrowserMode(on ? null : "both");
          setOn(!on);
        }}
      >
        {on ? "Turn off for this browser" : "Turn on for this browser"}
      </button>
    </div>
  );
}

export default function ApplicationPreviewPage() {
  const { profile } = useUserProfile();
  // The route guard also admits `employee`; this page is admin + super_admin only.
  const allowed = profile?.role === "admin" || profile?.role === "super_admin";
  if (!allowed) {
    return (
      <div role="alert" className="mx-auto mt-8 max-w-xl rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100">
        The application preview is open to admins only.
      </div>
    );
  }
  const userName =
    profile?.display_name?.trim() || [profile?.first_name, profile?.last_name].filter(Boolean).join(" ").trim() || profile?.email || "";
  return (
    <>
      <TryItHere />
      <ApplicationPreview userName={userName} onLoadDeal={loadDealCopy} />
    </>
  );
}
