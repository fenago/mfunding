// What a FRESH application already knows — seeded from the customer, the deal and
// the lead the vendor sold us (deals.lead_qual), so nobody retypes it on a call.
//
// ONE copy. Moved here verbatim from MerchantApplicationModal so the universal
// application seeds from the same rules instead of a second set that drifts.
// The customer/deal row wins where it has a value (it is our own record, and a
// closer may have corrected it); the lead fills the gaps.
//
// Pure: no database, no React. The caller decides what a WITHHELD deal field
// means (see dealFieldOf) and passes plain values in.

export const txt = (v: unknown) => String(v ?? "").trim();

/** "$125,000" → "125000". Anything with no number in it ("N/A") → "". */
export function money(v: unknown): string {
  const raw = txt(v);
  if (!raw) return "";
  const n = raw.replace(/[^0-9.]/g, "");
  if (!n || !Number.isFinite(Number(n))) return "";
  return String(Number(n));
}

/** The vendor's count/balance answers come through as "N/A" | "No" | a number.
 * "N/A" and "No" mean NONE — i.e. 0. They must never reach a funding application
 * as the literal string "No". */
export function countOrZero(v: unknown): string {
  const raw = txt(v);
  if (!raw) return "";
  if (/^(n\/?a|no|none)$/i.test(raw)) return "0";
  return money(raw);
}

/** "Carlton Rankin" → { first: "Carlton", last: "Rankin" } (split on the LAST space,
 * so "Mary Anne Vandermeer" keeps "Mary Anne" as the first name). */
export function splitName(v: unknown): { first: string; last: string } {
  const raw = txt(v).replace(/\s+/g, " ");
  if (!raw) return { first: "", last: "" };
  const i = raw.lastIndexOf(" ");
  if (i < 0) return { first: raw, last: "" };
  return { first: raw.slice(0, i), last: raw.slice(i + 1) };
}

/** Whole months out of "7 Years" / "18 Months". null = not a span we can read. */
export function tenureMonths(v: unknown): number | null {
  const m = txt(v).match(/^(\d+(?:\.\d+)?)\s*(years?|yrs?|months?|mos?)\b/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return /^(y)/i.test(m[2]) ? Math.round(n * 12) : Math.round(n);
}

/** "7 Years" / "18 Months" → an APPROXIMATE start date (today minus that span).
 *
 * This is an ESTIMATE, never a fact: the vendor asked "how long have you owned it",
 * not "what is your incorporation date". It is written into the field so the closer
 * SEES it and can correct it on the call (the field carries a hint saying so), rather
 * than being asserted silently onto a legal document. Unparseable → "", because an
 * empty field a closer must fill beats a wild guess they might not notice. */
export function startDateFromTenure(v: unknown): string {
  const months = tenureMonths(v);
  if (months === null) return "";
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.toISOString().slice(0, 10);
}

export type SeedCustomer = {
  business_name?: string | null; email?: string | null; phone?: string | null;
  first_name?: string | null; last_name?: string | null; industry?: string | null;
  address_street?: string | null; address_city?: string | null; address_state?: string | null; address_zip?: string | null;
  monthly_revenue?: number | string | null;
} | null | undefined;

export type ApplicationSeed = {
  business_legal_name: string; business_email: string; business_phone: string;
  business_address: string; business_city: string; business_state: string; business_zip: string;
  business_start_date: string; industry: string;
  owner_first_name: string; owner_last_name: string; owner_email: string; owner_phone: string;
  owner_title: string; owner_ownership_pct: string;
  amount_requested: string; use_of_funds: string; monthly_revenue: string;
  existing_positions: string; existing_balance: string;
};

/**
 * The seeded fields of a fresh application.
 *   dealAsk — the deal's own ask as a string, or "" when unset OR withheld from this reader.
 *   q       — deals.lead_qual ({} when absent or withheld).
 * `tenure` is the vendor's own words ("7 Years"); `startEst` is the date estimated from it.
 */
export function seedApplicationFields(args: {
  cust: SeedCustomer; dealAsk: string; dealUseOfFunds: string | null | undefined; q: Record<string, unknown>;
}): { fields: ApplicationSeed; tenure: string; startEst: string } {
  const { cust, dealAsk, dealUseOfFunds, q } = args;
  const name = splitName(q.contact_name);
  const tenure = txt(q.time_as_owner);
  const startEst = startDateFromTenure(tenure);

  // First non-empty wins.
  const pick = (...vals: (string | null | undefined)[]) =>
    vals.find((v) => txt(v) !== "") ?? "";

  const fields: ApplicationSeed = {
    business_legal_name: pick(cust?.business_name, txt(q.company)),
    business_email: pick(cust?.email, txt(q.email)),
    business_phone: pick(cust?.phone, txt(q.phone)),
    /* Address was never seeded — not the street, city or ZIP — even when
       customers.address_* was fully populated (it is, on every UCC-sourced
       lead). All three are REQUIRED for 04B, so the closer was retyping an
       address the record already held, mid-call, off a screen that was
       showing it to them two lines up.

       Street/city/ZIP come from the customer ONLY: lead_qual carries `state`
       but has no address, city or zip key on any of the 154 rows that have
       one, so a fallback there would be dead code implying a source that
       does not exist. */
    business_address: txt(cust?.address_street),
    business_city: txt(cust?.address_city),
    business_state: pick(cust?.address_state, txt(q.state)).toUpperCase().slice(0, 2),
    business_zip: txt(cust?.address_zip),
    business_start_date: startEst,
    industry: pick(cust?.industry, txt(q.industry)),
    owner_first_name: pick(cust?.first_name, name.first),
    owner_last_name: pick(cust?.last_name, name.last),
    owner_email: pick(cust?.email, txt(q.email)),
    owner_phone: pick(cust?.phone, txt(q.phone)),
    // is_owner was "Yes" on 100% of real leads — seed the common case, editable.
    owner_title: "Owner",
    owner_ownership_pct: "100",
    amount_requested: pick(dealAsk, money(q.requested_amount)),
    use_of_funds: pick(dealUseOfFunds, txt(q.use_of_funds)),
    monthly_revenue: pick(
      cust?.monthly_revenue != null ? String(cust.monthly_revenue) : "",
      money(q.monthly_deposits),
    ),
    existing_positions: countOrZero(q.open_positions),
    existing_balance: countOrZero(q.positions_balance),
  };
  return { fields, tenure, startEst };
}
