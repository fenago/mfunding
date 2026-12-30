// The one read of `application_send_mode`.
//
// Until the read lands the answer is "checking"; when it fails, the row is
// missing or the value is unknown, the answer is "unreadable". NEITHER is
// "legacy": the team has cut over, so no screen may fall back to the old send
// buttons on a guess (src/lib/applicationSendMode.ts).
import { useEffect, useState } from "react";
import supabase from "@/supabase";
import {
  APPLICATION_SEND_MODE_KEY, parseApplicationSendMode, sendModeView,
  type ApplicationSendMode, type SendModeRead, type SendModeView,
} from "@/lib/applicationSendMode";

/**
 * "Try it on this browser only" — set from the Application preview page. It lets one
 * person use the new application on real deals before the setting changes for the
 * whole team. It can only turn the new application ON for this browser; it never
 * hides it once the team setting has moved on, and it never stands in for a
 * setting that could not be read.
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
    // Only a mode that was read is remembered — the next screen tries again after a failure.
    if (r.status === "ok") settled = r;
    else cached = null;
  });
  return p;
}

/** What the hook knows: still reading, could not read (with the reason), or the mode. */
export type SendModeState =
  | { state: "checking" }
  | { state: "unreadable"; why: string }
  | { state: "ok"; mode: ApplicationSendMode };

const toState = (r: SendModeRead | null): SendModeState =>
  !r ? { state: "checking" } : r.status === "ok" ? { state: "ok", mode: withThisBrowser(r.mode) } : { state: "unreadable", why: r.why };

/** The TEAM setting exactly as read — without the this-browser opt-in. */
export function useApplicationSendModeTeam(): SendModeView {
  const [read, setRead] = useState<SendModeRead | null>(settled);
  useEffect(() => {
    let alive = true;
    void loadApplicationSendMode().then((r) => {
      if (alive) setRead(r);
    });
    return () => {
      alive = false;
    };
  }, []);
  return sendModeView(read);
}

/** `override` is for tests and static renders: when given, nothing is read. */
export function useApplicationSendModeRead(override?: SendModeView): SendModeState {
  const [read, setRead] = useState<SendModeRead | null>(settled);
  useEffect(() => {
    if (override) return;
    let alive = true;
    void loadApplicationSendMode().then((r) => {
      if (alive) setRead(r);
    });
    return () => {
      alive = false;
    };
  }, [override]);
  if (override === "checking") return { state: "checking" };
  if (override === "unreadable") return { state: "unreadable", why: "" };
  if (override) return { state: "ok", mode: override };
  return toState(read);
}

/**
 * The mode as one value to branch on: "legacy" | "both" | "universal" when the
 * setting was read, otherwise "checking" or "unreadable". Never a guess.
 */
export function useApplicationSendMode(override?: SendModeView): SendModeView {
  const s = useApplicationSendModeRead(override);
  return s.state === "ok" ? s.mode : s.state;
}

export { sendModeView };
