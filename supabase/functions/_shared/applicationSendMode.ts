// application_send_mode, read on the server.
//
// platform_settings.application_send_mode is a JSON string: "legacy" | "both" |
// "universal". A read that fails, a missing row or any other value is "legacy" —
// the same rule the screens use (src/lib/applicationSendMode.ts) and the same one
// submit-to-funders and applicationAutoEmails apply: the old process is the one
// known to work, so nothing changes on a guess.
//
// No imports, on purpose: application-fields.ts and applicationCutover.ts both
// need this and must not import each other to get it.
export type ApplicationSendMode = "legacy" | "both" | "universal";
export const APPLICATION_SEND_MODE_KEY = "application_send_mode";

// deno-lint-ignore no-explicit-any
export async function readApplicationSendMode(db: any): Promise<ApplicationSendMode> {
  try {
    const { data, error } = await db.from("platform_settings").select("value").eq("key", APPLICATION_SEND_MODE_KEY).maybeSingle();
    if (error) return "legacy";
    const v = (data as { value?: unknown } | null)?.value;
    return v === "both" || v === "universal" ? v : "legacy";
  } catch {
    return "legacy";
  }
}
