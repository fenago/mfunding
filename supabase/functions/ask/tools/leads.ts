// Leads, campaigns, lead sources and cost.
//
// MIRRORS
//  • campaign_performance: getCampaignMetrics() / foldDeal() / metricsFromAcc()
//    in src/services/campaignService.ts (the Campaigns page). Deals attribute by
//    deals.campaign_id; funnel rungs are the stage TIMESTAMPS (qualified_at,
//    application_sent_at, docs_collected_at|bank_statements_at, submitted_at,
//    offer_received_at|offer_presented_at); funded = funded_at set or status in
//    (funded, restructure_executed); estimated commission = amount_funded × 0.08
//    (COMMISSION_RATE); spend is campaigns.spent ONLY — never the budget.
//    NOT mirrored on purpose: the page's dialed / connected / real-conversation
//    tiers read ghl_call_log alone, which is blind to WAVV dialing. Use
//    setter_performance for call numbers.
//  • lead_source_performance: the stored rows are what /admin/lead-sources shows
//    (src/services/leadSourceService.ts: costPerFunded, roiPct). Those totals are
//    typed in by hand on that page. The live block beside them is counted from
//    deals.lead_source with the same rungs as above.
import type { AskTool } from "../types.ts";
import { countBy, fetchAll, num, ok, pct, range, rangeText, type Row, sanitizeLike, str, superOnly, unreadable } from "./_lib.ts";

const COMMISSION_RATE = 0.08;
const FUNDED = new Set(["funded", "restructure_executed"]);
const DEAD = new Set(["declined", "lost", "nurture", "closed_lost"]);
const has = (v: unknown) => v != null && v !== "";
const div = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) / 100 : null);

const DEAL_COLS =
  "id,campaign_id,lead_source,status,amount_funded,amount_requested,created_at,contacted_at,qualified_at,application_sent_at,docs_collected_at,bank_statements_at,submitted_at,offer_received_at,offer_presented_at,funded_at";

interface Acc { leads: number; byStatus: Record<string, number>; contacted: number; qualified: number; appSent: number; docs: number; submitted: number; offer: number; funded: number; fundedAmount: number; pipelineValue: number }
const blank = (): Acc => ({ leads: 0, byStatus: {}, contacted: 0, qualified: 0, appSent: 0, docs: 0, submitted: 0, offer: 0, funded: 0, fundedAmount: 0, pipelineValue: 0 });
function foldDeal(a: Acc, d: Row) {
  a.leads++;
  a.byStatus[d.status] = (a.byStatus[d.status] || 0) + 1;
  if (has(d.contacted_at)) a.contacted++;
  if (has(d.qualified_at)) a.qualified++;
  if (has(d.application_sent_at)) a.appSent++;
  if (has(d.docs_collected_at) || has(d.bank_statements_at)) a.docs++;
  if (has(d.submitted_at)) a.submitted++;
  if (has(d.offer_received_at) || has(d.offer_presented_at)) a.offer++;
  if (has(d.funded_at) || FUNDED.has(d.status)) { a.funded++; a.fundedAmount += Number(d.amount_funded) || 0; }
  else if (!DEAD.has(d.status)) a.pipelineValue += Number(d.amount_requested) || 0;
}
function funnel(a: Acc): Row {
  return {
    leads: a.leads, contacted: a.contacted, qualified: a.qualified, application_sent: a.appSent, docs_or_statements_in: a.docs,
    submitted_to_funder: a.submitted, offer: a.offer, funded: a.funded,
    funded_amount: Math.round(a.fundedAmount * 100) / 100,
    est_commission_at_8pct: Math.round(a.fundedAmount * COMMISSION_RATE * 100) / 100,
    open_pipeline_value_requested: Math.round(a.pipelineValue * 100) / 100,
    close_rate_pct: pct(a.funded, a.leads),
    submission_rate_pct_of_apps_sent: pct(a.submitted, a.appSent),
    by_current_status: a.byStatus,
  };
}

export const leadTools: AskTool[] = [
  {
    name: "campaign_performance",
    statusLabel: "Reading campaign results",
    description:
      "Campaigns (code, name, channel, partner, status, budget, actual spend, leads purchased) with the funnel of the deals attributed to each: leads, qualified, application sent, documents in, submitted, offer, funded, funded amount, estimated commission (8% of funded), cost per lead and cost per funded deal. " +
      "Same definitions as the Campaigns page. Optional from/to limits to deals CREATED in the range. Call numbers are not here — use setter_performance.",
    input_schema: {
      type: "object",
      properties: {
        campaign: { type: "string", description: "Campaign code or part of its name. Omit for all campaigns." },
        channel: { type: "string", description: "e.g. live_transfer, realtime_transfer, outbound_dial, email, referral." },
        from: { type: "string", description: "Only deals created at or after this ISO timestamp." },
        to: { type: "string", description: "Only deals created before this ISO timestamp." },
      },
    },
    async run(db, input) {
      const r = range(input);
      if (r.error) return unreadable(r.error);
      let cq = db.from("campaigns").select("id,code,name,channel,partner,status,market,budget,spent,leads_purchased,leads_target,clicks,cost_per_lead_contracted,start_date,end_date,dial_tag").order("created_at", { ascending: false }).limit(500);
      const camp = str(input.campaign);
      if (camp) { const like = sanitizeLike(camp); cq = cq.or(`code.ilike.%${like}%,name.ilike.%${like}%`); }
      const channel = str(input.channel);
      if (channel) cq = cq.eq("channel", channel);
      const cres = await cq;
      if (cres.error) return unreadable(`Could not read campaigns: ${cres.error.message}`);
      const campaigns = (cres.data ?? []) as Row[];
      if (campaigns.length === 0) return ok({ campaigns: [] }, `No campaign matches${camp ? ` "${camp}"` : ""}${channel ? ` on channel ${channel}` : ""}. The lookup ran; there is nothing by that description.`);

      const ids = campaigns.map((c) => c.id);
      const dres = await fetchAll(() => {
        let q = db.from("deals").select(DEAL_COLS, { count: "exact" }).in("campaign_id", ids);
        if (r.from) q = q.gte("created_at", r.from);
        if (r.to) q = q.lt("created_at", r.to);
        return q.order("created_at", { ascending: false }).order("id", { ascending: false });
      }, 20000);
      if (dres.error !== undefined) return unreadable(`Could not read deals for these campaigns: ${dres.error}`);
      if (dres.truncated) return unreadable(`${dres.total} deals are attributed to these campaigns, more than this lookup reads. Narrow to one campaign or a date range.`);
      const acc = new Map<string, Acc>();
      for (const d of dres.rows) { if (!acc.has(d.campaign_id)) acc.set(d.campaign_id, blank()); foldDeal(acc.get(d.campaign_id)!, d); }

      const ranged = !!(r.from || r.to);
      const out = campaigns.map((c) => {
        const a = acc.get(c.id) ?? blank();
        const spent = Number(c.spent ?? 0) || 0;
        const paid = spent > 0;
        const est = a.fundedAmount * COMMISSION_RATE;
        return {
          code: c.code, name: c.name, channel: c.channel, partner: c.partner, status: c.status, market: c.market,
          start_date: c.start_date, end_date: c.end_date, dial_tag: c.dial_tag,
          budget_planned: num(c.budget) ?? 0, spent_actual: spent, spend_logged: paid,
          leads_purchased: c.leads_purchased ?? null, leads_target: c.leads_target ?? null,
          cost_per_lead_contracted: num(c.cost_per_lead_contracted),
          ...funnel(a),
          // Cost ratios divide WHOLE-campaign spend, so they are only meaningful
          // over the whole campaign — withheld when a date range slices the deals.
          cost_per_lead_in_system: paid && !ranged ? div(spent, a.leads) : null,
          cost_per_purchased_lead: paid && !ranged && c.leads_purchased > 0 ? div(spent, c.leads_purchased) : null,
          cost_per_funded_deal: paid && !ranged ? div(spent, a.funded) : null,
          roi_pct: paid && !ranged ? Math.round(((est - spent) / spent) * 1000) / 10 : null,
        };
      });
      return ok(
        { campaigns: out, campaigns_by_status: countBy(campaigns, "status") },
        `${campaigns.length} campaign(s)${camp ? ` matching "${camp}"` : ""}${channel ? ` on channel ${channel}` : ""}; ${dres.rows.length} deals attributed by deals.campaign_id (${rangeText(r.from, r.to, "deal created_at")}), all read. ` +
          `Spend is the logged actual (campaigns.spent), never the budget; a campaign with no logged spend has null cost ratios, not $0. Estimated commission = funded amount × 8%.` +
          (ranged ? " Cost-per and ROI are null because a date range was applied and spend is not dated." : ""),
        { sources: [{ label: "Campaigns", href: "/admin/campaigns" }] },
      );
    },
  },
  {
    name: "lead_source_performance",
    statusLabel: "Reading lead sources",
    description:
      "Leads by source. (1) LIVE, counted from deals: for each deals.lead_source, how many leads came in (optionally created between from/to) and how far they got — contacted, application sent, submitted, funded, funded amount. " +
      "(2) STORED cost sheet from the Lead Sources page: cost per lead, monthly budget, total spend, cost per funded deal and ROI as typed in there (super admin only; these are hand-entered and are not reconciled to the live counts).",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Leads created at or after this ISO timestamp." },
        to: { type: "string", description: "Leads created before this ISO timestamp." },
        lead_source: { type: "string", description: "Only this deals.lead_source value." },
      },
    },
    async run(db, input, ctx) {
      const r = range(input);
      if (r.error) return unreadable(r.error);
      const only = str(input.lead_source);
      const dres = await fetchAll(() => {
        let q = db.from("deals").select(DEAL_COLS, { count: "exact" });
        if (r.from) q = q.gte("created_at", r.from);
        if (r.to) q = q.lt("created_at", r.to);
        if (only) q = q.eq("lead_source", only);
        return q.order("created_at", { ascending: false }).order("id", { ascending: false });
      }, 20000);
      if (dres.error !== undefined) return unreadable(`Could not read deals: ${dres.error}`);
      if (dres.truncated) return unreadable(`${dres.total} deals match, more than this lookup reads. Narrow the date range.`);
      const acc = new Map<string, Acc>();
      for (const d of dres.rows) { const k = d.lead_source ?? "(none)"; if (!acc.has(k)) acc.set(k, blank()); foldDeal(acc.get(k)!, d); }
      const live = [...acc.entries()].map(([k, a]): Row => ({ lead_source: k, ...funnel(a) })).sort((x, y) => (y.leads as number) - (x.leads as number));

      let stored: unknown;
      let storedNote: string;
      const gate = superOnly(ctx, "The lead-source cost sheet");
      if (gate) { stored = "restricted to the super admin"; storedNote = "The stored cost sheet was not read (super admin only)."; }
      else {
        const s = await db.from("lead_sources").select("name,type,status,cost_per_lead,monthly_budget,total_leads,total_funded,total_spend,total_revenue,updated_at").order("name");
        if (s.error) { stored = null; storedNote = `The stored cost sheet could NOT be read (${s.error.message}); it is null, meaning unknown.`; }
        else {
          stored = ((s.data ?? []) as Row[]).map((x) => ({
            name: x.name, type: x.type, status: x.status, cost_per_lead: num(x.cost_per_lead), monthly_budget: num(x.monthly_budget),
            total_leads_entered: x.total_leads, total_funded_entered: x.total_funded, total_spend_entered: num(x.total_spend), total_revenue_entered: num(x.total_revenue),
            cost_per_funded_deal: x.total_funded > 0 ? div(Number(x.total_spend) || 0, x.total_funded) : null,
            roi_pct: Number(x.total_spend) > 0 ? Math.round(((Number(x.total_revenue) - Number(x.total_spend)) / Number(x.total_spend)) * 1000) / 10 : null,
            last_edited: x.updated_at,
          }));
          storedNote = `The stored cost sheet has ${(s.data ?? []).length} rows; its totals are typed in by hand on the Lead Sources page and are not derived from, or reconciled to, the live deal counts.`;
        }
      }
      return ok(
        { live_from_deals: live, total_leads: dres.rows.length, stored_cost_sheet: stored },
        `Live block: deals grouped by deals.lead_source, ${rangeText(r.from, r.to, "created_at")}${only ? `, lead_source = ${only}` : ""}; ${dres.rows.length} deals (all read) in ${live.length} sources. Rungs are stage timestamps being set; funded = funded_at set or status funded. ${storedNote}`,
        { sources: [{ label: "Lead Sources", href: "/admin/lead-sources" }, { label: "Deals list", href: "/admin/deals" }] },
      );
    },
  },
];
