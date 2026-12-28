// Product fit per deal — the newest underwriting run and what it says.
//
// MIRRORS
//  • "newest run" = highest `version` per deal, exactly as the deal page's
//    underwriting panel reads it (src/services/aiUnderwritingService.ts,
//    `.from("deal_underwriting")…order("version", { ascending: false })`).
//  • product_fit shape (engine uwFit/v1): supabase/migrations/
//    20261207b_deal_underwriting_product_fit.sql and src/lib/underwritingFit.ts —
//    rows[] per line, recommendation{kind,line,funder,amount,headline,detail},
//    to_check[], basis, status/status_reason.
//  • "open deal" = status NOT in QUEUE_CLOSED_STATUSES (src/services/dealService.ts).
//
// A deal with no run, or a run saved before product_fit existed, is RETURNED with
// that fact stated. It is never dropped from the list: a missing row would read
// as "nothing to say" when the truth is "nobody has looked".
import type { AskTool } from "../types.ts";
import {
  businessOf, chunk, type Db, dealHref, dealSource, fetchAll, limitOf, LIST_CAP, num, ok, range, rangeText,
  redact, resolveDealIds, type Row, str, strArr, uniq, unreadable, uuid,
} from "./_lib.ts";

/** src/services/dealService.ts QUEUE_CLOSED_STATUSES — keep in step. */
export const QUEUE_CLOSED_STATUSES = [
  "nurture", "declined", "dead", "funded", "renewal_eligible", "restructure_executed", "servicing",
];

// One unbroken literal: json-path picks keep the payload to a dozen numbers
// instead of the whole ~9 KB metrics document per run.
const UW_COLS =
  "id,deal_id,version,run_mode,created_at,risk_rating,affordability_rating,product_fit,true_avg_monthly_revenue:metrics->true_avg_monthly_revenue,revenue_trusted:metrics->verified_revenue_reportable,avg_daily_balance:metrics->avg_daily_balance,nsf_total:metrics->nsf_total,negative_days:metrics->negative_days,est_open_positions:metrics->est_open_positions,existing_daily_debit:metrics->existing_daily_debit,max_affordable_advance:metrics->max_affordable_advance,debt_service_pct:metrics->debt_service_pct,latest_statement_month:metrics->latest_statement_month,months_covered:metrics->months_covered,statements_analyzed:metrics->statements_analyzed";

export interface FitSummary {
  underwriting: "ok" | "no_underwriting_run" | "run_has_no_product_fit";
  explanation?: string;
  run?: Row;
  key_metrics?: Row;
  product_fit?: Row;
}

function shapeFit(fit: Row, includeRows: boolean): Row {
  const rows: Row[] = Array.isArray(fit.rows) ? fit.rows : [];
  const rec = fit.recommendation && typeof fit.recommendation === "object" ? fit.recommendation as Row : null;
  const out: Row = {
    status: fit.status ?? null,
    status_reason: fit.status_reason ?? null,
    recommendation: rec
      ? { kind: rec.kind ?? null, line: rec.line ?? null, funder: rec.funder ?? null, amount: num(rec.amount), headline: rec.headline ?? null, detail: rec.detail ?? null }
      : null,
    to_check: Array.isArray(fit.to_check) ? fit.to_check : [],
    revenue_basis: fit.basis ?? null,
    lines_checked: rows.length,
    verdict_counts: rows.reduce((a: Record<string, number>, r) => { const k = String(r.verdict ?? "unknown"); a[k] = (a[k] ?? 0) + 1; return a; }, {}),
    lines_that_fit: rows.filter((r) => r.verdict === "fits").map((r) => r.line),
    lines_that_may_fit: rows.filter((r) => r.verdict === "maybe").map((r) => r.line),
    computed_at: fit.computed_at ?? null,
  };
  if (includeRows) {
    out.rows = rows.map((r) => ({ line: r.line, verdict: r.verdict, funder: r.funder ?? null, amount: num(r.amount), needs: r.needs ?? null, merchant: r.merchant ?? null, note: r.note || null }));
  }
  return out;
}

/** Newest underwriting run per deal, plus the last attempt for deals with none. */
export async function latestUnderwriting(
  db: Db,
  dealIds: string[],
  includeRows: boolean,
): Promise<{ byDeal: Map<string, FitSummary>; error?: string }> {
  const byDeal = new Map<string, FitSummary>();
  const ids = uniq(dealIds);
  if (ids.length === 0) return { byDeal };

  // Pass 1 — light: which run is newest for each deal.
  const newest = new Map<string, Row>();
  for (const part of chunk(ids, 100)) {
    const res = await fetchAll(() =>
      db.from("deal_underwriting").select("id,deal_id,version,created_at", { count: "exact" })
        .in("deal_id", part).order("version", { ascending: false }).order("created_at", { ascending: false }).order("id", { ascending: false }));
    if (res.error !== undefined) return { byDeal, error: `deal_underwriting: ${res.error}` };
    if (res.truncated) return { byDeal, error: "deal_underwriting: more runs than this lookup pages through; narrow the deal list" };
    for (const r of res.rows) if (!newest.has(r.deal_id)) newest.set(r.deal_id, r);
  }

  // Pass 2 — the newest runs themselves.
  const runIds = [...newest.values()].map((r) => r.id);
  for (const part of chunk(runIds, 100)) {
    const { data, error } = await db.from("deal_underwriting").select(UW_COLS).in("id", part);
    if (error) return { byDeal, error: `deal_underwriting: ${error.message}` };
    for (const r of (data ?? []) as unknown as Row[]) {
      const run = { version: r.version, run_mode: r.run_mode, ran_at: r.created_at, risk_rating: r.risk_rating, affordability_rating: r.affordability_rating };
      const key_metrics = {
        avg_monthly_revenue: num(r.true_avg_monthly_revenue),
        revenue_figure_trusted: r.revenue_trusted ?? null,
        avg_daily_balance: num(r.avg_daily_balance),
        nsf_total: num(r.nsf_total),
        negative_days: num(r.negative_days),
        est_open_positions: num(r.est_open_positions),
        existing_daily_debit: num(r.existing_daily_debit),
        max_affordable_advance: num(r.max_affordable_advance),
        debt_service_pct: num(r.debt_service_pct),
        latest_statement_month: r.latest_statement_month ?? null,
        months_covered: num(r.months_covered),
        statements_analyzed: num(r.statements_analyzed),
      };
      if (r.product_fit && typeof r.product_fit === "object") {
        byDeal.set(r.deal_id, { underwriting: "ok", run, key_metrics, product_fit: shapeFit(r.product_fit as Row, includeRows) });
      } else {
        byDeal.set(r.deal_id, {
          underwriting: "run_has_no_product_fit",
          explanation: `Underwriting run v${r.version} exists but carries no product fit (it was saved before product fit was computed per run, or the fit step did not complete). This is "not computed", not "nothing fits". Re-run underwriting to get one.`,
          run, key_metrics,
        });
      }
    }
  }

  // Deals with no run at all: say so, and say what the last attempt did. A run
  // that timed out leaves no deal_underwriting row — only an attempt row.
  const none = ids.filter((id) => !byDeal.has(id));
  const lastAttempt = new Map<string, Row>();
  let attemptsError: string | null = null;
  for (const part of chunk(none, 100)) {
    const { data, error } = await db.from("deal_underwriting_attempts")
      .select("deal_id,started_at,finished_at,outcome,detail").in("deal_id", part).order("started_at", { ascending: false }).limit(1000);
    if (error) { attemptsError = error.message; break; }
    for (const a of (data ?? []) as Row[]) if (!lastAttempt.has(a.deal_id)) lastAttempt.set(a.deal_id, a);
  }
  for (const id of none) {
    const a = lastAttempt.get(id);
    byDeal.set(id, {
      underwriting: "no_underwriting_run",
      explanation: attemptsError
        ? `No underwriting run is saved for this deal. Whether one was attempted could not be read (${attemptsError}).`
        : a
          ? `No underwriting run is saved for this deal. The last attempt started ${a.started_at} and ended as "${a.outcome ?? "unfinished"}"${a.detail ? ` (${redact(a.detail, 200)})` : ""}.`
          : "No underwriting run is saved for this deal and no attempt is recorded. Product fit is unknown, not negative.",
    });
  }
  return { byDeal };
}

const DEAL_COLS =
  "id,deal_number,status,deal_type,amount_requested,lead_source,submitted_at,created_at,recommended_line,product_fit_source,product_fit_at,customer:customers!customer_id(business_name,first_name,last_name,address_state,industry)";

export const productFitTools: AskTool[] = [
  {
    name: "product_fit_for_deals",
    statusLabel: "Reading product fit",
    description:
      "For a SET of deals in one call, what the newest underwriting run says about product fit: the recommended line, funder and amount, open items to confirm, how many of our lines fit / may fit / do not, plus risk and affordability ratings and key statement metrics. " +
      "Choose the set with `scope`: 'submitted' = every deal with a funder submission (optionally only submissions sent between from/to); 'open' = every deal still in the working pipeline; 'deals' = the deals you name. " +
      "Every deal in the set is returned. A deal with no underwriting run, or a run with no product fit, is listed and says so — treat that as UNKNOWN, never as 'nothing fits'. Set include_rows=true for the line-by-line table (larger).",
    input_schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["submitted", "open", "deals"], description: "Which deals to report on." },
        from: { type: "string", description: "scope=submitted only: submissions sent at or after this ISO timestamp (with zone offset)." },
        to: { type: "string", description: "scope=submitted only: submissions sent before this ISO timestamp (exclusive)." },
        deal_numbers: { type: "array", items: { type: "string" }, description: "scope=deals: deal numbers, e.g. MF-2026-0442." },
        deal_ids: { type: "array", items: { type: "string" }, description: "scope=deals: deal ids." },
        business_name: { type: "string", description: "scope=deals: a business or owner name to look up instead of numbers." },
        statuses: { type: "array", items: { type: "string" }, description: "scope=open: only these deal statuses (e.g. bank_statements, docs_collected, application_sent)." },
        include_rows: { type: "boolean", description: "Include the per-line fit table for each deal. Default false." },
        limit: { type: "integer", description: `Max deals returned (default 30, max ${LIST_CAP}).` },
      },
      required: ["scope"],
    },
    async run(db, input) {
      const scope = str(input.scope);
      const includeRows = input.include_rows === true;
      const limit = limitOf(input.limit, 30);
      let dealIds: string[] = [];
      let setText = "";
      const subCount = new Map<string, number>();

      if (scope === "submitted") {
        const r = range(input);
        if (r.error) return unreadable(r.error);
        const res = await fetchAll(() => {
          let q = db.from("deal_submissions").select("id,deal_id,submitted_at", { count: "exact" });
          if (r.from) q = q.gte("submitted_at", r.from);
          if (r.to) q = q.lt("submitted_at", r.to);
          return q.order("submitted_at", { ascending: false }).order("id", { ascending: false });
        });
        if (res.error !== undefined) return unreadable(`Could not read deal_submissions: ${res.error}`);
        if (res.truncated) return unreadable(`That range holds ${res.total} submissions, more than this lookup reads in one pass. Narrow the dates.`);
        for (const s of res.rows) subCount.set(s.deal_id, (subCount.get(s.deal_id) ?? 0) + 1);
        dealIds = [...subCount.keys()];
        setText = `deals with at least one funder submission (${rangeText(r.from, r.to, "submitted_at")}): ${res.total} submissions across ${dealIds.length} deals`;
      } else if (scope === "open") {
        const statuses = strArr(input.statuses);
        const res = await fetchAll(() => {
          let q = db.from("deals").select("id,created_at", { count: "exact" });
          q = statuses.length ? q.in("status", statuses) : q.not("status", "in", `(${QUEUE_CLOSED_STATUSES.join(",")})`);
          return q.order("created_at", { ascending: false }).order("id", { ascending: false });
        });
        if (res.error !== undefined) return unreadable(`Could not read deals: ${res.error}`);
        dealIds = res.rows.map((d) => d.id);
        setText = statuses.length
          ? `deals whose status is one of ${statuses.join(", ")}: ${res.total}`
          : `open deals (status not in ${QUEUE_CLOSED_STATUSES.join(", ")}): ${res.total}`;
        if (res.truncated) return unreadable(`${res.total} deals match, more than this lookup reads in one pass. Pass statuses to narrow it.`);
      } else if (scope === "deals") {
        const ids = strArr(input.deal_ids).map((x) => uuid(x)).filter((x): x is string => !!x);
        const numbers = strArr(input.deal_numbers);
        dealIds = [...ids];
        const notFound: string[] = [];
        for (const n of numbers.slice(0, LIST_CAP)) {
          const r = await resolveDealIds(db, { deal_number: n });
          if (r.error) return unreadable(`Could not look up deal ${n}: ${r.error}`);
          if (r.ids.length === 0) notFound.push(n);
          dealIds.push(...r.ids);
        }
        const name = str(input.business_name);
        if (name) {
          const r = await resolveDealIds(db, { business_name: name });
          if (r.error) return unreadable(`Could not look up "${name}": ${r.error}`);
          if (r.ids.length === 0) notFound.push(name);
          dealIds.push(...r.ids);
        }
        dealIds = uniq(dealIds);
        setText = `${dealIds.length} named deal(s)${notFound.length ? `; NOT FOUND: ${notFound.join(", ")}` : ""}`;
        if (dealIds.length === 0) {
          return ok({ deals: [], not_found: notFound }, `No deal matched (${setText}). The lookup ran; nothing by those references exists.`);
        }
      } else {
        return unreadable("scope must be one of: submitted, open, deals");
      }

      const totalInSet = dealIds.length;
      if (totalInSet === 0) return ok({ deals: [], total_in_set: 0 }, `No deals in the set: ${setText}. The read succeeded; the set is empty.`);

      // Deal headers for the whole set (so ordering and the cap are honest).
      const deals: Row[] = [];
      for (const part of chunk(dealIds, 100)) {
        const { data, error } = await db.from("deals").select(DEAL_COLS).in("id", part);
        if (error) return unreadable(`Could not read deals: ${error.message}`);
        deals.push(...((data ?? []) as unknown as Row[]));
      }
      deals.sort((a, b) => String(b.submitted_at ?? b.created_at ?? "").localeCompare(String(a.submitted_at ?? a.created_at ?? "")));
      const shown = deals.slice(0, limit);

      // Underwriting state for the WHOLE set, so the summary counts are complete
      // even when the list is capped.
      const uw = await latestUnderwriting(db, deals.map((d) => d.id), includeRows);
      if (uw.error) return unreadable(`Could not read underwriting: ${uw.error}`);

      const stateCounts: Record<string, number> = { ok: 0, no_underwriting_run: 0, run_has_no_product_fit: 0 };
      const recCounts: Record<string, number> = {};
      for (const d of deals) {
        const s = uw.byDeal.get(d.id);
        const st = s?.underwriting ?? "no_underwriting_run";
        stateCounts[st] = (stateCounts[st] ?? 0) + 1;
        if (s?.product_fit) {
          const rec = (s.product_fit as Row).recommendation as Row | null;
          const k = rec?.line ? `${rec.line}${rec.funder ? ` — ${rec.funder}` : ""}` : `no line recommended (${rec?.kind ?? "none"})`;
          recCounts[k] = (recCounts[k] ?? 0) + 1;
        }
      }

      const rows = shown.map((d) => {
        const s = uw.byDeal.get(d.id)!;
        const c = d.customer as Row | null;
        return {
          deal_id: d.id,
          deal_number: d.deal_number,
          business: businessOf(c),
          state: c?.address_state ?? null,
          status: d.status,
          deal_type: d.deal_type,
          amount_requested: num(d.amount_requested),
          submissions: subCount.get(d.id) ?? undefined,
          href: dealHref(d.id),
          ...s,
          saved_on_deal_record: d.recommended_line || d.product_fit_source
            ? { recommended_line: d.recommended_line ?? null, source: d.product_fit_source ?? null, saved_at: d.product_fit_at ?? null }
            : null,
        };
      });

      return ok(
        {
          total_in_set: totalInSet,
          returned: rows.length,
          underwriting_state_counts: stateCounts,
          recommendation_counts: recCounts,
          deals: rows,
        },
        `Set: ${setText}. Product fit is read from each deal's newest underwriting run (highest version). ` +
          `${stateCounts.ok} have a product fit, ${stateCounts.run_has_no_product_fit} have a run without one, ${stateCounts.no_underwriting_run} have no run. ` +
          `Counts cover all ${totalInSet} deals; ${rows.length} are listed${rows.length < totalInSet ? `, newest first (capped at ${limit})` : ""}.`,
        { sources: rows.map((r) => dealSource({ id: r.deal_id, deal_number: r.deal_number, business: r.business })), truncated: rows.length < totalInSet },
      );
    },
  },
];
