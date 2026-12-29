// The one read of `application_send_mode`. Until the read lands — and whenever it
// fails — the answer is "legacy", so no screen changes on a guess.
import { useEffect, useState } from "react";
import supabase from "@/supabase";
import { APPLICATION_SEND_MODE_KEY, parseApplicationSendMode, type ApplicationSendMode, type SendModeRead } from "@/lib/applicationSendMode";

let cached: Promise<SendModeRead> | null = null;
let settled: SendModeRead | null = null;

export function loadApplicationSendMode(): Promise<SendModeRead> {
  if (cached) return cached;
  const p = (async (): Promise<SendModeRead> => {
    try {
      const { data, error } = await supabase.from("platform_settings").select("value").eq("key", APPLICATION_SEND_MODE_KEY).maybeSingle();
      return parseApplicationSendMode(data as { value?: unknown } | null, error);
    } catch (e) {
      return parseApplicationSendMode(null, { message: e instanceof Error ? e.message : String(e) });
    }
  })();
  cached = p;
  void p.then((r) => {
    // A failed read is not remembered — the next screen tries again.
    if (r.status === "unreadable") cached = null;
    else settled = r;
  });
  return p;
}

/** `override` is for tests and static renders: when given, nothing is read. */
export function useApplicationSendMode(override?: ApplicationSendMode): ApplicationSendMode {
  const [mode, setMode] = useState<ApplicationSendMode>(override ?? settled?.mode ?? "legacy");
  useEffect(() => {
    if (override) return;
    let alive = true;
    void loadApplicationSendMode().then((r) => {
      if (alive) setMode(r.mode);
    });
    return () => {
      alive = false;
    };
  }, [override]);
  return override ?? mode;
}
