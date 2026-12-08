import supabase from "../supabase";
import { readResult, type Readable } from "../lib/readable";
import { invokeThrow } from "../utils/invokeError";
import type { UwFitSnapshot } from "@/lib/underwritingFit";
import { mustWrite } from "../supabase/writes";

// AI "Internal Underwriter" (Phase 1). Reads a deal's bank-statement PDFs with
// Claude and returns an affordability + risk read. The heavy lifting lives in
// the `underwrite-deal` edge function; this module is a thin typed client over
// the `deal_underwriting` (versioned results) and `underwriting_settings`
// (singleton knobs) tables.

// ── Result shapes (match the exact jsonb keys the edge function writes) ───────

export type RiskRating = "low" | "medium" | "high";
export type AffordabilityRating = "strong" | "adequate" | "tight" | "unaffordable";
export type FlagSeverity = "info" | "warn" | "critical";

export interface UWFlag {
  code: string;
  severity: FlagSeverity;
  message: string;
}

// One chronologically-ordered row of the explicit per-month metrics table.
export interface UWPerMonth {
  month: string | null;
  deposit_count: number | null;   // count of TRUE (non-padding) deposits
  true_deposits: number;          // deposits − padding, in dollars
  ending_balance: number | null;
  average_daily_balance: number | null;
  negative_days: number;
  // Cash-stress + revenue-quality + holdback (additive — older runs lack these).
  nsf_count?: number;
  overdraft_fees?: number;
  revenue_card?: number;             // verifiable card-settlement credits
  revenue_cash_check?: number;       // cash / branch / check deposits
  revenue_transfer_other?: number;   // transfers + unlabeled credits
  avg_daily_deposits?: number;
  mca_daily_debit?: number | null;   // this month's MCA daily remittance
  holdback_pct?: number | null;      // mca_daily_debit ÷ avg_daily_deposits (>100% = stress)
  // Evidence source for this month — 📄 uploaded statement PDF vs 🏦 connected bank
  // feed (Plaid, higher trust). Additive; older runs lack it (render as statement).
  source?: "statement_pdf" | "plaid";
}

// First-class affordability block: max sustainable DAILY vs WEEKLY payment, each
// converted to an advance size, netted of existing debits, compared to the ask.
// `null` conservative means there was no owner-payroll sensitivity to model.
export interface UWAffordability {
  max_payment_pct_of_revenue: number;
  balance_buffer_pct: number;
  factor_rate: number;
  term_daily_biz_days: number;
  term_weekly_weeks: number;
  monthly_revenue_basis: number;
  existing_daily_debit: number;
  existing_monthly_debt_service: number;
  balance_basis: number | null;
  max_daily_payment: number;
  max_weekly_payment: number;
  max_advance_daily: number;
  max_advance_weekly: number;
  binding_constraint_daily: "revenue" | "balance";
  binding_constraint_weekly: "revenue" | "balance";
  amount_requested: number | null;
  required_daily_payment: number | null;
  required_weekly_payment: number | null;
  affordable_daily: boolean | null;
  affordable_weekly: boolean | null;
  conservative: {
    monthly_revenue_basis: number;
    max_daily_payment: number;
    max_weekly_payment: number;
    max_advance_daily: number;
    max_advance_weekly: number;
    affordable_daily: boolean | null;
    affordable_weekly: boolean | null;
  } | null;
}

// What-if scenario: the daily-remit affordability recomputed under a different
// revenue basis and/or existing-debt assumption. `affordable_vs_ask.status`
// drives the green/amber/red chip; `delta` is max advance minus the ask.
export interface UWScenario {
  key: "as_is" | "revenue_all_real" | "debt_restructured" | "both" | string;
  label: string;
  capacity_per_day: number;
  max_affordable_advance: number;
  binding_constraint?: "revenue" | "balance";
  affordable_vs_ask: { status: "green" | "amber" | "red" | "na"; delta: number | null };
  note: string;
}

// Paths to revenue — the deterministic "how we make this deal work" options.
// Every run emits at least one; a bare decline is forbidden. Ranked (1 = best).
export interface UWPath {
  rank: number;
  key: "counter_as_is" | "counter_full_revenue" | "restructure_vcf" | "refi_consolidation"
    | "micro_mca" | "product_switch" | "nurture_trigger" | string;
  label: string;
  action: string;       // the exact in-app next step
  expected_note: string;
}

// One row of the per-document extraction ledger — a SOURCE bank-statement file and
// its final disposition. Makes coverage verifiable: an errored or deduplicated file
// is recorded explicitly, never silently dropped.
export interface UWDocumentLedgerRow {
  filename: string;
  status: "analyzed" | "duplicate" | "error" | "cross_check";
  month: string | null;
  account_last4: string | null;
  detail: string;
  // Provenance — 📄 statement PDF vs 🏦 bank feed (Plaid). Additive (older rows lack it).
  source?: "statement_pdf" | "plaid";
}

// One PDF-vs-bank-feed deposit reconciliation for an overlapping month. `fraud` is
// true when the uploaded statement reports materially MORE deposits than the
// unfalsifiable bank feed — a possible doctored statement.
export interface UWCrossCheck {
  month: string;
  pdf_deposits: number;
  plaid_deposits: number;
  pct_diff: number;
  fraud: boolean;
}

// Data provenance for a run: which months are bank-feed-verified vs PDF-extracted,
// and the cross-check results. Additive — older runs lack it entirely.
export interface UWProvenance {
  institution: string | null;
  bank_feed_months: string[];
  statement_pdf_months: string[];
  cross_checks: UWCrossCheck[];
}

// A currently-open MCA position, anchored to the latest statement month.
export interface UWPosition {
  funder: string;
  cadence: string;        // 'daily' | 'weekly' | 'monthly' | 'unknown'
  amount: number;         // the recurring remittance amount
  daily_amount: number;   // normalized per-business-day burden
  class: string;          // always 'mca' for active positions
  occurrences_latest?: number; // times it debited in the latest month
}

// A one-off / stepped-up debit EXCLUDED from the daily position count (e.g. Nav's
// lone $150 beside its $540/day stream; Dedicated's $500/wk → $1,175.08 catch-up).
export interface UWPositionAnomaly {
  funder: string;
  class: string;
  amount: number;
  note: string;
}

// One row of the position timeline — every recurring debitor across all months.
export interface UWTimelineRow {
  funder: string;
  class: string;          // mca | sba_loan | equipment_lease | consumer_finance | vendor_other
  cadence: string;
  amount: number;         // representative (last-month max) amount
  first_seen_month: string;
  last_seen_month: string;
  status: "active" | "paid_off";
  change_event: string | null; // e.g. "increased from $273 to $353 (renewal / step-up)"
}

// Estimated remaining balance for one active MCA position (ranged; payoff letters
// required to confirm).
export interface UWRemainingPosition {
  funder: string;
  cadence: string;
  daily_amount: number;
  payments_to_date: number;
  occurrences: number;
  remaining_low: number;   // shortest assumed term (60 biz days)
  remaining_mid: number;   // 80 biz days
  remaining_high: number;  // 100 biz days
}

// One consolidation term option in the refi feasibility block.
export interface UWRefiTerm {
  months: number;
  monthly_payment: number;
  pct_of_normal_revenue: number | null;
  pct_of_worst_month: number | null;
  verdict: "viable" | "tight" | "not_viable";
}

// Refi / consolidation feasibility: roll the estimated outstanding into one payment.
export interface UWRefi {
  est_outstanding_low: number;
  est_outstanding_mid: number;
  est_outstanding_high: number;
  factor: number;
  payback_mid: number;
  normal_season_revenue: number;
  worst_month_revenue: number;
  terms: UWRefiTerm[];
  feasible: boolean;
  verdict: string;
  caveat: string;
}

// One month of stacking velocity — MCA positions added vs retired.
export interface UWVelocityRow {
  month: string;
  added: number;
  ended: number;
}
// An MCA position that was being repaid in an earlier month but is gone from the
// latest (paid off / ended — a positive paydown signal).
export interface UWEndedPosition {
  funder: string;
  last_seen_month: string;
  class: string;
}
// A non-MCA fixed obligation (SBA/term loan, equipment lease, consumer finance) —
// cash-flow context, NOT counted toward MCA stacking.
export interface UWOtherObligation {
  funder: string;
  class: "sba_loan" | "equipment_lease" | "consumer_finance" | string;
  cadence: string;
  amount: number;
  monthly: number;
}

// ── Merchant profile + deterministic funder shortlist ────────────────────────
// Written by underwrite-deal onto metrics.profile. ADDITIVE — every run stored
// before the profiler shipped has no `profile` key at all, so every field here
// is optional and every consumer must null-guard.
export type PaperTier = "A" | "B" | "C" | "D";
export type SizeBucket = "micro" | "small_mid" | "mid_large" | "jumbo";

export interface UWRecommendedFunder {
  lender_id: string;
  company_name: string;
  relationship: string | null;
  consolidation_type: string | null;
  /** Semicolon-joined match reasons, straight from the scorer. */
  why_matched: string;
  score: number;
  /** Criteria the funder publishes that the merchant record can't answer yet. */
  unverified?: string[];
  /**
   * Loud warning: the state question could not be settled on one side or the other —
   * either this funder restricts states and the merchant's state could not be
   * confirmed, or the funder's own footprint was never verified. Additive — older
   * rows lack it.
   */
  state_verify?: string | null;
  /** Which side is unverified: "merchant" state or funder "coverage". Additive. */
  state_verify_kind?: "merchant" | "coverage" | null;
}

/** A funder in the right lane that failed ONE published criterion (near-miss). */
export interface UWExcludedFunder {
  lender_id: string;
  company_name: string;
  /** The gate it failed, e.g. "merchant has 3 position(s), max 2". */
  reason: string;
  /** Hard-excluded BECAUSE of detected collection activity (additive; older rows lack it). */
  collections_exclusion?: true;
  /** Still submittable but ranked down (additive; older rows lack it). */
  deprioritized?: true;
}

// ── Collection activity — collections / garnishment / tax levy / judgment ────
// Additive: runs stored before the detector shipped have no collection_activity
// key at all, so every read must be null-guarded.
// 'debt_settlement' = a debit into a debt-settlement / restructuring program through
// its escrow servicer (RAM Payment, Global Holdings, …). Additive: runs stored before
// the settlement detector shipped never carry it, so nothing may switch exhaustively
// on this union without a default.
export type UWCollectionType = "collections" | "garnishment" | "tax_levy" | "judgment" | "debt_settlement";
export type UWConfidence = "high" | "medium" | "low";

export interface UWCollectionItem {
  date: string | null;
  desc: string;
  amount: number;
  type: UWCollectionType;
  month: string | null;
  confidence: UWConfidence;
  source: "ai" | "keyword";
}

/** A debt-settlement / restructuring servicer found on the statements. */
export interface UWSettlementServicer {
  /** The servicer, e.g. "RAM Payment / Reliant". */
  servicer: string;
  /** The statement descriptor, verbatim. */
  desc: string;
  funder: string | null;
  amount: number;
  occurrences: number;
  month: string | null;
  /** 'high' = verified escrow processor; 'medium' = name match only, read as POSSIBLE. */
  confidence: UWConfidence;
  reason: string;
}

/** Secondary signal only — existing financed positions/liens, NOT collection activity. */
export interface UWUccCorroboration {
  matched: boolean;
  business_name: string | null;
  filings: number;
  secured_parties: string[];
  note: string;
}

export interface UWCollectionActivity {
  detected: boolean;
  confidence: UWConfidence;
  types: UWCollectionType[];
  items: UWCollectionItem[];
  /** Average flagged items per analyzed month. */
  monthly_count: number;
  months_with_activity: number;
  total_amount: number;
  note: string;
  ucc_corroboration: UWUccCorroboration | null;
  /** Settlement servicers found on the statements — present even when `detected` is
   *  false (a lone medium name match is a POSSIBLE read, not a verdict).
   *  Additive; older persisted runs lack it. */
  settlement_servicers?: UWSettlementServicer[];
  /** Coverage, so "not found" is never read as "none exists". Additive. */
  months_read?: number;
  documents_unreadable?: number;

}

/** Merchant side of the criteria gate — what the shortlist was matched against. */
export interface UWMerchantSignals {
  positions: number;
  industry: string | null;
  state: string | null;
  /** Where `state` was derived from (additive; older rows lack these). */
  state_source?: string | null;
  state_confidence?: "high" | "medium" | "low" | null;
  state_conflict?: string | null;
  fico_low: number | null;
  time_in_business_months: number | null;
  true_monthly_revenue: number | null;
  default_flag: boolean;
  default_basis: string[];
}

export interface UWProfile {
  paper_tier: PaperTier;
  /** Deterministic ceiling the AI call is clamped to (tier is the WORSE of the two). */
  paper_tier_ceiling?: PaperTier;
  paper_tier_ceiling_because?: string[];
  paper_tier_ai?: PaperTier | null;
  paper_tier_basis?: "fico_and_cashflow" | "cashflow_inferred";
  fico_low?: number | null;
  size_bucket?: SizeBucket;
  /** Human sentence explaining what the size bucket was measured against. */
  size_basis?: string;
  size_basis_amount?: number;
  positions?: number;
  consolidation_candidate?: boolean;
  debt_relief_candidate?: boolean;
  product_signals?: string[];
  fast_track?: boolean;
  profile_reason?: string;
  /** Ranked top 5, matched in code against lenders.category (never AI-named). */
  recommended_funders?: UWRecommendedFunder[];
  recommended_funders_note?: string | null;
  /** Near-misses with the gate each one failed (older rows have none). */
  excluded_note?: UWExcludedFunder[];
  merchant_signals?: UWMerchantSignals;
  /** Mirrors metrics.collection_activity.detected (additive; older rows lack it). */
  has_collection_activity?: boolean;
  collection_activity_summary?: string | null;
  /**
   * Merchant state as DERIVED by the underwriter (customer record → application →
   * zip → bank-statement address → phone area code), with where it came from.
   * Additive — older rows lack these keys entirely.
   */
  merchant_state?: string | null;
  merchant_state_source?: string | null;
  merchant_state_confidence?: "high" | "medium" | "low" | null;
  merchant_state_written_back?: boolean;
  /** Two different states across the statement address blocks, if they disagreed. */
  merchant_state_conflict?: string | null;
}

export interface UWMetrics {
  /**
   * The three added lenses (2026-10-01) — consolidation, term loan, and how a
   * funder's desk will read the file. ADDITIVE: every run stored before that date
   * has no `lenses` key at all, and any individual lens can be null when the judge
   * had nothing to say, so every read must null-check. A null is NOT "no issue" —
   * it means the model did not answer, which is why the UI says so explicitly
   * rather than rendering an empty panel.
   */
  lenses?: {
    consolidation_read?: string | null;
    term_loan_read?: string | null;
    funder_view?: string | null;
  };
  /**
   * Code-computed consolidation economics (both halves of the trade: the monthly
   * relief AND the factor premium). `applicable: false` is a real, earned answer
   * (no positions / no estimable balance), not missing data.
   */
  consolidation_analysis?: {
    applicable?: boolean;
    reason?: string;
    verdict?: string;
    est_outstanding_mid?: number;
    total_payback?: number;
    premium_vs_paying_as_is?: number;
    premium_pct?: number | null;
    current_monthly_remittance?: number;
    consolidated_term_months?: number | null;
    consolidated_monthly_payment?: number | null;
    monthly_relief?: number | null;
    monthly_relief_pct_of_revenue?: number | null;
    tradeoff?: string;
    mechanism_note?: string;
    caveat?: string;
  };
  /** Live desk COUNTS by product (never names). `status: "unreadable"` means the
   *  lenders table could not be read — never render that as zero desks. */
  network_capability?: {
    /** "read_ok" = the counts below are real. ANYTHING ELSE means the lenders
     *  table could not be read, and the counts must NOT render as zero desks —
     *  "we have no SBA desks" and "we could not check" send a closer to opposite
     *  conclusions. */
    status?: string;
    live_funders_total?: number;
    live_term_loan_desks?: number;
    live_true_consolidation_desks?: number;
    live_reverse_consolidation_desks?: number;
    // Present in the stored payload and missing from this type until 2026-10-01,
    // so the UI could not show them even though every run carries them.
    live_loc_desks?: number;
    live_sba_desks?: number;
    live_factoring_desks?: number;
    /** Asset-backed (2026-12-06). Absent on runs before underwrite-deal carried it. */
    live_asset_backed_desks?: number;
  };
  reported_avg_monthly_revenue: number;
  true_avg_monthly_revenue: number;
  revenue_quality_pct: number;
  padding_total: number;
  padding_by_category: Record<string, number>;
  // The edge function writes this as a PLAIN number[] (one value per statement,
  // same order as per_statement); older assumptions of {month, net_retained}
  // objects are tolerated for safety. Month labels come from per_statement.
  net_retained_by_month: (number | { month?: string; net_retained?: number })[];
  avg_net_retained: number;
  avg_daily_balance: number;
  min_balance: number;
  negative_days: number;
  nsf_total: number;
  est_open_positions: number;
  existing_daily_debit: number;
  debt_service_pct: number;
  safe_daily_debit_capacity: number;
  // Latest-month-anchored positions (additive — older runs lack these). active =
  // open MCA advances in the newest month; ended = paid off since; other = non-MCA
  // fixed debts (context only). existing_daily_debit / debt_service_pct / the
  // affordability math are now computed from ACTIVE positions only.
  latest_statement_month?: string | null;
  active_positions?: UWPosition[];
  ended_positions?: UWEndedPosition[];
  other_obligations?: UWOtherObligation[];
  other_obligations_monthly?: number;
  // Position intelligence (all additive — older runs lack these, render conditionally).
  position_anomalies?: UWPositionAnomaly[];
  position_timeline?: UWTimelineRow[];
  remaining_by_position?: UWRemainingPosition[];
  est_outstanding_low?: number;
  est_outstanding_mid?: number;
  est_outstanding_high?: number;
  refi?: UWRefi;
  stacking_velocity?: UWVelocityRow[];
  stacking_velocity_narrative?: string;
  overdraft_fees_total?: number;
  normal_season_avg_monthly_revenue?: number;
  worst_month_revenue?: number;
  latest_month_is_partial?: boolean;
  max_affordable_advance: number;
  amount_requested: number;
  /**
   * ⚠ NULLABLE SINCE 2026-10-01, and null does NOT mean "flat".
   *
   * It is gated to >=6 months with no anomalous month, because the direction was
   * flipping between runs on identical statements. Null means "not enough months
   * to claim a direction" — a surface that renders it as "flat", "—" or a blank
   * cell is asserting stability we explicitly refused to assert.
   */
  revenue_trend: "up" | "flat" | "down" | null;
  /**
   * THE DEFENSIBLE FLOOR, beside `true_avg_monthly_revenue`. It strips
   * `questionable_revenue_monthly` — credits whose source we cannot stand behind
   * to a funder — and applies `owner_payroll_treatment`. On 76 of 187 stored runs
   * it is materially (>5%) below the true figure, so the gap is the norm and not
   * an edge case.
   */
  conservative_avg_monthly_revenue?: number;
  /** `max_affordable_advance` recomputed off the conservative revenue. */
  conservative_max_affordable_advance?: number;
  /**
   * THE KEY THAT MAKES THE OTHER FOUR LEGIBLE. The stored policy actually applied
   * to owner payroll: "count" (left in revenue), "flag_and_discount" (left in the
   * true figure, removed from the conservative one) or "exclude" (out of both).
   * Without it a reader cannot tell whether a discount was APPLIED or merely
   * FLAGGED, which are different numbers and a different conversation with a
   * funder.
   */
  owner_payroll_treatment?: string;
  /** Monthly dollars of revenue we would not stand behind to a funder. */
  questionable_revenue_monthly?: number;
  /**
   * Descriptor → monthly dollars. The breakdown is the point: it is what shows at
   * a glance that a $24,000 wire from an oil-and-gas consultancy had been stripped
   * from a drilling-fluids company, or that a whole "revenue" line is one
   * third-party payroll ACH. An aggregate alone cannot be argued with.
   */
  questionable_revenue_by_source?: Record<string, number>;
  /**
   * The SAME questionable revenue, grouped by payer (2026-10-01). Supersedes
   * `questionable_revenue_by_source` for display and does not replace it — 105
   * stored runs carry only the flat map, so both shapes must render.
   *
   * Why it exists: on MF-2026-0013 one payer appeared as FOUR descriptor variants
   * ("YOUR HEALTH QUOT", "YOUR HEALTH QUOTES (PAYROLL ACH)", …) totalling
   * $60,123. Rendered flat, that reads as four sources — which understates
   * concentration, and concentration is the only thing the list is for. A funder
   * stripping that payer strips all of it, not a quarter of it.
   *
   * Group on `payer_key`, head the group with `label` (the fullest raw variant),
   * and print `descriptors` so a human can match the text against the statement
   * by eye. The server merges on a >=8-char prefix after stripping parentheticals
   * — deliberately cautious, because OVER-merging inflates apparent concentration
   * and is just as misleading as splitting ("AMERICAN" would swallow both AMERICAN
   * EXPRESS and AMERICAN NATIONAL). If two payers should be one, send the
   * descriptors to the engine owner; do NOT re-group on a looser key in the view.
   */
  questionable_revenue_by_payer?: {
    payer_key: string;
    label: string;
    /** Over the months read — NOT monthly. See `questionable_revenue_basis_months`. */
    total: number;
    /** `total / basis`, computed server-side. NULL — never 0 — when there is no
     *  basis to divide by. A monthly we cannot compute must not render as $0/mo. */
    monthly: number | null;
    descriptors?: { descriptor: string; total: number }[];
  }[];
  /** The divisor behind every `monthly` above. */
  questionable_revenue_basis_months?: number;
  /** What the `total` figures are measured over, in the server's own words
   *  (e.g. "total_over_months_read") — so the UI's wording follows the basis
   *  instead of hardcoding an assumption about it. */
  questionable_revenue_by_source_basis?: string;
  deposit_concentration_pct: number;
  statements_analyzed: number;
  months_covered: number;
  // Additive (older runs won't have these — render conditionally).
  per_month?: UWPerMonth[];
  affordability?: UWAffordability;
  // What-if scenarios + a one-line derived verdict (additive — older runs lack them).
  scenarios?: UWScenario[];
  scenarios_verdict?: string;
  // Paths to revenue (the product) + the reframed play verdict (additive).
  paths?: UWPath[];
  paths_verdict?: string;
  // Per-document extraction ledger — verifiable coverage (additive; older runs lack it).
  document_ledger?: UWDocumentLedgerRow[];
  // Whether owner-supplied context was factored into this run (drives the chip).
  owner_context_used?: boolean;
  // Data provenance — bank-feed (Plaid) vs statement-PDF months + cross-checks.
  // Additive; older runs lack it and the provenance UI hides.
  provenance?: UWProvenance;
  // Merchant profile + the deal→funder shortlist (additive; older runs lack it).
  profile?: UWProfile;
  // Collections / garnishment / tax levy / judgment sweep (additive; older runs lack it).
  collection_activity?: UWCollectionActivity;
}

export interface UWPerStatement {
  month: string;
  opening_balance: number;
  closing_balance: number;
  total_deposits: number;
  total_withdrawals: number;
  avg_daily_balance: number;
  min_balance: number;
  negative_days: number;
  nsf_count: number;
  deposit_count?: number | null;
  deposits: unknown[];
  padding_deposits: unknown[];
  mca_debits: unknown[];
  _filename: string;
}

export interface DealUnderwriting {
  id: string;
  deal_id: string;
  version: number;
  run_mode: string | null;
  docs_hash: string | null;
  per_statement: UWPerStatement[] | null;
  metrics: Partial<UWMetrics> | null;
  flags: UWFlag[] | null;
  risk_rating: RiskRating | null;
  affordability_rating: AffordabilityRating | null;
  ai_narrative: string | null;
  /**
   * Funder-facing cover note, pasteable as-is. NULL on runs written before
   * 2026-10-01, and NULL when the writer failed or its output was rejected by the
   * compliance scan — never an empty string, so the UI can tell "not generated"
   * from "generated and empty" and never shows a blank box a closer might send.
   */
  submission_paragraph: string | null;
  /** The code-computed facts the paragraph was written from, so a human can check
   *  it invented nothing. Additive/nullable. */
  submission_facts: Record<string, unknown> | null;
  settings_snapshot: Record<string, unknown> | null;
  /**
   * Product Fit for THIS run — every product line checked, a recommendation and
   * a "to check" list, computed once by underwrite-deal (src/lib/underwritingFit.ts).
   * NULL on runs written before 2026-12-07 that were not backfilled. Read it; never
   * recompute it on render.
   */
  product_fit?: UwFitSnapshot | null;
  extraction_model: string | null;
  judge_model: string | null;
  created_at: string;
  created_by: string | null;
}

// ── Settings shape ───────────────────────────────────────────────────────────

export interface UnderwritingSettings {
  id: string;
  padding_categories: Record<string, boolean>;
  revenue_quality_flag_pct: number | null;
  holdback_ceiling_pct: number | null;
  nsf_monthly_cap: number | null;
  negative_days_flag: number | null;
  debt_service_flag_pct: number | null;
  min_avg_daily_balance: number | null;
  // First-class affordability knobs (20260710 migration).
  max_payment_pct_of_revenue: number | null;
  balance_buffer_pct: number | null;
  affordability_factor_rate: number | null;
  term_daily_biz_days: number | null;
  term_weekly_weeks: number | null;
  extraction_model: string | null;
  judge_model: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

// ── Reads ────────────────────────────────────────────────────────────────────

// All underwriting runs for a deal, newest version first.
export async function getUnderwritingHistory(dealId: string): Promise<DealUnderwriting[]> {
  const { data, error } = await supabase
    .from("deal_underwriting")
    .select("*")
    .eq("deal_id", dealId)
    .order("version", { ascending: false });
  if (error) throw error;
  return (data ?? []) as DealUnderwriting[];
}

// ── STUCK ATTEMPTS ───────────────────────────────────────────────────────────
// An underwriting run that the gateway killed leaves a row in
// `deal_underwriting_attempts` that was opened before extraction and never
// resolved. Nothing else records it: a 504 IDLE_TIMEOUT dies inside the
// extraction pool, before the engine's own failed-run guard can refuse, so there
// is no `deal_underwriting` row and no activity_log entry. Measured on
// MF-2026-0086 (21 unique byte-sets): 0 and 0.
//
// A ledger nobody reads is the same blind spot one layer out, which is why this
// is surfaced on the panel rather than left to a SQL query. It matters MOST on a
// deal with no successful run at all, because that deal renders "No AI
// underwriting yet" — which reads as "nobody has tried" when in fact three
// attempts were silently killed.

/** The gateway's idle limit. An attempt still open past this did not merely run
 *  long — the worker was killed and will never report. 150s is the limit itself;
 *  the extra 30s keeps a genuinely in-flight run from being called stuck. */
export const ATTEMPT_STUCK_SECONDS = 180;

export interface StuckAttempt {
  id: string;
  started_at: string;
  run_mode: string | null;
  bank_doc_count: number | null;
  unique_byte_sets: number | null;
}

/**
 * Attempts that started and never reported. Returns a `Readable` on purpose: a
 * failed read must NOT render as "none stuck" — that would be the same defect
 * this exists to expose, one level up.
 */
export async function getStuckUnderwritingAttempts(
  dealId: string,
): Promise<Readable<StuckAttempt[]>> {
  const cutoff = new Date(Date.now() - ATTEMPT_STUCK_SECONDS * 1000).toISOString();
  const res = await supabase
    .from("deal_underwriting_attempts")
    .select("id, started_at, run_mode, bank_doc_count, unique_byte_sets")
    .eq("deal_id", dealId)
    .is("finished_at", null)
    .lt("started_at", cutoff)
    .order("started_at", { ascending: false });
  return readResult<StuckAttempt[]>(
    res as { data: StuckAttempt[] | null; error: { message: string } | null },
    [],
  );
}

// The latest run for a deal (null if never underwritten).
export async function getLatestUnderwriting(dealId: string): Promise<DealUnderwriting | null> {
  const rows = await getUnderwritingHistory(dealId);
  return rows[0] ?? null;
}

// ── Run (edge function) ──────────────────────────────────────────────────────

// Kick off Claude on the deal's statements. mode:"manual" always re-runs.
// Takes ~40-60s. Returns the created result row.
export async function runUnderwriting(
  dealId: string,
  mode: "manual" | "auto" = "manual",
): Promise<DealUnderwriting> {
  const { data, error } = await supabase.functions.invoke("underwrite-deal", {
    body: { dealId, mode },
  });
  // Surface the SERVER's message ("No bank statements on file for this deal yet.")
  // instead of supabase-js's generic "Edge Function returned a non-2xx status code".
  if (error) await invokeThrow(error);
  if ((data as { error?: string })?.error) throw new Error((data as { error: string }).error);
  return data as DealUnderwriting;
}

// Fire-and-forget auto-run after an app-side bank_statement upload. Never throws
// and never blocks the UI — the GHL-side auto-run already exists server-side.
export function autoUnderwriteDeal(dealId: string): void {
  supabase.functions
    .invoke("underwrite-deal", { body: { dealId, mode: "auto" } })
    .catch(() => {});
}

// A bank statement is uploaded against a *customer*, but underwriting keys off a
// *deal*. Resolve the customer's most recent deal and auto-run against it. Fully
// fire-and-forget: swallows every error so an upload UI never blocks or throws.
export function autoUnderwriteForCustomer(customerId: string): void {
  supabase
    .from("deals")
    .select("id")
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
    .then(({ data }) => {
      if (data?.id) autoUnderwriteDeal(data.id);
    })
    .then(undefined, () => {});
}

// ── Owner context (deal-level free text for the underwriter) ──────────────────

// Read the broker's saved context note for a deal (empty string if none).
export async function getUnderwritingContext(dealId: string): Promise<string> {
  const { data, error } = await supabase
    .from("deals")
    .select("underwriting_context")
    .eq("id", dealId)
    .maybeSingle();
  if (error) throw error;
  return ((data?.underwriting_context as string | null) ?? "");
}

/**
 * Save (or clear) the broker's context note for a deal. Empty string persists null.
 *
 * `mustWrite`, not a bare `.update()`. This was a bare update whose only check was
 * `if (error) throw` — and an RLS-refused update is NOT an error: it returns no
 * error and zero rows. ContextEditor then flipped to "Saved ✓" over a note that
 * was never written, which is the owner's rule ("if it says an application is sent
 * — that should be valid! and validated") applied to a different claim.
 *
 * It matters more now than when it was written: the panel is mounted on five more
 * surfaces, and `canEdit` is true for processors. Processors are permitted
 * (`processor_update_all_deals`), so the happy path is unchanged — but a caller
 * who is not gets a thrown error instead of a false tick. `mustWrite` throws on
 * zero rows, which is the whole point.
 */
export async function saveUnderwritingContext(dealId: string, text: string): Promise<void> {
  const trimmed = text.trim();
  await mustWrite(
    "save underwriting context",
    supabase
      .from("deals")
      .update({ underwriting_context: trimmed.length ? trimmed : null })
      .eq("id", dealId),
  );
}

// ── Settings ─────────────────────────────────────────────────────────────────

/**
 * ⚠ TWO TRAPS ON THIS TABLE. Read both before you render anything from it.
 *
 * ① A ZERO HERE IS USUALLY A PERMISSION BOUNDARY, NOT AN EMPTY TABLE.
 *    `uw_settings_select` is `is_admin_or_super(auth.uid())`. Verified 2026-10-01
 *    by querying as a processor (role=closer + closers.is_processor): she sees
 *    0 rows; the service role sees 1. So for every closer, setter and processor
 *    in the app this read returns nothing, and the row IS there.
 *
 *    It does not bite today because AIUnderwritingPanel never calls this — only
 *    the super-admin settings page does, and the edge function reads the table
 *    server-side under the service role. It WILL bite whoever adds a "which
 *    model judged this?" or "what factor rate did we assume?" line to a
 *    staff-facing surface: they will get a clean empty read and draw a blank
 *    where the honest render is "you are not permitted to see this".
 *    `settings_snapshot` on each `deal_underwriting` row is the staff-safe
 *    source for what a given RUN actually used — prefer it.
 *
 * ② `updated_at` ON THIS TABLE IS NOT A CHANGE RECORD.
 *    It read 2026-07-25 on 2026-10-01, on a row that had been written that same
 *    day. Nothing maintains it. Do not order by it, do not show it as "last
 *    changed", and do not use it to decide whether settings are stale — it is
 *    the same defect as the `opened_at` column that was never written and still
 *    printed "not opened" on every funder submission.
 */
export async function getUnderwritingSettings(): Promise<UnderwritingSettings | null> {
  const { data, error } = await supabase
    .from("underwriting_settings")
    .select("*")
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as UnderwritingSettings) ?? null;
}

export async function saveUnderwritingSettings(
  id: string,
  patch: Partial<Omit<UnderwritingSettings, "id">>,
): Promise<UnderwritingSettings> {
  const { data: auth } = await supabase.auth.getUser();
  // `uw_settings_update` is super-admin only, so a refused write here is a real
  // possibility rather than a theoretical one. mustWrite turns the zero-row case
  // into a thrown error instead of letting the settings page redraw as though it
  // had saved. (NB: this function writes `updated_at` itself — nothing else does,
  // which is why the column is stale on the stored row. See the trap note above.)
  const rows = await mustWrite<UnderwritingSettings>(
    "save underwriting settings",
    supabase
      .from("underwriting_settings")
      .update({ ...patch, updated_at: new Date().toISOString(), updated_by: auth.user?.id ?? null })
      .eq("id", id)
      .select("*"),
  );
  return rows[0];
}
