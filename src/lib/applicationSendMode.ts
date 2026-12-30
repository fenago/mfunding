// Which application the staff screens offer — platform_settings key
// `application_send_mode`, a JSON string:
//
//   "legacy"     the old screens. Nothing new is shown.
//   "both"       the one application is the main button; the old ways to send stay
//                reachable under a quiet "Old send options".
//   "universal"  only the one application.
//
// UNREADABLE IS NOT A MODE. The team has cut over to the one application
// (2026-12-30), so a failed read, a missing row or a value that is not one of the
// three must never quietly put the OLD send buttons back on a screen. It is its
// own answer — "unreadable", with the reason — and every screen that reads the
// mode says so instead of picking one. The same goes for a read that has not
// come back yet ("checking"): no old send control is drawn on a guess.
//
// Pure — the read itself is in src/hooks/useApplicationSendMode.ts.
export type ApplicationSendMode = "legacy" | "both" | "universal";

/**
 * What a screen holds: a mode that was READ, or the reason there is none.
 * `=== "legacy"` is therefore true only for a setting that was read and says legacy,
 * and `!== "legacy"` covers the new application AND the two unknowns — which is
 * the fail-closed side for the funder submit gates.
 */
export type SendModeView = ApplicationSendMode | "checking" | "unreadable";

export const APPLICATION_SEND_MODE_KEY = "application_send_mode";

export type SendModeRead =
  | { status: "ok"; mode: ApplicationSendMode }
  /** The row is not there. Not "legacy": nobody set it, so nobody can say. */
  | { status: "absent"; mode: null; why: string }
  | { status: "unreadable"; mode: null; why: string };

export function parseApplicationSendMode(row: { value?: unknown } | null | undefined, error: { message?: string } | null | undefined): SendModeRead {
  if (error) return { status: "unreadable", mode: null, why: error.message || "the setting could not be read" };
  if (!row) return { status: "absent", mode: null, why: "the application_send_mode setting is missing" };
  const v = row.value;
  if (v === "legacy" || v === "both" || v === "universal") return { status: "ok", mode: v };
  return { status: "unreadable", mode: null, why: "the setting holds a value that is not legacy, both or universal" };
}

/** A read as the one value a screen branches on. */
export function sendModeView(read: SendModeRead | null | undefined): SendModeView {
  if (!read) return "checking";
  return read.status === "ok" ? read.mode : "unreadable";
}

/** True only for the two answers that are not a mode. */
export const sendModeUnknown = (v: SendModeView): v is "checking" | "unreadable" => v === "checking" || v === "unreadable";

/** The sentence every screen prints when the setting could not be read. Never names a mode. */
export function sendModeUnreadableLine(why?: string | null): string {
  const reason = (why ?? "").trim();
  return `We could not read which application the team is using${reason ? ` (${reason})` : ""}. Reload the page — nothing was sent.`;
}

/** What an old send control says when it is pressed after the cutover (a stale screen). */
export const OLD_SENDER_RETIRED =
  "The old application senders are retired. Press Application: fill in what you know, then send the merchant their one application link. Nothing was sent.";
