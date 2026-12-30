// AdHocSendMenu — "📨 Send docs" on the deal context bar: the closer picks a
// document and it goes out RIGHT NOW, at any stage. Two families:
//   · the application paths (partial 04C / blank 04) — delivered by the existing
//     push-application-to-ghl machinery, resend:true so "send anytime" re-fires;
//     (the full-prefill path stays in its modal — it needs the form filled first)
//   · standalone docs from the platform_settings `adhoc_docs` registry (broker
//     agreement / TCPA consent, and whatever gets registered later) — delivered
//     by send-adhoc-doc. An entry without a workflow id shows as "setup needed"
//     instead of vanishing, so the gap is visible, not mysterious.
import { useEffect, useRef, useState } from "react";
import { PaperAirplaneIcon, ChevronDownIcon } from "@heroicons/react/24/outline";
import supabase from "../../supabase";
import { getSetting } from "../../services/platformService";
import { parseEdgeError } from "../../lib/edgeError";
import { mintAndCopyConnectBankLink } from "../../lib/connectBank";
import { SMS_AVAILABLE } from "../../lib/smsAvailability";
import { readDocsStatus, duplicateContactNote, type GhlDocsStatus } from "../../lib/ghlDocs";
// The upload-link URL rule and the clipboard write both live in one place now
// (shared with MerchantLinksMenu on the Processor and Setter Ops surfaces) —
// two copies of "how do you build the prefilled upload link" is exactly how this
// codebase has drifted before.
import { uploadLinkFor, copyText, copyFailureMessage } from "../../lib/merchantLinks";
import { DOC_LANE_LABEL, throwIfLaneRequired, LaneRequiredError, type DocLane } from "../../lib/docLane";
import {
  useApplicationDocState, resendableCopy, resendLabel, deliveryResultText, CORRECTED_LABEL,
} from "../../hooks/useApplicationDocState";
import ApplicationRetireNote from "./ApplicationRetireNote";
import { createPortal } from "react-dom";
import { useApplicationSendMode } from "../../hooks/useApplicationSendMode";
import type { SendModeView } from "../../lib/applicationSendMode";
import UniversalApplication from "./application/UniversalApplication";
import { SendModeNote } from "./application/ApplicationDoor";

interface AdhocDocDef {
  key: string;
  label: string;
  /** GHL delivery: enrollment-only workflow (send-adhoc-doc). */
  workflow_id?: string;
  doc_pattern?: string;
  /** NATIVE delivery: our own e-sign — send-merchant-document per template id.
   *  Merges against the deal, freezes, lands in the merchant portal + email. */
  native_template_ids?: string[];
  /** Public blank-form link for this doc (textable) — copy affordance in the menu. */
  public_link?: string;
  tag?: string;
}

interface Props {
  dealId: string;
  merchantEmail?: string | null;
  /** GHL contact — enables the "Their signing links" section (per-merchant
   *  bearer links, copyable for texting). */
  ghlContactId?: string | null;
  /** Tests and static renders only — otherwise the `application_send_mode` setting decides. */
  mode?: SendModeView;
}

type Busy = string | null; // the in-flight item key

/** A sent document's per-merchant signing link (from ghl-docs-status). */
interface SentDocLink { name: string; signed: boolean; url: string | null }

// The shared parseEdgeError digs the server's real message + JSON body out from
// under supabase-js's useless "non-2xx status code". Here we add the one flag
// this menu cares about: email_undeliverable, so the specific dead-email failure
// can be told apart from every other 422 (only IT gets the mint-anyway offer).
async function errorInfo(
  e: unknown,
  fallback: string,
): Promise<{ message: string; undeliverable: boolean }> {
  const { message, body } = await parseEdgeError(e, fallback);
  return { message, undeliverable: body?.email_undeliverable === true };
}

/** The status note under the button. Beyond ok/text it can carry an inline action:
 *  · signingUrl — a "📋 Copy their signing link" tap after any send that minted one
 *  · onMintAnyway — the "📱 email is dead — mint it anyway" retry after an
 *    email-undeliverable failure (armed two-step, like the send items). */
interface NoteState {
  ok: boolean;
  text: string;
  signingUrl?: string | null;
  onMintAnyway?: (() => void) | null;
  /** The clipboard refused. Shown as selectable text so the link can still be
   *  copied by hand — a copy that silently does nothing leaves someone pasting
   *  whatever was on the clipboard before. */
  fallbackUrl?: string;
  /** The server needs the user to pick MCA V2 vs Loan V1 (nothing was sent). */
  onPickLane?: ((lane: DocLane) => void) | null;
}

export default function AdHocSendMenu({ dealId, merchantEmail, ghlContactId, mode: modeOverride }: Props) {
  const [open, setOpen] = useState(false);
  // application_send_mode. legacy → the three application items exactly as before.
  // both → one "Application" item, the three fold under "Old send options".
  // universal → the one item only. A setting that could not be read (or is still
  // being read) is NOT legacy: the three old items stay hidden and the menu says so.
  const sendMode = useApplicationSendMode(modeOverride);
  const [oldOpen, setOldOpen] = useState(false);
  const [showApplication, setShowApplication] = useState(false);
  const showOldApp = sendMode === "legacy" || (sendMode === "both" && oldOpen);
  const [docs, setDocs] = useState<AdhocDocDef[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [note, setNote] = useState<NoteState | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Two-step inline confirm — NO browser confirm() popups (owner rule). First
  // tap arms the item ("tap again to send"), second tap fires; disarms after 5s.
  const [armed, setArmed] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 5000);
    return () => clearTimeout(t);
  }, [armed]);

  /** Returns true when the item is armed and should FIRE; otherwise arms it. */
  const armOrFire = (key: string): boolean => {
    if (armed === key) { setArmed(null); return true; }
    setArmed(key);
    return false;
  };

  // Does the merchant already hold a live application link? Read when the menu
  // opens (and after every send) so the items can say "Resend … same link"
  // instead of implying a fresh document. Unreadable → plain wording.
  const { state: appDocState, refetch: refetchAppDocState } = useApplicationDocState(dealId, open);

  const [uploadFormUrl, setUploadFormUrl] = useState<string | null>(null);
  useEffect(() => {
    getSetting<{ docs?: AdhocDocDef[]; upload_form_url?: string }>("adhoc_docs", {}).then((v) => {
      setDocs(v.docs ?? []);
      setUploadFormUrl(v.upload_form_url ?? null);
    });
  }, []);

  // THIS merchant's signing links — fetched when the menu opens, so "copy the
  // link and text it to them" is one click away from where sends happen.
  const [sentLinks, setSentLinks] = useState<SentDocLink[] | null>(null);
  // Why the list is empty, when it is. An UNREADABLE answer must never be
  // rendered as "nothing sent" — see readDocsStatus in src/lib/ghlDocs.ts.
  const [linksUnreadable, setLinksUnreadable] = useState<string | null>(null);
  const [linkContactCount, setLinkContactCount] = useState(1);
  // Only one contact could be searched (it couldn't be tied to exactly one
  // merchant) — so "nothing sent yet" would again be a claim we didn't earn.
  const [linkCaveat, setLinkCaveat] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !ghlContactId) return;
    let cancelled = false;
    setSentLinks(null);
    setLinksUnreadable(null);
    setLinkCaveat(null);
    // refresh: true (the rule for when: see the "adding a caller of
    // ghl-docs-status" note in src/lib/ghlDocs.ts). This menu is where a
    // closer SENDS a document and then
    // reopens it to copy that document's signing link. Within the 60s cache
    // window the link they just created would be missing, the menu would say the
    // document was never sent, and the obvious response is to send it a second
    // time. A deliberate menu-open is a cheap place to spend a fresh crawl; the
    // cache exists to absorb mount-time and polling reads, not this one.
    // discover: true — this menu is about to tell a closer whether a document
    // was sent, so it is worth one bounded GHL lookup to find a duplicate
    // contact the merchant's documents may have landed on.
    supabase.functions.invoke("ghl-docs-status", {
      body: { ghl_contact_id: ghlContactId, refresh: true, discover: true },
    })
      .then(({ data, error }) => {
        if (cancelled) return;
        const state = readDocsStatus(data as GhlDocsStatus, error);
        if (state.kind === "unreadable") {
          // Do NOT fall back to []. An empty list here reads as an accusation
          // ("you never sent it") and gets the document sent twice.
          setSentLinks(null);
          setLinksUnreadable(state.why);
          return;
        }
        setLinkContactCount(state.contactCount);
        setLinkCaveat(state.caveat);
        setSentLinks((state.docs as SentDocLink[]).filter((d) => d.url));
      })
      .catch((e: unknown) => {
        if (!cancelled) setLinksUnreadable(e instanceof Error ? e.message : String(e));
      });
    return () => { cancelled = true; };
  }, [open, ghlContactId]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Show a note. Notes carrying an inline action (copy-link / mint-anyway) linger
  // longer so the closer has time to tap; plain notes clear in 8s.
  const finish = (n: NoteState) => {
    setBusy(null);
    setNote(n);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    const ttl = n.fallbackUrl ? 45000 : n.signingUrl || n.onMintAnyway || n.onPickLane ? 30000 : 8000;
    noteTimer.current = setTimeout(() => setNote(null), ttl);
  };
  /** Copy, and say what happened either way. The menu closes first: the note is
   *  anchored to the same corner, so an open menu sits on top of it. */
  const copyAndFlash = async (url: string, confirmation: string) => {
    setOpen(false);
    const r = await copyText(url);
    if (r.ok) finish({ ok: true, text: confirmation });
    else finish({ ok: false, text: copyFailureMessage(r.reason), fallbackUrl: url });
  };

  const sendApp = async (
    kind: "partial" | "blank" | "prefill",
    mintAnyway = false,
    lane?: DocLane,
    intent?: "corrected",
  ) => {
    const label =
      kind === "partial" ? "partial application (04C)"
      : kind === "blank" ? "blank application"
      : lane ? `prefilled ${DOC_LANE_LABEL[lane].toLowerCase()}`
      : "prefilled application (MCA V2 / Loan V1 by product)";
    setBusy(intent ? `${kind}-corrected` : kind);
    try {
      // prefill = the function's default mode (no flag); it refuses with a clear
      // 422 if the application form hasn't been completed yet.
      const body: Record<string, unknown> = { dealId, resend: true };
      if (kind !== "prefill") body[kind] = true;
      if (mintAnyway) body.mintAnyway = true;
      if (lane) body.doc_lane = lane;
      if (intent) body.send_intent = intent;
      const { data, error } = await supabase.functions.invoke("push-application-to-ghl", {
        body,
      });
      if (error) throw error;
      throwIfLaneRequired(data);
      const d = data as { error?: string; signing_url?: string | null; expected_template?: string } | null;
      if (d?.error) throw new Error(d.error);
      // Say what the server ACTUALLY did (re-sent the same document vs minted a
      // new one); an older backend without `delivery` keeps the old wording.
      const happened = deliveryResultText(data);
      finish({
        ok: true,
        text: `${happened ?? `✓ ${kind === "prefill" && d?.expected_template ? `prefilled application (${d.expected_template})` : label} sent`}${mintAnyway ? " — email is dead, text them the link" : ""}`,
        signingUrl: d?.signing_url ?? null,
      });
      refetchAppDocState();
    } catch (e) {
      if (e instanceof LaneRequiredError) {
        finish({
          ok: false,
          text: `Nothing sent — pick the application: ${e.reason || "this deal carries both an advance and a loan product"}.`,
          onPickLane: (l) => void sendApp(kind, mintAnyway, l, intent),
        });
        return;
      }
      const { message, undeliverable } = await errorInfo(e, `Could not send the ${label}.`);
      finish({
        ok: false,
        text: message,
        // Offer mint-anyway ONLY for the email-undeliverable failure, and never on a
        // send that was already a mint-anyway attempt (that would loop).
        onMintAnyway: undeliverable && !mintAnyway ? () => void sendApp(kind, true, lane, intent) : null,
      });
    }
  };

  const sendAdhoc = async (def: AdhocDocDef, mintAnyway = false) => {
    setBusy(def.key);
    try {
      const { data, error } = await supabase.functions.invoke("send-adhoc-doc", {
        body: { dealId, docKey: def.key, ...(mintAnyway ? { mintAnyway: true } : {}) },
      });
      if (error) throw error;
      const d = data as { error?: string; verification?: string; signing_url?: string | null } | null;
      if (d?.error) throw new Error(d.error);
      finish({
        ok: true,
        text: d?.verification === "confirmed"
          ? `✓ ${def.label} sent + verified${mintAnyway ? " — email dead, text the link" : ""}`
          : `✓ ${def.label} sent (verify in GHL)${mintAnyway ? " — email dead, text the link" : ""}`,
        signingUrl: d?.signing_url ?? null,
      });
    } catch (e) {
      const { message, undeliverable } = await errorInfo(e, `Could not send ${def.label}.`);
      finish({
        ok: false,
        text: message,
        onMintAnyway: undeliverable && !mintAnyway ? () => void sendAdhoc(def, true) : null,
      });
    }
  };

  // Connect-Bank link — mints a tokenized public /connect-bank/<token> URL and
  // copies it. Nothing is sent to the merchant here (like the upload link, it's a
  // copy-and-text affordance), so no armed two-step — a copy is safe. The
  // mint+copy itself lives in the shared helper so the deal bar and Bank panel
  // fire the exact same path.
  const copyConnectBankLink = async () => {
    setBusy("connect-bank");
    try {
      await mintAndCopyConnectBankLink(dealId);
      finish({
        ok: true,
        text: `🔗 Connect-Bank link copied — ${SMS_AVAILABLE ? "text it" : "paste it into an email"}; ~60s to verify revenue AND pull their last 6 months of bank statements.`,
      });
    } catch (e) {
      finish({ ok: false, text: e instanceof Error ? e.message : "Could not create a Connect-Bank link." });
    }
  };

  const itemCls =
    "w-full text-left px-3 py-1.5 text-[12px] text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed";

  return (
    <div ref={rootRef} className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded border border-ocean-blue/50 text-ocean-blue hover:bg-ocean-blue/5"
        title="Send a document to the merchant right now — any stage"
      >
        <PaperAirplaneIcon className="w-3.5 h-3.5" />
        Send docs
        <ChevronDownIcon className={`w-3 h-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute z-30 mt-1 w-72 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
          <p className="px-3 py-1 text-[10px] uppercase tracking-wide text-gray-400">Application</p>
          {sendMode === "unreadable" && <SendModeNote mode={modeOverride} className="block px-3 py-1" />}
          {sendMode !== "legacy" && sendMode !== "checking" && (
            <button
              type="button"
              className={`${itemCls} font-semibold`}
              title="Open the application: fill in what you know, then send the merchant one link to finish and sign"
              onClick={() => { setOpen(false); setShowApplication(true); }}
            >
              📄 Application — fill in, then send one link
            </button>
          )}
          {sendMode === "both" && !oldOpen && (
            <button type="button" className={`${itemCls} text-[11px] text-gray-500 dark:text-gray-400`} onClick={() => setOldOpen(true)}>
              ▸ Old send options
            </button>
          )}
          {sendMode === "both" && oldOpen && (
            <p className="px-3 py-1 text-[10px] uppercase tracking-wide text-gray-400 border-t border-gray-100 dark:border-gray-700">Old send options</p>
          )}
          {showOldApp && <ApplicationRetireNote state={appDocState} className="px-3 pb-1" />}
          {showOldApp && ([
            ["partial", "⚡ Partial application (04C) — we prefill, they finish", "partial (04C)"],
            ["blank", "📨 Blank application — they fill everything", "blank"],
            ["prefill", "📄 Prefilled application (MCA V2 / Loan V1 by product) — needs the form completed", "prefilled"],
          ] as const).map(([kind, label, short]) => {
            // The merchant already holds a live copy of THIS template → the
            // default action re-sends that same document (no new link); a
            // corrected copy is the explicit, armed secondary.
            const copy = resendableCopy(appDocState, kind);
            const ck = `${kind}-corrected`;
            return (
              <div key={kind}>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => { if (armOrFire(kind)) void sendApp(kind); }}
                  className={`${itemCls} ${armed === kind ? "bg-amber-50 dark:bg-amber-900/30 font-semibold" : ""}`}
                  title={copy ? "Re-sends the document they already have — same signing link, no new copy. If the application data changed since, a new copy goes out instead and the old link is queued to retire." : undefined}
                >
                  {busy === kind
                    ? "Sending…"
                    : armed === kind
                    ? `⚠️ Tap again to ${copy ? "resend" : "send"} to ${merchantEmail || "the merchant"} →`
                    : copy
                    ? `↻ ${resendLabel(copy)} · ${short}`
                    : label}
                </button>
                {copy && (
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => { if (armOrFire(ck)) void sendApp(kind, false, undefined, "corrected"); }}
                    className={`${itemCls} pl-6 text-[11px] ${armed === ck ? "bg-amber-50 dark:bg-amber-900/30 font-semibold" : "text-gray-500 dark:text-gray-400"}`}
                    title="Mints a NEW copy with the current data. The old link is queued to retire (someone moves it to draft in VibeReach)."
                  >
                    {busy === ck
                      ? "Sending…"
                      : armed === ck
                      ? "⚠️ Tap again — send a new copy, old link retires →"
                      : `✎ ${CORRECTED_LABEL}`}
                  </button>
                )}
              </div>
            );
          })}
          {docs.length > 0 && (
            <p className="px-3 py-1 mt-1 text-[10px] uppercase tracking-wide text-gray-400 border-t border-gray-100 dark:border-gray-700">Agreements</p>
          )}
          {docs.map((d) => (
            <div key={d.key}>
              {d.workflow_id ? (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => { if (armOrFire(d.key)) void sendAdhoc(d); }}
                  className={`${itemCls} ${armed === d.key ? "bg-amber-50 dark:bg-amber-900/30 font-semibold" : ""}`}
                >
                  {busy === d.key ? "Sending…" : armed === d.key ? `⚠️ Tap again to send to ${merchantEmail || "the merchant"} →` : `📝 ${d.label}`}
                </button>
              ) : (
                <div className="px-3 py-1.5 text-[12px] text-gray-400" title="Create the enrollment-only GHL workflow for this document and save its id in the adhoc_docs setting.">
                  📝 {d.label} <span className="text-[10px] text-amber-600">· setup needed</span>
                </div>
              )}
              {d.public_link && (
                <button
                  type="button"
                  onClick={() => void copyAndFlash(d.public_link!, "📋 Blank form link copied — paste it into a text.")}
                  className="w-full text-left px-3 pb-1.5 -mt-0.5 text-[11px] text-ocean-blue hover:underline"
                  title="Copies the public blank form link for this document — anyone with the link can fill and sign"
                >
                  📋 Copy blank form link (textable)
                </button>
              )}
            </div>
          ))}

          {/* The document-UPLOAD link — the GHL 'Bank Statements & Documents
              Upload' form, email-prefilled so submissions land on THIS merchant's
              contact. The link keeps working; every submission adds files. */}
          {uploadFormUrl && (
            <>
              <p className="px-3 py-1 mt-1 text-[10px] uppercase tracking-wide text-gray-400 border-t border-gray-100 dark:border-gray-700">
                Document upload
              </p>
              <button
                type="button"
                onClick={() =>
                  void copyAndFlash(
                    uploadLinkFor(uploadFormUrl, merchantEmail),
                    `📤 Upload link copied — ${SMS_AVAILABLE ? "text it" : "paste it into an email"}; their files land on this contact automatically.`,
                  )
                }
                className={itemCls}
                title="Copies the secure upload-form link (bank statements, ID, voided check) prefilled with their email so uploads attach to this merchant"
              >
                📤 Copy their upload link (statements, ID, voided check)
              </button>
            </>
          )}

          {/* Bank connection — mint + copy a 60-second Connect-Bank link. The
              merchant links their bank via Plaid, which verifies revenue AND pulls
              their bank-statement PDFs (where the bank supports Statements), so
              statements stop being a chase. Copy affordance, same as the upload
              link. ONE Connect-Bank action — the deal bar mints the same link. */}
          <p className="px-3 py-1 mt-1 text-[10px] uppercase tracking-wide text-gray-400 border-t border-gray-100 dark:border-gray-700">
            Bank connection
          </p>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void copyConnectBankLink()}
            className={itemCls}
            title={`Mints a secure /connect-bank link and copies it — ${
              SMS_AVAILABLE ? "text it to the merchant" : "paste it into an email to the merchant"
            }. One 60-second connect verifies revenue and pulls their last ~6 months of bank statements straight from the bank (where the bank supports it), so you don't have to chase PDFs.`}
          >
            {busy === "connect-bank" ? "Creating link…" : "🔗 Copy their Connect-Bank link — verify revenue + pull 6 mo statements"}
          </button>
          <p className="px-3 pb-1.5 -mt-0.5 text-[10px] leading-snug text-gray-400">
            One 60-second connect: revenue verified and statements pulled from the bank —
            no PDFs to chase. Statements come through where the bank supports them.
          </p>

          {/* THIS merchant's signing links — every document already sent to them,
              one copy-click from a text message. Bearer links: whoever holds one
              can open + sign that document. */}
          {ghlContactId && (
            <>
              <p className="px-3 py-1 mt-1 text-[10px] uppercase tracking-wide text-gray-400 border-t border-gray-100 dark:border-gray-700">
                Their signing links
              </p>
              {linkContactCount > 1 && (
                <p className="px-3 py-1 text-[10px] leading-snug text-amber-700 dark:text-amber-400">
                  {duplicateContactNote(linkContactCount)}
                </p>
              )}
              {linksUnreadable ? (
                // UNREADABLE ≠ NOTHING SENT. Saying "nothing sent yet" here about
                // a merchant who has signed is what put a furious customer on the
                // owner's phone on 2026-09-18.
                <p className="px-3 py-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-400">
                  Couldn't check VibeReach — {linksUnreadable}. This does <strong>not</strong> mean nothing was
                  sent. Check in VibeReach before sending again.
                </p>
              ) : sentLinks === null ? (
                <p className="px-3 py-1.5 text-[11px] text-gray-400">Checking…</p>
              ) : sentLinks.length === 0 ? (
                linkCaveat ? (
                  <p className="px-3 py-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-400">
                    Nothing on the contact we could search ({linkCaveat}) — that is not proof nothing was sent.
                  </p>
                ) : (
                  <p className="px-3 py-1.5 text-[11px] text-gray-400">Nothing sent yet — send a document above and its link appears here.</p>
                )
              ) : (
                sentLinks.map((l, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => void copyAndFlash(l.url!, `📋 Copied their "${l.name}" link — paste it into a text.`)}
                    className={itemCls}
                    title={`Copies this merchant's own link for ${l.name}`}
                  >
                    📋 {l.name} {l.signed ? "· ✓ signed (view link)" : "· awaiting signature"}
                  </button>
                ))
              )}
            </>
          )}
        </div>
      )}

      {note && (
        <div className={`absolute left-0 top-full mt-1 w-72 text-[11px] z-30 rounded-md px-2 py-1 border ${note.ok ? "text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-900/30 border-emerald-200 dark:border-emerald-800" : "text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/30 border-red-200 dark:border-red-800"}`}>
          <p>{note.text}</p>

          {/* The clipboard refused (insecure origin, unfocused document, denied
              permission). Put the URL on screen, selectable, rather than letting
              the copy be a silent no-op. */}
          {note.fallbackUrl && (
            <textarea
              readOnly
              rows={3}
              value={note.fallbackUrl}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.currentTarget.select()}
              className="mt-1 w-full select-all rounded border border-red-200 dark:border-red-800 bg-white dark:bg-gray-900 px-1.5 py-1 font-mono text-[10px] leading-snug text-gray-800 dark:text-gray-100"
            />
          )}

          {/* Success that minted a per-recipient link → one tap to text it. */}
          {note.ok && note.signingUrl && (
            <button
              type="button"
              onClick={() => void copyAndFlash(note.signingUrl!, "📋 Signing link copied — paste it into a text.")}
              className="mt-1 w-full text-left font-semibold text-ocean-blue hover:underline"
              title="Copies this merchant's own signing link for the document just sent"
            >
              📋 Copy their signing link
            </button>
          )}

          {/* Email-undeliverable failure → don't dead-end. Two-step inline confirm
              (armed pattern, no popups): first tap arms, second mints anyway and
              the resulting success note carries the copy-link affordance above. */}
          {!note.ok && note.onPickLane && (["advance", "loan"] as DocLane[]).map((l) => (
            <button
              key={l}
              type="button"
              disabled={!!busy}
              onClick={() => { if (armOrFire(`lane-${l}`)) note.onPickLane!(l); }}
              className={`mt-1 w-full text-left font-semibold text-ocean-blue hover:underline ${armed === `lane-${l}` ? "underline" : ""}`}
            >
              {armed === `lane-${l}` ? `Tap again — send the ${DOC_LANE_LABEL[l]} →` : `Send the ${DOC_LANE_LABEL[l]}`}
            </button>
          ))}
          {!note.ok && note.onMintAnyway && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => { if (armOrFire("mint-anyway")) note.onMintAnyway!(); }}
              className={`mt-1 w-full text-left font-semibold text-amber-700 dark:text-amber-300 hover:underline ${armed === "mint-anyway" ? "underline" : ""}`}
              title="Mint the document despite the dead email, so you can text the signing link"
            >
              {busy
                ? "Minting…"
                : armed === "mint-anyway"
                ? "⚠️ Tap again — mint it anyway & get the texting link →"
                : "📱 Their email is dead — mint it anyway and copy the texting link"}
            </button>
          )}
        </div>
      )}
      {showApplication && createPortal(
        <UniversalApplication dealId={dealId} onClose={() => setShowApplication(false)} />,
        document.body,
      )}
    </div>
  );
}
