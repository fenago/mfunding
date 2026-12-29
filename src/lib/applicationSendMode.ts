// Which application the staff screens offer — platform_settings key
// `application_send_mode`, a JSON string:
//
//   "legacy"     today's screens, unchanged. Nothing new is shown.
//   "both"       the one application is the main button; the old ways to send stay
//                reachable under a quiet "Old send options".
//   "universal"  only the one application.
//
// UNREADABLE = LEGACY. A failed read, a missing row or a value that is not one of
// the three must never switch anybody's screen: the old process is the one that
// is known to work, so it is what shows.
//
// Pure — the read itself is in src/hooks/useApplicationSendMode.ts.
export type ApplicationSendMode = "legacy" | "both" | "universal";

export const APPLICATION_SEND_MODE_KEY = "application_send_mode";

export type SendModeRead = { mode: ApplicationSendMode; status: "ok" | "absent" | "unreadable"; why?: string };

export function parseApplicationSendMode(row: { value?: unknown } | null | undefined, error: { message?: string } | null | undefined): SendModeRead {
  if (error) return { mode: "legacy", status: "unreadable", why: error.message ?? "the setting could not be read" };
  if (!row) return { mode: "legacy", status: "absent" };
  const v = row.value;
  if (v === "legacy" || v === "both" || v === "universal") return { mode: v, status: "ok" };
  return { mode: "legacy", status: "unreadable", why: "the setting holds a value that is not legacy, both or universal" };
}
