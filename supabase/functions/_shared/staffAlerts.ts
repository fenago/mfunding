// Pure helpers for staff alert emails: what counts as a missed call, which email in
// a thread is the newest merchant reply, and what the alert email says.
// No I/O, so scripts/staffAlerts.test.ts can exercise all of it.

export interface CallLike {
  id: string;
  direction: string;
  status: string;
  durationSeconds: number | null;
  calledAt: string;
  from?: string | null;
  to?: string | null;
}

const MISSED = new Set(["no-answer", "voicemail", "missed", "busy", "failed", "canceled", "cancelled"]);
/** "ringing" that is still ringing may yet be answered; an old one was never finalized. */
const RINGING_SETTLED_MS = 90_000;

export function isMissedInbound(c: CallLike, nowMs: number): boolean {
  if (c.direction !== "inbound") return false;
  const s = c.status.toLowerCase();
  if (MISSED.has(s)) return true;
  return s === "ringing" && nowMs - Date.parse(c.calledAt) > RINGING_SETTLED_MS;
}

export function formatPhone(p: string | null | undefined): string {
  const d = String(p ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(p ?? "").trim();
}

export function missedCallDetail(c: CallLike, missedRecently: number): string {
  const bits = [
    c.status.toLowerCase() === "voicemail"
      ? `Went to voicemail${c.durationSeconds ? ` (${c.durationSeconds} seconds)` : ""}.`
      : "Nobody answered and there is no voicemail.",
  ];
  if (c.to) bits.push(`They called our ${formatPhone(c.to)} line.`);
  if (missedRecently > 1) bits.push(`${missedRecently} missed calls from them in our recent history.`);
  return bits.join(" ");
}

/**
 * When an email record was actually sent. A conversation message bundles a whole
 * thread and its dateAdded moves whenever WE send, so dating a reply by the thread
 * re-announced a Dec 17 reply on Dec 22 and again on Dec 30.
 */
export function emailRecordAt(record: { dateAdded?: unknown }, threadAt: string): string {
  const own = String(record.dateAdded ?? "");
  return Number.isFinite(Date.parse(own)) ? own : threadAt;
}

export interface AlertItem {
  kind: string;
  title: string;
  detail: string | null;
  eventAt: string;
  business: string | null;
  dealNumber: string | null;
  owner: string | null;
  files: string[];
  link: string;
}

export const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }) + " ET";

export function headline(i: AlertItem): string {
  const who = i.business ?? "a merchant";
  if (i.kind === "missed_call") return i.title;
  if (i.kind === "documents") {
    return i.files.length
      ? `${who} sent ${i.files.length} document${i.files.length === 1 ? "" : "s"}`
      : `${who} sent documents`;
  }
  if (i.kind === "merchant_signed") return `${who} signed ${i.detail ?? "a document"}`;
  return `${who} replied`;
}

export function buildAlertEmail(items: AlertItem[]): { subject: string; html: string; text: string } {
  const subject = items.length === 1 ? headline(items[0]) : `${items.length} new: ${headline(items[0])}, and more`;
  const body = (i: AlertItem) => (i.kind === "merchant_signed" || i.kind === "documents" ? null : i.detail);
  const meta = (i: AlertItem) =>
    [when(i.eventAt), i.dealNumber, i.owner ? `Assigned to ${i.owner}` : null].filter(Boolean).join(" · ");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;color:#0f172a">${
    items.map((i) => `<div style="border:1px solid #e2e8f0;border-radius:8px;padding:16px;margin:0 0 12px">
<div style="font-size:16px;font-weight:700">${escHtml(headline(i))}</div>
<div style="font-size:13px;color:#475569;margin:4px 0 10px">${escHtml(meta(i))}</div>
${body(i) ? `<p style="font-size:14px;margin:0 0 10px">${escHtml(body(i)!)}</p>` : ""}
${i.files.length ? `<ul style="font-size:14px;margin:0 0 10px;padding-left:20px">${i.files.map((f) => `<li>${escHtml(f)}</li>`).join("")}</ul>` : ""}
<a href="${escHtml(i.link)}" style="font-size:14px;font-weight:600;color:#2563eb">${i.kind === "missed_call" ? "Open the caller in VibeReach" : "Open the deal"}</a>
</div>`).join("")}</div>`;
  const text = items.map((i) =>
    [headline(i), meta(i), body(i), ...i.files.map((f) => `- ${f}`), i.link].filter(Boolean).join("\n")
  ).join("\n\n");
  return { subject, html, text };
}
