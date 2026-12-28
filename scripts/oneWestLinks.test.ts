// 1 West partner-link builder — the rules from 1 West's own "Track your links" page.
// Run: deno test --unstable-sloppy-imports scripts/oneWestLinks.test.ts
import {
  buildOneWestLink,
  checkOneWestPartnerConfig,
  validateTrackingValue,
  DEFAULT_ONE_WEST_PARTNER,
  ONE_WEST_MAX_VALUE_LENGTH,
  type OneWestLinkResult,
} from "../src/lib/oneWestLinks.ts";

function eq<T>(actual: T, expected: T, msg: string) {
  if (actual !== expected) throw new Error(`${msg}: expected ${String(expected)}, got ${String(actual)}`);
}
function ok(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}
function url(r: OneWestLinkResult): string {
  if (!r.ok) throw new Error(`expected a link, got: ${r.errors.map((e) => `${e.field}: ${e.reason}`).join(" | ")}`);
  return r.url;
}
function reasons(r: OneWestLinkResult): string {
  if (r.ok) throw new Error(`expected a refusal, got ${r.url}`);
  return r.errors.map((e) => `${e.field}: ${e.reason}`).join(" | ");
}

const CFG = DEFAULT_ONE_WEST_PARTNER;
const ISO = "iso=a10PZ00000socCfYAI";

Deno.test("application link: iso= is preserved exactly, and stays first", () => {
  const u = url(buildOneWestLink(CFG, { link: "application", trackingId: "MF-2026-0541", utmMedium: "email" }));
  ok(u.startsWith(`https://apply.1west.com/?${ISO}&`), `iso must be untouched and first: ${u}`);
  eq(u.split("iso=").length - 1, 1, "iso appears exactly once");
  eq(u, `https://apply.1west.com/?${ISO}&tracking_id=MF-2026-0541&utm_medium=email`, "whole link");
});

Deno.test("application link: with nothing to add it is the plain link, byte for byte", () => {
  eq(url(buildOneWestLink(CFG, { link: "application" })), CFG.application_url, "plain application link");
});

Deno.test("application link: every parameter joins with & (there is already a ?)", () => {
  const u = url(
    buildOneWestLink(CFG, {
      link: "application",
      trackingId: "MF-2026-0541",
      utmSource: "mfunding",
      utmMedium: "qr",
      utmCampaign: "SYN-RT-2026-001",
      utmContent: "flyer-a",
      utmTerm: "working-capital",
    }),
  );
  eq(u.split("?").length - 1, 1, "exactly one ?");
  eq(
    u,
    `https://apply.1west.com/?${ISO}&tracking_id=MF-2026-0541&utm_source=mfunding&utm_medium=qr&utm_campaign=SYN-RT-2026-001&utm_content=flyer-a&utm_term=working-capital`,
    "whole link",
  );
});

Deno.test("co-branded link: first parameter starts with ?, the rest with &", () => {
  const u = url(
    buildOneWestLink(CFG, { link: "cobranded", trackingId: "MF-2026-0541", utmSource: "mfunding", utmMedium: "qr" }),
  );
  eq(u, "https://mfunding.1west.com/?tracking_id=MF-2026-0541&utm_source=mfunding&utm_medium=qr", "whole link");
  eq(u.split("?").length - 1, 1, "exactly one ?");
  ok(!u.includes("iso="), "the co-branded link carries no iso");
});

Deno.test("co-branded link: with nothing to add it is the plain link", () => {
  eq(url(buildOneWestLink(CFG, { link: "cobranded" })), CFG.cobranded_url, "plain co-branded link");
});

Deno.test("co-branded link: a single utm with no tracking id still starts with ?", () => {
  eq(
    url(buildOneWestLink(CFG, { link: "cobranded", utmMedium: "in-person" })),
    "https://mfunding.1west.com/?utm_medium=in-person",
    "whole link",
  );
});

Deno.test("a deal number and a campaign code are valid as they are — never rewritten", () => {
  eq(validateTrackingValue("MF-2026-0541"), null, "deal number");
  eq(validateTrackingValue("SYN-RT-2026-001"), null, "campaign code");
  eq(validateTrackingValue("cust_10482"), null, "underscore");
  const u = url(buildOneWestLink(CFG, { link: "application", trackingId: "MF-2026-0541" }));
  ok(u.endsWith("&tracking_id=MF-2026-0541"), "case and hyphens kept");
});

Deno.test("campaign code is carried when present and absent when not", () => {
  const withCode = url(
    buildOneWestLink(CFG, { link: "application", trackingId: "MF-2026-0541", utmCampaign: "SYN-RT-2026-001" }),
  );
  ok(withCode.includes("&utm_campaign=SYN-RT-2026-001"), "carried");
  for (const none of [undefined, null, "", "   "]) {
    const without = url(buildOneWestLink(CFG, { link: "application", trackingId: "MF-2026-0541", utmCampaign: none }));
    ok(!without.includes("utm_campaign"), `no empty utm_campaign for ${JSON.stringify(none)}`);
  }
});

Deno.test("invalid characters are refused with a plain reason, not rewritten", () => {
  for (const bad of ["spring 2026", "a&b=c", "caf\u00e9", "MF/2026/0541", "50%", "a.b", "x?y", "#1"]) {
    const r = buildOneWestLink(CFG, { link: "application", trackingId: bad });
    const why = reasons(r);
    ok(why.includes("tracking_id"), `names the field for ${bad}`);
    ok(/letters, numbers, hyphens and underscores/.test(why), `plain reason for ${bad}: ${why}`);
  }
  const r = buildOneWestLink(CFG, { link: "cobranded", trackingId: "MF-2026-0541", utmCampaign: "spring 2026" });
  ok(reasons(r).startsWith("utm_campaign"), "the bad field is the one named");
});

Deno.test("values that look like personal data are refused", () => {
  const cases: [string, RegExp][] = [
    ["jane@example.com", /email address/],
    ["jane.doe@shop.co", /email address/],
    ["5615551234", /phone number/],
    ["561-555-1234", /phone number/],
    ["1-561-555-1234", /phone number/],
    ["561_555_1234", /phone number/],
    ["cust-5615551234", /phone number/],
    ["123-45-6789", /Social Security/],
    ["acct-000123456789", /long run of digits/],
    ["123456789", /long run of digits/],
  ];
  for (const [value, want] of cases) {
    const why = validateTrackingValue(value);
    ok(why !== null && want.test(why), `${value} → ${String(why)}`);
    ok(!buildOneWestLink(CFG, { link: "application", trackingId: value }).ok, `builder refuses ${value}`);
    ok(!buildOneWestLink(CFG, { link: "cobranded", utmContent: value }).ok, `builder refuses ${value} in a utm too`);
  }
});

Deno.test("over-length values are refused: 1 West says under 255 characters", () => {
  eq(ONE_WEST_MAX_VALUE_LENGTH, 254, "under 255 means at most 254");
  eq(validateTrackingValue("a".repeat(254)), null, "254 is fine");
  const why = validateTrackingValue("a".repeat(255));
  ok(why !== null && /under 255 characters/.test(why), `255 refused: ${String(why)}`);
  ok(!buildOneWestLink(CFG, { link: "application", trackingId: "a".repeat(300) }).ok, "builder refuses");
});

Deno.test("tid is never emitted, and parameter names are lower case", () => {
  const all = {
    trackingId: "MF-2026-0541",
    utmSource: "A",
    utmMedium: "B",
    utmCampaign: "C",
    utmContent: "D",
    utmTerm: "E",
  };
  for (const link of ["application", "cobranded"] as const) {
    const r = buildOneWestLink(CFG, { link, ...all });
    const u = url(r);
    ok(!/[?&]tid=/.test(u), `no tid in ${u}`);
    const names = u.split("?")[1].split("&").map((p) => p.split("=")[0]);
    for (const n of names) eq(n, n.toLowerCase(), `lower-case name ${n}`);
    ok(names.includes("tracking_id"), "tracking_id is the name used");
    if (r.ok) ok(!r.params.some((p) => p.name === ("tid" as string)), "no tid in params");
  }
});

Deno.test("a base link without iso= is refused — it would not credit the client to us", () => {
  const broken = { ...CFG, application_url: "https://apply.1west.com/" };
  const why = reasons(buildOneWestLink(broken, { link: "application", trackingId: "MF-2026-0541" }));
  ok(/iso=/.test(why), why);
  ok(checkOneWestPartnerConfig(broken).some((e) => e.field === "application_url"), "config check names it");
  const empty = { ...CFG, application_url: "https://apply.1west.com/?iso=" };
  ok(!buildOneWestLink(empty, { link: "application" }).ok, "empty iso refused");
});

Deno.test("a base link that already carries tracking, or is not https, is refused", () => {
  ok(
    !buildOneWestLink({ ...CFG, application_url: `${CFG.application_url}&tid=abc` }, { link: "application" }).ok,
    "tid in base",
  );
  ok(
    !buildOneWestLink({ ...CFG, cobranded_url: "https://mfunding.1west.com/?tracking_id=x" }, { link: "cobranded" }).ok,
    "tracking_id in base",
  );
  ok(!buildOneWestLink({ ...CFG, cobranded_url: "http://mfunding.1west.com" }, { link: "cobranded" }).ok, "http");
  ok(!buildOneWestLink({ ...CFG, cobranded_url: "https://mfunding.1west.com/#top" }, { link: "cobranded" }).ok, "fragment");
  eq(checkOneWestPartnerConfig(CFG).length, 0, "the documented default is itself valid");
});
