// application_send_mode, read on the server.
//
// platform_settings.application_send_mode is a JSON string: "legacy" | "both" |
// "universal".
//
// A READ THAT FAILS IS NOT A MODE. Until 2026-12-30 a failed read, a missing row
// or an unknown value came back as "legacy", on the reasoning that the old
// process was the one known to work. The owner has since cut the team over
// ("I don't want the old paths to stay"): the old application workflows are being
// switched off, so "legacy on a failed read" now means enrolling a merchant into
// a retired workflow — a send that reports success and delivers nothing — or
// switching the funder submit gates off without anybody deciding to. So the read
// has three answers and every caller must handle the third:
//
//   { ok: true,  mode }   the setting, as written
//   { ok: false, why }    could not be read / is missing / holds something else
//
// Callers refuse on { ok:false } in words that say the SETTING could not be read
// and that nothing was sent. A readable "legacy" still means legacy.
//
// No imports, on purpose: application-fields.ts and applicationCutover.ts both
// need this and must not import each other to get it.
export type ApplicationSendMode = "legacy" | "both" | "universal";
export const APPLICATION_SEND_MODE_KEY = "application_send_mode";

export type SendModeRead = { ok: true; mode: ApplicationSendMode } | { ok: false; why: string };

/** Pure: a platform_settings row (or its read error) → the mode, or why there is none. */
export function parseSendModeRow(row: { value?: unknown } | null | undefined, error: { message?: string } | null | undefined): SendModeRead {
  if (error) return { ok: false, why: `the ${APPLICATION_SEND_MODE_KEY} setting could not be read (${error.message ?? "no reason given"})` };
  if (!row) return { ok: false, why: `the ${APPLICATION_SEND_MODE_KEY} setting is missing` };
  const v = row.value;
  if (v === "legacy" || v === "both" || v === "universal") return { ok: true, mode: v };
  return { ok: false, why: `the ${APPLICATION_SEND_MODE_KEY} setting holds a value that is not legacy, both or universal` };
}

// deno-lint-ignore no-explicit-any
export async function readApplicationSendMode(db: any): Promise<SendModeRead> {
  try {
    const { data, error } = await db.from("platform_settings").select("value").eq("key", APPLICATION_SEND_MODE_KEY).maybeSingle();
    return parseSendModeRow(data as { value?: unknown } | null, error);
  } catch (e) {
    return parseSendModeRow(null, { message: e instanceof Error ? e.message : String(e) });
  }
}

/** What a staff-facing refusal says when the setting could not be read. Nothing was sent. */
export const modeUnreadableMessage = (why: string): string =>
  `We could not read which application the team is using — ${why}. Nothing was sent. Try again in a minute; if it keeps happening, tell an admin.`;
