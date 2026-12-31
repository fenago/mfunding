// What we are registered to broker, by state (platform_settings.broker_registrations).
// Until it has been read it is "unread" — which the rules treat as "confirm", never
// as "registered nowhere" and never as "registered".
import { useEffect, useState } from "react";
import { loadBrokerRegistrations, type BrokerRegistrationsRead } from "@/lib/brokerRegistrationsClient";

export function useBrokerRegistrations(): BrokerRegistrationsRead {
  const [reg, setReg] = useState<BrokerRegistrationsRead>({ brokerRegistrations: null, brokerRegistrationsUnread: true });
  useEffect(() => {
    let live = true;
    void loadBrokerRegistrations().then((r) => { if (live) setReg(r); }, () => {});
    return () => { live = false; };
  }, []);
  return reg;
}
