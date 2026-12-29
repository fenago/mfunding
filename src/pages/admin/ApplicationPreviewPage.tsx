// /admin/application-preview — admin + super_admin (AdminOnlyProtectedRoute).
//
// A click-through PREVIEW of the universal application, so the owner can test it
// before anything on the live site changes. The page sends nothing and saves
// nothing to a deal; its only database access is the optional read-only
// "load a copy of a real deal" (loadDealCopy — three SELECTs).
import ApplicationPreview from "@/components/admin/applicationPreview/ApplicationPreview";
import { loadDealCopy } from "@/components/admin/applicationPreview/loadDealCopy";
import { useUserProfile } from "@/context/UserProfileContext";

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
  return <ApplicationPreview userName={userName} onLoadDeal={loadDealCopy} />;
}
