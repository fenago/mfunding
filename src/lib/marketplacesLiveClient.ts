// Browser-side read of which marketplaces are live (platform_settings key
// `marketplaces_live`) for the Product Lines page and the cheat sheet. Three
// answers, kept apart all the way to the screen:
//
//   row absent   → status "absent"      = nobody live (the fact as of 2026-12-28)
//   row read     → status "ok"
//   read FAILED  → status "unreadable"  — nobody is shown as live, and the page
//                  says the setting could not be read. A failed read is not
//                  "nobody is live".
import supabase from "@/supabase";
import { MARKETPLACES_LIVE_SETTING_KEY, parseMarketplacesLive, type MarketplacesLiveRead } from "@/components/admin/products/marketplaceCatalog";

let cached: Promise<MarketplacesLiveRead> | null = null;

export function loadMarketplacesLive(): Promise<MarketplacesLiveRead> {
  if (cached) return cached;
  const p = (async (): Promise<MarketplacesLiveRead> => {
    try {
      const { data, error } = await supabase.from("platform_settings").select("value").eq("key", MARKETPLACES_LIVE_SETTING_KEY).maybeSingle();
      return parseMarketplacesLive(data as { value?: unknown } | null, error);
    } catch (e) {
      return parseMarketplacesLive(null, { message: e instanceof Error ? e.message : String(e) });
    }
  })();
  cached = p;
  // A failed read is not remembered — the next open tries again.
  void p.then((r) => {
    if (r.status === "unreadable") cached = null;
  });
  return p;
}

export const todayISO = (): string => new Date().toISOString().slice(0, 10);
