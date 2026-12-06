// ─────────────── Do-Not-Contact refusal for merchant-facing sends ─────────────
//
// customers.do_not_contact is the compliance primitive (see dnd-enforce /
// trg_customers_dnd_close_open_deals). The DB trigger closes deals and GHL
// marks the contact DND, but a staff member can still press "send" on a deal
// page, and a merchant is a SET of GHL contacts — GHL's per-contact DND only
// covers the contacts dnd-enforce reached. So every merchant-facing send checks
// OUR flag first and refuses.
//
// Envelope: HTTP 200 with { ok:false, code, error, message } — deliberately
// 200 so every existing caller surfaces the text (they read data.error /
// data.message; a non-2xx arrives in the UI as a generic "Edge Function
// returned a non-2xx status code" for most of them). code lets a UI branch.
//
// UNREADABLE IS NOT "ALLOWED": if the flag can't be read we refuse too, with a
// different code, and say so. A send we hold back can be retried; a message to
// a merchant who opted out cannot be unsent.
//
// NOT used by submit-to-funders: that emails FUNDERS about the merchant, not
// the merchant, and is not a contact under TCPA/CAN-SPAM opt-out.

// deno-lint-ignore no-explicit-any
type Db = any;

export interface DndRefusal {
  ok: false;
  code: "do_not_contact" | "dnd_unreadable";
  error: string;
  message: string;
}

/** null = clear to send; otherwise the body to return (status 200). */
export async function dndRefusal(db: Db, customerId: string | null | undefined): Promise<DndRefusal | null> {
  if (!customerId) {
    const m = "Couldn't confirm this merchant's Do Not Contact status (no customer on the deal) — nothing was sent.";
    return { ok: false, code: "dnd_unreadable", error: m, message: m };
  }
  const { data, error } = await db
    .from("customers")
    .select("do_not_contact, do_not_contact_reason, business_name, first_name, last_name")
    .eq("id", customerId)
    .maybeSingle();
  if (error || !data) {
    const m = `Couldn't confirm this merchant's Do Not Contact status (${error?.message ?? "customer not found"}) — nothing was sent. Try again.`;
    return { ok: false, code: "dnd_unreadable", error: m, message: m };
  }
  if (data.do_not_contact !== true) return null;
  const who = (data.business_name as string | null)?.trim()
    || `${data.first_name ?? ""} ${data.last_name ?? ""}`.trim()
    || "This merchant";
  const why = (data.do_not_contact_reason as string | null)?.trim();
  const m = `${who} is marked Do Not Contact${why ? ` (${why})` : ""} — nothing was sent. ` +
    `If the flag is wrong, clear Do Not Contact on the merchant first.`;
  return { ok: false, code: "do_not_contact", error: m, message: m };
}
