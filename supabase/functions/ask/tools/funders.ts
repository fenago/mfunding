// Funders and programs — who funds what, their box, and state exclusions.
//
// MIRRORS
//  • Program criteria columns: PROGRAM_COLS + evaluateBox() in
//    src/services/funderAvailability.ts (the funder picker / availability check).
//    The product column is `product_type`.
//  • excluded_states semantics (same file, and the funder cheat sheet):
//      NULL          = the funder's state list is NOT ON FILE (unknown)
//      EMPTY array   = all states, confirmed on a source
//      listed states = those states are excluded
//    NULL is never reported as "all states".
//  • Free text passes through scrubLenderSecrets / scrubText
//    (supabase/functions/_shared/lenderSecrets.ts) BEFORE any clipping.
//
// NOT returned, deliberately: portal credentials or hints, anything from Vault,
// lender_documents, and funder paper state. Sentences that speak to whether an
// agreement is signed / counter-signed / executed are withheld from free text and
// the withholding is marked, and the category keys that record relationship
// evidence are dropped.
import { scrubLenderSecrets, scrubText } from "../../_shared/lenderSecrets.ts";
import type { AskTool } from "../types.ts";
import { countBy, lenderHref, limitOf, LIST_CAP, num, ok, redact, type Row, sanitizeLike, str, strArr, unreadable, uuid } from "./_lib.ts";

// Narrow on purpose: "signed and dated application" is a stip requirement and must
// survive; only text tying signed / executed / pending to an AGREEMENT (or to ISO
// onboarding paperwork) is cut.
const PAPER_NOUN = "(agreement|contract|\\biso\\b|onboarding|paperwork|\\bnda\\b|schedule a)";
const PAPER_VERB = "(signed|unsigned|not signed|executed|execution|on file|pending|missing|awaiting|outstanding|not (yet )?(returned|received))";
export const PAPER_STATE_RE = new RegExp(
  "(" + [
    "counter[- ]?sign", "unexecuted", "no agreement", "awaiting signature", "docusign", "boldsign", "lender-documents",
    // "executed ROK application" is a stip; any other "executed" is about paper.
    "\\bexecuted\\b(?!\\s+(\\w+\\s+)?application)",
    "\\bsigner\\b", "\\(signed\\b", "signed\\s+(on\\s+)?\\d", "signed schedule",
    "signed by", "\\bwe signed\\b", "\\bis signed\\b", "\\be-sign", "sign the agreement",
    `${PAPER_VERB}[^.\\n]{0,60}${PAPER_NOUN}`,
    `${PAPER_NOUN}[^.\\n]{0,60}${PAPER_VERB}`,
  ].join("|") + ")",
  "i",
);
const WITHHELD = "[sentence about agreement status withheld]";

/** Scrub credentials, then drop sentences about agreement/paper state, then mask
 *  long identifiers, then clip — in that order (clipping first can cut a line in
 *  half and leave the half that matters). */
export function funderText(v: unknown, max = 700): string | null {
  const scrubbed = scrubText(v);
  if (typeof scrubbed !== "string" || !scrubbed) return null;
  const lines = scrubbed.split(/\n+/).map((line) => {
    const parts = line.split(/(?<=[.!?;])\s+/).map((s) => (PAPER_STATE_RE.test(s) ? WITHHELD : s));
    const collapsed: string[] = [];
    for (const s of parts) if (!(s === WITHHELD && collapsed[collapsed.length - 1] === WITHHELD)) collapsed.push(s);
    return collapsed.join(" ");
  });
  return redact(lines.join("\n"), max);
}

/** Structured criteria keys safe to pass through from lenders.category.criteria. */
const CRITERIA_KEYS = [
  "fico_floor", "min_tib_months", "min_monthly_revenue", "min_deposits_monthly", "max_positions", "first_position_only", "no_first_position",
  "max_nsf_monthly", "negative_days_policy", "collections_policy", "states_coverage", "restricted_states", "restricted_industries",
  "preferred_industries", "remittance", "factor_range", "funding_speed", "min_amount", "max_amount", "min_funding_amount", "max_funding_amount",
  "renewal_policy", "required_docs", "confidence",
];
const CRITERIA_TEXT_KEYS = ["states_note", "positions_note", "fico_note", "revenue_note", "amount_note", "industries_note", "decline_signal", "max_funding_note"];

function shapeCategory(cat: unknown): Row | null {
  if (!cat || typeof cat !== "object") return null;
  const c = cat as Row;
  const crit = c.criteria && typeof c.criteria === "object" ? c.criteria as Row : {};
  const criteria: Row = {};
  for (const k of CRITERIA_KEYS) if (crit[k] !== undefined) criteria[k] = typeof crit[k] === "string" ? funderText(crit[k], 500) : crit[k];
  for (const k of CRITERIA_TEXT_KEYS) if (typeof crit[k] === "string") criteria[k] = funderText(crit[k], 500);
  if (Array.isArray(crit.decline_history)) {
    criteria.observed_declines = (crit.decline_history as Row[]).slice(0, 8).map((d) => ({ reason_category: d.reason_category, count: d.count, last_seen: d.last_seen, funder_quote: redact(d.last_seen_quote, 200) }));
  }
  return {
    paper_grades: c.paper ?? null,
    size_tier: c.size_tier ?? null,
    products: c.products ?? null,
    known_for: typeof c.known_for === "string" ? funderText(c.known_for, 300) : c.known_for ?? null,
    flags: c.flags ?? null,
    min_amount: c.min_amount ?? null,
    max_amount: c.max_amount ?? null,
    criteria,
  };
}

function stateVerdict(excluded: unknown, state: string): string {
  if (excluded === null || excluded === undefined) return "not on file (the funder's state list is unknown)";
  if (!Array.isArray(excluded)) return "not on file (unreadable value)";
  if (excluded.length === 0) return "allowed (all states, on a source)";
  return excluded.map((s) => String(s).toUpperCase()).includes(state) ? "EXCLUDED" : "allowed (not on the funder's exclusion list)";
}
function statesText(excluded: unknown): string {
  if (excluded === null || excluded === undefined) return "not on file";
  if (Array.isArray(excluded) && excluded.length === 0) return "none (all states, on a source)";
  return Array.isArray(excluded) ? excluded.join(", ") : "not on file";
}

const PROGRAM_COLS =
  "id,lender_id,product_type,is_active,approval_min,approval_max,term_text,min_credit_score,monthly_revenue_required,annual_revenue_required,time_in_business_months,cost_of_capital,time_to_approve,payment_frequency,points_min,points_max,max_position,max_open_positions,max_negative_days_month,max_nsfs_month,min_monthly_deposit_count,min_daily_balance,excluded_states,excluded_industries,industries_note,doc_bank_statement_months,important_details,required_documents,notes";

function shapeProgram(p: Row, state: string | null, full: boolean): Row {
  const out: Row = {
    product_type: p.product_type, is_active: p.is_active,
    approval_min: num(p.approval_min), approval_max: num(p.approval_max),
    min_credit_score: p.min_credit_score, monthly_revenue_required: num(p.monthly_revenue_required),
    time_in_business_months: p.time_in_business_months,
    max_position: p.max_position, max_open_positions: p.max_open_positions,
    max_nsfs_month: p.max_nsfs_month, max_negative_days_month: p.max_negative_days_month,
    min_monthly_deposit_count: p.min_monthly_deposit_count, min_daily_balance: num(p.min_daily_balance),
    excluded_states: statesText(p.excluded_states),
  };
  if (state) out[`state_${state}`] = stateVerdict(p.excluded_states, state);
  if (full) {
    Object.assign(out, {
      annual_revenue_required: num(p.annual_revenue_required), term: p.term_text, cost_of_capital: p.cost_of_capital,
      time_to_approve: p.time_to_approve, payment_frequency: p.payment_frequency,
      commission_points_min: num(p.points_min), commission_points_max: num(p.points_max),
      excluded_industries: p.excluded_industries ?? "not on file", industries_note: funderText(p.industries_note, 300),
      bank_statement_months_required: p.doc_bank_statement_months,
      required_documents: p.required_documents ?? null,
      important_details: Array.isArray(p.important_details) ? p.important_details.map((x: unknown) => funderText(x, 300)) : null,
      notes: funderText(p.notes, 500),
    });
  }
  return out;
}

export const funderTools: AskTool[] = [
  {
    name: "search_funders",
    statusLabel: "Searching funders",
    description:
      "Find funders (lenders) by name, directory status, product type, or by whether they fund a given US state. Returns each funder's headline box and one line per program (product_type, amounts, credit / revenue / time-in-business minimums, position and NSF limits, state exclusions). " +
      "State exclusions: 'not on file' means UNKNOWN, not allowed. Use get_funder for one funder in full.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Part of the funder's company name." },
        statuses: { type: "array", items: { type: "string" }, description: "Directory status: live_vendor (we can submit today), application_submitted, potential, inactive, rejected. Default: all." },
        product_type: { type: "string", description: "Only funders with a program of this type: mca, term_loan, line_of_credit, sba_loan, equipment_financing, invoice_factoring, asset_backed." },
        state: { type: "string", description: "Two-letter US state. Adds a per-program verdict for that state." },
        exclude_state_excluded: { type: "boolean", description: "With state: drop programs that EXCLUDE that state (keeps 'not on file')." },
        limit: { type: "integer", description: `Default 25, max ${LIST_CAP}.` },
      },
    },
    async run(db, input) {
      const limit = limitOf(input.limit);
      const parts: string[] = [];
      const state = str(input.state)?.toUpperCase() ?? null;
      if (state && !/^[A-Z]{2}$/.test(state)) return unreadable("state must be a two-letter code, e.g. TX");
      const productType = str(input.product_type);
      const statuses = strArr(input.statuses);

      let progQ = db.from("lender_programs").select(PROGRAM_COLS).limit(1000);
      if (productType) { progQ = progQ.eq("product_type", productType); parts.push(`with a ${productType} program`); }
      const progs = await progQ;
      if (progs.error) return unreadable(`Could not read lender_programs: ${progs.error.message}`);
      const programs = (progs.data ?? []) as Row[];
      if (programs.length >= 1000) return unreadable("lender_programs returned a full page (1,000 rows); the read may be cut short. Narrow by product_type.");
      const byLender = new Map<string, Row[]>();
      for (const p of programs) { if (!byLender.has(p.lender_id)) byLender.set(p.lender_id, []); byLender.get(p.lender_id)!.push(p); }

      let q = db.from("lenders").select(
        "id,company_name,status,lender_types,paper_types,funding_products,min_funding_amount,max_funding_amount,min_time_in_business,min_monthly_revenue,min_credit_score,funding_speed,stacking_policy,states_restricted,category", { count: "exact" });
      const query = str(input.query);
      if (query) { q = q.ilike("company_name", `%${sanitizeLike(query)}%`); parts.push(`name contains "${sanitizeLike(query)}"`); }
      if (statuses.length) { q = q.in("status", statuses); parts.push(`status in (${statuses.join(", ")})`); }
      const lend = await q.order("company_name").range(0, 999);
      if (lend.error) return unreadable(`Could not read lenders: ${lend.error.message}`);
      let lenders = (lend.data ?? []) as Row[];
      if ((lend.count ?? 0) > lenders.length) return unreadable(`${lend.count} funders match but only ${lenders.length} could be read in one page. Narrow the search.`);
      if (productType) lenders = lenders.filter((l) => byLender.has(l.id));

      const dropExcluded = state !== null && input.exclude_state_excluded === true;
      if (state) parts.push(`state verdict for ${state}${dropExcluded ? " (programs that exclude it removed)" : ""}`);
      const rows = lenders.map((l) => {
        let ps = byLender.get(l.id) ?? [];
        if (dropExcluded) ps = ps.filter((p) => stateVerdict(p.excluded_states, state!) !== "EXCLUDED");
        const cat = l.category && typeof l.category === "object" ? l.category as Row : null;
        return {
          lender_id: l.id, funder: l.company_name, status: l.status, href: lenderHref(l.id),
          lender_types: l.lender_types, paper_grades: cat?.paper ?? l.paper_types ?? null, products: l.funding_products,
          min_funding_amount: num(l.min_funding_amount), max_funding_amount: num(l.max_funding_amount),
          min_time_in_business_months: l.min_time_in_business, min_monthly_revenue: num(l.min_monthly_revenue), min_credit_score: l.min_credit_score,
          funding_speed: l.funding_speed,
          programs_on_file: ps.length,
          programs: ps.map((p) => shapeProgram(p, state, false)),
        };
      }).filter((r) => !(dropExcluded && productType && r.programs.length === 0));
      const shown = rows.slice(0, limit);
      return ok(
        { total_matching: rows.length, returned: shown.length, by_status: countBy(rows, "status"), funders: shown },
        `lenders + lender_programs${parts.length ? `, ${parts.join("; ")}` : ", no filters"}. ${rows.length} funders match (all read); ${shown.length} listed A–Z. ` +
          `State exclusions come from lender_programs.excluded_states: "not on file" means the funder's state list is unknown, an empty list means all states on a source.`,
        { sources: shown.map((r) => ({ label: r.funder as string, href: r.href as string })), truncated: shown.length < rows.length },
      );
    },
  },
  {
    name: "get_funder",
    statusLabel: "Opening the funder",
    description:
      "One funder in full, by name or id: status, products, every program's criteria (amounts, credit, revenue, time in business, positions, NSFs, negative days, state and industry exclusions, required documents, commission points), how we submit to them (email or portal, required stips), observed decline reasons from real replies, and our submission history with them. " +
      "Portal logins and agreement paperwork status are never included.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Part of the funder's company name." },
        lender_id: { type: "string" },
      },
    },
    async run(db, input) {
      const id = uuid(input.lender_id);
      const name = str(input.name);
      if (!id && !name) return unreadable("give name or lender_id");
      let q = db.from("lenders").select(
        "id,company_name,website,description,status,lender_types,paper_types,funding_products,partnership_types,primary_contact_name,primary_contact_email,primary_contact_phone,commission_type,commission_rate,commission_structure,commission_notes,min_funding_amount,max_funding_amount,min_time_in_business,min_monthly_revenue,min_credit_score,min_daily_balance,requires_collateral,factor_rate_range,term_lengths,advance_rate,funding_speed,stacking_policy,industries_restricted,industries_preferred,states_available,states_restricted,submission_email,submission_portal_url,submission_notes,notes,category");
      q = id ? q.eq("id", id) : q.ilike("company_name", `%${sanitizeLike(name!)}%`);
      const { data, error } = await q.order("company_name").limit(10);
      if (error) return unreadable(`Could not read lenders: ${error.message}`);
      const found = (data ?? []) as Row[];
      if (found.length === 0) return ok({ found: false }, `No funder found by ${id ? `id ${id}` : `name containing "${sanitizeLike(name!)}"`}. The lookup ran and matched nothing.`);
      if (found.length > 1) {
        const exact = found.filter((l) => String(l.company_name).toLowerCase() === name!.toLowerCase());
        if (exact.length !== 1) {
          return ok({ found: true, multiple_matches: true, matches: found.map((l) => ({ lender_id: l.id, funder: l.company_name, status: l.status, href: lenderHref(l.id) })) },
            `${found.length} funders' names contain "${sanitizeLike(name!)}". Call get_funder again with one lender_id.`,
            { sources: found.map((l) => ({ label: l.company_name, href: lenderHref(l.id) })) });
        }
        found.splice(0, found.length, exact[0]);
      }
      const l = scrubLenderSecrets(found[0]);
      const unread: string[] = [];
      const [progs, prof, subs] = await Promise.all([
        db.from("lender_programs").select(PROGRAM_COLS).eq("lender_id", l.id).order("product_type"),
        db.from("funder_submission_profiles").select("method,to_email,cc_emails,attach_docs,attachment_mode,max_statement_months,portal_url,portal_steps,required_stips,special_instructions,active,requires_industry_match,updated_at").eq("lender_id", l.id).limit(5),
        db.from("deal_submissions").select("status,submitted_at,response_at,response_type,offer_amount").eq("lender_id", l.id).limit(1000),
      ]);
      if (progs.error) unread.push(`programs (${progs.error.message})`);
      if (prof.error) unread.push(`submission recipe (${prof.error.message})`);
      if (subs.error) unread.push(`submission history (${subs.error.message})`);
      const sr = (subs.data ?? []) as Row[];

      const data2 = {
        found: true,
        funder: {
          lender_id: l.id, name: l.company_name, href: lenderHref(l.id), website: l.website, status: l.status,
          description: funderText(l.description, 500),
          lender_types: l.lender_types, paper_grades: l.paper_types, products: l.funding_products, partnership_types: l.partnership_types,
          primary_contact: { name: l.primary_contact_name, email: l.primary_contact_email, phone: l.primary_contact_phone },
          headline_box: {
            min_funding_amount: num(l.min_funding_amount), max_funding_amount: num(l.max_funding_amount),
            min_time_in_business_months: l.min_time_in_business, min_monthly_revenue: num(l.min_monthly_revenue),
            min_credit_score: l.min_credit_score, min_daily_balance: num(l.min_daily_balance), requires_collateral: l.requires_collateral,
            factor_rate_range: l.factor_rate_range, term_lengths: l.term_lengths, advance_rate: l.advance_rate,
            funding_speed: l.funding_speed, stacking_policy: funderText(l.stacking_policy, 300),
            industries_restricted: l.industries_restricted, industries_preferred: l.industries_preferred,
            states_available: l.states_available, states_restricted: l.states_restricted,
          },
          commission: { type: l.commission_type, rate: num(l.commission_rate), structure: funderText(l.commission_structure, 300), notes: funderText(l.commission_notes, 300) },
          notes: funderText(l.notes, 900),
          intelligence: shapeCategory(l.category),
        },
        programs: progs.error ? null : ((progs.data ?? []) as Row[]).map((p) => shapeProgram(p, null, true)),
        how_we_submit: prof.error ? null : {
          submission_email: l.submission_email, portal_url: l.submission_portal_url, notes: funderText(l.submission_notes, 700),
          recipes: ((prof.data ?? []) as Row[]).map((p) => ({
            method: p.method, active: p.active, to_email: p.to_email, cc_emails: p.cc_emails, attach_docs: p.attach_docs,
            attachment_mode: p.attachment_mode, max_statement_months: p.max_statement_months, portal_url: p.portal_url,
            portal_steps: Array.isArray(p.portal_steps) ? p.portal_steps.map((x: unknown) => funderText(x, 300)) : null,
            required_stips: p.required_stips, special_instructions: funderText(p.special_instructions, 600),
            requires_industry_match: p.requires_industry_match, updated_at: p.updated_at,
          })),
        },
        our_history_with_them: subs.error ? null : {
          submissions: sr.length, by_status: countBy(sr, "status"), replied: sr.filter((s) => s.response_at).length,
          offers: sr.filter((s) => s.offer_amount != null).length,
          last_submitted_at: sr.map((s) => s.submitted_at).filter(Boolean).sort().pop() ?? null,
        },
        could_not_read: unread,
      };
      return ok(
        data2,
        `Funder ${l.company_name} (status ${l.status}): the lenders row, ${progs.error ? "programs unreadable" : `${(progs.data ?? []).length} programs`}, ` +
          `${prof.error ? "submission recipe unreadable" : `${(prof.data ?? []).length} submission recipe(s)`}, ${subs.error ? "history unreadable" : `${sr.length} past submissions`}. ` +
          `Credential lines and sentences about agreement status are withheld from free text and marked where removed. ` +
          `excluded_states "not on file" means unknown.` + (unread.length ? ` COULD NOT READ: ${unread.join("; ")}.` : ""),
        { sources: [{ label: l.company_name as string, href: lenderHref(l.id as string) }, { label: "Funder cheat sheet", href: "/admin/cheat-sheet" }] },
      );
    },
  },
];
