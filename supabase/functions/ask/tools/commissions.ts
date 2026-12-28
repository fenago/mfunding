// Commissions.
//
// MIRRORS getCommissionSummary() and getAllCommissions() in
// src/services/commissionService.ts (the Commissions dashboard): totals are sums
// of gross_commission by payment_status, plus company_amount / closer_amount /
// override_amount; rows carry the closer, sub-ISO and deal. The date filter is on
// commissions.created_at, as on the page.
//
// Super admin only — the Commissions and Revenue pages are `roles: SUPER` in
// src/components/admin/AdminSidebar.tsx.
import type { AskTool } from "../types.ts";
import { countBy, dealHref, fetchAll, limitOf, LIST_CAP, num, ok, range, rangeText, redact, type Row, str, sum, superOnly, unreadable } from "./_lib.ts";

const STATUSES = ["pending", "funder_paid", "closer_paid", "completed", "clawback"];

export const commissionTools: AskTool[] = [
  {
    name: "commissions_summary",
    statusLabel: "Reading commissions",
    description:
      "Commission records: totals by payment status (pending, funder paid, closer paid, completed, clawback), gross commission, the company's share, closer payouts and sub-ISO overrides, plus the individual rows with deal, closer and amounts. " +
      "Optional from/to on when the commission was recorded. Super admin only. " +
      "A commission row is created when a deal reaches funded, so zero rows means no deal has been recorded as funded in the range.",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Recorded at or after this ISO timestamp." },
        to: { type: "string", description: "Recorded before this ISO timestamp." },
        payment_status: { type: "string", enum: STATUSES },
        limit: { type: "integer", description: `Rows to list (default 25, max ${LIST_CAP}).` },
      },
    },
    async run(db, input, ctx) {
      const gate = superOnly(ctx, "Commission data");
      if (gate) return gate;
      const r = range(input);
      if (r.error) return unreadable(r.error);
      const status = str(input.payment_status);
      const limit = limitOf(input.limit);
      const res = await fetchAll(() => {
        let q = db.from("commissions").select(
          "id,deal_id,gross_commission,commission_points,closer_split_percentage,closer_amount,company_amount,override_points,override_amount,payment_status,funder_paid_at,closer_paid_at,approved_at,clawback_amount,clawback_reason,hold_reason,commission_basis,basis_label,created_at,closer:closers(first_name,last_name),sub_iso:sub_isos(company_name),deal:deals(deal_number,amount_funded,deal_type)",
          { count: "exact" });
        if (r.from) q = q.gte("created_at", r.from);
        if (r.to) q = q.lt("created_at", r.to);
        if (status) q = q.eq("payment_status", status);
        return q.order("created_at", { ascending: false }).order("id", { ascending: false });
      });
      if (res.error !== undefined) return unreadable(`Could not read commissions: ${res.error}`);
      if (res.truncated) return unreadable(`${res.total} commission rows match, more than this lookup reads. Narrow the dates.`);
      const all = res.rows;
      const by = (s: string) => all.filter((c) => c.payment_status === s);
      const rows = all.slice(0, limit).map((c) => ({
        deal_number: (c.deal as Row | null)?.deal_number ?? null, deal_href: c.deal_id ? dealHref(c.deal_id) : null,
        deal_type: (c.deal as Row | null)?.deal_type ?? null, amount_funded: num((c.deal as Row | null)?.amount_funded),
        closer: c.closer ? [(c.closer as Row).first_name, (c.closer as Row).last_name].filter(Boolean).join(" ") : null,
        sub_iso: (c.sub_iso as Row | null)?.company_name ?? null,
        gross_commission: num(c.gross_commission), commission_points: num(c.commission_points), basis: c.basis_label ?? c.commission_basis ?? null,
        closer_split_pct: num(c.closer_split_percentage), closer_amount: num(c.closer_amount), company_amount: num(c.company_amount),
        override_amount: num(c.override_amount), payment_status: c.payment_status,
        funder_paid_at: c.funder_paid_at, closer_paid_at: c.closer_paid_at, approved_at: c.approved_at,
        clawback_amount: num(c.clawback_amount), clawback_reason: redact(c.clawback_reason, 200), hold_reason: redact(c.hold_reason, 200),
        recorded_at: c.created_at,
      }));
      return ok(
        {
          commission_count: all.length,
          by_payment_status: countBy(all, "payment_status"),
          total_gross_commission: sum(all, "gross_commission"),
          total_company_revenue: sum(all, "company_amount"),
          total_closer_payouts: sum(all, "closer_amount"),
          total_sub_iso_overrides: sum(all, "override_amount"),
          gross_pending: sum(by("pending"), "gross_commission"),
          gross_funder_paid: sum(by("funder_paid"), "gross_commission"),
          gross_closer_paid: sum(by("closer_paid"), "gross_commission"),
          gross_completed: sum(by("completed"), "gross_commission"),
          total_clawback: sum(by("clawback"), "clawback_amount"),
          returned: rows.length,
          commissions: rows,
        },
        `commissions table, ${rangeText(r.from, r.to, "created_at")}${status ? `, payment_status = ${status}` : ""}. ${all.length} rows matched (all read); ${rows.length} listed, newest first.` +
          (all.length === 0 ? " The read succeeded and the result is genuinely empty: no commission is recorded for this filter (a commission row is created when a deal is marked funded)." : ""),
        { sources: [{ label: "Commissions", href: "/admin/commissions" }], truncated: rows.length < all.length },
      );
    },
  },
];
