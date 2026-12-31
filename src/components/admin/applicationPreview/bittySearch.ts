// Finding the value to click in Bitty's application from what the merchant does.
import { BITTY_PREFERRED, BITTY_PROHIBITED, BITTY_STANDARD } from "../funder/bittyIndustries";

export const ALL_BITTY: readonly string[] = [...BITTY_PREFERRED, ...BITTY_STANDARD, ...BITTY_PROHIBITED];

const tokens = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((t) => t.length > 1);
/** Roofers / roofing / roof meet at "roof". */
const root = (t: string) => (t.length > 4 ? t.replace(/(ings?|ers?|ies|es|s)$/, "") : t);
/** Words merchants use that Bitty's list does not. Suggestions only: shown as "closest", for the rep to confirm. */
const EVERYDAY: [RegExp, string[]][] = [
  [/\b(baker|pastr|donut|cake)/, ["Restaurant - Limited-service", "Grocery / Food / Bev. Retail"]],
  [/\b(cafe|coffee|pizz|deli|sandwich|juice|ice cream|fast food|takeout)/, ["Restaurant - Limited-service", "Restaurant - Full-service"]],
  [/\b(diner|bistro|steakhouse|sushi)/, ["Restaurant - Full-service"]],
  [/\b(bar|pub|tavern|brewery|nightclub)\b/, ["Drinking Alcohol", "Restaurant - Full-service"]],
  [/\b(liquor|convenience|supermarket|market|butcher)/, ["Grocery / Food / Bev. Retail"]],
  [/\b(gym|crossfit|yoga|pilates|personal train)/, ["Fitness Center", "Sports / Recreation Instruction"]],
  [/\b(daycare|preschool|childcare)/, ["Child Day Care"]],
  [/\b(mechanic|oil change|transmission)/, ["Auto Repair"]],
  [/\b(body work|bodywork|collision)/, ["Auto Body Shop"]],
  [/\b(lawn|tree|garden)/, ["Landscaping"]],
  [/\b(clean|maid|housekeep)/, ["Janitorial", "Other Services - Bldgs / Dwellings"]],
  [/\b(hotel|motel|inn|bnb|airbnb)\b/, ["Accommodation"]],
  [/\b(attorney|law firm|paralegal)/, ["Lawyer", "Other Legal Services"]],
  [/\b(handyman|remodel|kitchen|bathroom)/, ["Construction - Gen. Remodeler"]],
  [/\b(air condition|heating|ac repair)/, ["Construction - Plumbing / HVAC"]],
  [/\b(concrete|mason|fence|fencing|framing|weld)/, ["Construction - Other Unclass."]],
  [/\b(excavat|grading|demolition)/, ["Construction - Site Prep / Excav."]],
  [/\b(e ?commerce|amazon|shopify|etsy)/, ["Online Seller"]],
  [/\b(freight|haul|logistics|courier|delivery)/, ["Trucking"]],
  [/\b(uber|lyft|rideshare|cab)\b/, ["Taxi / Limo / Shuttle"]],
  [/\b(software|it services|web design|app develop)/, ["Computer Systems Design"]],
  [/\b(bookkeep|tax prep)/, ["CPA Office / Accountant"]],
  [/\b(church|ministry|charity|nonprofit)/, ["Religious / Grantmaking / Civic", "Not-for-profit"]],
  [/\b(boutique|apparel)/, ["Clothing / Shoes / Acc. Retail"]],
  [/\b(farm|ranch|nursery)/, ["Agriculture, Forestry, Fishing"]],
  [/\b(realtor|property manage)/, ["Real Estate Agent / Broker", "Real Estate / Other Activities"]],
];
/** Nothing on Bitty's list carries the word: the nearest entries, or none. */
export function closestBitty(query: string, options: readonly string[] = ALL_BITTY): string[] {
  const q = tokens(query).join(" ");
  if (q.length < 3) return [];
  return [...new Set(EVERYDAY.filter(([re]) => re.test(q)).flatMap(([, v]) => v))].filter((v) => options.includes(v));
}

export function searchBitty(query: string, options: readonly string[] = ALL_BITTY): string[] {
  const q = tokens(query).map(root);
  if (q.length === 0) return [...options];
  const scored = options.map((o) => {
    const words = tokens(o);
    return { o, n: q.filter((t) => words.some((w) => w.startsWith(t) || (t.length > 3 && root(w).length > 3 && t.startsWith(root(w))))).length };
  });
  const best = Math.max(0, ...scored.map((s) => s.n));
  return best === 0 ? [] : scored.filter((s) => s.n === best).map((s) => s.o);
}
