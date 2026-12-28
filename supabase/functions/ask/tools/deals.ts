// Deals and pipeline — counts, lists, and one deal's full picture.
//
// MIRRORS
//  • Filters and ordering: getAllDeals() in src/services/dealService.ts (the Deals
//    list page) — status / deal_type / market / assigned_closer_id / unassigned /
//    campaign_id / created_at range, newest first, customer via customers!customer_id.
//  • Stage timestamps: STATUS_TIMESTAMP_MAP in src/services/dealService.ts.
//  • "Open" = status not in QUEUE_CLOSED_STATUSES (same file).
//  • Call history on one deal: the deal_call_events(p_deal_ids) RPC — the ONE
//    definition that unions WAVV, GHL click-to-call and logged activity.
//    deals.contact_attempts / first_attempt_at / last_attempt_at / spoke_at are
//    blind to WAVV dialing and are deliberately NOT returned.
//  • deals.updated_at is NOT returned or sortable: a nightly scoring job rewrites
//    every row, so it says nothing about when a deal last moved.
//
// NEVER returned: customers.ein, any SSN/DOB/bank field, raw statement text,
// merchant phone or email.
import type { AskTool } from "../types.ts";
import {
  businessOf, countBy, type Db, dealHref, dealSource, fetchAll, findStaff, limitOf, LIST_CAP, nameOf, num, ok, range,
  rangeText, redact, redactMerchant, resolveDealIds, type Row, sanitizeLike, staffNames, str, strArr, sum, unreadable,
} from "./_lib.ts";
import { latestUnderwriting, QUEUE_CLOSED_STATUSES } from "./productFit.ts";

const DATE_FIELDS = [
  "created_at", "contacted_at", "qualified_at", "application_sent_at", "bank_statements_at", "docs_collected_at",
  "submitted_at", "offer_received_at", "offer_presented_at", "offer_accepted_at", "funded_at", "declined_at", "nurture_at",
  "appointment_at",
] as const;

const FILTER_PROPS = {
  date_field: { type: "string", enum: [...DATE_FIELDS], description: "Which timestamp from/to apply to. created_at = when the deal entered; the others are stage stamps (e.g. submitted_at, funded_at). Default created_at." },
  from: { type: "string", description: "ISO timestamp with zone offset, inclusive." },
  to: { type: "string", description: "ISO timestamp with zone offset, exclusive." },
  statuses: { type: "array", items: { type: "string" }, description: "Deal statuses to include, e.g. new, contacted, qualifying, application_sent, bank_statements, docs_collected, submitted_to_funder, offer_received, offer_presented, offer_accepted, funded, nurture, declined, dead." },
  open_only: { type: "boolean", description: "Only deals still in the working pipeline (excludes nurture, declined, dead, funded, renewal_eligible, restructure_executed, servicing)." },
  deal_type: { type: "string", description: "mca, vcf, term_loan, line_of_credit, sba_loan, equipment_financing…" },
  lead_source: { type: "string", description: "Exact deals.lead_source value, e.g. realtime_appt, live_transfer, ucc_list, ph_setter, website_apply, referral." },
  closer_name: { type: "string", description: "Assigned closer/setter, by (part of) their name." },
  unassigned: { type: "boolean", description: "Only deals with no assigned closer." },
  campaign: { type: "string", description: "Campaign code (e.g. SYN-RT-2026-003) or part of its name." },
  market: { type: "string", description: "Exact deals.market value." },
};

interface Filters {
  dateField: string; from: string | null; to: string | null; statuses: string[]; openOnly: boolean;
  dealType: string | null; leadSource: string | null; closerIds: string[] | null; unassigned: boolean;
  campaignIds: string[] | null; market: string | null; text: string;
}

async function parseFilters(db: Db, input: Row): Promise<{ f?: Filters; error?: string; empty?: string }> {
  const r = range(input);
  if (r.error) return { error: r.error };
  const dateField = str(input.date_field) ?? "created_at";
  if (!(DATE_FIELDS as readonly string[]).includes(dateField)) return { error: `date_field must be one of ${DATE_FIELDS.join(", ")}` };
  const parts: string[] = [rangeText(r.from, r.to, dateField)];
  const statuses = strArr(input.statuses);
  const openOnly = input.open_only === true;
  if (statuses.length) parts.push(`status in (${statuses.join(", ")})`);
  if (openOnly) parts.push(`open only (status not in ${QUEUE_CLOSED_STATUSES.join(", ")})`);
  const dealType = str(input.deal_type);
  if (dealType) parts.push(`deal_type = ${dealType}`);
  const leadSource = str(input.lead_source);
  if (leadSource) parts.push(`lead_source = ${leadSource}`);
  const market = str(input.market);
  if (market) parts.push(`market = ${market}`);
  const unassigned = input.unassigned === true;
  let closerIds: string[] | null = null;
  const closerName = str(input.closer_name);
  if (unassigned) parts.push("no assigned closer");
  else if (closerName) {
    const s = await findStaff(db, closerName);
    if (s.error) return { error: `Could not look up staff named "${closerName}": ${s.error}` };
    if (s.ids.length === 0) return { empty: `No staff member's name contains "${closerName}", so no deals can be assigned to them.` };
    closerIds = s.ids;
    parts.push(`assigned closer in (${s.matches.map((m) => m.name).join(", ")})`);
  }
  let campaignIds: string[] | null = null;
  const camp = str(input.campaign);
  if (camp) {
    const like = sanitizeLike(camp);
    const { data, error } = await db.from("campaigns").select("id,code,name").or(`code.ilike.%${like}%,name.ilike.%${like}%`).limit(20);
    if (error) return { error: `Could not look up campaign "${camp}": ${error.message}` };
    if (!data?.length) return { empty: `No campaign's code or name contains "${camp}".` };
    campaignIds = (data as Row[]).map((c) => c.id);
    parts.push(`campaign in (${(data as Row[]).map((c) => c.code ?? c.name).join(", ")})`);
  }
  return { f: { dateField, from: r.from, to: r.to, statuses, openOnly, dealType, leadSource, closerIds, unassigned, campaignIds, market, text: parts.join("; ") } };
}

// deno-lint-ignore no-explicit-any
function applyFilters(q: any, f: Filters): any {
  if (f.from) q = q.gte(f.dateField, f.from);
  if (f.to) q = q.lt(f.dateField, f.to);
  if (f.statuses.length) q = q.in("status", f.statuses);
  if (f.openOnly) q = q.not("status", "in", `(${QUEUE_CLOSED_STATUSES.join(",")})`);
  if (f.dealType) q = q.eq("deal_type", f.dealType);
  if (f.leadSource) q = q.eq("lead_source", f.leadSource);
  if (f.market) q = q.eq("market", f.market);
  if (f.unassigned) q = q.is("assigned_closer_id", null);
  else if (f.closerIds) q = q.in("assigned_closer_id", f.closerIds);
  if (f.campaignIds) q = q.in("campaign_id", f.campaignIds);
  return q;
}

const GROUPS = ["status", "lead_source", "closer", "deal_type", "campaign", "market"] as const;

const LIST_COLS =
  "id,deal_number,status,deal_type,lead_source,market,amount_requested,amount_funded,assigned_closer_id,campaign_id,created_at,contacted_at,application_sent_at,bank_statements_at,docs_collected_at,submitted_at,offer_received_at,funded_at,declined_at,nurture_at,appointment_at,recommended_line,is_renewal,customer:customers!customer_id(business_name,first_name,last_name,address_city,address_state,industry,do_not_contact)";

export const dealTools: AskTool[] = [
  {
    name: "pipeline_summary",
    statusLabel: "Counting the pipeline",
    description:
      "Counts of deals grouped by status (default), lead source, closer, deal type, campaign or market, with requested and funded dollar totals per group. " +
      "With no dates it is the whole book as it stands now. With from/to and a date_field it counts deals whose THAT timestamp falls in the range (e.g. date_field=submitted_at for 'deals submitted last week', created_at for 'new leads last week'). " +
      "Note: a deal's status is its CURRENT status, not its status during the range.",
    input_schema: {
      type: "object",
      properties: { ...FILTER_PROPS, group_by: { type: "string", enum: [...GROUPS], description: "Default status." } },
    },
    async run(db, input) {
      const p = await parseFilters(db, input);
      if (p.error) return unreadable(p.error);
      if (p.empty) return ok({ total: 0, groups: [] }, p.empty);
      const f = p.f!;
      const groupBy = str(input.group_by) ?? "status";
      if (!(GROUPS as readonly string[]).includes(groupBy)) return unreadable(`group_by must be one of ${GROUPS.join(", ")}`);

      const res = await fetchAll(() =>
        applyFilters(db.from("deals").select("id,status,deal_type,lead_source,market,assigned_closer_id,campaign_id,amount_requested,amount_funded,created_at", { count: "exact" }), f)
          .order("created_at", { ascending: false }).order("id", { ascending: false }), 20000);
      if (res.error !== undefined) return unreadable(`Could not read deals: ${res.error}`);
      if (res.truncated) return unreadable(`${res.total} deals match, more than the ${res.rows.length} this lookup reads. Narrow the filters; a partial count would be wrong.`);
      const rows = res.rows;

      let label: (k: string) => string = (k) => k;
      let lookupNote = "";
      if (groupBy === "closer") {
        const s = await staffNames(db, rows.map((r) => r.assigned_closer_id));
        if (s.error) lookupNote = ` Staff names could not be read (${s.error}); groups are shown by id.`;
        label = (k) => (k === "(none)" ? "Unassigned" : s.names.get(k) ?? (s.error ? k : `${k} (not in staff directory)`));
      } else if (groupBy === "campaign") {
        const { data, error } = await db.from("campaigns").select("id,code,name");
        if (error) lookupNote = ` Campaign names could not be read (${error.message}); groups are shown by id.`;
        const m = new Map(((data ?? []) as Row[]).map((c) => [c.id, `${c.code ?? ""} ${c.name ?? ""}`.trim()]));
        label = (k) => (k === "(none)" ? "No campaign" : m.get(k) ?? k);
      }
      const keyCol = groupBy === "closer" ? "assigned_closer_id" : groupBy === "campaign" ? "campaign_id" : groupBy;
      const buckets = new Map<string, Row[]>();
      for (const r of rows) {
        const k = r[keyCol] ?? "(none)";
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k)!.push(r);
      }
      const groups = [...buckets.entries()].map(([k, rs]) => ({
        [groupBy]: label(k),
        deals: rs.length,
        amount_requested_total: sum(rs, "amount_requested"),
        amount_funded_total: sum(rs, "amount_funded"),
      })).sort((a, b) => (b.deals as number) - (a.deals as number));
      const closed = new Set(QUEUE_CLOSED_STATUSES);
      const open = rows.filter((r) => !closed.has(r.status)).length;

      return ok(
        { total: rows.length, open_in_working_pipeline: open, parked_or_closed: rows.length - open, grouped_by: groupBy, groups },
        `Deals table, ${f.text}. ${rows.length} deals matched (all read), grouped by ${groupBy} into ${groups.length} groups. Status is each deal's current status.${lookupNote}`,
        { sources: [{ label: "Deals list", href: "/admin/deals" }] },
      );
    },
  },
  {
    name: "list_deals",
    statusLabel: "Looking up deals",
    description:
      "A list of deals matching filters, newest first by the chosen date_field, with business name, state, status, type, lead source, closer, amounts and stage dates. " +
      `Capped at ${LIST_CAP} rows; total_matching always says how many there really are. Use pipeline_summary for counts, get_deal for one deal in depth.`,
    input_schema: {
      type: "object",
      properties: {
        ...FILTER_PROPS,
        search: { type: "string", description: "Part of a business name, owner name or deal number." },
        limit: { type: "integer", description: `Default 25, max ${LIST_CAP}.` },
      },
    },
    async run(db, input) {
      const p = await parseFilters(db, input);
      if (p.error) return unreadable(p.error);
      if (p.empty) return ok({ total_matching: 0, deals: [] }, p.empty);
      const f = p.f!;
      const limit = limitOf(input.limit);
      const search = str(input.search);
      let idFilter: string[] | null = null;
      let searchText = "";
      if (search) {
        const byNum = await resolveDealIds(db, { deal_number: search });
        const byName = await resolveDealIds(db, { business_name: search });
        if (byNum.error || byName.error) return unreadable(`Could not search deals: ${byNum.error ?? byName.error}`);
        idFilter = [...new Set([...byNum.ids, ...byName.ids])];
        searchText = `; search "${sanitizeLike(search)}" on deal number / business / owner name`;
        if (idFilter.length === 0) return ok({ total_matching: 0, deals: [] }, `Deals table, ${f.text}${searchText}. The search ran and matched no deal.`);
      }
      let q = applyFilters(db.from("deals").select(LIST_COLS, { count: "exact" }), f);
      if (idFilter) q = q.in("id", idFilter);
      const { data, error, count } = await q.order(f.dateField, { ascending: false, nullsFirst: false }).order("id", { ascending: false }).range(0, limit - 1);
      if (error) return unreadable(`Could not read deals: ${error.message}`);
      const rows = (data ?? []) as unknown as Row[];
      const total = count ?? rows.length;
      const s = await staffNames(db, rows.map((r) => r.assigned_closer_id));
      const deals = rows.map((d) => {
        const c = d.customer as Row | null;
        return {
          deal_id: d.id, deal_number: d.deal_number, business: businessOf(c),
          city: c?.address_city ?? null, state: c?.address_state ?? null, industry: c?.industry ?? null,
          do_not_contact: c?.do_not_contact ?? null,
          status: d.status, deal_type: d.deal_type, lead_source: d.lead_source, market: d.market,
          closer: nameOf(s.names, d.assigned_closer_id, s.error) ?? "Unassigned",
          amount_requested: num(d.amount_requested), amount_funded: num(d.amount_funded),
          is_renewal: d.is_renewal ?? false, recommended_line: d.recommended_line ?? null,
          created_at: d.created_at, contacted_at: d.contacted_at, appointment_at: d.appointment_at,
          application_sent_at: d.application_sent_at, bank_statements_at: d.bank_statements_at,
          docs_collected_at: d.docs_collected_at, submitted_at: d.submitted_at, offer_received_at: d.offer_received_at,
          funded_at: d.funded_at, declined_at: d.declined_at, nurture_at: d.nurture_at,
          href: dealHref(d.id),
        };
      });
      return ok(
        { total_matching: total, returned: deals.length, deals },
        `Deals table, ${f.text}${searchText}. ${total} deals match; ${deals.length} listed, newest ${f.dateField} first.` +
          (s.error ? ` Closer names could not be read (${s.error}).` : ""),
        { sources: deals.map((d) => dealSource({ id: d.deal_id, deal_number: d.deal_number, business: d.business })), truncated: deals.length < total },
      );
    },
  },
  {
    name: "get_deal",
    statusLabel: "Opening the deal",
    description:
      "One deal's full picture, found by deal number, deal id, or business/owner name: status and every stage date, the merchant's business profile, each funder submission and its reply, the newest underwriting run and product fit, documents on file (counts by type and review status), call history across all dialers, and commission rows (super admin only). " +
      "If the name matches more than one deal it returns the candidates so you can ask which one.",
    input_schema: {
      type: "object",
      properties: {
        deal_number: { type: "string", description: "e.g. MF-2026-0442 (a distinctive part is enough)." },
        deal_id: { type: "string" },
        business_name: { type: "string", description: "Part of the business or owner name." },
      },
    },
    async run(db, input, ctx) {
      const r = await resolveDealIds(db, input);
      if (r.error) return unreadable(r.error.startsWith("give one") ? r.error : `Could not look up the deal: ${r.error}`);
      if (r.ids.length === 0) return ok({ found: false }, `No deal found by ${r.how}. The lookup ran and matched nothing.`);

      if (r.ids.length > 1) {
        const { data, error } = await db.from("deals").select("id,deal_number,status,deal_type,created_at,customer:customers!customer_id(business_name,first_name,last_name,address_state)").in("id", r.ids.slice(0, 20)).order("created_at", { ascending: false });
        if (error) return unreadable(`Could not read the matching deals: ${error.message}`);
        const matches = ((data ?? []) as unknown as Row[]).map((d) => ({ deal_id: d.id, deal_number: d.deal_number, business: businessOf(d.customer as Row), state: (d.customer as Row | null)?.address_state ?? null, status: d.status, deal_type: d.deal_type, created_at: d.created_at, href: dealHref(d.id) }));
        return ok({ found: true, multiple_matches: true, matches },
          `${r.ids.length} deals match ${r.how}; ${matches.length} candidates listed. Call get_deal again with one deal_number.`,
          { sources: matches.map((m) => dealSource({ id: m.deal_id, deal_number: m.deal_number, business: m.business })), truncated: matches.length < r.ids.length });
      }

      const id = r.ids[0];
      const { data: d, error } = await db.from("deals").select(
        "id,customer_id,deal_number,deal_type,status,previous_status,amount_requested,amount_funded,use_of_funds,urgency,lead_source,lead_source_detail,market,is_renewal,renewal_count,paydown_percentage,assigned_closer_id,campaign_id,created_at,contacted_at,qualified_at,appointment_at,application_sent_at,application_sent_by,bank_statements_at,docs_collected_at,submitted_at,offer_received_at,offer_presented_at,offer_accepted_at,funded_at,declined_at,nurture_at,lost_reason,closed_reason,closed_note,merchant_reply_at,merchant_reply_summary,callback_at,stips_promised_by,temperature,lead_grade,lead_score,existing_positions,existing_funders,products_interested,recommended_line,product_fit_source,product_fit_at,ai_business_summary,payback_amount,remittance_amount,remittance_frequency,duplicate_of_deal_id",
      ).eq("id", id).maybeSingle();
      if (error) return unreadable(`Could not read the deal: ${error.message}`);
      if (!d) return ok({ found: false }, `No deal with id ${id}.`);
      const deal = d as Row;

      const unread: string[] = [];
      const [cust, subs, docs, calls, uw, names, camp] = await Promise.all([
        deal.customer_id
          ? db.from("customers").select("business_name,first_name,last_name,address_city,address_state,industry,business_type,entity_type,time_in_business,monthly_revenue,annual_revenue,credit_score_range,has_bankruptcies,has_tax_liens,do_not_contact,do_not_contact_reason").eq("id", deal.customer_id).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        db.from("deal_submissions").select("id,lender_id,status,submission_method,submitted_at,delivered_at,delivery_failed_at,delivery_error,opened_at,response_at,response_type,response_summary,decline_reason,offer_amount,factor_rate,term_months,daily_payment,weekly_payment,total_payback,offer_expires_at,withdrawn_at,lender:lenders!lender_id(company_name)").eq("deal_id", id).order("submitted_at", { ascending: false }),
        deal.customer_id
          ? db.from("customer_documents").select("document_type,status,created_at").eq("customer_id", deal.customer_id).limit(1000)
          : Promise.resolve({ data: [], error: null }),
        db.rpc("deal_call_events", { p_deal_ids: [id] }),
        latestUnderwriting(db, [id], true),
        staffNames(db, [deal.assigned_closer_id, deal.application_sent_by]),
        deal.campaign_id ? db.from("campaigns").select("code,name,channel").eq("id", deal.campaign_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);

      const c = (cust.data ?? null) as Row | null;
      if (cust.error) unread.push(`merchant profile (${cust.error.message})`);

      let submissions: Row[] | null = null;
      if (subs.error) unread.push(`funder submissions (${subs.error.message})`);
      else {
        submissions = ((subs.data ?? []) as unknown as Row[]).map((s) => ({
          funder: (s.lender as Row | null)?.company_name ?? "(funder not found)", lender_id: s.lender_id,
          status: s.status, method: s.submission_method, submitted_at: s.submitted_at,
          delivered_at: s.delivered_at, delivery_failed_at: s.delivery_failed_at, delivery_error: redact(s.delivery_error, 200),
          opened_at: s.opened_at, response_at: s.response_at, response_type: s.response_type,
          response_summary: redact(s.response_summary, 400), decline_reason: redact(s.decline_reason, 300),
          offer: s.offer_amount != null ? { amount: num(s.offer_amount), factor_rate: num(s.factor_rate), term_months: s.term_months, daily_payment: num(s.daily_payment), weekly_payment: num(s.weekly_payment), total_payback: num(s.total_payback), expires_at: s.offer_expires_at } : null,
          withdrawn_at: s.withdrawn_at,
        }));
      }

      let documents: Row | null = null;
      if (docs.error) unread.push(`documents (${docs.error.message})`);
      else {
        const dr = (docs.data ?? []) as Row[];
        documents = { total: dr.length, by_type_and_status: countBy(dr, (x) => `${x.document_type} / ${x.status}`), newest_upload_at: dr.map((x) => x.created_at).sort().pop() ?? null, note: "A rejected document is excluded from underwriting and funder submissions. Use documents_on_file for the file list." };
      }

      let callHistory: Row | null = null;
      if (calls.error) unread.push(`call history (${calls.error.message})`);
      else {
        const ev = ((calls.data ?? []) as Row[]).slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
        callHistory = {
          total_events: ev.length,
          by_source: countBy(ev, "source"),
          conversations: ev.filter((e) => e.is_conversation === true).length,
          first_at: ev.length ? ev[ev.length - 1].at : null,
          last_at: ev.length ? ev[0].at : null,
          most_recent: ev.slice(0, 8).map((e) => ({ at: e.at, source: e.source, who: e.who ?? null, disposition: e.disposition ?? null, seconds: e.seconds ?? null, is_conversation: e.is_conversation ?? null })),
        };
      }

      if (uw.error) unread.push(`underwriting (${uw.error})`);

      let commissions: unknown = "restricted to the super admin";
      if (ctx.role === "super_admin") {
        const cm = await db.from("commissions").select("gross_commission,commission_points,closer_amount,company_amount,override_amount,payment_status,funder_paid_at,closer_paid_at,clawback_amount,hold_reason,basis_label,created_at").eq("deal_id", id);
        if (cm.error) { unread.push(`commissions (${cm.error.message})`); commissions = null; }
        else commissions = cm.data ?? [];
      }

      const business = businessOf(c);
      const data = {
        found: true,
        deal: {
          deal_id: deal.id, deal_number: deal.deal_number, business, href: dealHref(deal.id),
          status: deal.status, previous_status: deal.previous_status, deal_type: deal.deal_type,
          is_renewal: deal.is_renewal, renewal_count: deal.renewal_count, paydown_percentage: num(deal.paydown_percentage),
          amount_requested: num(deal.amount_requested), amount_funded: num(deal.amount_funded),
          use_of_funds: deal.use_of_funds, urgency: deal.urgency,
          lead_source: deal.lead_source, lead_source_detail: redactMerchant(deal.lead_source_detail, 200), market: deal.market,
          campaign: camp.error ? `unreadable (${camp.error.message})` : camp.data ?? null,
          closer: nameOf(names.names, deal.assigned_closer_id, names.error) ?? "Unassigned",
          application_sent_by: nameOf(names.names, deal.application_sent_by, names.error),
          temperature: deal.temperature, lead_grade: deal.lead_grade, lead_score: num(deal.lead_score),
          existing_positions: deal.existing_positions, existing_funders: deal.existing_funders,
          products_interested: deal.products_interested,
          callback_at: deal.callback_at, stips_promised_by: deal.stips_promised_by,
          lost_reason: deal.lost_reason, closed_reason: deal.closed_reason, closed_note: redactMerchant(deal.closed_note, 300),
          merchant_reply_at: deal.merchant_reply_at, merchant_reply_summary: redactMerchant(deal.merchant_reply_summary, 300),
          funded_terms: deal.payback_amount != null ? { payback_amount: num(deal.payback_amount), remittance_amount: num(deal.remittance_amount), remittance_frequency: deal.remittance_frequency } : null,
          is_duplicate_of_another_deal: !!deal.duplicate_of_deal_id,
          ai_business_summary: redactMerchant(deal.ai_business_summary, 900),
          saved_product_fit: deal.recommended_line || deal.product_fit_source ? { recommended_line: deal.recommended_line, source: deal.product_fit_source, saved_at: deal.product_fit_at } : null,
        },
        stage_dates: {
          created_at: deal.created_at, contacted_at: deal.contacted_at, qualified_at: deal.qualified_at, appointment_at: deal.appointment_at,
          application_sent_at: deal.application_sent_at, bank_statements_at: deal.bank_statements_at, docs_collected_at: deal.docs_collected_at,
          submitted_at: deal.submitted_at, offer_received_at: deal.offer_received_at, offer_presented_at: deal.offer_presented_at,
          offer_accepted_at: deal.offer_accepted_at, funded_at: deal.funded_at, declined_at: deal.declined_at, nurture_at: deal.nurture_at,
        },
        merchant: c ? {
          business_name: c.business_name, owner: [c.first_name, c.last_name].filter(Boolean).join(" ") || null,
          city: c.address_city, state: c.address_state, industry: c.industry, business_type: c.business_type, entity_type: c.entity_type,
          time_in_business_months_stated: c.time_in_business, monthly_revenue_stated: num(c.monthly_revenue), annual_revenue_stated: num(c.annual_revenue),
          credit_score_range_stated: c.credit_score_range, has_bankruptcies: c.has_bankruptcies, has_tax_liens: c.has_tax_liens,
          do_not_contact: c.do_not_contact, do_not_contact_reason: redactMerchant(c.do_not_contact_reason, 200),
        } : null,
        submissions,
        underwriting: uw.error ? null : uw.byDeal.get(id) ?? null,
        documents,
        call_history: callHistory,
        commissions,
        could_not_read: unread,
      };
      return ok(
        data,
        `Deal ${deal.deal_number} (${business}), found by ${r.how}. Read: the deal row, merchant profile, ${submissions ? submissions.length : "unreadable"} funder submissions, ` +
          `${documents ? documents.total : "unreadable"} documents, ${callHistory ? callHistory.total_events : "unreadable"} call events (WAVV + GHL + logged activity via deal_call_events), newest underwriting run. ` +
          `Merchant figures marked "stated" are what the merchant told us, not verified from statements.` +
          (unread.length ? ` COULD NOT READ: ${unread.join("; ")} — those sections are null, which means unknown, not empty.` : ""),
        { sources: [dealSource({ id: deal.id, deal_number: deal.deal_number, business }), ...(submissions ?? []).slice(0, 6).map((s) => ({ label: s.funder as string, href: `/admin/lenders/${s.lender_id}` }))] },
      );
    },
  },
];
