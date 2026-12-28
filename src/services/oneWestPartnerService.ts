import supabase from "../supabase";
import {
  DEFAULT_ONE_WEST_PARTNER,
  ONE_WEST_SETTINGS_KEY,
  checkOneWestPartnerConfig,
  type OneWestLinkError,
  type OneWestPartnerConfig,
} from "@/lib/oneWestLinks";

// Where the two 1 West partner links come from: platform_settings key
// `one_west_partner`, shape { application_url, cobranded_url }.
//
// platformService.getSetting() swallows a failed read and hands back the
// fallback as if the row had said so. That is fine for branding; it is not
// fine for a link that decides who gets credited for a merchant. So this
// reader reports WHICH of four things happened, and the UI says so:
//
//   settings    the row exists and both links pass the builder's checks
//   default     the row does not exist — the documented default is in use
//   unreadable  the read failed — the default is shown, flagged as unconfirmed
//   invalid     the row exists but a link in it is unusable — NO link is built
//               (falling back here would hide a broken setting behind a
//               working-looking link)
export type OneWestConfigSource = "settings" | "default" | "unreadable" | "invalid";

export interface OneWestPartnerConfigRead {
  config: OneWestPartnerConfig | null;
  source: OneWestConfigSource;
  /** Supabase's own error text when source is "unreadable". */
  readError?: string;
  /** What is wrong with the stored row when source is "invalid". */
  problems?: OneWestLinkError[];
}

export async function getOneWestPartnerConfig(): Promise<OneWestPartnerConfigRead> {
  const { data, error } = await supabase
    .from("platform_settings")
    .select("value")
    .eq("key", ONE_WEST_SETTINGS_KEY)
    .maybeSingle();

  if (error) return { config: DEFAULT_ONE_WEST_PARTNER, source: "unreadable", readError: error.message };
  if (!data) return { config: DEFAULT_ONE_WEST_PARTNER, source: "default" };

  const value = (data.value ?? {}) as Partial<OneWestPartnerConfig>;
  const stored: OneWestPartnerConfig = {
    application_url: typeof value.application_url === "string" ? value.application_url : "",
    cobranded_url: typeof value.cobranded_url === "string" ? value.cobranded_url : "",
  };
  const problems = checkOneWestPartnerConfig(stored);
  if (problems.length > 0) return { config: null, source: "invalid", problems };
  return { config: stored, source: "settings" };
}
