// Funder submissions — what went out, to whom, and what came back.
//
// MIRRORS getFunderScoreboard() in src/services/dealService.ts (the Lenders-page
// scoreboard): a submission COUNTS when it actually went out or came back
// (submitted_at / response_at / an offer amount / a live status); a reply is
// response_at set; an offer is offer_amount set or status in OFFER_STATUSES; a
// funder decline is status = declined; the decline reason category is
// response_data.parsed.decline_reason_category.
//
// Funder replies are quoted as recorded (decline_reason, response_summary) and
// labelled as the funder's reply. Nothing here characterises a funder's position
// beyond what the row says.
import type { AskTool } from "../types.ts";
import {
  businessOf, chunk, countBy, dealHref, fetchAll, lenderHref, limitOf, LIST_CAP, num, ok, range, rangeText, redact,
  resolveDealIds, type Row, sanitizeLike, str, strArr, uniq, unreadable,
} from "./_lib.ts";

const OFFER_STATUSES = ["offer_made", "offer_accepted", "offer_declined", "approved"];
const LIVE_STATUSES = ["submitted", "under_review", "approved", "offer_made", "offer_accepted", "offer_declined", "declined"];

const COLS =
  "id,deal_id,lender_id,status,submission_method,submitted_at,delivered_at,delivery_failed_at,delivery_error,opened_at,open_count,response_at,response_type,response_summary,decline_reason,decline_category:response_data->parsed->>decline_reason_category,offer_amount,factor_rate,term_months,daily_payment,weekly_payment,total_payback,offer_expires_at,withdrawn_at,created_at";

function isLive(r: Row): boolean {
  return !!r.submitted_at || !!r.response_at || r.offer_amount != null || LIVE_STATUSES.includes(r.status);
}

export const submissionTools: AskTool[] = [
  {
    name: "list_submissions",
    statusLabel: "Looking up submissions",
    description:
      "Funder submissions (deal_submissions): how many files went to funders, to which funders, and what came back — replies, declines with the funder's stated reason, offers with terms. " +
      "Filter by when it was sent (from/to on submitted_at), funder name, status, reply type, or one deal. " +
      "Returns totals by status, by reply type, by funder (sent / replied / declined / offers) and by decline reason over EVERYTHING that matches, plus the newest rows. " +
      "For 'what product fits each submitted deal' use product_fit_for_deals with scope=submitted.",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Sent at or after this ISO timestamp (with zone offset)." },
        to: { type: "string", description: "Sent before this ISO timestamp (exclusive)." },
        funder: { type: "string", description: "Part of the funder's company name." },
        statuses: { type: "array", items: { type: "string" }, description: "pending, submitted, under_review, approved, declined, offer_made, offer_accepted, offer_declined, funded, withdrawn." },
        response_types: { type: "array", items: { type: "string" }, description: "decline, acknowledgment, question, offer, other. Use 'none' for no reply recorded." },
        awaiting_reply: { type: "boolean", description: "Only submissions with no reply recorded yet." },
        deal_number: { type: "string" },
        business_name: { type: "string" },
        limit: { type: "integer", description: `Rows to list (default 25, max ${LIST_CAP}).` },
      },
    },
    async run(db, input) {
      const r = range(input);
      if (r.error) return unreadable(r.error);
      const limit = limitOf(input.limit);
      const parts: string[] = [rangeText(r.from, r.to, "submitted_at")];

      let lenderIds: string[] | null = null;
      const funder = str(input.funder);
      if (funder) {
        const like = sanitizeLike(funder);
        const { data, error } = await db.from("lenders").select("id,company_name").ilike("company_name", `%${like}%`).limit(25);
        if (error) return unreadable(`Could not look up funder "${funder}": ${error.message}`);
        if (!data?.length) return ok({ total: 0, submissions: [] }, `No funder's name contains "${like}". The lookup ran; nothing matched.`);
        lenderIds = (data as Row[]).map((l) => l.id);
        parts.push(`funder in (${(data as Row[]).map((l) => l.company_name).join(", ")})`);
      }
      let dealIds: string[] | null = null;
      if (str(input.deal_number) || str(input.business_name)) {
        const d = await resolveDealIds(db, input);
        if (d.error) return unreadable(`Could not look up the deal: ${d.error}`);
        if (d.ids.length === 0) return ok({ total: 0, submissions: [] }, `No deal found by ${d.how}.`);
        dealIds = d.ids;
        parts.push(`deal matched by ${d.how} (${d.ids.length})`);
      }
      const statuses = strArr(input.statuses);
      if (statuses.length) parts.push(`status in (${statuses.join(", ")})`);
      const rtypes = strArr(input.response_types);
      if (rtypes.length) parts.push(`reply type in (${rtypes.join(", ")})`);
      const awaiting = input.awaiting_reply === true;
      if (awaiting) parts.push("no reply recorded (response_at is null)");

      const res = await fetchAll(() => {
        let q = db.from("deal_submissions").select(COLS, { count: "exact" });
        if (r.from) q = q.gte("submitted_at", r.from);
        if (r.to) q = q.lt("submitted_at", r.to);
        if (lenderIds) q = q.in("lender_id", lenderIds);
        if (dealIds) q = q.in("deal_id", dealIds);
        if (statuses.length) q = q.in("status", statuses);
        if (awaiting) q = q.is("response_at", null);
        if (rtypes.length) {
          const named = rtypes.filter((t) => t !== "none");
          if (rtypes.includes("none") && named.length) q = q.or(`response_type.is.null,response_type.in.(${named.join(",")})`);
          else if (rtypes.includes("none")) q = q.is("response_type", null);
          else q = q.in("response_type", named);
        }
        return q.order("submitted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false });
      });
      if (res.error !== undefined) return unreadable(`Could not read deal_submissions: ${res.error}`);
      if (res.truncated) return unreadable(`${res.total} submissions match, more than this lookup reads in one pass. Narrow the dates.`);
      const all = res.rows;

      // Names for every funder and deal in the matched set.
      const lenderName = new Map<string, string>();
      for (const part of chunk(uniq(all.map((s) => s.lender_id as string)), 200)) {
        const { data, error } = await db.from("lenders").select("id,company_name").in("id", part);
        if (error) return unreadable(`Could not read funder names: ${error.message}`);
        for (const l of (data ?? []) as Row[]) lenderName.set(l.id, l.company_name);
      }
      const shown = all.slice(0, limit);
      const dealInfo = new Map<string, Row>();
      for (const part of chunk(uniq(shown.map((s) => s.deal_id as string)), 200)) {
        const { data, error } = await db.from("deals").select("id,deal_number,status,customer:customers!customer_id(business_name,first_name,last_name,address_state)").in("id", part);
        if (error) return unreadable(`Could not read the deals behind these submissions: ${error.message}`);
        for (const d of (data ?? []) as unknown as Row[]) dealInfo.set(d.id, d);
      }

      const live = all.filter(isLive);
      const byFunderMap = new Map<string, Row>();
      for (const s of live) {
        const k = s.lender_id ?? "(none)";
        const a = byFunderMap.get(k) ?? { funder: lenderName.get(k) ?? "(funder not found)", lender_id: s.lender_id, sent: 0, replied: 0, declined: 0, offers: 0, accepted: 0, awaiting_reply: 0, delivery_failed: 0 };
        a.sent++;
        if (s.response_at) a.replied++; else a.awaiting_reply++;
        if (s.status === "declined") a.declined++;
        if (s.offer_amount != null || OFFER_STATUSES.includes(s.status)) a.offers++;
        if (s.status === "offer_accepted") a.accepted++;
        if (s.delivery_failed_at) a.delivery_failed++;
        byFunderMap.set(k, a);
      }
      const byFunder = [...byFunderMap.values()].sort((a, b) => b.sent - a.sent);

      const rows = shown.map((s) => {
        const d = dealInfo.get(s.deal_id);
        return {
          deal_number: d?.deal_number ?? null, business: businessOf(d?.customer as Row), state: (d?.customer as Row | null)?.address_state ?? null,
          deal_status: d?.status ?? null, deal_href: dealHref(s.deal_id),
          funder: lenderName.get(s.lender_id) ?? "(funder not found)", funder_href: s.lender_id ? lenderHref(s.lender_id) : null,
          status: s.status, method: s.submission_method, submitted_at: s.submitted_at,
          delivered_at: s.delivered_at, delivery_failed_at: s.delivery_failed_at, delivery_error: redact(s.delivery_error, 200),
          opened_at: s.opened_at, response_at: s.response_at, response_type: s.response_type,
          funder_reply_summary: redact(s.response_summary, 400),
          funder_decline_reason: redact(s.decline_reason, 300), decline_category: s.decline_category ?? null,
          offer: s.offer_amount != null ? { amount: num(s.offer_amount), factor_rate: num(s.factor_rate), term_months: s.term_months, daily_payment: num(s.daily_payment), weekly_payment: num(s.weekly_payment), total_payback: num(s.total_payback), expires_at: s.offer_expires_at } : null,
          withdrawn_at: s.withdrawn_at,
        };
      });

      const seen = new Set<string>();
      const sources = rows.filter((x) => !seen.has(x.deal_href) && seen.add(x.deal_href)).map((x) => ({ label: `${x.deal_number ?? "Deal"} · ${x.business}`, href: x.deal_href }));
      return ok(
        {
          total_submissions: all.length,
          distinct_deals: uniq(all.map((s) => s.deal_id)).length,
          distinct_funders: uniq(all.map((s) => s.lender_id)).length,
          counted_as_sent: live.length,
          by_status: countBy(all, "status"),
          by_reply_type: countBy(all, (s) => s.response_type ?? "no reply recorded"),
          replied: all.filter((s) => s.response_at).length,
          awaiting_reply: all.filter((s) => !s.response_at).length,
          offers: all.filter((s) => s.offer_amount != null || OFFER_STATUSES.includes(s.status)).length,
          delivery_failed: all.filter((s) => s.delivery_failed_at).length,
          by_decline_category: countBy(all.filter((s) => s.status === "declined"), (s) => s.decline_category ?? "not classified"),
          by_funder: byFunder.slice(0, LIST_CAP),
          returned: rows.length,
          submissions: rows,
        },
        `deal_submissions, ${parts.join("; ")}. ${all.length} submissions matched (all read) across ${uniq(all.map((s) => s.deal_id)).length} deals and ${byFunder.length} funders; ${rows.length} listed, newest first. ` +
          `Decline reasons and reply summaries are the funder's reply as recorded on the row.`,
        { sources: [...sources, { label: "Processor board", href: "/admin/processor" }], truncated: rows.length < all.length },
      );
    },
  },
];
