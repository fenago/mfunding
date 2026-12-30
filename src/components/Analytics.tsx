import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useUserProfile } from "../context/UserProfileContext";
import { MEASURE_CONFIGURED, isExcludedPath, isStartPath, markStaff, onRoute } from "../lib/measure";
import { captureAttribution } from "../lib/utmCapture";
import ConsentBanner from "./ConsentBanner";

// Mount point for measurement (GA4 + PostHog + Sentry). All behaviour lives in
// src/lib/measure.ts; this only feeds it route changes and staff status, and
// renders the consent banner. With no VITE_GA4_ID / VITE_POSTHOG_KEY /
// VITE_SENTRY_DSN set, it does nothing and renders nothing.
export default function Analytics() {
  const { pathname, search } = useLocation();
  const { isAdmin, isCloser } = useUserProfile();
  const isStaff = isAdmin || isCloser;

  // Signed-in staff are never counted, on any page.
  useEffect(() => {
    if (isStaff) markStaff();
  }, [isStaff]);

  // SPA page views: one per route change (GA4 page_view + PostHog $pageview).
  useEffect(() => {
    onRoute(pathname);
  }, [pathname, search]);

  // Campaign attribution (first-party, src/lib/utmCapture.ts): remember the utm
  // tags a visitor arrived with so a lead form submitted pages later still sends
  // them. Public pages only — never staff, portal or token-bearing pages.
  useEffect(() => {
    if (!isExcludedPath(pathname)) captureAttribution(search, pathname);
  }, [pathname, search]);

  if (!MEASURE_CONFIGURED) return null;
  // /start is only a form: it draws the banner itself, below the form (and not at all when framed).
  if (isStartPath(pathname)) return null;
  return <ConsentBanner pathname={pathname} />;
}
