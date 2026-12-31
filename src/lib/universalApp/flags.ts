// Universal application (PREVIEW) — red flags over the typed answers.
//
// Pure. Funder rules come only from the sheet minimums and "not a fit for" lists in
// sheets.ts. There is no rule of our own at present (the last-four SSN caution was
// retired 2026-12-29: the owner types the SSN on the document). Three laws:
//   · UNKNOWN IS NOT A PASS AND NOT A FAIL — an unanswered field never raises red
//     or amber; at most an "ask" item.
//   · A figure the funder itself prints two ways is a question for the funder
//     (amber) when the answer falls between the two — never a decline.
//   · A red flag names where the answer does pass, when anywhere does.
import { BITTY_PREFERRED, BITTY_PROHIBITED, BITTY_STANDARD, BITTY_INDUSTRY_NOTICE } from "../../components/admin/funder/bittyIndustries";
import { ALL_PRODUCTS, FUNDING_TIMELINE, num, PRODUCT_LABELS, tenureAnswers, text, USE_OF_FUNDS, yesNo } from "./definition";
import { FUNDER_LABELS, fundersFor, oneWestSheet, rulesFor, type Floor, type Rules } from "./sheets";
import type { Alternative, Answers, Flag, FunderId, UProduct } from "./types";

type Metric = "fico" | "revenue" | "months";
type Status = "pass" | "red" | "amber" | "unknown";
/** `conflict` = the merchant's two answers disagree; lo and hi are those two answers, not a band. */
type Reading = { lo: number; hi: number; shown: string; conflict?: string };

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

const METRIC: Record<Metric, { fieldKey: string; label: string; ask: string; floorText: (n: number) => string }> = {
  fico: { fieldKey: "credit_score_self_reported", label: "Credit score", ask: "credit score", floorText: (n) => `${n}+` },
  revenue: { fieldKey: "monthly_revenue", label: "Monthly revenue", ask: "monthly revenue", floorText: (n) => `${usd(n)}+ a month` },
  months: { fieldKey: "business_start_date", label: "Time in business", ask: "how long they have been in business", floorText: (n) => `${n}+ months` },
};
const METRICS: Metric[] = ["fico", "revenue", "months"];

/** A score, or a band such as "500-549". */
function scoreReading(answers: Answers): Reading | null {
  const raw = answers.credit_score_self_reported;
  if (typeof raw === "string") {
    const band = raw.match(/(\d{3})\s*(?:-|–|to)\s*(\d{3})/i);
    if (band) return { lo: Number(band[1]), hi: Number(band[2]), shown: `${band[1]}–${band[2]}` };
  }
  const n = num(answers, "credit_score_self_reported");
  return n === null ? null : { lo: n, hi: n, shown: String(n) };
}

function reading(metric: Metric, answers: Answers, now: Date): Reading | null {
  if (metric === "fico") return scoreReading(answers);
  if (metric === "revenue") {
    const n = num(answers, "monthly_revenue");
    return n === null ? null : { lo: n, hi: n, shown: usd(n) };
  }
  const { typed, fromStartDate } = tenureAnswers(answers, now);
  if (typed !== null && fromStartDate !== null && typed !== fromStartDate) {
    // Neither answer silently wins: a start date on file must not hide a low number typed on the call.
    const lo = Math.min(typed, fromStartDate);
    const hi = Math.max(typed, fromStartDate);
    return {
      lo, hi, shown: `${lo} to ${hi} months`,
      conflict: `Months in business says ${typed}, but the business start date makes it ${fromStartDate}. Correct whichever is wrong.`,
    };
  }
  const m = fromStartDate ?? typed;
  return m === null ? null : { lo: m, hi: m, shown: `${m} month${m === 1 ? "" : "s"}` };
}

const floorOf = (rules: Rules, metric: Metric): Floor | null =>
  metric === "fico" ? rules.minFico : metric === "revenue" ? rules.minMonthlyRevenue : rules.minMonthsInBusiness;

type Verdict = { status: Status; kind?: "below" | "band" | "between" | "door" };
function judge(r: Reading | null, floor: Floor | null, rules: Rules): Verdict {
  if (!r || !floor) return { status: "unknown" };
  if (!rules.hasProductSheet) {
    // No credit box for this product: below the door is a question; above it proves nothing.
    return r.lo < floor.value ? { status: "amber", kind: "door" } : { status: "unknown" };
  }
  if (r.hi < floor.value) return { status: "red", kind: "below" };
  if (r.lo < floor.value) return { status: "amber", kind: "band" };
  if (floor.confirmBelow && r.lo < floor.confirmBelow.value) return { status: "amber", kind: "between" };
  return { status: "pass" };
}

/** Other funder/product pairs where this one answer clears the floor outright. */
function pathFor(metric: Metric, answers: Answers, now: Date, skip: { funder: FunderId; product: UProduct }): string | undefined {
  const r = reading(metric, answers, now);
  const hits: string[] = [];
  const products = [skip.product, ...ALL_PRODUCTS.filter((p) => p !== skip.product)];
  for (const product of products) {
    for (const funder of fundersFor(product)) {
      if (funder === skip.funder && product === skip.product) continue;
      const rules = rulesFor(funder, product)!;
      const floor = floorOf(rules, metric);
      if (floor && judge(r, floor, rules).status === "pass") {
        hits.push(`${FUNDER_LABELS[funder]} ${PRODUCT_LABELS[product].toLowerCase()} (${METRIC[metric].floorText(floor.value)})`);
      }
    }
  }
  if (hits.length === 0) return undefined;
  return `On ${METRIC[metric].label.toLowerCase()} alone this fits: ${hits.join("; ")}.`;
}

/** 1 West's own "not a fit for" line, read from the catalog (never retyped). null = the sheet has no such line. */
function notFitLine(product: UProduct, re: RegExp): { quote: string; basis: string } | null {
  const sheet = oneWestSheet(product);
  const quote = sheet?.notAFitFor.find((x) => re.test(x));
  if (!sheet || !quote) return null;
  return { quote, basis: `1 West says (${sheet.source.sheet} sheet, ${sheet.source.updated}), not a fit for: “${quote}”` };
}
/** "(try SBA or Equipment)" → "SBA or Equipment". */
const suggestion = (quote: string) => quote.match(/\(try ([^)]+)\)/)?.[1];

function flagsForFunder(answers: Answers, product: UProduct, funder: FunderId, now: Date): Flag[] {
  const rules = rulesFor(funder, product);
  if (!rules) return [];
  const F = FUNDER_LABELS[funder];
  const out: Flag[] = [];
  const id = (slug: string) => `${funder}:${product}:${slug}`;
  const push = (slug: string, level: Flag["level"], fieldKey: string | null, message: string, basis: string, path?: string) =>
    out.push({ id: id(slug), level, fieldKey, funder, product, message, basis, ...(path ? { path } : {}) });

  if (!rules.hasProductSheet) {
    push("no-sheet", "info", null,
      `${F} has no product sheet for ${PRODUCT_LABELS[product].toLowerCase()}s, so there is no credit box to check this file against. Confirm with ${F} before quoting anything.`,
      `${F} publishes product sheets for working capital, lines of credit, equipment and SBA — none for this product`);
  }

  // ── Minimums ──
  for (const metric of METRICS) {
    const floor = floorOf(rules, metric);
    if (!floor) continue;
    const meta = METRIC[metric];
    const r = reading(metric, answers, now);
    const v = judge(r, floor, rules);
    if (!r) {
      const wants = !rules.hasProductSheet
        ? `${F}'s general minimum band says ${meta.floorText(floor.value)}.`
        : floor.confirmBelow
          ? `${F} prints two figures: ${meta.floorText(floor.value)} and ${meta.floorText(floor.confirmBelow.value)}.`
          : `${F} wants ${meta.floorText(floor.value)}.`;
      push(`ask-${metric}`, "info", meta.fieldKey, `Ask: ${meta.ask}. ${wants}`, floor.basis);
      continue;
    }
    if (v.kind === "below") {
      push(metric, "red", meta.fieldKey,
        `${meta.label} ${r.shown} is below ${F}'s minimum of ${meta.floorText(floor.value)}.`,
        floor.basis, pathFor(metric, answers, now, { funder, product }));
    } else if (r.conflict && v.status === "amber") {
      // Both answers are the merchant's, so this is a question — never a decline.
      const higher = floor.confirmBelow;
      const wants = r.lo < floor.value ? floor.value : higher!.value;
      push(metric, "amber", "time_in_business_months",
        `${r.conflict} At ${r.lo} month${r.lo === 1 ? "" : "s"} this is below ${F}'s ${r.lo < floor.value ? "minimum" : "higher figure"} of ${meta.floorText(wants)}.`,
        r.lo < floor.value ? floor.basis : `${floor.basis}. ${higher!.note}`);
    } else if (v.kind === "band") {
      push(metric, "amber", meta.fieldKey,
        `${meta.label} ${r.shown} straddles ${F}'s minimum of ${meta.floorText(floor.value)}. Get the exact figure.`, floor.basis);
    } else if (v.kind === "between") {
      const hi = floor.confirmBelow!;
      push(metric, "amber", meta.fieldKey,
        `${meta.label} ${r.shown} clears ${F}'s lower figure (${meta.floorText(floor.value)}) but not its higher one (${meta.floorText(hi.value)}). Confirm with ${F} — this is a question, not a decline.`,
        `${floor.basis}. ${hi.note}`);
    } else if (v.kind === "door") {
      push(metric, "amber", meta.fieldKey,
        `${meta.label} ${r.shown} is below the ${meta.floorText(floor.value)} in ${F}'s general minimum band. Confirm with ${F} — this is a question, not a decline.`,
        floor.basis);
    }
  }

  // ── Amount ──
  const amount = num(answers, "amount_requested");
  if (amount !== null && rules.amount) {
    const a = rules.amount;
    if (amount < a.min) {
      push("amount-low", "amber", "amount_requested", `${usd(amount)} is below ${F}'s range for this product (${a.text}).`, a.basis);
    } else if (amount > a.max) {
      const between = a.maxContested && amount <= a.maxContested.value;
      push("amount-high", "amber", "amount_requested",
        between
          ? `${usd(amount)} is above one of ${F}'s two published maximums (${usd(a.max)}) and within the other (${usd(a.maxContested!.value)}). Confirm with ${F}.`
          : `${usd(amount)} is above ${F}'s range for this product (${a.text}).`,
        a.maxContested ? `${a.basis}. ${a.maxContested.note}` : a.basis);
    }
  }

  if (funder === "one_west") oneWestSituations(answers, product, amount, push);
  if (funder === "bitty") bittyChecks(answers, push);
  return out;
}

type Push = (slug: string, level: Flag["level"], fieldKey: string | null, message: string, basis: string, path?: string) => void;

function oneWestSituations(answers: Answers, product: UProduct, amount: number | null, push: Push) {
  const sheet = oneWestSheet(product);
  if (!sheet) return;
  const revenue = num(answers, "monthly_revenue");
  const use = text(answers, "use_of_funds");
  const amberFrom = (slug: string, fieldKey: string, line: ReturnType<typeof notFitLine>, message: string) => {
    if (!line) return;
    const s = suggestion(line.quote);
    push(slug, "amber", fieldKey, message, line.basis, s ? `1 West's sheet suggests: ${s}.` : undefined);
  };

  if (product === "advance") {
    // Sizing rule of thumb — the multiple is read out of 1 West's own sentence.
    const pct = sheet.weighs?.text.match(/about (\d+)% of monthly revenue/);
    if (pct && amount !== null && revenue !== null && revenue > 0) {
      const ceiling = revenue * (Number(pct[1]) / 100);
      if (amount > ceiling) {
        push("sizing", "amber", "amount_requested",
          `Asking ${usd(amount)} on ${usd(revenue)} a month. On 1 West's rule of thumb the offer is likely to top out near ${usd(ceiling)}.`,
          `1 West says (${sheet.source.sheet} sheet, ${sheet.source.updated}, ${sheet.weighs!.title.toLowerCase()}): “${sheet.weighs!.text}”`);
      }
    }
    if (revenue === 0) amberFrom("pre-revenue", "monthly_revenue", notFitLine(product, /pre-revenue/i), "No revenue yet. 1 West's working capital sheet lists pre-revenue businesses as not a fit.");
    if (use === USE_OF_FUNDS.losses) amberFrom("ongoing-losses", "use_of_funds", notFitLine(product, /ongoing losses/i), "The money is to cover ongoing losses, which 1 West's working capital sheet lists as not a fit.");
  }
  if (product === "line_of_credit" && (use === USE_OF_FUNDS.oneLargePurchase || use === USE_OF_FUNDS.equipmentPurchase)) {
    amberFrom("one-large-purchase", "use_of_funds", notFitLine(product, /one large purchase/i), "The money is for one large purchase. 1 West's sheet says a line of credit is not the fit for that.");
  }
  if (product === "equipment") {
    if (use === USE_OF_FUNDS.ownedEquipment) amberFrom("owned-equipment", "use_of_funds", notFitLine(product, /already owned/i), "They want cash against equipment they already own. 1 West's equipment sheet says no leasebacks.");
    if (use === USE_OF_FUNDS.downPayment) amberFrom("down-payment", "use_of_funds", notFitLine(product, /down payments/i), "The money is for a down payment or installation, which 1 West's equipment sheet lists as not a fit.");
  }
  if (product === "sba") {
    if (text(answers, "funding_timeline") === FUNDING_TIMELINE.days) {
      amberFrom("cash-in-days", "funding_timeline", notFitLine(product, /cash in days/i), "They need the money within days. 1 West's SBA timeline is about a month.");
    }
    const line = notFitLine(product, /no real estate to pledge/i);
    const over = line?.quote.match(/\$(\d+)K/);
    if (line && over && amount !== null && amount > Number(over[1]) * 1000 && text(answers, "real_estate_owned") === "none") {
      amberFrom("no-real-estate", "real_estate_owned", line, `Asking ${usd(amount)} with no real estate to pledge.`);
    }
  }
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const inList = (list: readonly string[], v: string) => list.some((x) => norm(x) === norm(v));

function bittyChecks(answers: Answers, push: Push) {
  // Business checking — required on every Bitty file.
  const checking = yesNo(answers, "business_checking_account");
  const checkingBasis = "Bitty Underwriting Guide (Oct 2026), “What We Need”: a business checking account on every file — a personal account does not substitute";
  if (checking === false) {
    push("no-business-checking", "red", "business_checking_account", "No business checking account. Bitty requires one on every file; a personal account does not substitute.", checkingBasis);
  } else if (checking === null) {
    push("ask-business-checking", "info", "business_checking_account", "Ask: is the account a business checking account? Bitty requires one on every file.", checkingBasis);
  }

  // Industry — prohibited means do not submit; anything else must be matched to Bitty's value.
  const chosen = text(answers, "bitty_industry");
  const typed = text(answers, "industry");
  const prohibitedBasis = `Bitty Underwriting Guide (Oct 2026), prohibited industries — do not submit at all: ${BITTY_PROHIBITED.join(" · ")}`;
  const matchBasis = `Bitty says: “${BITTY_INDUSTRY_NOTICE.quotes[0]}” (${BITTY_INDUSTRY_NOTICE.source})`;
  const value = chosen ?? typed;
  if (value && inList(BITTY_PROHIBITED, value)) {
    push("industry-prohibited", "red", "bitty_industry", `${value} is on Bitty's prohibited list. Do not submit this file to Bitty.`, prohibitedBasis);
  } else if (chosen) {
    if (!inList(BITTY_PREFERRED, chosen) && !inList(BITTY_STANDARD, chosen)) {
      push("industry-unlisted", "amber", "bitty_industry", `“${chosen}” is not on the industry list we hold for Bitty. Check it against the dropdown in Bitty's application.`, matchBasis);
    }
  } else if (typed) {
    if (!inList(BITTY_PREFERRED, typed) && !inList(BITTY_STANDARD, typed)) {
      push("industry-unmatched", "amber", "bitty_industry", `“${typed}” is not one of Bitty's industry values. Pick the Bitty value that matches before this goes to Bitty.`, matchBasis);
    }
  } else {
    push("ask-industry", "info", "bitty_industry", "Ask: what the business does, then pick the Bitty industry value that matches.", matchBasis);
  }
}

/** Flags across every funder that offers the product, then our own. */
export function evaluateFlags(answers: Answers, product: UProduct, now: Date = new Date()): Flag[] {
  return [...fundersFor(product).flatMap((funder) => flagsForFunder(answers, product, funder, now))];
}

/** A pair "passes" when nothing is red AND at least one minimum was actually answered and cleared. */
export function passes(answers: Answers, product: UProduct, funder: FunderId, now: Date): string | null {
  const rules = rulesFor(funder, product)!;
  if (!rules.hasProductSheet) return null; // no credit box — cannot be called a pass
  const flags = flagsForFunder(answers, product, funder, now);
  if (flags.some((f) => f.level === "red")) return null;
  const F = FUNDER_LABELS[funder];
  const cleared: string[] = [];
  const open: string[] = [];
  for (const metric of METRICS) {
    const floor = floorOf(rules, metric);
    if (!floor) continue;
    const r = reading(metric, answers, now);
    const status = judge(r, floor, rules).status;
    if (status === "pass") cleared.push(`${METRIC[metric].label.toLowerCase()} ${r!.shown} meets ${F}'s ${METRIC[metric].floorText(floor.value)}`);
    else if (status === "unknown") open.push(METRIC[metric].ask);
  }
  if (cleared.length === 0) return null;
  const confirms = flags.filter((f) => f.level === "amber").length;
  const why = cleared.join("; ");
  return `${why.charAt(0).toUpperCase()}${why.slice(1)}.`
    + (open.length ? ` Still to ask: ${open.join(", ")}.` : "")
    + (confirms ? ` ${confirms} item${confirms === 1 ? "" : "s"} to confirm.` : "");
}

/**
 * Where the typed answers DO pass, when the chosen product has a red flag.
 * Another funder on the same product comes first; other products are offered only
 * when no funder on the chosen product is clear. Empty = nothing fits on what was typed
 * (or nothing is red, so no alternative is needed).
 */
export function alternativesFor(answers: Answers, product: UProduct, now: Date = new Date()): Alternative[] {
  const chosen = fundersFor(product).map((funder) => ({
    funder,
    red: flagsForFunder(answers, product, funder, now).some((f) => f.level === "red"),
  }));
  if (!chosen.some((c) => c.red)) return [];
  const out: Alternative[] = [];
  for (const c of chosen) {
    if (c.red) continue;
    const why = passes(answers, product, c.funder, now);
    if (why) out.push({ funder: c.funder, product, why });
  }
  if (chosen.every((c) => c.red)) {
    for (const other of ALL_PRODUCTS) {
      if (other === product) continue;
      for (const funder of fundersFor(other)) {
        const why = passes(answers, other, funder, now);
        if (why) out.push({ funder, product: other, why });
      }
    }
  }
  return out;
}
