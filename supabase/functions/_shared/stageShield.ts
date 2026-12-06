// ─────────────── Backward-move email shield (GHL stage automations) ───────────
//
// Some GHL stage automations trigger on ENTERING a stage regardless of direction
// (verified live Jul 14 2026: MCA 03 emails the merchant ~1s after an
// opportunity re-enters Qualifying; 9/14 canary: Bank Statements → MCA 06 too).
// A BACKWARD move is a pipeline correction and must NEVER email the merchant,
// and GHL has no "move stage without automations". So around a backward move we
// put a TEMPORARY email DND on the contact (DND makes GHL skip the send), move
// the stage, then lift the DND ~15s later once the stage-entry send attempt has
// come and gone.
//
// Shared by ghl-sync (client-driven sync) and deal-stage-sync (the
// deals.status trigger). Before 2026-12-06 only ghl-sync had it, so every
// backward move written by SQL, an RPC or a trigger reached GHL unshielded.
//
// SAFETY RULES (the lift is the dangerous half):
//   • A contact that is ALREADY DND'd (global or email) is left untouched and
//     never "lifted" — we only ever undo what we did.
//   • Before lifting we RE-READ the contact. If it went global-DND in the
//     window (dnd-enforce, a STOP, a person), or the email DND now carries a
//     message that is not ours, we leave it alone. A lift that clears a real
//     opt-out is a compliance failure; a shield left on is only a missed email.
//   • The caller may pass `stillLiftable` (e.g. "customer is not
//     do_not_contact in our DB") as a second veto.
//   • An unreadable contact is NOT "not DND'd": shielding refuses, and the
//     caller must refuse the backward move rather than send it unshielded.

import { type GhlConfig, ghlFetch, getContact } from "./ghl.ts";

export const SHIELD_MESSAGE = "backward stage sync — automation shield";
export const SHIELD_LIFT_DELAY_MS = 15000;

export interface ShieldState {
  /** true when WE turned the email DND on and therefore owe a lift. */
  shielded: boolean;
  /** dndSettings as they were before we touched them. */
  prior: Record<string, unknown>;
  note: string;
}

export type ShieldResult = { ok: true; state: ShieldState } | { ok: false; error: string };

type DndChannel = { status?: string; message?: string };

/** Turn on a temporary email DND unless the contact is already DND'd. */
export async function shieldContactEmail(cfg: GhlConfig, contactId: string): Promise<ShieldResult> {
  const c = await getContact(cfg, contactId);
  if (!c.ok || !c.data?.contact) {
    return { ok: false, error: `contact unreadable (${c.status}): ${c.error ?? "no contact"} — cannot shield` };
  }
  const contact = c.data.contact as Record<string, unknown>;
  const prior = (contact.dndSettings as Record<string, unknown> | undefined) ?? {};
  const emailStatus = (prior.Email as DndChannel | undefined)?.status ?? "inactive";
  if (contact.dnd === true || emailStatus !== "inactive") {
    return { ok: true, state: { shielded: false, prior, note: "contact already DND'd — left untouched" } };
  }
  const on = await ghlFetch(cfg, "PUT", `/contacts/${contactId}`, {
    dndSettings: { ...prior, Email: { status: "active", message: SHIELD_MESSAGE } },
  });
  if (!on.ok) return { ok: false, error: `could not shield contact (${on.status}): ${on.error}` };
  return { ok: true, state: { shielded: true, prior, note: "email DND shield on" } };
}

/** Lift a shield we put on — after re-checking it is still ours to lift. */
export async function liftContactShield(
  cfg: GhlConfig,
  contactId: string,
  state: ShieldState,
  delayMs = SHIELD_LIFT_DELAY_MS,
  stillLiftable?: () => Promise<boolean>,
): Promise<string> {
  if (!state.shielded) return "nothing to lift";
  if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
  if (stillLiftable && !(await stillLiftable())) return "lift vetoed by caller (merchant now do-not-contact) — shield left on";
  const c = await getContact(cfg, contactId);
  if (!c.ok || !c.data?.contact) return `contact unreadable (${c.status}) at lift — shield left on`;
  const contact = c.data.contact as Record<string, unknown>;
  if (contact.dnd === true) return "contact went global-DND during the window — left on";
  const cur = (contact.dndSettings as Record<string, unknown> | undefined) ?? {};
  const email = cur.Email as DndChannel | undefined;
  if (!email || email.status === "inactive") return "email DND already inactive";
  if (email.message && email.message !== SHIELD_MESSAGE) return "email DND now set by someone else — left on";
  const off = await ghlFetch(cfg, "PUT", `/contacts/${contactId}`, {
    dndSettings: { ...state.prior, Email: { status: "inactive" } },
  });
  return off.ok ? "lifted" : `lift FAILED (${off.status}): ${off.error}`;
}

/** Run a promise after the response without blocking it (EdgeRuntime.waitUntil). */
export function runInBackground(p: Promise<unknown>): Promise<unknown> | void {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) { rt.waitUntil(p); return; }
  return p;
}
