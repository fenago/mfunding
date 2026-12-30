import { useState, useEffect, useMemo } from "react";
import { useParams, Link } from "react-router-dom";
import {
  ArrowLeftIcon,
  PencilIcon,
  PaperAirplaneIcon,
  PhoneIcon,
  EnvelopeIcon,
  CurrencyDollarIcon,
  CheckCircleIcon,
  XCircleIcon,
  ClockIcon,
  DocumentCheckIcon,
  ArrowUturnLeftIcon,
} from "@heroicons/react/24/outline";
import { CheckCircleIcon as CheckCircleSolid } from "@heroicons/react/24/solid";
import supabase from "../../../supabase";
import RetiredDuplicateBadge from "../../../components/admin/RetiredDuplicateBadge";
import { getDealById, updateDealStatus, updateDeal, submitToFunder, submitToMultipleFunders, updateSubmission, reactivateDeal, listActiveCloserOptions, reassignDealCloser, dealHasCommission, type CloserOption, type RefusedFunder } from "../../../services/dealService";
import { useUserProfile } from "../../../context/UserProfileContext";
import { listCampaigns, type Campaign } from "../../../services/campaignService";
import { getMatchingLenders } from "../../../services/lenderMatchingService";
import { tagFundersForSubmission } from "../../../services/ghlService";
import type { DealWithCustomer, DealSubmissionWithLender, DealStatus, SubmissionStatus, ParkedStatus, LostReason } from "../../../types/deals";
import { isParkedStatus } from "../../../types/deals";
import ParkReasonPicker from "../../../components/shared/ParkReasonPicker";
import {
  DEAL_STATUS_CONFIG,
  DEAL_TYPE_CONFIG,
  MARKET_CONFIG,
  SUBMISSION_STATUS_CONFIG,
} from "../../../types/deals";
import InteractionTimeline from "../../../components/shared/InteractionTimeline";
import SyncToGHLButton from "../../../components/shared/SyncToGHLButton";
import PortalInviteButton from "../../../components/admin/PortalInviteButton";
import BankAnalysisCard from "../../../components/shared/BankAnalysisCard";
import UnderwritingCard from "../../../components/shared/UnderwritingCard";
import AIUnderwritingPanel from "../../../components/shared/AIUnderwritingPanel";
import OfferComparison from "../../../components/shared/OfferComparison";
import PipelineFlow from "../../../components/shared/PipelineFlow";
import QualificationPanel from "../../../components/admin/QualificationPanel";
import DealDocRequests from "../../../components/admin/DealDocRequests";
import DealBankPanel from "../../../components/admin/DealBankPanel";
import RequestBankStatements from "../../../components/admin/RequestBankStatements";
import SendForSignature from "../../../components/admin/SendForSignature";
import RenewalProjectionEditor from "../../../components/admin/RenewalProjectionEditor";
import DealAssistant from "../../../components/admin/DealAssistant";
import { useActivityLog } from "../../../hooks/useActivityLog";
import ApplicationSignatureBadge from "@/components/admin/ApplicationSignatureBadge";
import useApplicationSignatures from "@/hooks/useApplicationSignatures";
import OneWestDealLinks from "@/components/admin/onewest/OneWestDealLinks";

// Required stip document types for a deal
const REQUIRED_STIPS = [
  { key: "bank_statement", label: "Bank Statements (last 4 months)" },
  { key: "application", label: "Signed Application" },
  { key: "id", label: "Driver's License / ID" },
  { key: "voided_check", label: "Voided Check" },
  { key: "credit_authorization", label: "Credit Authorization" },
];

export default function DealDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [deal, setDeal] = useState<DealWithCustomer | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [submissions, setSubmissions] = useState<DealSubmissionWithLender[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"overview" | "underwriting" | "submissions" | "documents" | "activity" | "notes">("overview");
  const [matchingLenders, setMatchingLenders] = useState<{ id: string; company_name: string; score: number; reasons: string[] }[]>([]);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  // Funders the SERVER turned away on the last attempt, and why. These used to
  // vanish: the service returned only the submission rows, so a refused funder
  // just wasn't in the array and the modal closed looking like a clean send.
  const [submitRefusals, setSubmitRefusals] = useState<RefusedFunder[]>([]);
  const [submittingLenderId, setSubmittingLenderId] = useState<string | null>(null);
  const [submitNotes, setSubmitNotes] = useState("");
  const [documents, setDocuments] = useState<{ id: string; document_type: string; filename: string; status: string }[]>([]);
  const [noteText, setNoteText] = useState("");
  const { activities, isLoading: isLoadingActivities, addActivity } = useActivityLog("customer", deal?.customer_id);

  // ── Deal → closer attribution ──────────────────────────────────────────
  // Arbitrary reassignment is an admin/super_admin power. A closer sees who owns
  // the deal but cannot hand it to someone else. (Render-gate only — see the RLS
  // note in the handler.) `employee` is intentionally excluded: useUserProfile's
  // isAdmin folds employee in, which is too loose for changing who gets paid.
  const { profile } = useUserProfile();
  const canReassign = profile?.role === "admin" || profile?.role === "super_admin";
  const [closerOptions, setCloserOptions] = useState<CloserOption[]>([]);
  const [isReassigning, setIsReassigning] = useState(false);
  const [reassignWarning, setReassignWarning] = useState<string | null>(null);
  // Did this merchant SIGN their application? Read above the early returns, as
  // hooks must be. A failed read renders "Signature unknown", never "unsigned",
  // and sentAtFor returns null for a phantom stamp so the badge never reports a
  // send that didn't happen.
  const signatureDealIds = useMemo(() => [deal?.id], [deal?.id]);
  const { badgePropsFor, statusFor } = useApplicationSignatures(signatureDealIds);

  useEffect(() => {
    if (id) fetchDeal();
  }, [id]);

  // Deep-link support: /admin/deals/:id#documents lands straight on that tab.
  // The Playbooks bank line/chip links here for the full Plaid panel.
  useEffect(() => {
    const h = window.location.hash.replace("#", "");
    if (["overview", "underwriting", "submissions", "documents", "activity", "notes"].includes(h)) {
      setActiveTab(h as typeof activeTab);
    }
  }, []);

  useEffect(() => {
    listCampaigns().then(setCampaigns).catch(() => setCampaigns([]));
  }, []);

  useEffect(() => {
    if (!canReassign) return;
    listActiveCloserOptions().then(setCloserOptions).catch(() => setCloserOptions([]));
  }, [canReassign]);

  // Reassign the owning closer. A commission row snapshots the closer + their
  // split at funding time, so if one already exists we persist the new owner but
  // LOUDLY flag that the payout still points at the previous closer — we never
  // silently rewrite money.
  const handleCloserChange = async (closerProfileId: string | null) => {
    if (!id || !deal) return;
    setIsReassigning(true);
    setReassignWarning(null);
    try {
      const hadCommission = await dealHasCommission(id);
      await reassignDealCloser(id, closerProfileId);
      const name = closerProfileId
        ? closerOptions.find((c) => c.profileId === closerProfileId)?.name ?? "the new closer"
        : null;
      if (hadCommission) {
        setReassignWarning(
          `Reassigned${name ? ` to ${name}` : " to Unassigned"}, but a commission was already created for the previous closer — it was NOT changed. Fix the payout in Commissions.`,
        );
      }
      await fetchDeal();
    } catch (e) {
      setReassignWarning(
        `Couldn't reassign this deal: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setIsReassigning(false);
    }
  };

  const handleCampaignChange = async (campaignId: string) => {
    if (!id) return;
    setDeal((prev) => (prev ? { ...prev, campaign_id: campaignId || null } : prev));
    try {
      await updateDeal(id, { campaign_id: campaignId || null });
    } catch {
      fetchDeal();
    }
  };

  useEffect(() => {
    if (deal?.customer_id) fetchDocuments();
  }, [deal?.customer_id]);

  const fetchDeal = async () => {
    if (!id) return;
    setIsLoading(true);
    const result = await getDealById(id);
    if (result) {
      setDeal(result.deal);
      setSubmissions(result.submissions);
      // Fetch matching lenders
      if (result.deal.customer) {
        const matches = await getMatchingLenders({
          deal_type: result.deal.deal_type,
          amount_requested: result.deal.amount_requested,
          monthly_revenue: result.deal.customer.monthly_revenue,
          time_in_business: result.deal.customer.time_in_business,
          industry: result.deal.customer.industry,
        });
        setMatchingLenders(matches);
      }
    }
    setIsLoading(false);
  };

  const fetchDocuments = async () => {
    if (!deal?.customer_id) return;
    const { data } = await supabase
      .from("customer_documents")
      .select("id, document_type, filename, status")
      .eq("customer_id", deal.customer_id)
      .order("created_at", { ascending: false });
    setDocuments(data || []);
  };

  // Clicking a parked stage on the pipeline opens the reason picker instead of
  // moving straight away — the reason is part of the decision, not paperwork
  // after it. Everything else moves as before.
  const [pendingPark, setPendingPark] = useState<ParkedStatus | null>(null);

  const handleStatusChange = async (newStatus: DealStatus, lostReason?: LostReason) => {
    if (!id) return;
    if (isParkedStatus(newStatus) && !lostReason) {
      setPendingPark(newStatus);
      return;
    }
    try {
      const updated = isParkedStatus(newStatus)
        ? await updateDealStatus(id, newStatus, lostReason as LostReason)
        : await updateDealStatus(id, newStatus as Exclude<DealStatus, ParkedStatus>);
      setDeal((prev) => (prev ? { ...prev, ...updated } : null));
    } catch (e) {
      // Surface WHY — a silent catch here hid the backward-move gate from admins.
      console.error("Failed to update status:", e);
      window.alert(e instanceof Error ? e.message : "Could not update the deal status. Please try again.");
    }
  };

  // Bring back is safe + reversible — no confirmation gate, no native popup. The
  // status badge updates in place, which is the confirmation.
  const handleReactivate = async () => {
    if (!id) return;
    try {
      const updated = await reactivateDeal(id);
      setDeal((prev) => (prev ? { ...prev, ...updated } : null));
      fetchDeal();
    } catch (e) {
      console.error("Could not bring this deal back:", e);
    }
  };

  const handleSubmitToFunder = async () => {
    if (!id || !submittingLenderId) return;
    setSubmitRefusals([]);
    const lenderName = matchingLenders.find((l) => l.id === submittingLenderId)?.company_name ?? "This funder";
    try {
      await submitToFunder(id, submittingLenderId, submitNotes);
      // Tag the GHL contact submit:<funder> so the funder's GHL email workflow fires.
      await tagFundersForSubmission(id, [submittingLenderId]);
      setShowSubmitModal(false);
      setSubmittingLenderId(null);
      setSubmitNotes("");
      fetchDeal();
    } catch (e) {
      // KEEP THE MODAL OPEN AND SAY WHY. A bare console.error here meant a
      // deliberate refusal — a missing stip, an unconfirmed industry match —
      // looked to the closer like a button that did nothing.
      console.error("Failed to submit to funder:", e);
      setSubmitRefusals([{
        lenderId: submittingLenderId,
        name: lenderName,
        reason: e instanceof Error ? e.message : "The submission did not go out and we could not read why.",
        unreadable: false,
      }]);
    }
  };

  const handleSubmitToAll = async () => {
    if (!id) return;
    const pending = matchingLenders.filter(
      (l) => !submissions.some((s) => s.lender_id === l.id && !["withdrawn", "declined", "offer_declined"].includes(s.status))
    );
    if (pending.length === 0) return;
    setSubmitRefusals([]);
    try {
      const lenderIds = pending.map((l) => l.id);
      const { rows, refused } = await submitToMultipleFunders(id, lenderIds, submitNotes);
      // Tag the GHL contact submit:<funder> for each, firing their GHL email workflows.
      //
      // ⚠ ONLY FOR THE FUNDERS THAT ACTUALLY WENT OUT. This tag fires a GHL
      // workflow that emails the funder the package, so tagging the full
      // requested list would have walked a server-refused funder straight out
      // the other door — the one send path that does not run through the edge
      // function's gates. A funder with no submission row was refused.
      const sentIds = rows.map((r) => r.lender_id).filter((x): x is string => !!x);
      if (sentIds.length > 0) await tagFundersForSubmission(id, sentIds);
      if (refused.length > 0) {
        // Keep the modal open on a partial send and name who was turned away.
        setSubmitRefusals(refused);
        setSubmittingLenderId(null);
        fetchDeal();
        return;
      }
      setShowSubmitModal(false);
      setSubmittingLenderId(null);
      setSubmitNotes("");
      fetchDeal();
    } catch (e) {
      console.error("Failed to submit to all funders:", e);
      setSubmitRefusals([{
        lenderId: "",
        name: "This submission",
        reason: e instanceof Error ? e.message : "The submission did not go out and we could not read why.",
        unreadable: false,
      }]);
    }
  };

  const handleAcceptOffer = async (sub: DealSubmissionWithLender) => {
    if (!id) return;
    try {
      await updateSubmission(sub.id, { status: "offer_accepted" });
      await updateDealStatus(id, "offer_accepted");
      fetchDeal();
    } catch {
      console.error("Failed to accept offer");
    }
  };

  const handleUpdateSubmissionStatus = async (submissionId: string, newStatus: SubmissionStatus) => {
    try {
      await updateSubmission(submissionId, { status: newStatus });
      // When an offer is recorded, email the merchant (fire-and-forget; the
      // portal message is created by triggers — this only adds the email). Never
      // block the status update or surface a failure to staff.
      if (newStatus === "offer_made" && id) {
        try {
          void supabase.functions.invoke("notify-merchant", {
            body: { deal_id: id, kind: "offer_received" },
          });
        } catch (e) {
          console.warn("[notify-merchant] offer_received failed (non-blocking):", e);
        }
      }
      fetchDeal();
    } catch {
      console.error("Failed to update submission");
    }
  };

  const handleAddNote = async () => {
    if (!noteText.trim() || !deal?.customer_id) return;
    try {
      await addActivity({
        interaction_type: "note",
        subject: `Deal ${deal.deal_number || ""}`,
        content: noteText,
      });
      setNoteText("");
    } catch {
      console.error("Failed to add note");
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-mint-green"></div>
      </div>
    );
  }

  if (!deal) {
    return (
      <div className="p-6">
        <div className="text-center py-12">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Deal not found</h2>
          <Link to="/admin/deals" className="text-ocean-blue hover:underline mt-2 inline-block">
            Back to deals
          </Link>
        </div>
      </div>
    );
  }

  const statusConfig = DEAL_STATUS_CONFIG[deal.status];
  const typeConfig = DEAL_TYPE_CONFIG[deal.deal_type];
  const marketConfig = deal.market ? MARKET_CONFIG[deal.market] : null;

  const isTerminal = ["declined", "dead", "renewal_eligible"].includes(deal.status);
  // Parked deals (off-pipeline) can be pulled back in with one click.
  const isParked = ["nurture", "declined", "dead"].includes(deal.status);

  // Offers that have amounts (for comparison table)
  const offersWithAmounts = submissions.filter(
    (s) => s.offer_amount && ["offer_made", "offer_accepted", "approved"].includes(s.status)
  );

  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "underwriting", label: "Product Fit" },
    { id: "submissions", label: `Submissions (${submissions.length})` },
    { id: "documents", label: `Documents (${documents.length})` },
    { id: "activity", label: `Activity (${activities.length})` },
    { id: "notes", label: "Notes" },
  ];

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6">
        <Link
          to="/admin/deals"
          className="inline-flex items-center gap-2 text-gray-500 hover:text-gray-700 mb-4"
        >
          <ArrowLeftIcon className="w-4 h-4" />
          Back to deals
        </Link>

        {/* If this row was retired as a duplicate, say so BEFORE anything else on
            the page — someone who opened it is about to work a dead copy. */}
        <RetiredDuplicateBadge
          lostReason={deal.lost_reason}
          duplicateOf={deal.duplicate_of}
          variant="block"
        />

        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
                {deal.deal_number || "New Deal"}
              </h1>
              <span className={`inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-full ${statusConfig.bgColor} ${statusConfig.color}`}>
                {statusConfig.label}
              </span>
              {/* A stage of "Application Sent" says nothing about whether the
                  merchant SIGNED it — 49 of 63 sent applications were unsigned
                  when the owner raised this. The badge goes wherever the stage
                  goes. */}
              <ApplicationSignatureBadge
                {...badgePropsFor(deal.id)}
                evidenceAgeSeconds={statusFor(deal.id)?.send_evidence_age_seconds ?? null}
                size="sm"
              />
              <span className="px-2 py-0.5 text-xs rounded bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                {typeConfig.shortLabel}
              </span>
            </div>
            <p className="text-gray-500 dark:text-gray-400">
              {deal.customer?.first_name} {deal.customer?.last_name}
              {deal.customer?.business_name && ` - ${deal.customer.business_name}`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isParked && (
              <button
                onClick={handleReactivate}
                className="inline-flex items-center gap-2 px-3 py-2 text-sm font-semibold text-white bg-ocean-blue rounded-lg hover:bg-ocean-blue/90 ring-2 ring-ocean-blue/20"
                title="Reopen / re-engage — put this deal back into the active pipeline at the stage it left"
              >
                <ArrowUturnLeftIcon className="w-4 h-4" />
                Reopen deal
              </button>
            )}
            <DealAssistant
              dealId={deal.id}
              merchantLabel={deal.customer?.business_name || deal.deal_number}
              placement="button"
              buttonLabel="Ask about this file"
            />
            <SyncToGHLButton entity="deal" id={deal.id} onSynced={() => fetchDeal()} />
            {deal.customer && (
              <Link
                to={`/admin/customers/${deal.customer_id}`}
                className="px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700"
              >
                View Customer
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Stage Progression Timeline */}
      <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700 mb-6">
        <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-4">Deal Progress</h3>
        <PipelineFlow
          pipeline={deal.deal_type === "vcf" ? "vcf" : "mca"}
          currentKey={deal.status}
          onStageClick={(k) => handleStatusChange(k as DealStatus)}
          terminal={isTerminal}
        />
        {pendingPark && (
          <div className="mt-3">
            <ParkReasonPicker
              label={`Parking this deal as "${DEAL_STATUS_CONFIG[pendingPark]?.label ?? pendingPark}". Why?`}
              confirmLabel="Park the deal"
              onCancel={() => setPendingPark(null)}
              onConfirm={(reason) => {
                const target = pendingPark;
                setPendingPark(null);
                void handleStatusChange(target, reason);
              }}
            />
          </div>
        )}
        {isTerminal && (
          <div className="mt-4 flex items-center gap-2">
            <span className={`inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-full ${statusConfig.bgColor} ${statusConfig.color}`}>
              {deal.status === "declined" && <XCircleIcon className="w-4 h-4 mr-1" />}
              {deal.status === "renewal_eligible" && <CheckCircleIcon className="w-4 h-4 mr-1" />}
              {statusConfig.label}
            </span>
            <button
              onClick={() => handleStatusChange("new")}
              className="text-xs text-ocean-blue hover:underline"
            >
              Reset to New
            </button>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="border-b border-gray-200 dark:border-gray-700 mb-6">
        <nav className="flex gap-6">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`pb-3 text-sm font-medium border-b-2 -mb-px transition-colors ${
                activeTab === tab.id
                  ? "border-ocean-blue text-ocean-blue"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab: Overview */}
      {activeTab === "overview" && (
        <div className="grid md:grid-cols-2 gap-6">
          {/* Bank Analysis (manual entry; Plaid optional) */}
          <BankAnalysisCard dealId={deal.id} customerId={deal.customer_id} />
          {/* Internal underwriting (reads bank analysis) */}
          <UnderwritingCard deal={deal} onDecision={fetchDeal} onSeeFullAnalysis={() => setActiveTab("underwriting")} />
          {/* Deal Info */}
          <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Deal Details</h3>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">Deal Number:</span>
                <span className="font-mono text-gray-900 dark:text-white">{deal.deal_number || "-"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Product Type:</span>
                <span className="text-gray-900 dark:text-white">{typeConfig.label}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Amount Requested:</span>
                <span className="font-medium text-gray-900 dark:text-white">
                  {deal.amount_requested ? `$${deal.amount_requested.toLocaleString()}` : "-"}
                </span>
              </div>
              {deal.amount_funded && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Amount Funded:</span>
                  <span className="font-medium text-green-600">${deal.amount_funded.toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-gray-500">Market:</span>
                <span className="text-gray-900 dark:text-white">{marketConfig?.label || "-"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Lead Source:</span>
                <span className="text-gray-900 dark:text-white">{deal.lead_source?.replace(/_/g, " ") || "-"}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-500">Campaign:</span>
                <select
                  value={deal.campaign_id ?? ""}
                  onChange={(e) => handleCampaignChange(e.target.value)}
                  className="text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white px-2 py-1 max-w-[55%]"
                >
                  <option value="">No campaign</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Use of Funds:</span>
                <span className="text-gray-900 dark:text-white">{deal.use_of_funds || "-"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Urgency:</span>
                <span className="text-gray-900 dark:text-white">{deal.urgency || "-"}</span>
              </div>
              {deal.is_renewal && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Renewal #:</span>
                  <span className="text-teal-600 font-medium">{deal.renewal_count}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-gray-500">Assigned closer:</span>
                {canReassign ? (
                  <select
                    value={deal.assigned_closer_id ?? ""}
                    onChange={(e) => handleCloserChange(e.target.value || null)}
                    disabled={isReassigning}
                    title="Who owns this deal — drives commission and closer analytics"
                    className={`text-sm rounded-md border bg-white dark:bg-gray-900 text-gray-900 dark:text-white px-2 py-1 max-w-[55%] disabled:opacity-50 ${
                      deal.assigned_closer_id
                        ? "border-gray-300 dark:border-gray-600"
                        : "border-red-400 dark:border-red-600"
                    }`}
                  >
                    <option value="">Unassigned</option>
                    {closerOptions.map((c) => (
                      <option key={c.closerId} value={c.profileId}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                ) : deal.closer ? (
                  <span className="text-gray-900 dark:text-white">
                    {`${deal.closer.first_name || ""} ${deal.closer.last_name || ""}`.trim()}
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-full bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">
                    Unassigned
                  </span>
                )}
              </div>
              {reassignWarning && (
                <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-md px-2 py-1.5">
                  {reassignWarning}
                </p>
              )}
            </div>
          </div>

          {/* Customer Info */}
          <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Customer</h3>
            {deal.customer ? (
              <div className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-500">Name:</span>
                  <Link to={`/admin/customers/${deal.customer_id}`} className="text-ocean-blue hover:underline">
                    {deal.customer.first_name} {deal.customer.last_name}
                  </Link>
                </div>
                {deal.customer.business_name && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Business:</span>
                    <span className="text-gray-900 dark:text-white">{deal.customer.business_name}</span>
                  </div>
                )}
                {deal.customer.industry && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Industry:</span>
                    <span className="text-gray-900 dark:text-white">{deal.customer.industry}</span>
                  </div>
                )}
                {deal.customer.sic_code && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">SIC:</span>
                    <span className="text-gray-900 dark:text-white">{deal.customer.sic_code}</span>
                  </div>
                )}
                {deal.customer.entity_type && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Entity:</span>
                    <span className="text-gray-900 dark:text-white">{deal.customer.entity_type}</span>
                  </div>
                )}
                {deal.customer.employees != null && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Employees:</span>
                    <span className="text-gray-900 dark:text-white">{deal.customer.employees.toLocaleString()}</span>
                  </div>
                )}
                {deal.customer.annual_revenue != null && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Annual Revenue:</span>
                    <span className="text-gray-900 dark:text-white">${Number(deal.customer.annual_revenue).toLocaleString()}</span>
                  </div>
                )}
                {deal.customer.monthly_revenue && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Monthly Revenue:</span>
                    <span className="text-gray-900 dark:text-white">
                      ${deal.customer.monthly_revenue.toLocaleString()}
                      {/* UCC records carry an ANNUAL figure and monthly is annual/12.
                          Detected arithmetically, not by a flag, so the customers
                          whose monthly came from a real qualification (the majority,
                          and they have no annual at all) are never mislabelled. */}
                      {deal.customer.annual_revenue != null &&
                        Math.abs(deal.customer.monthly_revenue - Number(deal.customer.annual_revenue) / 12) < 1 && (
                          <span className="ml-1 text-xs text-gray-500">est. — annual ÷ 12</span>
                        )}
                    </span>
                  </div>
                )}
                {deal.customer.time_in_business && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Time in Business:</span>
                    <span className="text-gray-900 dark:text-white">{deal.customer.time_in_business} months</span>
                  </div>
                )}
                {deal.customer.owner_title && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Owner Title:</span>
                    <span className="text-gray-900 dark:text-white capitalize">{deal.customer.owner_title.toLowerCase()}</span>
                  </div>
                )}
                {deal.customer.website && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Website:</span>
                    <a
                      href={/^https?:\/\//i.test(deal.customer.website) ? deal.customer.website : `https://${deal.customer.website}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-ocean-blue hover:underline"
                    >
                      {deal.customer.website.replace(/^https?:\/\//i, "")}
                    </a>
                  </div>
                )}
                <div className="pt-3 flex gap-3">
                  {deal.customer.phone && (
                    <a href={`tel:${deal.customer.phone}`} className="flex items-center gap-1 text-sm text-ocean-blue hover:underline">
                      <PhoneIcon className="w-4 h-4" />
                      {deal.customer.phone}
                    </a>
                  )}
                  {deal.customer.email && (
                    <a href={`mailto:${deal.customer.email}`} className="flex items-center gap-1 text-sm text-ocean-blue hover:underline">
                      <EnvelopeIcon className="w-4 h-4" />
                      {deal.customer.email}
                    </a>
                  )}
                </div>
                <div className="pt-3 border-t border-gray-100 dark:border-gray-700">
                  <PortalInviteButton customerId={deal.customer_id} />
                </div>
              </div>
            ) : (
              <p className="text-gray-500">No customer linked</p>
            )}
          </div>

          {/* Stage Timestamps */}
          <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
              <ClockIcon className="w-5 h-5 text-gray-400" />
              Stage Timeline
            </h3>
            <div className="space-y-2 text-sm">
              {[
                { label: "Created", value: deal.created_at },
                { label: "Contacted", value: deal.contacted_at },
                { label: "Qualified", value: deal.qualified_at },
                { label: "App Sent", value: deal.application_sent_at, badge: true },
                { label: "Docs Collected", value: deal.docs_collected_at },
                { label: "Submitted to Funder", value: deal.submitted_at },
                { label: "Offer Received", value: deal.offer_received_at },
                { label: "Offer Presented", value: deal.offer_presented_at },
                { label: "Funded", value: deal.funded_at },
                { label: "Declined", value: deal.declined_at },
              ].map((item) => (
                <div key={item.label} className="flex justify-between items-center gap-2">
                  <span className="text-gray-500">{item.label}:</span>
                  <span className="flex items-center gap-1.5">
                    {/* The App Sent row is the one the owner was reading as
                        progress. It now says, in the same line, whether the
                        merchant actually signed. */}
                    {item.badge && (
                      <ApplicationSignatureBadge
                        {...badgePropsFor(deal.id)}
                        evidenceAgeSeconds={statusFor(deal.id)?.send_evidence_age_seconds ?? null}
                        hideWhenNothingSent
                      />
                    )}
                    <span className={item.value ? "text-gray-900 dark:text-white" : "text-gray-300 dark:text-gray-600"}>
                      {item.value ? new Date(item.value).toLocaleString() : "--"}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Offer Comparison */}
          {offersWithAmounts.length > 0 && (
            <div className="md:col-span-2 bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
              <h3 className="font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
                <CurrencyDollarIcon className="w-5 h-5 text-green-500" />
                Offer Comparison
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 dark:border-gray-700">
                      <th className="text-left py-2 pr-4 text-gray-500 font-medium">Funder</th>
                      <th className="text-right py-2 px-4 text-gray-500 font-medium">Amount</th>
                      <th className="text-right py-2 px-4 text-gray-500 font-medium">Factor Rate</th>
                      <th className="text-right py-2 px-4 text-gray-500 font-medium">Term</th>
                      <th className="text-right py-2 px-4 text-gray-500 font-medium">Daily Payment</th>
                      <th className="text-right py-2 px-4 text-gray-500 font-medium">Total Payback</th>
                      <th className="text-right py-2 px-4 text-gray-500 font-medium">Commission</th>
                      <th className="text-center py-2 pl-4 text-gray-500 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {offersWithAmounts.map((sub) => {
                      const subStatusConfig = SUBMISSION_STATUS_CONFIG[sub.status];
                      return (
                        <tr key={sub.id} className="border-b border-gray-100 dark:border-gray-700">
                          <td className="py-3 pr-4 font-medium text-gray-900 dark:text-white">
                            {sub.lender?.company_name || "Unknown"}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-green-600">
                            ${sub.offer_amount?.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right text-gray-900 dark:text-white">
                            {sub.factor_rate || "-"}
                          </td>
                          <td className="py-3 px-4 text-right text-gray-900 dark:text-white">
                            {sub.term_months ? `${sub.term_months} mo` : "-"}
                          </td>
                          <td className="py-3 px-4 text-right text-gray-900 dark:text-white">
                            {sub.daily_payment ? `$${sub.daily_payment.toLocaleString()}` : "-"}
                          </td>
                          <td className="py-3 px-4 text-right text-gray-900 dark:text-white">
                            {sub.total_payback ? `$${sub.total_payback.toLocaleString()}` : "-"}
                          </td>
                          <td className="py-3 px-4 text-right text-gray-900 dark:text-white">
                            {sub.commission_amount
                              ? `$${sub.commission_amount.toLocaleString()}`
                              : sub.commission_points
                              ? `${sub.commission_points} pts`
                              : "-"}
                          </td>
                          <td className="py-3 pl-4 text-center">
                            <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full ${subStatusConfig.bgColor} ${subStatusConfig.color}`}>
                              {subStatusConfig.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Funder Qualification */}
          <details className="md:col-span-2 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 group" open>
            <summary className="flex items-center justify-between p-6 cursor-pointer list-none">
              <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                <CheckCircleIcon className="w-5 h-5 text-green-500" />
                Funder qualification — which programs match?
              </h3>
              <span className="text-xs text-gray-400 group-open:hidden">Show</span>
              <span className="text-xs text-gray-400 hidden group-open:inline">Hide</span>
            </summary>
            <div className="px-6 pb-6">
              <QualificationPanel
                deal={{
                  amount_requested: deal.amount_requested,
                  monthly_revenue: deal.customer?.monthly_revenue,
                  time_in_business: deal.customer?.time_in_business,
                }}
              />
            </div>
          </details>

          {/* Renewal projection — drives the merchant portal paydown countdown.
              MCA-family deals only (VCF debt-relief has no paydown-to-renewal). */}
          {deal.deal_type !== "vcf" && (
            <div className="md:col-span-2">
              <RenewalProjectionEditor deal={deal} onSaved={fetchDeal} />
            </div>
          )}

          {/* Deal Notes */}
          {deal.notes && (
            <div className="md:col-span-2 bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
              <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Deal Notes</h3>
              <p className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{deal.notes}</p>
            </div>
          )}
        </div>
      )}

      {/* Tab: Underwriting (AI internal underwriter) */}
      {activeTab === "underwriting" && <AIUnderwritingPanel dealId={deal.id} />}

      {/* Tab: Submissions */}
      {activeTab === "submissions" && (
        <div className="space-y-6">
          {/* Submit to Funder button */}
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-900 dark:text-white">Funder Submissions</h3>
            <button
              onClick={() => setShowSubmitModal(true)}
              className="btn-primary flex items-center gap-2 text-sm"
            >
              <PaperAirplaneIcon className="w-4 h-4" />
              Submit to Funder
            </button>
          </div>

          {/* 1 West partner links for this merchant — tracked application link
              (tracking_id = deal number) + its QR code. Folded by default.
              Builds text only: it sends nothing and writes nothing. Not shown
              on debt-relief (VCF) deals, which never go to 1 West. */}
          {deal.deal_type !== "vcf" && (
            <div className="bg-white dark:bg-gray-800 rounded-xl">
              <OneWestDealLinks
                dealNumber={deal.deal_number}
                campaignCode={campaigns.find((c) => c.id === deal.campaign_id)?.code ?? null}
                hasCampaign={Boolean(deal.campaign_id)}
                merchantState={deal.customer?.address_state ?? null}
              />
            </div>
          )}

          {/* Side-by-side offer comparison (only when offers exist) */}
          <OfferComparison submissions={submissions} onAccept={handleAcceptOffer} />

          {/* Existing Submissions */}
          {submissions.length === 0 ? (
            <div className="text-center py-8 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
              <PaperAirplaneIcon className="w-10 h-10 text-gray-400 mx-auto mb-3" />
              <p className="text-gray-500">No submissions yet. Submit this deal to funders to get offers.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {submissions.map((sub) => {
                const subStatusConfig = SUBMISSION_STATUS_CONFIG[sub.status];
                return (
                  <div key={sub.id} className="bg-white dark:bg-gray-800 rounded-xl p-5 border border-gray-200 dark:border-gray-700">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <h4 className="font-semibold text-gray-900 dark:text-white">
                          {sub.lender?.company_name || "Unknown Lender"}
                        </h4>
                        <p className="text-sm text-gray-500">
                          Submitted: {sub.submitted_at ? new Date(sub.submitted_at).toLocaleString() : "-"}
                          {sub.response_at && ` | Response: ${new Date(sub.response_at).toLocaleString()}`}
                        </p>
                      </div>
                      <span className={`inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-full ${subStatusConfig.bgColor} ${subStatusConfig.color}`}>
                        {subStatusConfig.label}
                      </span>
                    </div>

                    {/* Offer details if present */}
                    {sub.offer_amount && (
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-3 p-3 bg-gray-50 dark:bg-gray-900 rounded-lg text-sm">
                        <div>
                          <span className="text-gray-500 block">Offer Amount</span>
                          <span className="font-medium text-green-600">${sub.offer_amount.toLocaleString()}</span>
                        </div>
                        {sub.factor_rate && (
                          <div>
                            <span className="text-gray-500 block">Factor Rate</span>
                            <span className="font-medium text-gray-900 dark:text-white">{sub.factor_rate}</span>
                          </div>
                        )}
                        {sub.term_months && (
                          <div>
                            <span className="text-gray-500 block">Term</span>
                            <span className="font-medium text-gray-900 dark:text-white">{sub.term_months} months</span>
                          </div>
                        )}
                        {sub.daily_payment && (
                          <div>
                            <span className="text-gray-500 block">Daily Payment</span>
                            <span className="font-medium text-gray-900 dark:text-white">${sub.daily_payment.toLocaleString()}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {sub.decline_reason && (
                      <p className="text-sm text-red-600 mb-3">Decline reason: {sub.decline_reason}</p>
                    )}

                    {sub.notes && (
                      <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">{sub.notes}</p>
                    )}

                    {/* Status update actions */}
                    <div className="flex gap-2 flex-wrap">
                      {sub.status === "submitted" && (
                        <>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "under_review")}
                            className="px-3 py-1 text-xs bg-yellow-100 text-yellow-700 rounded hover:bg-yellow-200"
                          >
                            Mark Under Review
                          </button>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "approved")}
                            className="px-3 py-1 text-xs bg-green-100 text-green-700 rounded hover:bg-green-200"
                          >
                            Approved
                          </button>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "declined")}
                            className="px-3 py-1 text-xs bg-red-100 text-red-700 rounded hover:bg-red-200"
                          >
                            Declined
                          </button>
                        </>
                      )}
                      {sub.status === "under_review" && (
                        <>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "offer_made")}
                            className="px-3 py-1 text-xs bg-orange-100 text-orange-700 rounded hover:bg-orange-200"
                          >
                            Offer Made
                          </button>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "declined")}
                            className="px-3 py-1 text-xs bg-red-100 text-red-700 rounded hover:bg-red-200"
                          >
                            Declined
                          </button>
                        </>
                      )}
                      {sub.status === "offer_made" && (
                        <>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "offer_accepted")}
                            className="px-3 py-1 text-xs bg-emerald-100 text-emerald-700 rounded hover:bg-emerald-200"
                          >
                            Accept Offer
                          </button>
                          <button
                            onClick={() => handleUpdateSubmissionStatus(sub.id, "offer_declined")}
                            className="px-3 py-1 text-xs bg-rose-100 text-rose-700 rounded hover:bg-rose-200"
                          >
                            Decline Offer
                          </button>
                        </>
                      )}
                      {sub.status === "offer_accepted" && (
                        <button
                          onClick={() => handleUpdateSubmissionStatus(sub.id, "funded")}
                          className="px-3 py-1 text-xs bg-teal-100 text-teal-700 rounded hover:bg-teal-200"
                        >
                          Mark Funded
                        </button>
                      )}
                      {!["funded", "withdrawn", "offer_declined", "declined"].includes(sub.status) && (
                        <button
                          onClick={() => handleUpdateSubmissionStatus(sub.id, "withdrawn")}
                          className="px-3 py-1 text-xs bg-gray-100 text-gray-600 rounded hover:bg-gray-200"
                        >
                          Withdraw
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Submit to Funder Modal */}
          {showSubmitModal && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <div className="bg-white dark:bg-gray-800 rounded-xl w-full max-w-lg max-h-[80vh] overflow-y-auto p-6">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                  Submit to Funder
                </h3>

                {/* The server's refusals. Printed in full, by name — a funder
                    that was turned away used to disappear out of the result
                    array and the modal shut as if everything had gone. */}
                {submitRefusals.length > 0 && (
                  <div className="mb-4 rounded-lg border border-rose-300 bg-rose-50 p-3 dark:border-rose-800 dark:bg-rose-900/20">
                    <p className="text-sm font-semibold text-rose-800 dark:text-rose-200">
                      {submitRefusals.length === 1
                        ? `${submitRefusals[0].name} was not submitted`
                        : `${submitRefusals.length} funders were not submitted`}
                      {" — everyone else went out."}
                    </p>
                    <ul className="mt-2 space-y-2">
                      {submitRefusals.map((r, i) => (
                        <li key={`${r.lenderId}-${i}`} className="text-xs text-rose-700 dark:text-rose-300">
                          <span className="font-semibold">{r.name}</span>
                          {r.unreadable && (
                            <span className="ml-1 font-semibold">
                              — the check could NOT RUN. This is not a finding that nobody confirmed it.
                            </span>
                          )}
                          <span className="block mt-0.5">{r.reason}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">
                      Nothing was sent to these funders, and their GHL submission workflow was not fired. Clear the
                      reason above and submit again — the funder picker in the Playbook has the controls.
                    </p>
                  </div>
                )}

                {/* Matching lenders */}
                <div className="space-y-2 mb-4">
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    Select Funder {matchingLenders.length > 0 && `(${matchingLenders.length} matches)`}
                  </label>
                  {matchingLenders.length > 0 ? (
                    <div className="space-y-2 max-h-60 overflow-y-auto">
                      {matchingLenders.map((lender) => {
                        const alreadySubmitted = submissions.some(
                          (s) => s.lender_id === lender.id && !["withdrawn", "declined", "offer_declined"].includes(s.status)
                        );
                        return (
                          <button
                            key={lender.id}
                            onClick={() => !alreadySubmitted && setSubmittingLenderId(lender.id)}
                            disabled={alreadySubmitted}
                            className={`w-full text-left p-3 rounded-lg border transition-colors ${
                              submittingLenderId === lender.id
                                ? "border-ocean-blue bg-blue-50 dark:bg-blue-900/20"
                                : alreadySubmitted
                                ? "border-gray-200 dark:border-gray-700 opacity-50 cursor-not-allowed"
                                : "border-gray-200 dark:border-gray-700 hover:border-ocean-blue/50"
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-gray-900 dark:text-white">
                                {lender.company_name}
                              </span>
                              <span className="text-xs text-gray-500">
                                Score: {lender.score}
                                {alreadySubmitted && " (already submitted)"}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1 mt-1">
                              {lender.reasons.slice(0, 3).map((r, i) => (
                                <span key={i} className="text-xs text-gray-500">{r}</span>
                              ))}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-sm text-gray-500">No matching lenders found. Add lenders to your network first.</p>
                  )}
                </div>

                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Notes (optional)
                  </label>
                  <textarea
                    value={submitNotes}
                    onChange={(e) => setSubmitNotes(e.target.value)}
                    className="input-field w-full h-20"
                    placeholder="Any notes for this submission..."
                  />
                </div>

                <div className="flex justify-end gap-3">
                  <button
                    onClick={() => {
                      setShowSubmitModal(false);
                      setSubmittingLenderId(null);
                      setSubmitNotes("");
                      setSubmitRefusals([]);
                    }}
                    className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSubmitToAll}
                    disabled={matchingLenders.length === 0}
                    className="px-4 py-2 text-sm font-medium text-ocean-blue border border-ocean-blue rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Submit this deal to all matched funders at once"
                  >
                    <PaperAirplaneIcon className="w-4 h-4" />
                    Submit to all {matchingLenders.length} matches
                  </button>
                  <button
                    onClick={handleSubmitToFunder}
                    disabled={!submittingLenderId}
                    className="btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <PaperAirplaneIcon className="w-4 h-4" />
                    Submit
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab: Documents (Stips Checklist) */}
      {activeTab === "documents" && (
        <div className="space-y-6">
          {/* Bank connection (Plaid) — the 60-second path to verified revenue */}
          <DealBankPanel dealId={deal.id} customerId={deal.customer_id} />

          {/* Ask for statements — copy a ready-to-send text/email (Plaid first). */}
          <RequestBankStatements
            dealId={deal.id}
            customerId={deal.customer_id}
            merchantFirstName={deal.customer?.first_name}
            merchantEmail={deal.customer?.email}
            businessName={deal.customer?.business_name}
            doNotContact={deal.customer?.do_not_contact}
          />

          {/* Request documents from the merchant (also how funder stips reach them) */}
          <DealDocRequests dealId={deal.id} customerId={deal.customer_id} />

          {/* Send a contract/agreement to the merchant for e-signature */}
          <SendForSignature dealId={deal.id} />

          <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
              <DocumentCheckIcon className="w-5 h-5 text-gray-400" />
              Required Stips Checklist
            </h3>
            <div className="space-y-3">
              {REQUIRED_STIPS.map((stip) => {
                const matchingDoc = documents.find((d) => d.document_type === stip.key);
                return (
                  <div
                    key={stip.key}
                    className={`flex items-center justify-between p-3 rounded-lg border ${
                      matchingDoc
                        ? "border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/10"
                        : "border-gray-200 dark:border-gray-700"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      {matchingDoc ? (
                        <CheckCircleSolid className="w-5 h-5 text-green-500" />
                      ) : (
                        <div className="w-5 h-5 rounded-full border-2 border-gray-300 dark:border-gray-600" />
                      )}
                      <div>
                        <span className="text-sm font-medium text-gray-900 dark:text-white">
                          {stip.label}
                        </span>
                        {matchingDoc && (
                          <span className="ml-2 text-xs text-gray-500">{matchingDoc.filename}</span>
                        )}
                      </div>
                    </div>
                    {matchingDoc ? (
                      <span className="text-xs px-2 py-0.5 rounded bg-green-100 text-green-700">
                        {matchingDoc.status}
                      </span>
                    ) : (
                      <span className="text-xs text-gray-400">Missing</span>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="mt-4 text-sm text-gray-500">
              {documents.length} of {REQUIRED_STIPS.length} documents uploaded.
              {deal.customer_id && (
                <Link to={`/admin/customers/${deal.customer_id}`} className="ml-2 text-ocean-blue hover:underline">
                  Upload documents on customer page
                </Link>
              )}
            </div>
          </div>

          {/* All documents */}
          {documents.length > 0 && (
            <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
              <h3 className="font-semibold text-gray-900 dark:text-white mb-4">All Documents</h3>
              <div className="space-y-2">
                {documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-900 rounded-lg"
                  >
                    <div>
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{doc.filename}</span>
                      <span className="ml-2 text-xs text-gray-500">{doc.document_type.replace(/_/g, " ")}</span>
                    </div>
                    <span className="text-xs px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                      {doc.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab: Activity */}
      {activeTab === "activity" && (
        <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
          <InteractionTimeline
            interactions={activities}
            onAddInteraction={async (data) => {
              await addActivity(data);
            }}
            showAddForm={true}
            isLoading={isLoadingActivities}
          />
        </div>
      )}

      {/* Tab: Notes */}
      {activeTab === "notes" && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-gray-800 rounded-xl p-6 border border-gray-200 dark:border-gray-700">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Add Note</h3>
            <textarea
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Type a note about this deal..."
              className="input-field w-full h-24 mb-3"
            />
            <button
              onClick={handleAddNote}
              disabled={!noteText.trim()}
              className="btn-primary text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              <PencilIcon className="w-4 h-4" />
              Add Note
            </button>
          </div>

          {/* Existing notes from activity feed */}
          <div className="space-y-3">
            {activities
              .filter((a) => a.interaction_type === "note")
              .map((note) => (
                <div
                  key={note.id}
                  className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700"
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      {note.logged_by_name || "System"}
                    </span>
                    <span className="text-xs text-gray-500">
                      {new Date(note.created_at).toLocaleString()}
                    </span>
                  </div>
                  {note.subject && (
                    <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      {note.subject}
                    </p>
                  )}
                  <p className="text-sm text-gray-600 dark:text-gray-400 whitespace-pre-wrap">
                    {note.content}
                  </p>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
