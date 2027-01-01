import { assert, assertEquals } from "jsr:@std/assert@1";
import { buildAlertEmail, emailRecordAt, formatPhone, isMissedInbound, missedCallDetail } from "../supabase/functions/_shared/staffAlerts.ts";

const now = Date.parse("2027-01-01T18:00:00Z");
const call = (o = {}) => ({ id: "x", direction: "inbound", status: "voicemail", durationSeconds: 20, calledAt: "2027-01-01T17:59:30Z", from: "+15555550123", to: "+15555550199", ...o });
const item = (o = {}) => ({ kind: "documents", title: "Documents arrived", detail: "other", eventAt: "2027-01-01T18:00:00Z", business: "Test <Bakery>", dealNumber: "MF-TEST", owner: "Pat", files: ["Bank statement: a.pdf", "ID: b.jpg"], link: "https://example.test/d", ...o });

Deno.test("only unanswered inbound calls count as missed", () => {
  assert(isMissedInbound(call(), now));
  assert(isMissedInbound(call({ status: "no-answer" }), now));
  assert(!isMissedInbound(call({ status: "completed" }), now));
  assert(!isMissedInbound(call({ direction: "outbound", status: "no-answer" }), now));
});
Deno.test("ringing is missed only once it has settled", () => {
  assert(!isMissedInbound(call({ status: "ringing" }), now));
  assert(isMissedInbound(call({ status: "ringing", calledAt: "2027-01-01T17:50:00Z" }), now));
});
Deno.test("missed call wording", () => {
  assertEquals(formatPhone("+15555550123"), "(555) 555-0123");
  assertEquals(missedCallDetail(call(), 3), "Went to voicemail (20 seconds). They called our (555) 555-0199 line. 3 missed calls from them in our recent history.");
  assert(missedCallDetail(call({ status: "no-answer" }), 1).startsWith("Nobody answered"));
});
Deno.test("a reply is dated by its own record, not the thread", () => {
  assertEquals(emailRecordAt({ dateAdded: "2026-12-17T00:07:10Z" }, "2026-12-30T20:23:00Z"), "2026-12-17T00:07:10Z");
  assertEquals(emailRecordAt({}, "2026-12-30T20:23:00Z"), "2026-12-30T20:23:00Z");
});
Deno.test("email lists every file and escapes merchant text", () => {
  const m = buildAlertEmail([item()]);
  assertEquals(m.subject, "Test <Bakery> sent 2 documents");
  assert(m.html.includes("Test &lt;Bakery&gt;") && !m.html.includes("<Bakery>"));
  assert(m.text.includes("- Bank statement: a.pdf") && m.text.includes("- ID: b.jpg") && m.text.includes("Assigned to Pat"));
});
Deno.test("several alerts make one email", () => {
  const m = buildAlertEmail([item(), item({ kind: "missed_call", title: "Missed call from (555) 555-0123", detail: "Went to voicemail.", files: [] })]);
  assert(m.subject.startsWith("2 new: "));
  assert(m.html.includes("Open the caller in VibeReach") && m.html.includes("Went to voicemail."));
});
