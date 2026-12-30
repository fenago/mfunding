// What the Revenue Playbook may say about a one-link application send, and which
// step text it shows in which application process.
//
//   deno test --allow-read --unstable-sloppy-imports scripts/applicationLinkEvidence.test.ts
//
// The rule under test: an application link that could not be read is NEVER
// "no link" — only a status answer that was read and says "none" may be used to
// say nothing was sent. Fixtures are invented; no merchant data.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { hasLinkEvidence, linkEvidenceFrom, linkReadProvesNoLink, linkReceipt } from "../src/lib/applicationLinkEvidence.ts";
// The client file imports the Supabase browser client, so its types are not
// imported here; these fixtures are shaped like its StatusRead and cast.
type Link = { state: string; sentAt: string | null; sentTo: string | null; firstOpenedAt: string | null; openCount: number | null; completedAt: string | null; expiresAt: string | null };
type Over = { delivery?: string | null; deliveryDetail?: string | null };
type Read = Parameters<typeof linkEvidenceFrom>[0];
import { PLAYBOOKS, stepsForMode } from "../src/data/playbooks.ts";
import { SMS_AVAILABLE } from "../src/lib/smsAvailability.ts";

const status = (link: Partial<Link>, over: Over = {}): Read => ({
  kind: "ok",
  status: {
    link: { state: "open", sentAt: null, sentTo: null, firstOpenedAt: null, openCount: null, completedAt: null, expiresAt: null, ...link },
    delivery: "none",
    deliveryDetail: null,
    ...over,
  },
} as unknown as Read);
const when = (iso: string) => `<${iso.slice(0, 10)}>`;

Deno.test("a read still in flight is 'checking' — not 'none'", () => {
  const e = linkEvidenceFrom(null);
  assertEquals(e.kind, "checking");
  assertEquals(linkReadProvesNoLink(e), false);
});

Deno.test("an unreadable status is 'unreadable' with its reason — and never proves there is no link", () => {
  const e = linkEvidenceFrom({ kind: "unreadable", why: "HTTP 503" });
  assertEquals(e, { kind: "unreadable", why: "HTTP 503" });
  assertEquals(linkReadProvesNoLink(e), false);
  assertEquals(hasLinkEvidence(e), false);
});

Deno.test("only a status that was read and says 'none' proves there is no link", () => {
  const e = linkEvidenceFrom(status({ state: "none" }));
  assertEquals(e.kind, "none");
  assertEquals(linkReadProvesNoLink(e), true);
});

Deno.test("an emailed link is evidence, with its timestamps, before any document exists", () => {
  const e = linkEvidenceFrom(
    status({ sentAt: "2026-01-05T15:00:00Z", sentTo: "owner@example.com", firstOpenedAt: "2026-01-05T15:04:00Z", openCount: 2 }, { delivery: "confirmed" }),
  );
  assert(hasLinkEvidence(e));
  assertEquals(linkReadProvesNoLink(e), false);
  assertEquals(e.emailed, true);
  const r = linkReceipt(e, when);
  assertEquals(r.tone, "good");
  assert(r.headline.includes("<2026-01-05>") && r.headline.includes("owner@example.com") && r.headline.includes("our send record"));
  assert(r.lines.some((l) => l.includes("delivered — read back from GoHighLevel's email record")));
  assert(r.lines.some((l) => l.includes("first opened <2026-01-05>") && l.includes("2 opens")));
  assert(r.lines.some((l) => l.includes("Questions not finished yet") && l.includes("expected")));
});

Deno.test("a failed delivery turns the receipt red and carries the server's sentence unquoted", () => {
  const detail = "GoHighLevel email record status: bounced — GoHighLevel's reason: “550 mailbox unavailable”.";
  const e = linkEvidenceFrom(status({ sentAt: "2026-01-05T15:00:00Z" }, { delivery: "failed", deliveryDetail: detail }));
  assert(hasLinkEvidence(e));
  const r = linkReceipt(e, when);
  assertEquals(r.tone, "bad");
  assert(r.lines.some((l) => l.startsWith("Delivery FAILED") && l.endsWith(detail)));
  assert(!r.lines.some((l) => l.includes("GoHighLevel says:")), "our sentence must not be presented as GoHighLevel's");
});

Deno.test("delivery that could not be read back is said as that — not as failed, not as delivered", () => {
  for (const delivery of ["unreadable", "none", null] as const) {
    const e = linkEvidenceFrom(status({ sentAt: "2026-01-05T15:00:00Z" }, { delivery }));
    assert(hasLinkEvidence(e));
    const r = linkReceipt(e, when);
    assertEquals(r.tone, "wait");
    assert(r.lines.some((l) => l.includes("could not be read back") && l.includes("not a finding that it failed")));
  }
});

Deno.test("an unknown open count is not printed as a number", () => {
  const e = linkEvidenceFrom(status({ sentAt: "2026-01-05T15:00:00Z", firstOpenedAt: "2026-01-05T16:00:00Z", openCount: null }));
  assert(hasLinkEvidence(e));
  const r = linkReceipt(e, when);
  assert(r.lines.some((l) => l === "Opened: first opened <2026-01-05>."));
});

Deno.test("a link we did not email (website start) is evidence of a link, not of a send", () => {
  const e = linkEvidenceFrom(status({ sentAt: null }));
  assert(hasLinkEvidence(e));
  assertEquals(e.emailed, false);
  const r = linkReceipt(e, when);
  assert(r.headline.includes("no email send on our record"));
  assert(!r.lines.some((l) => l.startsWith("Delivery")));
});

Deno.test("finished, expired and revoked are each said", () => {
  const done = linkEvidenceFrom(status({ state: "completed", sentAt: "2026-01-05T15:00:00Z", completedAt: "2026-01-05T15:20:00Z" }, { delivery: "confirmed" }));
  assert(hasLinkEvidence(done));
  assert(linkReceipt(done, when).lines.some((l) => l.includes("Questions finished <2026-01-05>")));
  const expired = linkEvidenceFrom(status({ state: "expired", sentAt: "2026-01-05T15:00:00Z" }));
  assert(hasLinkEvidence(expired));
  assert(linkReceipt(expired, when).lines.some((l) => l.includes("expired")));
  const revoked = linkEvidenceFrom(status({ state: "revoked", sentAt: "2026-01-05T15:00:00Z" }));
  assert(hasLinkEvidence(revoked));
  assert(linkReceipt(revoked, when).lines.some((l) => l.includes("revoked")));
});

// ─────────────────────────── step text per process ───────────────────────────
// What a reader SEES for these steps: the `universal` block is data for the other
// process, never rendered from a step as returned, so it is left out.
const text = (steps: ReturnType<typeof stepsForMode>) => JSON.stringify(steps, (k, v) => (k === "universal" ? undefined : v));
const MCA_FLOWS = ["website", "live-transfer", "web-lead", "aged-transfer", "realtime", "cold-email", "cold-dial"];

Deno.test("legacy returns the very same step objects, minus one-application-only steps", () => {
  for (const pb of PLAYBOOKS) {
    const legacy = stepsForMode(pb.steps, "legacy");
    const kept = pb.steps.filter((s) => !s.universalOnly);
    assertEquals(legacy.length, kept.length, pb.id);
    legacy.forEach((s, i) => assert(s === kept[i], `${pb.id} step ${i} must be the same object in legacy`));
    assert(!legacy.some((s) => /sign — stay on the line/i.test(s.title)), pb.id);
  }
});

Deno.test("step numbers stay unique and increasing in every process", () => {
  for (const pb of PLAYBOOKS) for (const mode of ["legacy", "both", "universal"] as const) {
    const ns = stepsForMode(pb.steps, mode).map((s) => s.n);
    ns.forEach((n, i) => assert(i === 0 || n > ns[i - 1], `${pb.id} ${mode}: ${ns.join(",")}`));
  }
});

Deno.test("legacy text does not describe the one-link process; one-link text does not describe the old one", () => {
  for (const id of MCA_FLOWS) {
    const pb = PLAYBOOKS.find((p) => p.id === id);
    assert(pb, id);
    const legacy = text(stepsForMode(pb.steps, "legacy"));
    assert(!/one link|Send application|signing page/i.test(legacy), `${id}: legacy text describes the one-link process`);
    for (const mode of ["both", "universal"] as const) {
      const steps = stepsForMode(pb.steps, mode);
      const uni = text(steps);
      assert(steps.some((s) => s.universalOnly), `${id} ${mode}: Sign step missing`);
      assert(!/MCA 04|04C|Send partial|Send blank|Move to Draft|Broker Compensation Disclosure \(e-signed\)/.test(uni), `${id} ${mode}: old-process text`);
      assert(/one link/i.test(uni) && /signing page/i.test(uni), `${id} ${mode}`);
    }
  }
});

Deno.test("no step, in any process, claims automation the workflow inventory does not show", () => {
  for (const pb of PLAYBOOKS) for (const mode of ["legacy", "universal"] as const) {
    const t = text(stepsForMode(pb.steps, mode));
    if (pb.id !== "vcf") assert(!/\+4h/.test(t), `${pb.id} ${mode}: +4h reminder claim`);
    assert(!/14-day email chase|Sequence A|MCA 07/.test(t), `${pb.id} ${mode}`);
    assert(!/3[–-]4 months/.test(t), `${pb.id} ${mode}: 3–4 months`);
  }
});

Deno.test("renewal statements: 1–2 months only in legacy; 4 months wherever the submit rule is on", () => {
  const pb = PLAYBOOKS.find((p) => p.id === "renewal");
  assert(pb);
  assert(/1–2 MOST RECENT months/.test(text(stepsForMode(pb.steps, "legacy"))));
  for (const mode of ["both", "universal"] as const) {
    const t = text(stepsForMode(pb.steps, mode));
    assert(!/1–2|month or two/.test(t), mode);
    assert(/4 MOST RECENT months/.test(t), mode);
  }
});

Deno.test("texting is off, in one place", () => {
  assertEquals(SMS_AVAILABLE, false);
});
