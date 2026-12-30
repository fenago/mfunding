import { useEffect, useRef, useState } from "react";
import { BoltIcon, PencilSquareIcon } from "@heroicons/react/24/outline";
import MerchantApplicationModal from "../MerchantApplicationModal";
import AdHocSendMenu from "../AdHocSendMenu";
import MerchantLinksMenu from "../MerchantLinksMenu";
import RequestBankStatements from "../RequestBankStatements";
import QuickAppModal from "../processor/QuickAppModal";
import { ApplicationDoor } from "../application/ApplicationDoor";
import { useApplicationSendMode } from "../../../hooks/useApplicationSendMode";
import { SendModeNote } from "../application/ApplicationDoor";
import SetterDndButton from "./SetterDndButton";
import { ensureDealStageAtLeast } from "../../../services/dealService";
import type { DealWithCustomer } from "../../../types/deals";

/**
 * SetterActionRail — the two actions a setter fires from the Operations
 * console, both reusing the Revenue Playbook's own controls (no reinvention):
 *   1. Fill out application  → MerchantApplicationModal (the PRIMARY/headline
 *      action — the in-app capture with all three send paths built in)
 *   2. Send docs             → AdHocSendMenu (application paths + agreements)
 *
 * Booking an appointment now lives in the Setter checklist (step 3, beside "Set a
 * callback") — both schedule a follow-up, so they belong together.
 *
 * Everything binds to the single already-loaded deal — nothing re-fetches it.
 *
 * `autoOpen` (application-first): when set, the application modal pops the FIRST
 * time each deal resolves, so capture leads. It fires once per deal id — reopening
 * after the setter closes it would be a nuisance — and never overrides a manual
 * close.
 */
export default function SetterActionRail({
  deal,
  onRefresh,
  autoOpen = false,
}: {
  deal: DealWithCustomer;
  onRefresh: () => void;
  autoOpen?: boolean;
}) {
  const [showApp, setShowApp] = useState(false);
  const [showQuickApp, setShowQuickApp] = useState(false);
  // application_send_mode: anything but "legacy" → one "Application" button.
  const sendMode = useApplicationSendMode();
  // One auto-open per deal id: hold the id we've already popped for so switching
  // merchants re-arms it, but a close on the same deal stays closed.
  const autoOpenedFor = useRef<string | null>(null);
  useEffect(() => {
    if (autoOpen && deal.id && autoOpenedFor.current !== deal.id) {
      autoOpenedFor.current = deal.id;
      setShowApp(true);
    }
  }, [autoOpen, deal.id]);

  const sentApp = async () => {
    setShowApp(false);
    // The modal's send paths already set application_sent; this is a
    // forward-only safety net (no-op if already there), then refresh.
    await ensureDealStageAtLeast(deal, "application_sent");
    onRefresh();
  };
  const savedApp = async () => {
    // Draft/save = the setter WORKED the application → advance to at least
    // Qualifying (forward-only). NOT fired on the modal merely opening.
    await ensureDealStageAtLeast(deal, "qualifying");
    onRefresh();
  };

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 space-y-3">
      {/* PRIMARY / headline actions — the fast mandatory-only Quick App beside the
          full application. Same width, side by side. */}
      <SendModeNote className="block" />
      {sendMode !== "legacy" ? (
        <button
          type="button"
          onClick={() => setShowApp(true)}
          title="Fill in what you know on the call, then send the merchant one link to finish and sign"
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-ocean-blue px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-ocean-blue/90"
        >
          <PencilSquareIcon className="w-5 h-5" />
          Application
        </button>
      ) : (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setShowQuickApp(true)}
          title="Mandatory fields only — address/phone auto-fill, account/routing/DOB pre-defaulted, live-transfer script inside"
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-amber-600"
        >
          <BoltIcon className="w-5 h-5" />
          Quick App
        </button>
        <button
          type="button"
          onClick={() => setShowApp(true)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-ocean-blue px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-ocean-blue/90"
        >
          <PencilSquareIcon className="w-5 h-5" />
          Fill out application
        </button>
      </div>
      )}

      {/* Secondary actions — send docs + take them off the list (DND), together so
          the setter can act on "take me off your list" right where they send. */}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <AdHocSendMenu
          dealId={deal.id}
          merchantEmail={deal.customer?.email}
          ghlContactId={deal.ghl_contact_id}
        />
        {/* The two links a setter texts: their application (the per-recipient
            signing link — no login) and their upload link. Both live inside the
            Send-docs menu too, but two clicks deep and mixed in with the sends;
            the owner asked for them available to copy at a glance, because he
            had to ask for one by hand. */}
        <MerchantLinksMenu
          merchantEmail={deal.customer?.email}
          ghlContactId={deal.ghl_contact_id}
          // Statements are asked for by <RequestBankStatements> below (Plaid
          // first) — the upload-link-only pill would be a second, older way.
          hideUpload
        />
        <span className="ml-auto">
          <SetterDndButton deal={deal} onRefresh={onRefresh} />
        </span>
      </div>

      {/* Ask for bank statements — copy the text (setter texts it from their own
          phone) or the email; Plaid first, then upload, then email. */}
      <RequestBankStatements
        dealId={deal.id}
        customerId={deal.customer_id}
        merchantFirstName={deal.customer?.first_name}
        merchantEmail={deal.customer?.email}
        businessName={deal.customer?.business_name}
        doNotContact={deal.customer?.do_not_contact}
      />

      {showQuickApp && (
        <QuickAppModal
          dealId={deal.id}
          onClose={() => setShowQuickApp(false)}
          onSaved={onRefresh}
        />
      )}

      {showApp && (
        <ApplicationDoor
          dealId={deal.id}
          onClose={() => setShowApp(false)}
          onSent={() => void sentApp()}
          onSaved={() => void savedApp()}
          extraOld={[{ label: "Old quick application", onOpen: () => { setShowApp(false); setShowQuickApp(true); } }]}
          legacy={<MerchantApplicationModal deal={deal} onClose={() => setShowApp(false)} onSent={sentApp} onSaved={savedApp} />}
        />
      )}
    </div>
  );
}
