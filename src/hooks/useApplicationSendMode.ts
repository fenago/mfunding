// The one read of `application_send_mode`. Until the read lands — and whenever it
// fails — the answer is "legacy", so no screen changes on a guess.
import { useEffect, useState } from "react";
import supabase from "@/supabase";
import { APPLICATION_SEND_MODE_KEY, parseApplicationSendMode, type ApplicationSendMode, type SendModeRead } from "@/lib/applicationSendMode";

/**
 * "Try it on this browser only" — set from the Application preview page. It lets one
 * person use the new application on real deals before the setting changes for the
 * whole team. It can only turn the new application ON for this browser; it never
 * hides it once the team setting has moved on.
 */
export const THIS_BROWSER_KEY = "mf.applicationSendMode.thisBrowser";
export function thisBrowserMode(): ApplicationSendMode | null {
  try {
    const v = typeof window === "undefined" ? null : window.localStorage.getItem(THIS_BROWSER_KEY);
    return v === "both" || v === "universal" ? v : null;
  } catch {
    return null;
  }
}
export function setThisBrowserMode(mode: ApplicationSendMode | null): void {
  try {
    if (mode === "both" || mode === "universal") window.localStorage.setItem(THIS_BROWSER_KEY, mode);
    else window.localStorage.removeItem(THIS_BROWSER_KEY);
  } catch {
    /* private browsing: nothing to remember */
  }
}
const RANK: Record<ApplicationSendMode, number> = { legacy: 0, both: 1, universal: 2 };
const withThisBrowser = (team: ApplicationSendMode): ApplicationSendMode => {
  const mine = thisBrowserMode();
  return mine && RANK[mine] > RANK[team] ? mine : team;
};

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
  const [mode, setMode] = useState<ApplicationSendMode>(override ?? withThisBrowser(settled?.mode ?? "legacy"));
  useEffect(() => {
    if (override) return;
    let alive = true;
    void loadApplicationSendMode().then((r) => {
      if (alive) setMode(withThisBrowser(r.mode));
    });
    return () => {
      alive = false;
    };
  }, [override]);
  return override ?? mode;
}

/**
 * For a PUBLIC page that must not draw one form and then swap it for another:
 * `null` until the setting has been read (or this browser's own choice already
 * answers it), then the mode. A failed read is "legacy", the same as above.
 */
export function useApplicationSendModeOnceRead(override?: ApplicationSendMode): ApplicationSendMode | null {
  const known = (): ApplicationSendMode | null => override ?? (settled ? withThisBrowser(settled.mode) : thisBrowserMode());
  const [mode, setMode] = useState<ApplicationSendMode | null>(known);
  useEffect(() => {
    if (override || mode) return;
    let alive = true;
    // A read that hangs must not leave the page blank: after 2.5s it is the old form.
    const giveUp = setTimeout(() => alive && setMode((m) => m ?? "legacy"), 2500);
    void loadApplicationSendMode().then((r) => {
      if (alive) setMode(withThisBrowser(r.mode));
    });
    return () => {
      alive = false;
      clearTimeout(giveUp);
    };
  }, [override, mode]);
  return override ?? mode;
}
