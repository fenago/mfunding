// Staff-only rules for the application that are OURS, not one funder's product sheet:
//
//   1. THE BUSINESS STATE. Two separate questions, both answered from the tables
//      Product Fit already uses (lines.ts), so the two screens cannot disagree:
//        · are WE allowed to broker this product there — BROKER_FILING, against what
//          we are registered for (platform_settings.broker_registrations);
//        · will the FUNDER fund there — STATE_COVERAGE.
//      Plus the states where a disclosure goes to the merchant before signing.
//   2. A PERSONAL CHECKING ACCOUNT. Bitty will not take one. Momentum Gig will — so
//      the answer is a route, not a dead end.
//
// Kept out of @/lib/universalApp on purpose: that library is in the merchant's own
// page, and none of this belongs there.
//
// BROKER_FILING was read from statute text on 2026-12-28 and is not yet confirmed by
// counsel. Every flag that rests on it says so.
import {
  BROKER_CLASS_WORDS, LINES, STATE_COVERAGE,
  type BrokerProductClass, type BrokerRegistrations,
} from "@/components/admin/products/lines";
import { brokerFilingRow, isBrokerRegistered, money } from "@/lib/productFit";
import { START_NEXT } from "@/lib/startApplication";
import { fundersFor, passes, PRODUCT_LABELS, type Alternative, type Answers, type Flag, type UProduct } from "@/lib/universalApp";

export type Registrations = { brokerRegistrations: BrokerRegistrations | null; brokerRegistrationsUnread: boolean };
/** Where a merchant with a personal account goes. `open: false` = this route is closed to them, and `why` says so. */
export type AccountRoute = { open: boolean; heading: string; why: string; checks: { ok: boolean | null; text: string }[]; link: string | null };
export type StaffReview = { flags: Flag[]; alternatives: Alternative[]; accountRoute: AccountRoute | null };

const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "Washington DC",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska",
  NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas",
  UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico",
};
const BY_NAME = new Map(Object.entries(STATES).map(([code, name]) => [name.toLowerCase(), code]));

export function stateOf(answers: Answers): { code: string; name: string } | "unknown" | null {
  const t = String(answers.business_state ?? "").trim();
  if (t.length < 2) return null; // blank, or still being typed
  const code = STATES[t.toUpperCase()] ? t.toUpperCase() : BY_NAME.get(t.toLowerCase());
  return code ? { code, name: STATES[code] } : "unknown";
}

const CLASS_OF: Record<UProduct, BrokerProductClass> = { advance: "advance", term_loan: "loan", line_of_credit: "loan", sba: "sba", equipment: "equipment" };
const THING: Record<UProduct, string> = { advance: "an advance", term_loan: "a term loan", line_of_credit: "a line of credit", sba: "an SBA loan", equipment: "equipment financing" };
const CHECKED = "read from the statute on 28 Dec 2026; counsel has not confirmed it yet";
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

type Filing = { level: "red" | "amber" | "info"; message: string; basis: string } | null;

/** Our side: may we broker this product in this state, at this size? null = nothing on file says otherwise. */
function filing(product: UProduct, state: { code: string; name: string }, amount: number | null, regs: Registrations, today: string): Filing {
  const cls = CLASS_OF[product];
  const row = brokerFilingRow(state.code, cls);
  if (!row) return null;
  const words = BROKER_CLASS_WORDS[cls];
  const basis = [`${row.cite} — ${CHECKED}.`, row.note, row.route].filter(Boolean).join(" ");
  if (row.status === "unclear") {
    return { level: "amber", message: `Check first: it is unclear whether we need a licence to broker ${words} in ${state.name}.`, basis };
  }
  const limit = row.upTo ? (row.upTo.inclusive ? `${money(row.upTo.amount)} or less` : `under ${money(row.upTo.amount)}`) : null;
  if (row.upTo && amount !== null && (row.upTo.inclusive ? amount > row.upTo.amount : amount >= row.upTo.amount)) {
    return { level: "info", message: `${state.name} only requires us to be registered for ${words} at ${limit}. This ask is above that.`, basis };
  }
  if (isBrokerRegistered(regs.brokerRegistrations, state.code, cls, today)) return null;
  if (regs.brokerRegistrationsUnread) {
    return { level: "amber", message: `${state.name} requires us to be registered to broker ${words}, and our registrations could not be read just now. Confirm before sending.`, basis };
  }
  if (limit && amount === null) {
    return { level: "amber", message: `We are not registered in ${state.name}, and ${words} at ${limit} need it. Ask how much they want.`, basis };
  }
  return { level: "red", message: `We can't do ${THING[product]} in ${state.name}${limit ? ` at ${limit}` : ""}: we are not registered to broker ${words} there.`, basis };
}

/** The lines whose funders an application for this product can go to. */
const LINES_FOR: Record<UProduct, string[]> = { advance: ["micro", "wc", "bridge", "gig"], term_loan: ["term"], line_of_credit: ["term"], sba: ["term"], equipment: ["term"] };

/** Funders on our shelf that will not take this state for this product — in one list, by name. */
function funderExclusions(product: UProduct, code: string): string[] {
  const out: string[] = [];
  for (const row of STATE_COVERAGE) {
    if (!LINES_FOR[product].includes(row.line)) continue;
    if (row.product && row.product.toLowerCase() !== PRODUCT_LABELS[product].toLowerCase()) continue;
    const r = row.rule;
    const ours = r.kind === "excludes" && (r.ours ?? []).includes(code);
    const theirs = (r.kind === "excludes" && r.states.includes(code)) || (r.kind === "only" && !r.states.includes(code));
    if (!ours && !theirs) continue;
    const slot = row.slot === "last" ? null : LINES.find((l) => l.id === row.line)?.[row.slot];
    const name = row.slot === "last" ? "1 West" : slot?.shortName ?? slot?.name;
    if (name) out.push(ours ? `${name} (held back by us: ${row.verifiedNote ?? "our own rule"})` : name);
  }
  return [...new Set(out)];
}

/**
 * States where a financing disclosure goes to the merchant before signing — our
 * compliance_disclosures records, 2026-06-28 (templates, not final legal text).
 * `brokerNote`: that record also says the BROKER must register, which the later
 * statute check does not list — an open question, shown as one.
 */
const DISCLOSURE: Record<string, { max?: number; min?: number; advanceOnly?: boolean; brokerNote?: boolean }> = {
  CA: { min: 5_000, max: 500_000 }, CT: { max: 250_000 }, FL: { max: 500_000 }, GA: { max: 500_000, brokerNote: true }, KS: { max: 500_000 },
  MO: { max: 500_000 }, NY: { max: 2_500_000, brokerNote: true }, UT: {}, VA: { advanceOnly: true },
};

export function stateFlags(answers: Answers, product: UProduct, regs: Registrations, now: Date = new Date()): Flag[] {
  const state = stateOf(answers);
  if (state === null) return [];
  const flag = (id: string, level: Flag["level"], message: string, basis: string, path?: string): Flag => ({
    id: `ours:${product}:${id}`, level, fieldKey: "business_state", funder: null, product, message, basis, ...(path ? { path } : {}),
  });
  if (state === "unknown") return [flag("state-unknown", "amber", `“${String(answers.business_state)}” is not a US state. State rules cannot be checked until it is corrected.`, "Two-letter state code, such as FL.")];

  const out: Flag[] = [];
  const amount = num(answers.amount_requested);
  const today = now.toISOString().slice(0, 10);
  const mine = filing(product, state, amount, regs, today);
  if (mine) {
    // Only products with nothing at all against them here are offered as the way round it.
    const clear = (Object.keys(PRODUCT_LABELS) as UProduct[]).filter((p) => p !== product && fundersFor(p).length > 0 && (filing(p, state, amount, regs, today)?.level ?? "info") === "info");
    const path = mine.level === "red" && clear.length > 0
      ? `${clear.map((p) => PRODUCT_LABELS[p]).join(", ")} — no registration rule on file for ${state.name}. The merchant still has to meet that product's own minimums.`
      : undefined;
    out.push(flag("state-registration", mine.level, mine.message, mine.basis, path));
  }

  const no = funderExclusions(product, state.code);
  if (no.length > 0) out.push(flag("state-funders", "amber", `These funders won't take ${state.name}: ${no.join(", ")}.`, "Each funder's state list, the same one Product Fit uses."));

  // Bitty's states have never been recorded: a question for Bitty, never a pass.
  if (product === "advance" && mine?.level !== "red") {
    out.push(flag("state-bitty", "info", `Confirm Bitty funds ${state.name} before a file goes to them.`, "Bitty's state list is not on file. 1 West has no restricted states."));
  }

  const d = DISCLOSURE[state.code];
  if (d && !(d.advanceOnly && product !== "advance") && !(amount !== null && ((d.max && amount > d.max) || (d.min && amount < d.min)))) {
    out.push(flag("state-disclosure", "info", `${state.name} requires a financing disclosure before the merchant signs the funder's agreement. The funder issues it; make sure the merchant gets it.`, "Our compliance records for this state (June 2026). Template wording, not final legal text."));
    if (d.brokerNote) {
      out.push(flag("state-broker-question", "amber", `Check with counsel: our records disagree on whether we must be registered as a broker in ${state.name}.`, `Our ${state.name} disclosure record (June 2026) says the broker must register. The later statute check (28 Dec 2026) does not list ${state.name}.`));
    }
  }
  return out;
}

const blocked = (answers: Answers, p: UProduct, regs: Registrations, now: Date) => stateFlags(answers, p, regs, now).some((f) => f.level === "red");

/** Giggle's published limits, from the Momentum Gig line. */
export function accountRoute(answers: Answers, regs: Registrations, now: Date = new Date()): AccountRoute | null {
  if (answers.business_checking_account !== false) return null;
  const state = stateOf(answers);
  if (state && state !== "unknown") {
    const row = STATE_COVERAGE.find((r) => r.line === "gig" && r.slot === "primary");
    const excluded = row?.rule.kind === "excludes" && row.rule.states.includes(state.code);
    const law = filing("advance", state, num(answers.amount_requested), regs, now.toISOString().slice(0, 10));
    if (excluded || law?.level === "red") {
      return {
        open: false, link: null, checks: [],
        heading: `Personal account in ${state.name} — Giggle is not open to them`,
        why: `${excluded ? `Giggle does not fund ${state.name}.` : law!.message} Ask whether they have, or can open, a business checking account. That opens ${law?.level === "red" ? "1 West back up for the products we can do there" : "Bitty and 1 West back up"}.`,
      };
    }
  }
  const at = (v: number | null, ok: (n: number) => boolean) => (v === null ? null : ok(v));
  return {
    open: true,
    heading: "Personal account — not a dead end. Send them to Giggle",
    why: "Giggle Finance (our Momentum Gig line) accepts personal bank accounts and has no minimum credit score. The merchant applies on Giggle's site with the link below. Don't send our application for this one.",
    checks: [
      { ok: at(num(answers.time_in_business_months), (n) => n >= 3), text: "3+ months of self-employed or business income (W-2 pay alone does not count)" },
      { ok: at(num(answers.monthly_revenue), (n) => n >= 2_500), text: "$2,500+ a month coming in" },
      { ok: at(num(answers.amount_requested), (n) => n <= 15_000), text: "Up to $15,000 the first time, $20,000 on a repeat" },
      { ok: null, text: "$3,000+ in the account and 4+ deposits last month" },
      { ok: state && state !== "unknown" ? true : null, text: "Not in New York, California or Oregon" },
    ],
    link: START_NEXT.giggle,
  };
}

/** Everything staff see on top of the product sheets. `base` / `alternatives` are the library's own answers. */
export function staffReview(base: Flag[], alternatives: Alternative[], answers: Answers, product: UProduct, regs: Registrations, now: Date = new Date()): StaffReview {
  const route = accountRoute(answers, regs, now);
  const own = stateFlags(answers, product, regs, now);
  // A funder's sheet can say "Bitty's advance would fit" — not in a state where we cannot do that product.
  const closed = (Object.keys(PRODUCT_LABELS) as UProduct[]).filter((p) => blocked(answers, p, regs, now)).map((p) => PRODUCT_LABELS[p].toLowerCase());
  const reachable = (f: Flag): Flag => (f.path && closed.some((l) => f.path!.toLowerCase().includes(l)) ? { ...f, path: undefined } : f);
  const flags = base.map(reachable).map((f): Flag => (route && f.fieldKey === "business_checking_account" && f.level === "red"
    ? { ...f, path: route.open ? "Giggle Finance (Momentum Gig) accepts personal accounts. See “Send them to Giggle” in the flags panel." : route.why }
    : f));
  // On products with no funder rule about the account, the answer still has to say something.
  if (route && !flags.some((f) => f.fieldKey === "business_checking_account")) {
    flags.push({
      id: `ours:${product}:personal-account`, level: "amber", fieldKey: "business_checking_account", funder: null, product,
      message: route.open ? "Personal account. This product needs business bank statements, so route them to Giggle instead." : route.heading,
      basis: "1 West asks for 4+ months of business bank statements on every file.", path: route.open ? "Giggle Finance (Momentum Gig) accepts personal accounts." : route.why,
    });
  }
  // Nothing is offered as a way out in a state where we cannot do it.
  let alts = alternatives.filter((a) => !blocked(answers, a.product, regs, now));
  if (blocked(answers, product, regs, now)) {
    alts = (Object.keys(PRODUCT_LABELS) as UProduct[])
      .filter((p) => p !== product && !blocked(answers, p, regs, now))
      .flatMap((p) => fundersFor(p).flatMap((funder) => {
        const why = passes(answers, p, funder, now);
        return why ? [{ funder, product: p, why }] : [];
      }));
  }
  return { flags: [...own, ...flags], alternatives: alts, accountRoute: route };
}
