// Browser-side read of OUR broker registrations (platform_settings key
// `broker_registrations`) for the Product Fit quick check and page. The engine
// itself is pure; this is how the page hands it the setting.
//
//   row absent        → { brokerRegistrations: null }  = registered nowhere (the fact as of 2026-12-28)
//   read FAILED       → brokerRegistrationsUnread: true — the engine then asks to
//                       confirm a needed registration instead of blocking on a
//                       setting it never saw. A failed read is not "registered nowhere".
import supabase from "@/supabase";
import { BROKER_REGISTRATIONS_SETTING_KEY, type BrokerRegistrations } from "@/components/admin/products/lines";

export type BrokerRegistrationsRead = { brokerRegistrations: BrokerRegistrations | null; brokerRegistrationsUnread: boolean };

let cached: Promise<BrokerRegistrationsRead> | null = null;

export function loadBrokerRegistrations(): Promise<BrokerRegistrationsRead> {
  if (cached) return cached;
  const p = (async (): Promise<BrokerRegistrationsRead> => {
    const { data, error } = await supabase.from("platform_settings").select("value").eq("key", BROKER_REGISTRATIONS_SETTING_KEY).maybeSingle();
    if (error) return { brokerRegistrations: null, brokerRegistrationsUnread: true };
    const v = (data as { value: unknown } | null)?.value;
    return { brokerRegistrations: v && typeof v === "object" && !Array.isArray(v) ? (v as BrokerRegistrations) : null, brokerRegistrationsUnread: false };
  })();
  cached = p;
  // A failed read is not remembered — the next open tries again.
  void p.then((r) => {
    if (r.brokerRegistrationsUnread) cached = null;
  });
  return p;
}
