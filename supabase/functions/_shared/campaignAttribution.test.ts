import { assertEquals } from "jsr:@std/assert@1";
import { parseStartCampaign, parseTags, payloadTags, resolveCampaignId, utmFromGhlAttribution } from "./campaignAttribution.ts";

Deno.test("parseTags: GHL's comma string and the API's array both read, lowercased and de-duplicated", () => {
  assertEquals(parseTags("real-time,Synergy, merchant", ["MERCHANT", " cb-x "], null, 7), ["real-time", "synergy", "merchant", "cb-x"]);
  assertEquals(parseTags(undefined, ""), []);
});

Deno.test("utmFromGhlAttribution: camelCase fields win, the landing url's query fills the gaps", () => {
  // The shape stored on ghl_webhook_events (contact.lastAttributionSource), utm_campaign added to the url.
  const a = { url: "https://link.example/widget/form/x?utm_source=email&utm_medium=email+marketing&utm_campaign=Spring-Promo", utmSource: "email", utmMedium: "email marketing", utmTerm: null };
  assertEquals(utmFromGhlAttribution(a), { utmCampaign: "Spring-Promo", utmSource: "email" });
  assertEquals(utmFromGhlAttribution({ utmCampaign: "x", utmSource: "g" }), { utmCampaign: "x", utmSource: "g" });
  assertEquals(utmFromGhlAttribution({ medium: "other", sessionSource: "Other" }), { utmCampaign: null, utmSource: null });
  assertEquals(utmFromGhlAttribution({ url: "not a url" }), { utmCampaign: null, utmSource: null });
  assertEquals(utmFromGhlAttribution(null), { utmCampaign: null, utmSource: null });
});

Deno.test("parseStartCampaign: splits composeCampaign's '<campaign> | utm src/med/content'", () => {
  assertEquals(parseStartCampaign("SYN-RT-2026-001 | utm google/cpc/ad-7"), { campaign: "SYN-RT-2026-001", utmSource: "google" });
  assertEquals(parseStartCampaign("utm -/cpc"), { campaign: null, utmSource: null });
  assertEquals(parseStartCampaign("spring-test"), { campaign: "spring-test", utmSource: null });
  assertEquals(parseStartCampaign(null), { campaign: null, utmSource: null });
});

Deno.test("resolveCampaignId: no key → no call; an rpc error is returned, never thrown", async () => {
  const calls: unknown[] = [];
  const ok = { rpc: (_f: string, a: Record<string, unknown>) => { calls.push(a); return Promise.resolve({ data: "c-1", error: null }); } };
  assertEquals(await resolveCampaignId(ok, { tags: [], utmSource: "google" }), { id: null, error: null });
  assertEquals(calls.length, 0);
  assertEquals(await resolveCampaignId(ok, { tags: ["A", "a"], utmCampaign: " x " }), { id: "c-1", error: null });
  assertEquals(calls[0], { p_utm_campaign: "x", p_utm_source: null, p_tags: ["a"], p_instantly_campaign_id: null });
  const bad = { rpc: () => Promise.resolve({ data: null, error: { message: "boom" } }) };
  assertEquals(await resolveCampaignId(bad, { instantlyCampaignId: "i" }), { id: null, error: "boom" });
  const throws = { rpc: () => Promise.reject(new Error("net")) };
  assertEquals(await resolveCampaignId(throws, { instantlyCampaignId: "i" }), { id: null, error: "net" });
});

Deno.test("payloadTags: every tag shape seen on ghl_webhook_events, and absent ≠ empty", () => {
  // The stored workflow shape: top-level comma STRING (no spaces on real rows).
  const real = { tags: "lm-ucc,lt-mobile,ucc-20260813,dial-aged-20260813-0813,mca-opp-created" };
  assertEquals(payloadTags(real), ["lm-ucc", "lt-mobile", "ucc-20260813", "dial-aged-20260813-0813", "mca-opp-created"]);
  // The robot guard's question: exact tag match, so lt-mobile is NOT lt-source.
  assertEquals(payloadTags(real)!.includes("lt-source"), false);
  assertEquals(payloadTags({ tags: "Synergy, LT-Source ,merchant" })!.includes("lt-source"), true);
  // Native contact object / API: an array, on the contact or at the top.
  assertEquals(payloadTags({ contact: { tags: ["LT-Source", " x "] } }), ["lt-source", "x"]);
  assertEquals(payloadTags({ tags: "a", contact: { tags: ["A", "b"] } }), ["a", "b"]);
  // Present but empty (58 stored rows) is an answer: no tags, no GHL read.
  assertEquals(payloadTags({ tags: "" }), []);
  assertEquals(payloadTags({ tags: " , ," }), []);
  assertEquals(payloadTags({ tags: [] }), []);
  // Genuinely absent (5 stored rows) — or a non-tag value — is null: the caller may read GHL.
  assertEquals(payloadTags({ contact: { id: "c1" } }), null);
  assertEquals(payloadTags({ tags: null }), null);
  assertEquals(payloadTags({ tags: 7 }), null);
  assertEquals(payloadTags(null), null);
});
