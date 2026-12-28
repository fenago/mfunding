import { useEffect, useState } from "react";
import { getOneWestPartnerConfig, type OneWestPartnerConfigRead } from "@/services/oneWestPartnerService";

/** null while the settings row is being read. */
export function useOneWestPartnerConfig(): OneWestPartnerConfigRead | null {
  const [read, setRead] = useState<OneWestPartnerConfigRead | null>(null);
  useEffect(() => {
    let live = true;
    getOneWestPartnerConfig()
      .then((r) => {
        if (live) setRead(r);
      })
      .catch((e: unknown) => {
        // A thrown network error is still "unreadable", never "no row".
        if (live) {
          setRead({
            config: null,
            source: "unreadable",
            readError: e instanceof Error ? e.message : String(e),
          });
        }
      });
    return () => {
      live = false;
    };
  }, []);
  return read;
}
