// Commission & Financial Engine Types

export type PaymentStatus = 'pending' | 'approved' | 'on_hold' | 'funder_paid' | 'closer_paid' | 'completed' | 'clawback';
export type CloserStatus = 'active' | 'inactive' | 'terminated';
export type SubISOStatus = 'pending' | 'active' | 'suspended' | 'terminated';
export type CommissionLeadSource = 'company' | 'self_generated' | 'sub_iso' | 'renewal';

/**
 * THE ONE AUTHORITATIVE DEFINITION of which `deals.lead_source` values are
 * self-generated. Everything not listed here is a COMPANY-provided lead.
 *
 * Why this exists: there used to be three classifiers that disagreed. The display
 * path (splitForDeal) treated `referral` as self-gen (65%), while BOTH funded-payout
 * paths (dealService + the ghl-webhook mirror) tested /self/i, which `referral` does
 * not match — so they paid company (30%). A closer saw ~2.2x the money they were
 * actually going to be paid. See IMPORTANT_TODO #2.
 *
 * Why `referral` is a COMPANY lead: Schedule A defines a Self-Generated Lead as one
 * the Contractor "sources independently at Contractor's own cost and effort, with no
 * Company lead spend." A referral comes from the COMPANY's referral-partner program
 * (the company pays the partner), so the company bore the acquisition cost. It is a
 * company lead and pays the company-lead split.
 *
 * The regex was also fragile — /self/i would match any future lead_source merely
 * CONTAINING "self". This is an explicit allow-list instead.
 *
 * KEEP IN SYNC with the Deno copy in supabase/functions/ghl-webhook/index.ts
 * (the funded-deal mirror), which cannot import from src/.
 */
export const SELF_GEN_LEAD_SOURCES: readonly string[] = ['self_generated', 'self_gen', 'selfgen'];

/** Resolve a deal to the commission lead-source bucket that decides its split. */
export function resolveCommissionLeadSource(
  opts: { isRenewal?: boolean | null; leadSource?: string | null },
): Exclude<CommissionLeadSource, 'sub_iso'> {
  if (opts.isRenewal) return 'renewal';
  const src = (opts.leadSource ?? '').trim().toLowerCase();
  return SELF_GEN_LEAD_SOURCES.includes(src) ? 'self_generated' : 'company';
}

// Market type is defined in deals.ts — re-export for commission domain consumers
export type { Market } from './deals';
import type { Market } from './deals';

export const MARKET_LABELS: Record<Market, string> = {
  indianapolis: 'Indianapolis, IN',
  phoenix: 'Phoenix/Scottsdale, AZ',
  columbus: 'Columbus/Cincinnati, OH',
  dc: 'Washington DC/NoVA',
  sacramento: 'Sacramento, CA',
  south_florida: 'South Florida',
};

export const PAYMENT_STATUS_CONFIG: Record<PaymentStatus, { label: string; color: string }> = {
  pending: { label: 'Pending', color: 'bg-yellow-100 text-yellow-800' },
  approved: { label: 'Approved', color: 'bg-indigo-100 text-indigo-800' },
  on_hold: { label: 'On Hold / Unpaid', color: 'bg-red-100 text-red-800' },
  funder_paid: { label: 'Funder Paid', color: 'bg-blue-100 text-blue-800' },
  closer_paid: { label: 'Closer Paid', color: 'bg-emerald-100 text-emerald-800' },
  completed: { label: 'Completed', color: 'bg-green-100 text-green-800' },
  clawback: { label: 'Clawback', color: 'bg-red-100 text-red-800' },
};

export const CLOSER_STATUS_CONFIG: Record<CloserStatus, { label: string; color: string }> = {
  active: { label: 'Active', color: 'bg-green-100 text-green-800' },
  inactive: { label: 'Inactive', color: 'bg-gray-100 text-gray-600' },
  terminated: { label: 'Terminated', color: 'bg-red-100 text-red-800' },
};

export const SUB_ISO_STATUS_CONFIG: Record<SubISOStatus, { label: string; color: string }> = {
  pending: { label: 'Pending', color: 'bg-yellow-100 text-yellow-800' },
  active: { label: 'Active', color: 'bg-green-100 text-green-800' },
  suspended: { label: 'Suspended', color: 'bg-orange-100 text-orange-800' },
  terminated: { label: 'Terminated', color: 'bg-red-100 text-red-800' },
};

// Default commission economics from CLAUDE.md.
// NEW_DEAL_POINTS / RENEWAL_POINTS are the FALLBACK ESTIMATE only — used when the deal's
// funder has no stored terms. Real terms come from commission_terms_for_deals() (see
// CommissionBasis below); anything shown from these two constants must read "est.".
export const COMMISSION_DEFAULTS = {
  AVERAGE_DEAL_SIZE: 50_000,
  NEW_DEAL_POINTS: 8,
  RENEWAL_POINTS: 6,
  COMPANY_LEAD_SPLIT: 35, // default; set per closer in Admin → Closers (owner, 2026-12-06)
  SELF_GEN_SPLIT: 65,
  RENEWAL_SPLIT: 30,
  SUB_ISO_OVERRIDE_POINTS: 2,
  SUB_ISO_KEEPS_POINTS: 6,
} as const;

/**
 * Where a commission figure came from. Mirrors commissions.commission_basis and the
 * `basis` column of the commission_terms_for_deals() RPC (the ONE resolver):
 *   actual                 — entered on the funder submission (or by an admin)
 *   funder_terms           — the funder's stored FIXED rate
 *   funder_range_estimate  — default points clamped into the funder's stored range
 *   default_estimate       — no funder terms on file: 8 new / 6 renewal
 *   spread_needs_actual    — funder pays a buy/sell spread (Bitty); actual not entered
 *   share_unknown          — funder pays a share of its own comp (1 West); amount unknown
 */
export type CommissionBasis =
  | 'actual'
  | 'funder_terms'
  | 'funder_range_estimate'
  | 'default_estimate'
  | 'spread_needs_actual'
  | 'share_unknown';

/** Bases with no number at all — the commission waits for a person to enter the actual. */
export const NEEDS_ACTUAL_BASES: readonly CommissionBasis[] = ['spread_needs_actual', 'share_unknown'];

/** Only these are real terms; everything else must be shown as an estimate. */
export function isEstimateBasis(basis: CommissionBasis | null | undefined): boolean {
  return basis !== 'actual' && basis !== 'funder_terms';
}

/** One row of commission_terms_for_deals(). */
export interface CommissionTerms {
  deal_id: string;
  lender_id: string | null;
  comp_model: 'points' | 'spread' | 'revenue_share';
  basis: CommissionBasis;
  /** null for spread/share bases with no actual entered. */
  points: number | null;
  /** The actual $ entered on the submission, when that is what was entered. */
  commission_amount: number | null;
  /** Funder's stored range — null for non-admin callers (money wall). */
  points_min: number | null;
  points_max: number | null;
  is_estimate: boolean;
  label: string;
}

/**
 * Expected GROSS commission "in play" on a deal — what MFunding would earn from
 * the funder if it funds at the requested amount. amount × points (8 new / 6 renewal).
 * Used to tag potential revenue on applications before anything is funded.
 * ESTIMATE ONLY — the funder is not known yet; label it "est." wherever it is shown.
 */
export function expectedCommissionInPlay(amountRequested: number | null | undefined, isRenewal = false): number {
  if (!amountRequested || amountRequested <= 0) return 0;
  const points = isRenewal ? COMMISSION_DEFAULTS.RENEWAL_POINTS : COMMISSION_DEFAULTS.NEW_DEAL_POINTS;
  return (amountRequested * points) / 100;
}

export interface Closer {
  id: string;
  user_id: string | null;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  company_lead_split: number;
  self_gen_split: number;
  renewal_split: number;
  renewals_enabled: boolean;
  draw_amount: number | null;
  draw_start_date: string | null;
  draw_end_date: string | null;
  status: CloserStatus;
  start_date: string | null;
  end_date: string | null;
  markets: Market[];
  max_leads_per_month: number;
  total_deals_funded: number;
  total_commission_earned: number;
  close_rate: number;
  agreement_signed_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface CloserFormData {
  first_name: string;
  last_name: string;
  email: string;
  phone?: string;
  company_lead_split: number;
  self_gen_split: number;
  renewal_split: number;
  renewals_enabled: boolean;
  draw_amount?: number | null;
  draw_start_date?: string | null;
  draw_end_date?: string | null;
  status: CloserStatus;
  start_date?: string | null;
  markets: Market[];
  max_leads_per_month: number;
  notes?: string;
}

export interface SubISO {
  id: string;
  user_id: string | null;
  company_name: string;
  contact_name: string;
  email: string;
  phone: string | null;
  override_points: number;
  platform_fee_monthly: number | null;
  agreement_start_date: string | null;
  agreement_end_date: string | null;
  status: SubISOStatus;
  ghl_sub_account_id: string | null;
  ghl_location_id: string | null;
  total_deals_submitted: number;
  total_deals_funded: number;
  total_commission_earned: number;
  total_override_earned: number;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

export interface SubISOFormData {
  company_name: string;
  contact_name: string;
  email: string;
  phone?: string;
  override_points: number;
  platform_fee_monthly?: number | null;
  agreement_start_date?: string | null;
  agreement_end_date?: string | null;
  status: SubISOStatus;
  notes?: string;
}

export interface Commission {
  id: string;
  deal_id: string;
  deal_submission_id: string | null;
  gross_commission: number;
  commission_points: number;
  closer_id: string | null;
  closer_split_percentage: number | null;
  closer_amount: number | null;
  company_amount: number | null;
  sub_iso_id: string | null;
  override_points: number | null;
  override_amount: number | null;
  manager_override_percentage: number | null;
  manager_override_amount: number | null;
  payment_status: PaymentStatus;
  funder_paid_at: string | null;
  closer_paid_at: string | null;
  approved_at: string | null;
  approved_by: string | null;
  hold_reason: string | null;
  clawback_amount: number;
  clawback_reason: string | null;
  notes: string | null;
  /** Where gross_commission came from; null on rows created before 2026-12-06. */
  commission_basis?: CommissionBasis | null;
  basis_label?: string | null;
  created_at: string;
  updated_at: string;
}

// Joined version with related data for display
export interface CommissionWithDetails extends Commission {
  closer?: Pick<Closer, 'first_name' | 'last_name'> | null;
  sub_iso?: Pick<SubISO, 'company_name'> | null;
  deal?: {
    deal_number: string | null;
    amount_funded: number | null;
    market: string | null;
    deal_type: string | null;
    customer_id: string | null;
  } | null;
}

export interface CommissionSummary {
  totalPending: number;
  totalFunderPaid: number;
  totalCloserPaid: number;
  totalCompleted: number;
  totalClawback: number;
  totalGrossCommission: number;
  totalCompanyRevenue: number;
  totalCloserPayouts: number;
  totalSubISOPayouts: number;
  commissionCount: number;
  thisMonthGross: number;
  thisMonthCompany: number;
}

export interface CommissionFilters {
  paymentStatus?: PaymentStatus;
  closerId?: string;
  subISOId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface CloserCommissionSummary {
  closer: Closer;
  totalDeals: number;
  totalFunded: number;
  closeRate: number;
  totalGrossCommission: number;
  totalCloserPayout: number;
  avgDealSize: number;
  thisMonthDeals: number;
  thisMonthCommission: number;
}

export interface MonthlyCommissionData {
  month: string;
  gross: number;
  company: number;
  closerPayouts: number;
  subISOPayouts: number;
}
