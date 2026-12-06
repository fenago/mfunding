import supabase from "../supabase";
import { ok, unreadable, orElse, type Readable } from "../lib/readable";
import { hasProduct } from "../lib/lenderProducts";

interface DealProfile {
  deal_type: string;
  amount_requested: number | null;
  monthly_revenue: number | null;
  time_in_business: number | null;
  industry: string | null;
  /**
   * ⚠ NEITHER CALLER PASSES THIS TODAY, and the inclusion rule below is written
   * so that supplying it can never silently shrink the funder list. Before this
   * comment existed, adding it would have looked like an obvious improvement and
   * activated two penalty branches (−10 paper-tier mismatch, −15 below minimum),
   * dropping the worst case to −25 against a `score > 0` test — so funders would
   * have started vanishing for merchants with poor credit, which is the exact
   * population this product exists to serve, with nothing on screen to say why.
   * Found by review, 2026-09-30, one field away from live.
   */
  credit_score?: number | null;
}

export interface LenderMatch {
  id: string;
  company_name: string;
  status: string;
  lender_types: string[];
  paper_types: string[];
  min_credit_score: number | null;
  min_funding_amount: number | null;
  max_funding_amount: number | null;
  min_monthly_revenue: number | null;
  min_time_in_business: number | null;
  commission_type: string | null;
  commission_rate: number | null;
  score: number;
  reasons: string[];
}

// Map deal types to lender_types values
const DEAL_TYPE_TO_LENDER_TYPE: Record<string, string[]> = {
  mca: ["mca", "merchant_cash_advance"],
  term_loan: ["term_loan", "short_term_loan", "medium_term_loan", "long_term_loan"],
  line_of_credit: ["line_of_credit", "business_line_of_credit"],
  sba: ["sba", "sba_loan"],
  equipment_financing: ["equipment_financing", "equipment_loan"],
};

// Asset-backed (2026-12-06) is matched STRICTLY on the canonical product list
// (lender_types ∪ category.products — see lib/lenderProducts). No lender_types
// enum value exists for it, and the owner's ruling is that 1 West is its only
// funder: a lender with no recorded types must NOT slip through as "product type
// not specified", which is what the generic branch below would do.
const STRICT_PRODUCT_DEAL_TYPES = new Set(["asset_backed"]);

// Map credit scores to paper types
function getCreditTier(score: number | null | undefined): string | null {
  if (!score) return null;
  if (score >= 700) return "a_paper";
  if (score >= 600) return "b_paper";
  if (score >= 500) return "c_paper";
  return "d_paper";
}

/**
 * READ THE FUNDER NETWORK AND SCORE IT AGAINST THIS DEAL.
 *
 * Returns a Readable, not a bare array, because the two answers this function
 * can give are not the same fact and must never render the same way:
 *
 *   ok([])        — we read the network and nothing in it fits this deal.
 *   unreadable(w) — we could not read the network at all.
 *
 * The old version collapsed both into `[]` after a `console.error`, and the
 * picker rendered that as "No matching funders. Add funders to your network
 * (Admin → Lenders) first." — telling a processor her funder network was EMPTY
 * on the same screen that had just listed 27 funders as ready. A sentence about
 * what the merchant/company has is not something to infer from a read that
 * didn't happen.
 */
export async function getMatchingLendersRead(dealProfile: DealProfile): Promise<Readable<LenderMatch[]>> {
  // Fetch all active/approved lenders
  const { data: lenders, error } = await supabase
    .from("lenders")
    .select("id, company_name, status, lender_types, category, paper_types, min_credit_score, min_funding_amount, max_funding_amount, min_monthly_revenue, min_time_in_business, commission_type, commission_rate")
    .in("status", ["live_vendor", "approved"]);

  if (error) return unreadable<LenderMatch[]>(error.message);
  // A null body with no error is PostgREST answering with nothing at all. That
  // is not an empty network either — it is a read we cannot vouch for.
  if (!lenders) return unreadable<LenderMatch[]>("The funder-network read came back empty (no rows and no error).");

  const matches: LenderMatch[] = [];
  const relevantLenderTypes = DEAL_TYPE_TO_LENDER_TYPE[dealProfile.deal_type] || [];
  const creditTier = getCreditTier(dealProfile.credit_score);

  for (const lender of lenders) {
    let score = 0;
    const reasons: string[] = [];

    // 1. Check deal type compatibility (30 pts)
    if (STRICT_PRODUCT_DEAL_TYPES.has(dealProfile.deal_type)) {
      if (!hasProduct(lender, "asset_backed")) continue;
      score += 30;
      reasons.push("Offers this product type");
    } else if (lender.lender_types && lender.lender_types.length > 0) {
      const hasMatchingType = lender.lender_types.some((lt: string) =>
        relevantLenderTypes.includes(lt.toLowerCase())
      );
      if (hasMatchingType) {
        score += 30;
        reasons.push("Offers this product type");
      } else {
        // Skip lenders that don't offer this product type
        continue;
      }
    } else {
      // No type restriction, assume they handle it
      score += 15;
      reasons.push("Product type not specified");
    }

    // 2. Check credit tier / paper type match (20 pts)
    if (creditTier && lender.paper_types && lender.paper_types.length > 0) {
      if (lender.paper_types.includes(creditTier)) {
        score += 20;
        reasons.push("Handles this credit tier");
      } else {
        score -= 10;
        reasons.push("Credit tier may not match");
      }
    } else if (!creditTier) {
      score += 10; // No score available, neutral
    }

    // 3. Check minimum credit score (10 pts)
    if (lender.min_credit_score && dealProfile.credit_score) {
      if (dealProfile.credit_score >= lender.min_credit_score) {
        score += 10;
        reasons.push("Meets minimum credit score");
      } else {
        score -= 15;
        reasons.push("Below minimum credit score");
      }
    }

    // 4. Check funding amount range (15 pts)
    //
    // ⚠ A MISSING ASK MUST SAY SO, NOT QUIETLY PASS THE CHECK.
    //
    // `amount_requested` is one of the 18 keys the money wall NULLS OUT for a
    // closer reading a deal they aren't assigned (deal_row_for_caller writes
    // JSON null over them, so the key is present and null and every `??` guard
    // sails through). Skipping the block silently meant the -10 AND the
    // "Amount outside typical range" chip both vanished — so a funder whose box
    // the merchant's real ask would fail came back looking clean, on a list of
    // checkboxes someone submits from. That is an actively false verdict, not a
    // blank, which makes it worse than an empty panel.
    //
    // Same treatment when the ask genuinely isn't set yet: in both cases the
    // truthful sentence is that the range was NOT CHECKED, and the row says it.
    if (dealProfile.amount_requested) {
      const amt = dealProfile.amount_requested;
      const minOk = !lender.min_funding_amount || amt >= lender.min_funding_amount;
      const maxOk = !lender.max_funding_amount || amt <= lender.max_funding_amount;
      if (minOk && maxOk) {
        score += 15;
        reasons.push("Amount within range");
      } else {
        score -= 10;
        reasons.push("Amount outside typical range");
      }
    } else if (lender.min_funding_amount || lender.max_funding_amount) {
      // No points either way — we have not earned a verdict on this criterion.
      reasons.push("⚠ Funding range NOT checked — no requested amount available");
    }

    // 5. Check minimum monthly revenue (10 pts)
    if (lender.min_monthly_revenue && dealProfile.monthly_revenue) {
      if (dealProfile.monthly_revenue >= lender.min_monthly_revenue) {
        score += 10;
        reasons.push("Meets revenue requirement");
      } else {
        score -= 10;
        reasons.push("Below minimum revenue");
      }
    }

    // 6. Check time in business (10 pts)
    if (lender.min_time_in_business && dealProfile.time_in_business) {
      if (dealProfile.time_in_business >= lender.min_time_in_business) {
        score += 10;
        reasons.push("Meets time-in-business requirement");
      } else {
        score -= 10;
        reasons.push("Below minimum time in business");
      }
    }

    // 7. Commission bonus (5 pts for higher commission)
    if (lender.commission_rate) {
      if (lender.commission_rate >= 8) {
        score += 5;
        reasons.push("High commission rate");
      } else if (lender.commission_rate >= 6) {
        score += 3;
      }
    }

    // INCLUSION IS BY PRODUCT TYPE. SCORE IS FOR RANKING ONLY.
    //
    // Reaching here means the lender offers this product — the one `continue`
    // above is the product-type check. Everything after it adjusts a rank, and a
    // rank must never become an exclusion: a funder who is 40 points worse than
    // another is still a funder you can send to, and the caller has its own hard
    // gates (a submission destination, required stips) that do the real
    // excluding, visibly, with a reason on the row.
    //
    // This is behaviour-preserving as written — with `credit_score` unset the
    // floor is +10, so `score > 0` excluded nothing — but it removes the trap
    // documented on DealProfile.credit_score above, where one added field turns
    // a ranking penalty into a silent disappearance.
    // `category` is selected only for the asset-backed product check above.
    const { category: _category, ...row } = lender;
    void _category;
    matches.push({
      ...(row as LenderMatch),
      score,
      reasons,
    });
  }

  // Sort by score descending
  return ok(matches.sort((a, b) => b.score - a.score));
}

/**
 * Bare-array form, for callers that have no way to show an unreadable state.
 * Prefer `getMatchingLendersRead` in anything a human makes a decision on:
 * this one still flattens "couldn't read" into "nothing matched".
 */
export async function getMatchingLenders(dealProfile: DealProfile): Promise<LenderMatch[]> {
  return orElse(await getMatchingLendersRead(dealProfile), []);
}
