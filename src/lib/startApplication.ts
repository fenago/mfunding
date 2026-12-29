// The short public start form — the pure parts: formatting as the visitor types,
// the same limits the server applies, and how the page's query string becomes the
// `product` and `campaign` the `start` action accepts.
//
// The server (supabase/functions/_shared/applicationPage.ts → start) is the judge;
// the checks here only save a round trip, and its own answer always wins.
import type { Primitive } from "./applicationLinkClient";

export type StartProduct = "advance" | "term_loan" | "line_of_credit" | "equipment" | "sba";
export const START_PRODUCTS: StartProduct[] = ["advance", "term_loan", "line_of_credit", "equipment", "sba"];

/** `?product=` names one of the five, or it is an advance. Never asked on the form. */
export function productFromQuery(search: string): StartProduct {
  const p = new URLSearchParams(search).get("product");
  return START_PRODUCTS.includes(p as StartProduct) ? (p as StartProduct) : "advance";
}

/**
 * OUR product names, as the public sees them. They are the names of the lines in
 * src/components/admin/products/lines.ts — kept equal by a check in
 * scripts/universalAppUi.test.mjs, not imported, so the public bundle does not
 * carry the staff playbook. An advance is Momentum Working Capital; the four
 * credit products are one line, with the specific product after the name.
 */
export const MOMENTUM_NAMES = {
  advance: "Momentum Working Capital",
  credit: "Momentum Term & Line of Credit",
  gig: "Momentum Gig",
} as const;
const CREDIT_KIND: Record<Exclude<StartProduct, "advance">, string> = {
  term_loan: "term loan",
  line_of_credit: "line of credit",
  equipment: "equipment financing",
  sba: "SBA loan",
};
/** The name to print for a product, or null when the product is not one of the five (nothing is guessed). */
export function momentumName(product: string | null | undefined): string | null {
  if (product === "advance") return MOMENTUM_NAMES.advance;
  if (typeof product === "string" && Object.prototype.hasOwnProperty.call(CREDIT_KIND, product)) {
    return `${MOMENTUM_NAMES.credit} — ${CREDIT_KIND[product as keyof typeof CREDIT_KIND]}`;
  }
  return null;
}

/**
 * `name` is our product name, printed above the heading. Only the credit
 * products use lending words; an advance and the default use "funding".
 */
export const START_WORDS: Record<StartProduct, { name: string; heading: string }> = {
  advance: { name: MOMENTUM_NAMES.advance, heading: "Start your funding request" },
  term_loan: { name: momentumName("term_loan")!, heading: "Start your term loan request" },
  line_of_credit: { name: momentumName("line_of_credit")!, heading: "Start your line of credit request" },
  equipment: { name: momentumName("equipment")!, heading: "Start your equipment financing request" },
  sba: { name: momentumName("sba")!, heading: "Start your SBA loan request" },
};

/**
 * Where a partner landing page sends the visitor AFTER our six questions. Only a
 * named key is honoured — never an address from the query string — and the
 * address is used exactly as written: nothing is added to it, so nothing about
 * the visitor or the campaign leaves with them.
 */
export const START_NEXT = {
  "1west": "https://mfunding.1west.com/intro",
  // Every parameter stays exactly as written — `plid` is the only thing that credits us.
  giggle: "https://flash.gigglefinance.com/frontend/home?flash_channel_id=679&flash_campaign_id=128&plid=146720",
} as const;
export type StartNext = keyof typeof START_NEXT;
export const START_NEXT_CAMPAIGN: Record<StartNext, string> = { "1west": "lp-1west-partner", giggle: "lp-gig" };
/**
 * The words of each partner page. Both are advances to the visitor's eye: no
 * lending word, and no claim about amounts, speed, credit or approval. A label
 * left out is the form's usual one. `name` is our product name for the page; the
 * 1 West page has none, because what 1 West places is not one of our lines by name.
 */
export const START_NEXT_WORDS: Record<StartNext, { partner: string; name?: string; heading: string; under: string; business?: string; revenue?: string }> = {
  "1west": {
    partner: "1 West",
    heading: "Start your funding request",
    under: "After you submit, you'll continue to an application on the website of 1 West, a separate company that is not Momentum Funding. Your details are entered there, and 1 West may send your application to its network of funders. Momentum Funding is a broker and does not make the funding decision.",
  },
  giggle: {
    partner: "Giggle Finance",
    name: MOMENTUM_NAMES.gig,
    heading: "Funding for self-employed and gig workers",
    under: "After you submit, you'll continue to an application on the website of Giggle Finance, a separate company that is not Momentum Funding. Your details are entered there. Momentum Funding is a broker and does not make the funding decision.",
    business: "Business or trade name (your own name is fine)",
    revenue: "Monthly income deposited",
  },
};
/** Under the button on a partner page. "Your details are entered there" is true because we pass the partner nothing: the address in START_NEXT is used as written. */
export const partnerLine = (next: StartNext) => START_NEXT_WORDS[next].under;
/** After a submit that went through, on a partner page. */
export const partnerAfterLine = (next: StartNext) => `We have your details. The next step is an application on the website of ${START_NEXT_WORDS[next].partner}, a separate company.`;
/** The one fee claim the start form makes — about our own service, not about any product. */
export const NO_FEE_LINE = "We charge no upfront fees for our service.";
export function nextFromQuery(search: string): StartNext | null {
  const n = new URLSearchParams(search).get("next");
  return n !== null && Object.prototype.hasOwnProperty.call(START_NEXT, n) ? (n as StartNext) : null;
}

/**
 * `start` has ONE campaign field (120 characters, stored on the deal as
 * lead_source_detail). The campaign tag goes first and whole, so a search for the
 * code still finds the deal; the utm source / medium / content follow if there is room.
 */
export function composeCampaign(fixed: string | null | undefined, search: string, whenNone?: string): string | null {
  const q = new URLSearchParams(search);
  const clean = (v: string | null | undefined) => (v ?? "").replace(/[<>|]/g, "").trim();
  const campaign = clean(fixed) || clean(q.get("campaign")) || clean(q.get("utm_campaign")) || clean(whenNone);
  const utm = [clean(q.get("utm_source")), clean(q.get("utm_medium")), clean(q.get("utm_content"))];
  while (utm.length && !utm[utm.length - 1]) utm.pop();
  const tail = utm.length ? `utm ${utm.map((v) => v || "-").join("/")}` : "";
  const out = [campaign, tail].filter(Boolean).join(" | ").slice(0, 120).trim();
  return out || null;
}

/** "50000" → "50,000" as it is typed. Digits only; the $ is drawn beside the box. */
export function formatMoneyTyped(raw: string): string {
  const d = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 9);
  return d === "" ? "" : Number(d).toLocaleString("en-US");
}
export const moneyNumber = (shown: string): number | null => {
  const d = shown.replace(/\D/g, "");
  return d === "" ? null : Number(d);
};

/** "7542333461" → "(754) 233-3461" as it is typed. A leading 1 is dropped. */
export function formatPhoneTyped(raw: string): string {
  const d = raw.replace(/\D/g, "").replace(/^1/, "").slice(0, 10);
  if (d.length < 4) return d;
  if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

export type StartAnswers = {
  first: string; last: string; business: string; phone: string; email: string;
  amount: string; revenue: string; consent: boolean;
};
export const EMPTY_START: StartAnswers = { first: "", last: "", business: "", phone: "", email: "", amount: "", revenue: "", consent: false };

/** The server's field names — the ones it sends back in `invalid`. */
export type StartField =
  | "owner_first_name" | "owner_last_name" | "business_legal_name" | "owner_phone" | "owner_email"
  | "amount_requested" | "monthly_revenue" | "consent";

export const START_FIELD_HINT: Record<StartField, string> = {
  owner_first_name: "enter your first name",
  owner_last_name: "enter your last name",
  business_legal_name: "enter the business name",
  owner_phone: "enter a 10-digit number",
  owner_email: "enter a valid email",
  amount_requested: "enter an amount of $1,000 or more",
  monthly_revenue: "enter a monthly amount",
  consent: "please tick the box to continue",
};

const nameOk = (s: string) => { const t = s.trim(); return t.length >= 1 && t.length <= 120 && !/[<>]/.test(t); };

/** The same limits `start` applies. Returns the fields that would be refused. */
export function checkStart(a: StartAnswers): StartField[] {
  const bad: StartField[] = [];
  if (!nameOk(a.first)) bad.push("owner_first_name");
  if (!nameOk(a.last)) bad.push("owner_last_name");
  if (!nameOk(a.business)) bad.push("business_legal_name");
  if (a.phone.replace(/\D/g, "").length !== 10) bad.push("owner_phone");
  const email = a.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) bad.push("owner_email");
  const amount = moneyNumber(a.amount);
  if (amount === null || amount < 1_000 || amount > 25_000_000) bad.push("amount_requested");
  const revenue = moneyNumber(a.revenue);
  if (revenue === null || revenue > 100_000_000) bad.push("monthly_revenue");
  if (!a.consent) bad.push("consent");
  return bad;
}

/**
 * The body of the `start` call. Months in business is not asked here, so it is not sent — the full application asks it. `trap` is the hidden box a person never fills in.
 * `handoff` is sent only from a partner page: the record is still made, but no application-link email goes out, because the visitor continues on the partner's site.
 */
export function startBody(a: StartAnswers, product: StartProduct, campaign: string | null, trap: string, handoff: StartNext | null = null): Record<string, Primitive> {
  return {
    product,
    campaign,
    ...(handoff ? { handoff } : {}),
    owner_first_name: a.first.trim(),
    owner_last_name: a.last.trim(),
    business_legal_name: a.business.trim(),
    owner_phone: a.phone,
    owner_email: a.email.trim(),
    amount_requested: moneyNumber(a.amount),
    monthly_revenue: moneyNumber(a.revenue),
    consent: a.consent,
    company_url: trap,
  };
}
