// ─────────────────────────────────────────────────────────────────────────────
// 1 West partner links — the builder
//
// 1 West's partner portal (Resources → My Referral Links / Track your links,
// read 2026-12-28) gives us two links and a set of rules for adding tracking
// to them. This file is those rules and nothing else: pure, no imports, no
// network, so it runs the same in the browser and under `deno test`.
//
//   deno test --unstable-sloppy-imports scripts/oneWestLinks.test.ts
//
// The rules, each one 1 West's own (quoted on the 1 West playbook tab):
//   • the application link already has a ? (?iso=…), so every parameter we add
//     starts with &; iso= is never changed or removed — it is what credits the
//     client to us;
//   • on the co-branded page link the first parameter starts with ? and each
//     one after it with &;
//   • parameter names are lower case;
//   • one tracking name per link. 1 West accepts `tid` too, for tracking
//     networks that use that name. We only ever write `tracking_id`;
//   • each value under 255 characters, letters, numbers, hyphens and
//     underscores only;
//   • never a client's personal details in a link.
//
// A value that breaks a rule is REFUSED with a plain reason. It is never
// cleaned up into something that passes: a tracking id that was quietly
// rewritten is one nobody can search for on 1 West's Deals list.
// ─────────────────────────────────────────────────────────────────────────────

export interface OneWestPartnerConfig {
  /** Client Trackable Application link. Must carry our partner id as iso=. */
  application_url: string;
  /** Co-branded Landing Page link. */
  cobranded_url: string;
}

/**
 * The two links as the portal showed them on 2026-12-28, for the partner
 * account "mfunding.net". This is the ONE place they are written down in code.
 * The live values come from platform_settings key `one_west_partner`
 * (see src/services/oneWestPartnerService.ts); this is only what is used when
 * that row does not exist.
 */
export const DEFAULT_ONE_WEST_PARTNER: OneWestPartnerConfig = {
  application_url: "https://apply.1west.com/?iso=a10PZ00000socCfYAI",
  cobranded_url: "https://mfunding.1west.com",
};

export const ONE_WEST_SETTINGS_KEY = "one_west_partner";

export type OneWestLinkKind = "application" | "cobranded";

/** The only parameter names this builder will ever write. `tid` is not one. */
export const ONE_WEST_PARAM_NAMES = [
  "tracking_id",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
] as const;
export type OneWestParamName = (typeof ONE_WEST_PARAM_NAMES)[number];

/** "Keep each value under 255 characters" — so 254 is the longest allowed. */
export const ONE_WEST_MAX_VALUE_LENGTH = 254;

/** Nine digits in a row is an SSN, an EIN or the start of an account number. */
export const ONE_WEST_LONG_DIGIT_RUN = 9;

/**
 * How the link reaches the merchant. These are the utm_medium choices offered
 * in the app. There is deliberately no "sms": company SMS is dead.
 */
export const ONE_WEST_CHANNELS = [
  { value: "email", label: "Email" },
  { value: "phone-followup", label: "Phone follow-up" },
  { value: "qr", label: "QR code" },
  { value: "in-person", label: "In person" },
] as const;
export type OneWestChannel = (typeof ONE_WEST_CHANNELS)[number]["value"];

/** utm_source on every link we build: the click came from us. */
export const ONE_WEST_UTM_SOURCE = "mfunding";

export interface OneWestLinkInput {
  link: OneWestLinkKind;
  trackingId?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
}

export interface OneWestLinkError {
  field: OneWestParamName | "application_url" | "cobranded_url";
  reason: string;
}

export type OneWestLinkResult =
  | { ok: true; url: string; params: { name: OneWestParamName; value: string }[] }
  | { ok: false; errors: OneWestLinkError[] };

const ALLOWED = /^[A-Za-z0-9_-]+$/;
// 3-3-4 with optional hyphen/underscore separators and an optional leading 1,
// not sitting inside a longer run of digits.
const PHONE = /(?<!\d)(?:1[-_]?)?\d{3}[-_]?\d{3}[-_]?\d{4}(?!\d)/;
const SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/;
const LONG_DIGITS = new RegExp(`\\d{${ONE_WEST_LONG_DIGIT_RUN},}`);

/**
 * Why a value may not go in a link, in plain words — or null when it may.
 * Personal-data checks run first so that an email address is reported as an
 * email address, not as "contains @".
 */
export function validateTrackingValue(value: string): string | null {
  if (value.includes("@")) {
    return "Looks like an email address. Never put a client's personal details in a link; use your own reference instead.";
  }
  if (SSN.test(value)) {
    return "Looks like a Social Security number. Never put a client's personal details in a link; use your own reference instead.";
  }
  if (PHONE.test(value)) {
    return "Looks like a phone number. Never put a client's personal details in a link; use your own reference instead.";
  }
  if (LONG_DIGITS.test(value)) {
    return `Has a long run of digits (${ONE_WEST_LONG_DIGIT_RUN} or more), which looks like an account or ID number. Use your own reference instead.`;
  }
  if (value.length > ONE_WEST_MAX_VALUE_LENGTH) {
    return `Too long (${value.length} characters). 1 West says to keep each value under 255 characters; a longer one can stop the application from saving.`;
  }
  if (!ALLOWED.test(value)) {
    const bad = Array.from(new Set(Array.from(value).filter((ch) => !/[A-Za-z0-9_-]/.test(ch))))
      .slice(0, 5)
      .map((ch) => (ch === " " ? "a space" : `"${ch}"`))
      .join(", ");
    return `Only letters, numbers, hyphens and underscores are allowed. This has ${bad}.`;
  }
  return null;
}

const RESERVED_IN_BASE = /[?&](tracking_id|tid|utm_[a-z]+)=/i;

function checkBase(field: "application_url" | "cobranded_url", raw: unknown): OneWestLinkError[] {
  const errors: OneWestLinkError[] = [];
  if (typeof raw !== "string" || raw.trim() === "") {
    return [{ field, reason: "No link is configured." }];
  }
  const url = raw;
  if (url !== url.trim() || /\s/.test(url)) errors.push({ field, reason: "The configured link contains a space." });
  if (!url.startsWith("https://")) errors.push({ field, reason: "The configured link must start with https://." });
  if (url.includes("#")) {
    errors.push({ field, reason: "The configured link contains a #. Parameters added after a # are never sent." });
  }
  if (RESERVED_IN_BASE.test(url)) {
    errors.push({
      field,
      reason: "The configured link already carries a tracking or utm_ parameter. Configure the plain link; tracking is added per deal.",
    });
  }
  if (field === "application_url" && !/[?&]iso=[^&#\s]+/.test(url)) {
    errors.push({
      field,
      reason: "The configured application link has no iso= partner id. iso= is what credits the client to us, so no link is built without it.",
    });
  }
  return errors;
}

/** Every problem with a config, or [] when both links are usable. */
export function checkOneWestPartnerConfig(config: OneWestPartnerConfig): OneWestLinkError[] {
  return [...checkBase("application_url", config?.application_url), ...checkBase("cobranded_url", config?.cobranded_url)];
}

/** The plain, untracked link — exactly as configured. */
export function plainOneWestLink(config: OneWestPartnerConfig, link: OneWestLinkKind): OneWestLinkResult {
  return buildOneWestLink(config, { link });
}

export function buildOneWestLink(config: OneWestPartnerConfig, input: OneWestLinkInput): OneWestLinkResult {
  const baseField = input.link === "application" ? "application_url" : "cobranded_url";
  const base = config?.[baseField];
  const errors: OneWestLinkError[] = checkBase(baseField, base);

  const supplied: [OneWestParamName, string | null | undefined][] = [
    ["tracking_id", input.trackingId],
    ["utm_source", input.utmSource],
    ["utm_medium", input.utmMedium],
    ["utm_campaign", input.utmCampaign],
    ["utm_content", input.utmContent],
    ["utm_term", input.utmTerm],
  ];

  const params: { name: OneWestParamName; value: string }[] = [];
  for (const [name, raw] of supplied) {
    if (raw === null || raw === undefined) continue;
    // Leading/trailing whitespace is dropped (a stored code with a stray space
    // is still that code); an all-blank value means "not supplied".
    const value = String(raw).trim();
    if (value === "") continue;
    const reason = validateTrackingValue(value);
    if (reason) errors.push({ field: name, reason });
    else params.push({ name, value });
  }

  if (errors.length > 0) return { ok: false, errors };
  if (params.length === 0) return { ok: true, url: base, params };

  // The base is only ever APPENDED to — never parsed and re-serialised — so
  // iso= and everything else 1 West issued reaches the merchant byte for byte.
  let url = base;
  if (url.includes("?")) {
    if (!url.endsWith("?") && !url.endsWith("&")) url += "&";
  } else {
    // 1 West's own example is https://yourbrand.1west.com/?tracking_id=…
    if (/^https:\/\/[^/]+$/.test(url)) url += "/";
    url += "?";
  }
  url += params.map((p) => `${p.name}=${p.value}`).join("&");
  return { ok: true, url, params };
}
