// The amber "old links still signable" note that sits next to the application
// send buttons. Renders only off a READABLE state with pending retirements —
// an unreadable state shows nothing (never a claim either way).
import { Link } from "react-router-dom";
import { useUserProfile } from "../../context/UserProfileContext";
import { pendingRetireText, type ApplicationDocState } from "../../hooks/useApplicationDocState";

export default function ApplicationRetireNote({
  state,
  className = "",
}: {
  state: ApplicationDocState;
  className?: string;
}) {
  const { profile } = useUserProfile();
  if (state.kind !== "ok" || state.pendingRetire.length === 0) return null;
  // The worklist view is readable by admin/super_admin only (RLS).
  const canWork = profile?.role === "admin" || profile?.role === "super_admin";
  return (
    <p
      className={`text-[11px] leading-snug text-amber-700 dark:text-amber-300 ${className}`}
      title="These older copies can still be signed. A person must open each in VibeReach and use ⋮ → Move To Draft (never Mark as Declined)."
    >
      ⚠ <b>{pendingRetireText(state.pendingRetire.length)}</b>
      {canWork && (
        <>
          {" "}·{" "}
          <Link to="/admin/application-links" className="font-semibold text-ocean-blue hover:underline">
            open the worklist →
          </Link>
        </>
      )}
    </p>
  );
}
