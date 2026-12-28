// Setter and call performance by person and date range.
//
// MIRRORS src/pages/admin/SetterPerformancePage.tsx — the Setters scorecard tab.
// Same view (v_setter_dial_calls: BOTH dialers, WAVV + GHL click-to-call,
// deduped), same paged read checked against the server's exact count, and the
// SAME predicates copied below: isScored, reachedHuman, dispositionOf, isDerived,
// isConversation, POSITIVE_/CONVERSATION_/APPLICATION_DISPOSITIONS, makeMerchantKey,
// the per-setter fold (setterRows) and computeFunnel. If the page's vocabulary
// changes, change it here too — the page comment says the same vocabulary is also
// duplicated server-side in setter_dial_ceiling.
//
// Things the page is explicit about, carried over verbatim in behaviour:
//  • WAVV's `human` flag is NOT used (it marks voicemails as human).
//  • GHL click-to-calls count as a dial and a connect and then STOP: they carry
//    no disposition and no voicemail signal, so they are removed from BOTH sides
//    of every rate below Connects — never counted as zeros.
//  • Positives are MERCHANT × DISPOSITION, not calls.
//  • Derived dispositions are reported beside, never inside, the typed counts.
//  • If the WAVV key is invalid the mirror cannot pull: that is UNREADABLE.
//
// This does NOT read deals.contact_attempts / first_attempt_at / last_attempt_at /
// spoke_at — those columns are blind to WAVV dialing.
import type { AskTool } from "../types.ts";
import { chunk, fetchAll, ok, pct, range, type Row, sanitizeLike, staffNames, str, uniq, unreadable } from "./_lib.ts";

const CALLS_VIEW = "v_setter_dial_calls";
const AGG_ROW_CAP = 20000;
const CALL_COLS =
  "wavv_call_id,source,started_at,answered_at,seconds,outcome,disposition,disposition_effective,disposition_source,phone,contact_id,caller_id,setter_id,setter_name,caller_label,note";

const POSITIVE_DISPOSITIONS = ["Full App + Statements", "Full Application", "Partial Application", "Appointment Set", "Interested", "Callback", "Application Sent"];
const APPLICATION_DISPOSITIONS = ["Full App + Statements", "Full Application", "Partial Application", "Application Sent"];
const CONVERSATION_DISPOSITIONS = ["Full App + Statements", "Full Application", "Interested", "Not Interested", "Appointment Set", "Callback", "Do Not Contact", "Application Sent"];
const NON_HUMAN_OUTCOMES = new Set(["VOICEMAIL", "NO_VOICEMAIL", "NO_ANSWER", "NO_CALLBACK"]);
const NON_HUMAN_DISPOSITIONS = ["Voice Message", "No Answer"];

const isScored = (r: Row) => r.source !== "ghl";
function reachedHuman(r: Row): boolean {
  if (!isScored(r)) return false;
  if (!r.answered_at) return false;
  if (r.outcome && NON_HUMAN_OUTCOMES.has(String(r.outcome).toUpperCase())) return false;
  if (r.disposition && NON_HUMAN_DISPOSITIONS.includes(r.disposition)) return false;
  if (r.note && /^\s*played voicemail/i.test(r.note)) return false;
  return true;
}
const dispositionOf = (r: Row): string | null => r.disposition_effective ?? r.disposition ?? null;
const isDerived = (r: Row) => r.disposition_source === "derived";
function last10(p: unknown): string {
  const d = String(p ?? "").replace(/\D/g, "").slice(-10);
  return d.length === 10 ? d : "";
}
function makeMerchantKey(calls: Row[]): (r: Row) => string {
  const phoneToContact = new Map<string, string>();
  for (const r of calls) {
    if (!r.contact_id) continue;
    const digits = last10(r.phone);
    if (digits && !phoneToContact.has(digits)) phoneToContact.set(digits, r.contact_id);
  }
  return (r) => {
    if (r.contact_id) return `c:${r.contact_id}`;
    const digits = last10(r.phone);
    if (!digits) return `x:${r.wavv_call_id}`;
    const via = phoneToContact.get(digits);
    return via ? `c:${via}` : `p:${digits}`;
  };
}

interface Acc {
  key: string; name: string; attributed: boolean;
  dials: number; connects: number; ghlDials: number; scoredConnects: number;
  human: number; conversations: number; conversationsDerived: number;
  seconds: number; connectedSeconds: number; humanSeconds: number;
  phones: Set<string>; days: Set<string>; lines: Set<string>; personName: string | null;
  positiveKeys: Set<string>; appKeys: Set<string>; typedPos: Set<string>; derivedPos: Set<string>;
}
const blank = (key: string, name: string, attributed: boolean): Acc => ({
  key, name, attributed, dials: 0, connects: 0, ghlDials: 0, scoredConnects: 0, human: 0, conversations: 0, conversationsDerived: 0,
  seconds: 0, connectedSeconds: 0, humanSeconds: 0, phones: new Set(), days: new Set(), lines: new Set(), personName: null,
  positiveKeys: new Set(), appKeys: new Set(), typedPos: new Set(), derivedPos: new Set(),
});

function fold(a: Acc, r: Row, merchantKey: (r: Row) => string, dayOf: (iso: string) => string) {
  const scored = isScored(r);
  a.dials++;
  if (!scored) a.ghlDials++;
  const secs = Number(r.seconds) || 0;
  a.seconds += secs;
  if (r.answered_at) {
    a.connects++;
    a.connectedSeconds += secs;
    if (scored) a.scoredConnects++;
  }
  if (scored) {
    if (reachedHuman(r)) { a.human++; a.humanSeconds += secs; }
    const d = dispositionOf(r);
    const derived = isDerived(r);
    if (d && CONVERSATION_DISPOSITIONS.includes(d)) {
      if (derived) a.conversationsDerived++; else a.conversations++;
    }
    if (d && POSITIVE_DISPOSITIONS.includes(d)) {
      const mk = merchantKey(r);
      if (derived) a.derivedPos.add(mk);
      else {
        a.positiveKeys.add(`${mk}|${d}`);
        a.typedPos.add(mk);
        if (APPLICATION_DISPOSITIONS.includes(d)) a.appKeys.add(`${mk}|${d}`);
      }
    }
  }
  if (r.phone) a.phones.add(r.phone);
  if (r.started_at) a.days.add(dayOf(r.started_at));
  if (r.caller_label ?? r.caller_id) a.lines.add(r.caller_label ?? r.caller_id);
  if (!a.personName && r.setter_name) a.personName = r.setter_name;
}

function shape(a: Acc): Row {
  const scoredDials = a.dials - a.ghlDials;
  return {
    setter: a.name,
    attributed_to_a_person: a.attributed,
    dialed_from: [...a.lines].slice(0, 6),
    dials: a.dials,
    connects: a.connects,
    connect_rate_pct: pct(a.connects, a.dials),
    ghl_click_to_call_dials: a.ghlDials,
    wavv_dials: scoredDials,
    wavv_connects: a.scoredConnects,
    reached_a_human: a.human,
    human_rate_pct_of_wavv_connects: pct(a.human, a.scoredConnects),
    conversations: a.conversations,
    conversations_derived_not_in_headline: a.conversationsDerived,
    conversation_rate_pct_of_wavv_dials: pct(a.conversations, scoredDials),
    positive_outcomes_merchants: a.positiveKeys.size,
    positive_outcomes_derived_extra_merchants: [...a.derivedPos].filter((m) => !a.typedPos.has(m)).length,
    applications_taken_by_disposition: a.appKeys.size,
    total_call_minutes_all_dials: Math.round(a.seconds / 6) / 10,
    talk_minutes_on_human_calls: Math.round(a.humanSeconds / 6) / 10,
    connected_minutes_all_answered: Math.round(a.connectedSeconds / 6) / 10,
    unique_numbers_dialed: a.phones.size,
    active_days: a.days.size,
  };
}

export const callTools: AskTool[] = [
  {
    name: "setter_performance",
    statusLabel: "Reading the setter scorecard",
    description:
      "How the setters performed on the phones over a date range, per person and for the team: dials, connects, reached-a-human, conversations, positive outcomes, applications taken, talk minutes, active days — the same numbers as the Setter Performance page. " +
      "Also per person from the pipeline: appointments set, applications sent and deals funded in the range. " +
      "from and to are REQUIRED ISO timestamps. For 'last week' pass Monday 00:00 to the next Monday 00:00 in US Eastern. " +
      "Covers both dialers (WAVV and GHL click-to-call). Rows not tied to a person appear under the outbound number that made them.",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Range start, ISO timestamp with zone offset, inclusive." },
        to: { type: "string", description: "Range end, ISO timestamp with zone offset, exclusive." },
        setter: { type: "string", description: "Only rows whose setter name contains this." },
      },
      required: ["from", "to"],
    },
    async run(db, input, ctx) {
      const r = range(input, true);
      if (r.error) return unreadable(r.error);
      const from = r.from!, to = r.to!;

      // Is the mirror itself trustworthy right now? (page rule 1)
      const st = await db.from("platform_settings").select("value").eq("key", "wavv_sync").maybeSingle();
      if (st.error) return unreadable(`Could not read the WAVV sync state (${st.error.message}), so there is no way to tell whether the call mirror is current.`);
      const sync = (st.data?.value ?? null) as Row | null;
      if (sync?.key_invalid === true || sync?.last_status === "key_invalid") {
        return unreadable("The WAVV API key is invalid, so the call mirror cannot pull new calls. Dial counts for this range would be missing calls, not real zeros. Fix the key in Setter Performance → Operations before trusting any number.");
      }

      const res = await fetchAll(() =>
        db.from(CALLS_VIEW).select(CALL_COLS, { count: "exact" }).gte("started_at", from).lt("started_at", to)
          .order("started_at", { ascending: false }).order("wavv_call_id", { ascending: false }), AGG_ROW_CAP);
      if (res.error !== undefined) return unreadable(`Could not read ${CALLS_VIEW}: ${res.error}. This is a failed read, not an empty floor.`);
      if (res.truncated) return unreadable(`The range holds ${res.total} calls, above the ${AGG_ROW_CAP}-row ceiling this scorecard folds (the page stops at the same ceiling). Ask for a shorter range; a partial fold would under-count everyone.`);
      const seen = new Set<string>();
      const calls: Row[] = [];
      for (const c of res.rows) { if (seen.has(c.wavv_call_id)) continue; seen.add(c.wavv_call_id); calls.push(c); }

      const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.timeZone || "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
      const dayOf = (iso: string) => dayFmt.format(new Date(iso));
      const merchantKey = makeMerchantKey(calls);
      const team = blank("team", "Team total", false);
      const acc = new Map<string, Acc>();
      for (const c of calls) {
        const attributed = !!c.setter_id;
        const key = attributed ? c.setter_id : c.source === "ghl" ? `ghl:${c.setter_name ?? "unknown"}` : `caller:${c.caller_id ?? "unknown"}`;
        let a = acc.get(key);
        if (!a) { a = blank(key, c.setter_name ?? c.caller_label ?? c.caller_id ?? "Unknown number", attributed); acc.set(key, a); }
        fold(a, c, merchantKey, dayOf);
        fold(team, c, merchantKey, dayOf);
      }

      // Name each attributed row by the PERSON. The view leaves setter_name null on
      // WAVV rows that are mapped to a setter by number, so the first row seen is
      // not a reliable name: prefer any row's setter_name, then the staff
      // directory, and only then the line label.
      const people = await staffNames(db, [...acc.values()].filter((a) => a.attributed).map((a) => a.key));
      for (const a of acc.values()) {
        if (!a.attributed) continue;
        a.name = a.personName ?? people.names.get(a.key) ?? `${a.name} (mapped to a setter whose name could not be read)`;
      }

      // Pipeline outcomes per person — same read as the page's loadDeals().
      const notes: string[] = [];
      if (people.error) notes.push(`Staff names could not be read (${people.error}); some rows are shown by line label.`);
      const byPerson = new Map<string, { appts: number; apps: number; appsInferred: number; funded: number; amount: number }>();
      const b = (id: string) => { let x = byPerson.get(id); if (!x) { x = { appts: 0, apps: 0, appsInferred: 0, funded: 0, amount: 0 }; byPerson.set(id, x); } return x; };
      const inRange = (v: string | null) => !!v && v >= from && v < to;
      let pipelineReadable = true;
      const dealsRes = await db.from("deals")
        .select("id,assigned_closer_id,application_sent_by,application_sent_attribution,appointment_at,application_sent_at,funded_at,amount_funded,status")
        .or(`and(appointment_at.gte.${from},appointment_at.lt.${to}),and(application_sent_at.gte.${from},application_sent_at.lt.${to}),and(funded_at.gte.${from},funded_at.lt.${to})`)
        .limit(1000);
      let phantomCheck = "checked";
      if (dealsRes.error) {
        pipelineReadable = false;
        notes.push(`Appointments / applications sent / funded could not be read (${dealsRes.error.message}); those columns are null, meaning unknown.`);
      } else {
        const deals = (dealsRes.data ?? []) as Row[];
        if (deals.length >= 1000) { pipelineReadable = false; notes.push("More than 1,000 deals moved in this range; pipeline columns are withheld rather than under-counted. Ask for a shorter range."); }
        // Phantom sends: a deal BORN at application_sent never had an application
        // sent by anyone. The page excludes them via deal_application_status.
        const sentIds = uniq(deals.filter((d) => inRange(d.application_sent_at)).map((d) => d.id as string));
        const phantom = new Set<string>();
        if (sentIds.length) {
          let got = 0; let rpcErr: string | null = null;
          for (const part of chunk(sentIds, 200)) {
            const s = await db.rpc("deal_application_status", { p_deal_ids: part });
            if (s.error) { rpcErr = s.error.message; break; }
            for (const row of (s.data ?? []) as Row[]) { got++; if (row.born_at_application_sent) phantom.add(row.deal_id); }
          }
          if (rpcErr || got < sentIds.length) {
            phantomCheck = "unreadable";
            notes.push(`The application-status check that removes phantom sends ${rpcErr ? `failed (${rpcErr})` : `returned ${got} of ${sentIds.length} deals (it only answers for the signed-in staff member's view)`}. applications_sent therefore may include deals created directly at "application sent" that nobody actually sent.`);
          }
        }
        if (pipelineReadable) {
          for (const d of deals) {
            if (d.assigned_closer_id) {
              const x = b(d.assigned_closer_id);
              if (inRange(d.appointment_at)) x.appts++;
              if (inRange(d.funded_at) && d.status === "funded") { x.funded++; x.amount += Number(d.amount_funded) || 0; }
            }
            if (d.application_sent_by && !phantom.has(d.id) && inRange(d.application_sent_at)) {
              const x = b(d.application_sent_by);
              x.apps++;
              if (d.application_sent_attribution && d.application_sent_attribution !== "recorded") x.appsInferred++;
            }
          }
        }
      }

      const ex = await db.from("v_setter_dial_calls_excluded").select("excluded_person,excluded_reason").gte("started_at", from).lt("started_at", to).limit(1000);
      const excluded = ex.error ? null : (ex.data ?? []).length;
      if (ex.error) notes.push(`Could not check which dials were excluded from the scorecard (${ex.error.message}).`);

      const filter = str(input.setter);
      let rows: Row[] = [...acc.values()].map((a): Row => {
        const p = a.attributed && pipelineReadable ? (byPerson.get(a.key) ?? { appts: 0, apps: 0, appsInferred: 0, funded: 0, amount: 0 }) : null;
        return {
          ...shape(a),
          appointments_set: p ? p.appts : null,
          applications_sent: p ? p.apps : null,
          applications_sent_with_inferred_sender: p ? p.appsInferred : null,
          deals_funded: p ? p.funded : null,
          funded_amount: p ? p.amount : null,
        };
      }).sort((x, y) => (y.dials as number) - (x.dials as number));
      if (filter) {
        const f = sanitizeLike(filter).toLowerCase();
        rows = rows.filter((x) => String(x.setter).toLowerCase().includes(f));
      }
      const truncated = rows.length > 50;

      return ok(
        {
          range: { from, to },
          call_mirror: { last_sync_at: sync?.last_sync_at ?? null, last_status: sync?.last_status ?? null, last_error: sync?.last_error ?? null },
          team_total: shape(team),
          setters: rows.slice(0, 50),
          dials_excluded_from_scorecard: excluded,
          applications_sent_phantom_check: phantomCheck,
          notes,
          definitions: {
            connect: "the call was answered (by a person or a machine)",
            reached_a_human: "answered, and nothing says machine: outcome is not VOICEMAIL / NO_VOICEMAIL / NO_ANSWER / NO_CALLBACK, not dispositioned 'Voice Message' or 'No Answer', no 'Played voicemail' note. WAVV calls only.",
            conversation: `the setter dispositioned the call as a talk (${CONVERSATION_DISPOSITIONS.join(", ")}). Undispositioned real talks are NOT counted, so under-dispositioning under-reports this.`,
            positive_outcome: `merchants (not calls) dispositioned ${POSITIVE_DISPOSITIONS.join(", ")}`,
            null_pipeline_columns: "a row not tied to a person (an unmapped outbound number) has no pipeline attribution: null means not attributable, not zero",
          },
        },
        `${CALLS_VIEW} (WAVV + GHL click-to-call, deduped), started_at from ${from} (inclusive) to ${to} (exclusive): ${calls.length} calls read of ${res.total} counted by the server, folded into ${acc.size} setter/number rows${filter ? `, ${rows.length} matching "${filter}"` : ""}. ` +
          `Call mirror last synced ${sync?.last_sync_at ?? "unknown"} (status ${sync?.last_status ?? "unknown"}). ` +
          `Pipeline columns come from deals whose appointment_at / application_sent_at / funded_at falls in the range.` +
          (notes.length ? ` CAVEATS: ${notes.join(" ")}` : ""),
        { sources: [{ label: "Setter Performance", href: "/admin/setter-performance" }], truncated },
      );
    },
  },
];
