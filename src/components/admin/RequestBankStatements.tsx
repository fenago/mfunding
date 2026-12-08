// RequestBankStatements — "Request bank statements" button + inline panel.
//
// Owner, 2026-12-06: "a button somewhere for each merchant where we can request
// bank statements and have them copy it, so they can copy it and send it as a text
// message also. For bank statements, have it go through Plaid first, obviously —
// then give them the email where they can send it to, or the little form where
// they can upload it." Bank statements are the #1 leak in the funnel.
//
// What it does:
//   · Mints-or-REUSES the merchant's ONE no-login bank link (plaid-mint-link →
//     _shared/bankLink.ts ensureBankLink; never a second token per click).
//   · Shows a ready-to-send TEXT (the closer copies it and texts it from their own
//     phone — company SMS is down, see memory sms-jmp-bridge; nothing is sent from
//     here by SMS), an EMAIL (subject + body, Copy, plus an optional send through
//     send-merchant-email with an inline two-step confirm — no browser popups),
//     and the bare link. Every message puts Plaid FIRST, then upload, then email.
//   · Logs each copy/send to activity_log (subject "Bank statements requested")
//     and shows "last requested X ago by Y" from those rows.
//   · Do-not-contact merchants: the panel says so and disables copy + send.
//
// Wording: product-neutral ("funding", "file") — this panel can reach any line,
// so never "loan" (product-language skill, shared-surface column).
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BuildingLibraryIcon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardDocumentIcon,
  EnvelopeIcon,
  NoSymbolIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import supabase from "@/supabase";
import { tryWrite } from "@/supabase/writes";
import { useUserProfile } from "@/context/UserProfileContext";
import { useDealPlaidItem } from "@/hooks/useDealPlaidItem";
import { parseEdgeError } from "@/lib/edgeError";
import { logContactAttempt } from "@/services/dealService";

/** Where emailed statements land (GHL Conversations). Same address the
 *  /connect-bank page prints. */
const DOCS_EMAIL = "sales@send.mfunding.net";
/** The activity_log subject every request row carries — the "last requested" read
 *  keys on it, so change both or neither. */
const LOG_SUBJECT = "Bank statements requested";

type Channel = "copied text" | "copied email" | "copied link" | "emailed";

export interface RequestBankStatementsProps {
  dealId: string;
  customerId?: string | null;
  merchantFirstName?: string | null;
  merchantEmail?: string | null;
  businessName?: string | null;
  /** From the caller's already-loaded customer row. Re-read on open when RLS lets us. */
  doNotContact?: boolean | null;
  doNotContactReason?: string | null;
  /** Open the panel on mount (default closed — the button is the affordance). */
  defaultOpen?: boolean;
  /** "inline" (default) expands under the button, full width. "modal" keeps the
   *  trigger a pill and floats the panel in a portal — for cards, table cells and
   *  toolbars, where an inline panel would break layout or be clipped. */
  presentation?: "inline" | "modal";
  /** Trigger text. Narrow hosts pass a shorter one ("Bank statements"). */
  buttonLabel?: string;
  className?: string;
}

interface LastAsk {
  at: string;
  by: string | null;
  how: string;
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function buildBankStatementText(o: { first: string; staff: string; link: string }): string {
  const hi = o.first ? `Hi ${o.first}` : "Hi";
  const who = o.staff ? `it's ${o.staff} with Momentum Funding` : "this is Momentum Funding";
  return (
    `${hi}, ${who}. To keep your file moving we need your last 4 months of business bank statements. ` +
    `Fastest way: connect your bank securely here (about 60 seconds, read-only): ${o.link}\n\n` +
    `You can also upload the PDFs on that same page or email them to ${DOCS_EMAIL}. Reply STOP to opt out.`
  );
}

function buildBankStatementEmail(o: {
  first: string;
  staff: string;
  link: string;
  business: string;
}): { subject: string; body: string } {
  const subject = "Next step for your funding file: your last 4 months of bank statements";
  const body = [
    `Hi ${o.first || "there"},`,
    "",
    `To keep your file moving${o.business ? ` for ${o.business}` : ""}, we need your last 4 months of business bank statements. Pick whichever is easiest:`,
    "",
    "1) Connect your bank (recommended, about 60 seconds)",
    `Sign in to your bank through Plaid on this secure page: ${o.link}`,
    "It is read-only: no money can move, and we never see or store your bank login.",
    "",
    "2) Upload the PDFs",
    `Use the same secure page (${o.link}) and add your statement files under "Upload them here".`,
    "",
    "3) Email them",
    `Attach the PDFs and send them to ${DOCS_EMAIL}.`,
    "",
    "Questions? Just reply to this email.",
    "",
    o.staff ? `${o.staff}\nMomentum Funding` : "Momentum Funding",
  ].join("\n");
  return { subject, body };
}

/** Mounted only inside the open panel, so the Plaid-item read happens on click,
 *  never on render of a closed row. */
function BankConnectedChip({ dealId, customerId }: { dealId: string; customerId: string | null }) {
  const { item: bank } = useDealPlaidItem(dealId, customerId);
  if (bank?.status !== "active") return null;
  return (
    <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
      Bank already connected{bank.institution_name ? ` · ${bank.institution_name}` : ""} ✓
    </span>
  );
}

export default function RequestBankStatements({
  dealId,
  customerId = null,
  merchantFirstName,
  merchantEmail,
  businessName,
  doNotContact,
  doNotContactReason,
  defaultOpen = false,
  presentation = "inline",
  buttonLabel = "Request bank statements",
  className = "",
}: RequestBankStatementsProps) {
  const isModal = presentation === "modal";
  const { profile } = useUserProfile();
  const [open, setOpen] = useState(defaultOpen);
  const [link, setLink] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [mintErr, setMintErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<Channel | null>(null);
  const [armed, setArmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [last, setLast] = useState<LastAsk | null>(null);
  // null = not read yet / unreadable; we never invent "never requested".
  const [lastRead, setLastRead] = useState<"ok" | "unreadable" | null>(null);
  // Fresh DND/email read — props are the floor, a live read wins when RLS allows.
  const [live, setLive] = useState<{
    dnd: boolean;
    reason: string | null;
    email: string | null;
    first: string | null;
    business: string | null;
  } | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // NOTE: the bank-connection read lives in <BankConnectedChip>, which only
  // mounts when the panel is open — this control sits on LIST ROWS (Application
  // Chase), so a closed button must cost zero network calls.

  const dnd = live ? live.dnd : !!doNotContact;
  const dndReason = live ? live.reason : doNotContactReason ?? null;
  const email = (live?.email ?? merchantEmail ?? "").trim();
  const first = (live?.first ?? merchantFirstName ?? "").trim();
  const business = (live?.business ?? businessName ?? "").trim();
  const staff = (profile?.first_name ?? "").trim();

  // Inline two-step confirm disarms itself (house armOrFire; no browser popups).
  // Modal presentation: Escape closes it.
  useEffect(() => {
    if (!open || !isModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setArmed(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, isModal]);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(t);
  }, [armed]);

  const entity = dealId
    ? { entity_type: "deal" as const, entity_id: dealId }
    : { entity_type: "customer" as const, entity_id: customerId as string };

  const loadLast = useCallback(async () => {
    const { data, error } = await supabase
      .from("activity_log")
      .select("created_at, content, logged_by")
      .eq("entity_type", entity.entity_type)
      .eq("entity_id", entity.entity_id)
      .eq("subject", LOG_SUBJECT)
      .order("created_at", { ascending: false })
      .limit(1);
    if (error) {
      setLastRead("unreadable");
      return;
    }
    const row = (data ?? [])[0] as { created_at: string; content: string | null; logged_by: string | null } | undefined;
    if (!row) {
      setLast(null);
      setLastRead("ok");
      return;
    }
    let by: string | null = null;
    if (row.logged_by) {
      if (row.logged_by === profile?.id) by = "you";
      else {
        const { data: p, error: pErr } = await supabase
          .from("profiles")
          .select("first_name, last_name, display_name")
          .eq("id", row.logged_by)
          .maybeSingle();
        // Unreadable name → omit "by", never guess.
        const pp = pErr ? null : (p as { first_name?: string | null; last_name?: string | null; display_name?: string | null } | null);
        by = pp ? [pp.first_name, pp.last_name].filter(Boolean).join(" ") || pp.display_name || null : null;
      }
    }
    const how = (row.content ?? "").match(/\(([^)]+)\)/)?.[1] ?? "";
    setLast({ at: row.created_at, by, how });
    setLastRead("ok");
  }, [entity.entity_type, entity.entity_id, profile?.id]);

  // Load the "last requested" line + a fresh DND/email read when the panel opens.
  useEffect(() => {
    if (!open) return;
    void loadLast();
    if (customerId) {
      void supabase
        .from("customers")
        .select("do_not_contact, do_not_contact_reason, email, first_name, business_name")
        .eq("id", customerId)
        .maybeSingle()
        .then(({ data, error }) => {
          if (error) return; // unreadable → keep the caller's props
          const c = data as {
            do_not_contact: boolean | null;
            do_not_contact_reason: string | null;
            email: string | null;
            first_name: string | null;
            business_name: string | null;
          } | null;
          // No row = RLS hid it (e.g. a processor reads customers via RPC); keep props.
          if (c)
            setLive({
              dnd: !!c.do_not_contact,
              reason: c.do_not_contact_reason,
              email: c.email,
              first: c.first_name,
              business: c.business_name,
            });
        });
    }
  }, [open, customerId, loadLast]);

  // Mint-or-reuse the merchant's bank link on open (and not again — the server
  // reuses the live token anyway, so a second call would only extend the TTL).
  useEffect(() => {
    if (!open || link || minting || dnd) return;
    setMinting(true);
    setMintErr(null);
    (async () => {
      try {
        const { data, error } = await supabase.functions.invoke("plaid-mint-link", {
          body: customerId && !dealId ? { customerId } : { dealId },
        });
        if (error) throw error;
        const d = data as { url?: string; error?: string } | null;
        if (d?.error) throw new Error(d.error);
        if (!d?.url) throw new Error("No bank link was returned.");
        setLink(d.url);
      } catch (e) {
        const { message } = await parseEdgeError(e, "Could not create the merchant's bank link.");
        setMintErr(message);
      } finally {
        setMinting(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dnd]);

  const logAsk = async (how: Channel) => {
    await tryWrite(
      "activity_log bank statements requested",
      supabase.from("activity_log").insert({
        ...entity,
        interaction_type: how === "emailed" ? "email" : "note",
        subject: LOG_SUBJECT,
        content: `bank statements requested (${how})${staff ? ` by ${staff}` : ""}`,
        logged_by: profile?.id ?? null,
      }),
    );
    void loadLast();
  };

  const text = link ? buildBankStatementText({ first, staff, link }) : "";
  const mail = link ? buildBankStatementEmail({ first, staff, link, business }) : null;

  const copy = async (how: Channel, value: string) => {
    if (dnd || !value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setResult({ ok: false, text: "Your browser blocked the clipboard — select the text and copy it by hand." });
      return;
    }
    setCopied(how);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(null), 2000);
    await logAsk(how);
  };

  const send = async () => {
    if (!mail || dnd || !email) return;
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    setSending(true);
    setResult(null);
    try {
      const { data, error } = await supabase.functions.invoke("send-merchant-email", {
        body: { dealId, subject: mail.subject, body: mail.body, regarding: "bank statements" },
      });
      if (error) throw error;
      const d = data as { error?: string } | null;
      if (d?.error) throw new Error(d.error);
      await logAsk("emailed");
      try {
        await logContactAttempt(dealId, { outcome: "attempted", channel: "email" });
      } catch {
        /* the email went out; the stamp is bookkeeping */
      }
      setResult({ ok: true, text: `Sent to ${email}. It's in their Conversations thread.` });
    } catch (e) {
      const { message } = await parseEdgeError(e, "Could not send. Nothing was delivered.");
      setResult({ ok: false, text: message });
    } finally {
      setSending(false);
    }
  };

  const copyBtn = (how: Channel, value: string, label: string) => (
    <button
      type="button"
      onClick={() => void copy(how, value)}
      disabled={dnd || !value}
      className="inline-flex items-center gap-1 rounded-md border border-ocean-blue/50 px-2 py-1 text-[11px] font-semibold text-ocean-blue hover:bg-ocean-blue/5 disabled:cursor-not-allowed disabled:opacity-50 dark:text-sky-300 dark:border-sky-700 dark:hover:bg-sky-900/30"
    >
      {copied === how ? <CheckIcon className="h-3.5 w-3.5" /> : <ClipboardDocumentIcon className="h-3.5 w-3.5" />}
      {copied === how ? "Copied" : label}
    </button>
  );

  const box =
    "whitespace-pre-wrap break-words rounded-md border border-gray-200 bg-gray-50 px-2.5 py-2 text-[12px] leading-relaxed text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200";

  // The panel body — identical in both presentations; only its wrapper differs.
  const panelBody = (
    <>
          {/* Ground truth as chips: last ask, bank state, email on file. */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {lastRead === "ok" && last && (
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                Last requested <b>{ago(last.at)}</b>
                {last.by ? <> by <b>{last.by}</b></> : null}
                {last.how ? <> · {last.how}</> : null}
              </span>
            )}
            {lastRead === "ok" && !last && (
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-500 dark:bg-gray-700 dark:text-gray-400">
                No request logged here yet
              </span>
            )}
            {lastRead === "unreadable" && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                Last request: couldn't check
              </span>
            )}
            <BankConnectedChip dealId={dealId} customerId={customerId} />
            <span
              className={`rounded-full px-2 py-0.5 ${
                email
                  ? "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300"
                  : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
              }`}
            >
              {email ? `email: ${email}` : "no email on file"}
            </span>
          </div>

          {dnd ? (
            <div className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300">
              <NoSymbolIcon className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>
                <b>Do not contact.</b> {dndReason ? `Reason: ${dndReason}. ` : ""}This merchant asked not to be
                contacted, so copying and sending are <b>disabled</b>.
              </span>
            </div>
          ) : minting ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">Getting the merchant's secure bank link…</p>
          ) : mintErr ? (
            <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300">
              {mintErr}
            </p>
          ) : link && mail ? (
            <>
              {/* 1 — TEXT. Copy and text it from your own phone. */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Text message <span className="normal-case font-normal">· copy, then text it from your phone</span>
                  </span>
                  {copyBtn("copied text", text, "Copy text")}
                </div>
                <div className={box}>{text}</div>
              </div>

              {/* 2 — EMAIL. Copy it, or send it through GHL. */}
              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Email
                  </span>
                  <span className="flex items-center gap-1.5">
                    {copyBtn("copied email", `Subject: ${mail.subject}\n\n${mail.body}`, "Copy email")}
                    <button
                      type="button"
                      onClick={() => void send()}
                      disabled={!email || sending}
                      title={email ? `Sends to ${email} through VibeReach (lands in their Conversations thread)` : "No email on file"}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 ${
                        armed ? "bg-amber-600 hover:bg-amber-700" : "bg-ocean-blue hover:bg-ocean-blue/90"
                      }`}
                    >
                      <EnvelopeIcon className="h-3.5 w-3.5" />
                      {sending ? "Sending…" : armed ? `Tap again to email ${email}` : "Send this email"}
                    </button>
                  </span>
                </div>
                <div className={box}>
                  <b>Subject:</b> {mail.subject}
                  {"\n\n"}
                  {mail.body}
                </div>
              </div>

              {/* 3 — the bare link. */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  Link
                </span>
                <code className="min-w-0 flex-1 truncate rounded bg-gray-100 px-2 py-1 text-[11px] text-gray-800 dark:bg-gray-900 dark:text-gray-200">
                  {link}
                </code>
                {copyBtn("copied link", link, "Copy link")}
              </div>
              <p className="text-[10px] text-gray-400 dark:text-gray-500">
                One link per merchant (reused, good for 90 days). It opens a page with <b>Connect your bank</b> first,
                then upload, then email to {DOCS_EMAIL}.
              </p>
            </>
          ) : null}

          {result && (
            <p
              className={`text-xs ${
                result.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"
              }`}
            >
              {result.text}
            </p>
          )}
    </>
  );
  const closePanel = () => {
    setOpen(false);
    setArmed(false);
  };

  if (isModal) {
    // Tight surfaces (My Day cards, scorecard table cells, the playbook bar):
    // the trigger stays a pill and the panel floats in a portal so a scrolling
    // lane / table can never clip it. Clicks are stopped at both roots — React
    // bubbles portal events through the component tree, and these hosts are
    // clickable cards.
    return (
      <span className={`relative inline-block ${className}`} onClick={(e) => e.stopPropagation()}>

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Copy a ready-to-send text or email asking for the last 4 months of bank statements — Plaid first, then upload, then email."
        className="inline-flex items-center gap-1.5 rounded-full border border-ocean-blue/50 px-2.5 py-1 text-[11px] font-semibold text-ocean-blue hover:bg-ocean-blue/5 dark:border-sky-700 dark:text-sky-300 dark:hover:bg-sky-900/30"
      >
        <BuildingLibraryIcon className="h-3.5 w-3.5" />
        {buttonLabel}
        <ChevronDownIcon className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
        {open &&
          createPortal(
            <div
              className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:items-center"
              onMouseDown={closePanel}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Request bank statements"
                className="relative my-8 w-[34rem] max-w-[94vw] max-h-[85vh] overflow-y-auto space-y-3 rounded-xl border border-gray-200 bg-white p-3 shadow-2xl dark:border-gray-700 dark:bg-gray-800"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between gap-2 pr-1">
                  <span className="text-sm font-bold text-gray-900 dark:text-white">
                    Request bank statements{business ? ` · ${business}` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={closePanel}
                    title="Close"
                    className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-700 dark:hover:text-gray-200"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </div>
                {panelBody}
              </div>
            </div>,
            document.body,
          )}
      </span>
    );
  }

  return (
    <div className={`w-full ${className}`} onClick={(e) => e.stopPropagation()}>

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Copy a ready-to-send text or email asking for the last 4 months of bank statements — Plaid first, then upload, then email."
        className="inline-flex items-center gap-1.5 rounded-full border border-ocean-blue/50 px-2.5 py-1 text-[11px] font-semibold text-ocean-blue hover:bg-ocean-blue/5 dark:border-sky-700 dark:text-sky-300 dark:hover:bg-sky-900/30"
      >
        <BuildingLibraryIcon className="h-3.5 w-3.5" />
        {buttonLabel}
        <ChevronDownIcon className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="mt-2 space-y-3 rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-800">
          {panelBody}
        </div>
      )}
    </div>
  );
}
