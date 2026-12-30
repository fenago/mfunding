// Campaign Scorecard — thin client over the `campaign_scorecard` RPC
// (migration 20261229a_campaign_scorecard.sql). Every number is computed in SQL
// from recorded events; this file only shapes it for the charts.
import supabase from "../supabase";
import { mustWrite } from "@/supabase/writes";
import type { CampaignType, ServicingMode } from "./campaignService";

export interface ScorecardRow {
  campaign_id: string | null; // null = the "No campaign (unattributed)" row
  code: string | null;
  name: string;
  channel: string | null;
  partner: string | null;
  status: string | null;
  servicing_mode: ServicingMode;
  points: number;
  leads_purchased: number | null;
  leads: number;
  qualified: number;
  qualified_unverified: number;
  unknown: number;
  unqualified: number;
  applications: number;
  signed: number;
  signed_with_statements: number;
  underwritten: number;
  uw_fit: number;
  submitted: number;
  funded: number;
  funded_amount: number;
  total_cost: number;
  cost_source: "cost_lines" | "campaign_spent" | "none";
  cost_lines: number;
  revenue: number;
  cost_per_lead: number | null;
  cost_per_qualified_lead: number | null;
  profit_per_lead: number | null;
  projected_revenue: number | null;
  projected_profit_per_lead: number | null;
  projection_basis: string;
  mode_mix: Partial<Record<ServicingMode, { leads: number; funded: number; revenue: number }>>;
  // Describing dimensions (20261229k) — what "Compare by" groups on.
  campaign_type: CampaignType | null;
  worked_by: string | null;
  list_source: string | null;
  market: string | null;
  list_size: number | null;
  // Only on grouped rows (Compare by type/team/…): the campaigns summed into it.
  members?: string[];
  uncosted_members?: string[];
}

export interface ScorecardHealth {
  signature_sweep_at: string | null;
  customers_never_swept: number;
  unattributed_app_signatures: number;
  statement_stamp_without_file: number;
  phantom_application_sends: number;
  signed_long_before_deal: number;
  duplicate_deals_excluded: number;
  checked_at: string;
}

export interface FunderFloor {
  key: string;
  label: string;
  lender_id: string | null;
  min_monthly_revenue: number | null;
  min_tib_months: number | null;
  min_fico: number | null;
  source: string;
}

export interface ScorecardRule {
  funders: FunderFloor[];
  fico_unknown_blocks: boolean;
  shares: Record<ServicingMode, number>;
  projection: { submit_to_fund_rate: number; default_deal_size: number; source: string };
}

export type CostKind = "list_purchase" | "per_lead" | "monthly_fixed" | "hourly_labor" | "tooling" | "ad_spend" | "other";

export const COST_KIND_LABEL: Record<CostKind, string> = {
  list_purchase: "List purchase",
  per_lead: "Per-lead",
  monthly_fixed: "Monthly fixed",
  hourly_labor: "Labor (hourly / weekly)",
  tooling: "Tooling",
  ad_spend: "Ad spend",
  other: "Other",
};

export interface CampaignCost {
  id: string;
  campaign_id: string;
  kind: CostKind;
  description: string | null;
  amount: number;
  quantity: number | null;
  unit: string | null;
  unit_cost: number | null;
  incurred_on: string;
  period_end: string | null;
  /** NULL = entered by hand; 'schedule' = generated weekly line (campaignSchedule.ts). */
  source?: string | null;
  created_at: string;
}

export const MODE_LABEL: Record<ServicingMode, string> = {
  broker: "Broker",
  co_broker: "Co-broker",
  referral: "Referral",
};

const num = (v: unknown): number => (v == null || v === "" ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null || v === "" ? null : Number(v));

export async function getScorecard(from: string | null, to: string | null): Promise<ScorecardRow[]> {
  const { data, error } = await supabase.rpc("campaign_scorecard", { p_from: from, p_to: to });
  if (error) throw new Error(`campaign_scorecard: ${error.message}`);
  // numeric comes back as a string from PostgREST — coerce once, here.
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as ScorecardRow),
    points: num(r.points),
    funded_amount: num(r.funded_amount),
    total_cost: num(r.total_cost),
    revenue: num(r.revenue),
    cost_per_lead: numOrNull(r.cost_per_lead),
    cost_per_qualified_lead: numOrNull(r.cost_per_qualified_lead),
    profit_per_lead: numOrNull(r.profit_per_lead),
    projected_revenue: numOrNull(r.projected_revenue),
    projected_profit_per_lead: numOrNull(r.projected_profit_per_lead),
    mode_mix: (r.mode_mix as ScorecardRow["mode_mix"]) ?? {},
    list_size: numOrNull(r.list_size),
  }));
}

export async function getScorecardHealth(): Promise<ScorecardHealth> {
  const { data, error } = await supabase.rpc("campaign_scorecard_health");
  if (error) throw new Error(`campaign_scorecard_health: ${error.message}`);
  return data as ScorecardHealth;
}

export async function getScorecardRule(): Promise<ScorecardRule | null> {
  const { data, error } = await supabase.from("scorecard_settings").select("rule").eq("id", 1).maybeSingle();
  if (error) throw new Error(`scorecard_settings: ${error.message}`);
  return (data?.rule as ScorecardRule) ?? null;
}

export async function saveScorecardRule(rule: ScorecardRule): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  await mustWrite(
    "save qualification rule",
    supabase.from("scorecard_settings").update({ rule, updated_at: new Date().toISOString(), updated_by: u.user?.id ?? null }).eq("id", 1),
  );
}

export async function listCampaignCosts(): Promise<CampaignCost[]> {
  const { data, error } = await supabase.from("campaign_costs").select("*").order("incurred_on", { ascending: false });
  if (error) throw new Error(`campaign_costs: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as CampaignCost),
    amount: num(r.amount),
    quantity: numOrNull(r.quantity),
    unit_cost: numOrNull(r.unit_cost),
  }));
}

export type CostInput = Omit<CampaignCost, "id" | "created_at">;

export async function saveCampaignCost(id: string | null, input: CostInput): Promise<void> {
  if (id) await mustWrite("update cost line", supabase.from("campaign_costs").update(input).eq("id", id));
  else await mustWrite("add cost line", supabase.from("campaign_costs").insert(input));
}

export async function deleteCampaignCost(id: string): Promise<void> {
  await mustWrite("delete cost line", supabase.from("campaign_costs").delete().eq("id", id));
}

// ── Funnel shaping ───────────────────────────────────────────────────────────
export const STAGES = [
  { key: "leads", label: "Leads" },
  { key: "qualified", label: "Qualified" },
  { key: "applications", label: "Applications" },
  { key: "signed", label: "Signed" },
  { key: "signed_with_statements", label: "Signed + statements" },
  { key: "submitted", label: "Submitted" },
  { key: "funded", label: "Funded" },
] as const;
export type StageKey = (typeof STAGES)[number]["key"];

/** Stage-to-stage transitions (the heatmap columns). */
export const TRANSITIONS = STAGES.slice(1).map((s, i) => ({
  from: STAGES[i].key as StageKey,
  to: s.key as StageKey,
  label: `${STAGES[i].label} → ${s.label}`,
  short: s.label,
}));

/**
 * Conversion from one stage to the next. Leads→Qualified divides by leads with
 * a KNOWN verdict (qualified + unqualified) — unknown is not a "no".
 * Qualified→Applications divides by qualified + unknown. Everything else divides
 * by the previous stage. null = no denominator (nothing reached
 * the earlier stage), which the UI prints as "—", never 0%.
 */
export function conversion(r: ScorecardRow, from: StageKey, to: StageKey): number | null {
  if (from === "leads" && to === "qualified") {
    const known = r.qualified + r.unqualified;
    return known > 0 ? r.qualified / known : null;
  }
  if (from === "qualified" && to === "applications") {
    // Applications come from unknown-verdict leads too (an aged list rarely
    // carries revenue/TIB until the app is taken), so divide by qualified +
    // unknown — everyone who could still be qualified — not qualified alone.
    const could = r.qualified + r.unknown;
    return could > 0 ? r.applications / could : null;
  }
  const den = r[from] as number;
  if (!den) return null;
  return (r[to] as number) / den;
}

/**
 * SUM the funnel, cost and revenue of several rows, then recompute every ratio
 * (cost/lead, cost/qualified, profit/lead) from the sums — never an average of
 * ratios. Used for "All selected" and for every Compare-by group.
 */
export function sumRows(rows: ScorecardRow[], name = "All selected", id = "__all__"): ScorecardRow {
  const z: ScorecardRow = {
    campaign_id: id, code: null, name, channel: null, partner: null, status: null,
    servicing_mode: "broker", points: 8, leads_purchased: null,
    leads: 0, qualified: 0, qualified_unverified: 0, unknown: 0, unqualified: 0, applications: 0, signed: 0,
    signed_with_statements: 0, underwritten: 0, uw_fit: 0, submitted: 0, funded: 0, funded_amount: 0,
    total_cost: 0, cost_source: "none", cost_lines: 0, revenue: 0, cost_per_lead: null,
    cost_per_qualified_lead: null, profit_per_lead: null, projected_revenue: 0,
    projected_profit_per_lead: null, projection_basis: "sum of selected campaigns", mode_mix: {},
    campaign_type: null, worked_by: null, list_source: null, market: null, list_size: null,
  };
  const keys = ["leads", "qualified", "qualified_unverified", "unknown", "unqualified", "applications", "signed",
    "signed_with_statements", "underwritten", "uw_fit", "submitted", "funded", "funded_amount", "total_cost",
    "cost_lines", "revenue"] as const;
  const mix: ScorecardRow["mode_mix"] = {};
  for (const r of rows) {
    for (const k of keys) (z[k] as number) += r[k] as number;
    z.projected_revenue = (z.projected_revenue ?? 0) + (r.funded > 0 ? r.revenue : r.projected_revenue ?? 0);
    for (const [m, v] of Object.entries(r.mode_mix ?? {}) as [ServicingMode, { leads: number; funded: number; revenue: number }][]) {
      const t = mix[m] ?? { leads: 0, funded: 0, revenue: 0 };
      mix[m] = { leads: t.leads + num(v.leads), funded: t.funded + num(v.funded), revenue: t.revenue + num(v.revenue) };
    }
  }
  z.mode_mix = mix;
  // A sum is "costed" when any member carries a cost; members with no cost are
  // listed by the caller (uncosted_members) so a partial cost is never hidden.
  z.cost_source = rows.some((r) => r.cost_source === "cost_lines") ? "cost_lines"
    : rows.some((r) => r.cost_source === "campaign_spent") ? "campaign_spent" : "none";
  if (z.leads > 0) {
    z.cost_per_lead = z.total_cost / z.leads;
    z.profit_per_lead = (z.revenue - z.total_cost) / z.leads;
    z.projected_profit_per_lead = ((z.projected_revenue ?? 0) - z.total_cost) / z.leads;
  }
  if (z.qualified > 0) z.cost_per_qualified_lead = z.total_cost / z.qualified;
  return z;
}

/** Build a tagged link from a base URL + the campaign's UTMs. */
export function taggedLink(base: string, utm: { source?: string | null; medium?: string | null; campaign?: string | null; content?: string | null }): string {
  try {
    const u = new URL(base);
    if (utm.source) u.searchParams.set("utm_source", utm.source);
    if (utm.medium) u.searchParams.set("utm_medium", utm.medium);
    if (utm.campaign) u.searchParams.set("utm_campaign", utm.campaign);
    if (utm.content) u.searchParams.set("utm_content", utm.content);
    return u.toString();
  } catch {
    return "";
  }
}

// ── Compare by (group campaigns into one row per type / team / list / market) ──
export type CompareBy = "campaign" | "campaign_type" | "worked_by" | "list_source" | "market";

export const COMPARE_BY_LABEL: Record<CompareBy, string> = {
  campaign: "Campaign",
  campaign_type: "Type",
  worked_by: "Team",
  list_source: "List source",
  market: "Market",
};

/**
 * One summed row per distinct value of `by`. Unset values group as "Not set".
 * The unattributed row (campaign_id null) stays its own row — it belongs to no
 * type/team. `labelOf` turns a raw value (e.g. a campaign_type slug) into text.
 */
export function groupRows(rows: ScorecardRow[], by: Exclude<CompareBy, "campaign">, labelOf: (v: string) => string = (v) => v): ScorecardRow[] {
  const groups = new Map<string, ScorecardRow[]>();
  const out: ScorecardRow[] = [];
  for (const r of rows) {
    if (r.campaign_id == null) { out.push(r); continue; }
    const raw = (r[by] as string | null)?.trim() || "";
    const g = groups.get(raw) ?? [];
    g.push(r);
    groups.set(raw, g);
  }
  const grouped = [...groups.entries()].map(([raw, rs]) => {
    const text = raw ? labelOf(raw) : "Not set";
    const z = sumRows(rs, text, `grp:${by}:${raw}`);
    z.code = text;
    z.projection_basis = `sum of ${rs.length} campaign${rs.length === 1 ? "" : "s"}`;
    z.members = rs.map((r) => r.code ?? r.name);
    z.uncosted_members = rs.filter((r) => r.cost_source === "none" && r.leads > 0).map((r) => r.code ?? r.name);
    if (by === "campaign_type") z.campaign_type = (raw || null) as CampaignType | null;
    if (by === "worked_by") z.worked_by = raw || null;
    if (by === "list_source") z.list_source = raw || null;
    if (by === "market") z.market = raw || null;
    return z;
  });
  grouped.sort((a, b) => b.leads - a.leads);
  return [...grouped, ...out];
}
