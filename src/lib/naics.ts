// Industry words → NAICS code. The rep types what the business does; the code and
// its official title come from the US Census Bureau's own 2022 lists. Nobody asks a
// merchant for a code, and nobody types one. It SUGGESTS: a person taps the match,
// because "construction" is forty different codes and only the caller knows which.
export type NaicsHit = { code: string; title: string; via: string };
type Row = { code: string; title: string; titleWords: string[]; entries: { text: string; words: string[] }[] };

const STOP = new Set(["and", "of", "the", "for", "a", "an", "in", "or", "to", "we", "do", "i", "my", "with", "on", "by", "at", "service", "services", "company", "companies", "business", "businesses", "llc", "inc", "nec", "general", "except", "based"]);
/** One spelling per word: plural and -ing endings dropped so "roofers", "roofing" and "roof" meet. */
function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3).replace(/(.)\1$/, "$1");
  if (w.length > 5 && w.endsWith("ers")) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith("er")) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith("es") && /(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}
const raw = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const words = (s: string) => {
  const all = raw(s);
  const kept = all.filter((w) => !STOP.has(w));
  return (kept.length ? kept : all).map(stem);
};

/**
 * What people say → the words or the codes the government list uses. Checked in
 * order; the first pattern that matches is used. Codes are listed most likely first.
 */
const SAID: [RegExp, string[]][] = [
  [/\bhandy ?m[ae]n\b|\bremodel/, ["236118", "238990", "811490"]],
  [/\b(general contract|construction compan|contractor$|^construction$|^contracting$)/, ["236118", "236115", "236220", "238990", "238910"]],
  [/\bhome (build|construction)|\bresidential building|single.?family|\bsngl.?fam/, ["236115", "236117", "236118"]],
  [/\bcommercial (build|construction)/, ["236220"]],
  [/\b(excavat|site prep|grading|land clearing|demolition)/, ["238910"]],
  [/\b(hvac|plumb|heating|air condition|a\/?c repair)/, ["238220"]],
  [/\b(electrician|electrical contract)/, ["238210"]],
  [/\broof/, ["238160"]],
  [/\b(house|home|commercial|residential)? ?paint(er|ers|ing)\b(?!.*(auto|car|body))/, ["238320"]],
  [/\b(drywall|insulation)/, ["238310"]],
  [/\b(concrete|cement|masonry|foundation)/, ["238110", "238140"]],
  [/\b(turf|landsc?a[pb]|lawn|tree (service|trim|remov))/, ["561730"]],
  [/\b(hot ?shot|owner.?operator|freight|truck(ing|er|ers)|motor carrier|semi.?truck|long haul)/, ["484121", "484110", "484220", "484230"]],
  [/\blogistic|\bfreight brok|\bdispatch/, ["488510", "541614", "484121", "492110"]],
  [/^transport(ation)?$/, ["484121", "484110", "485999", "485320", "492110"]],
  [/\b(medical transport|nemt|non.?emergency)/, ["485991", "621910"]],
  [/\b(uber|lyft|rideshare|ride.?share|taxi)/, ["485310", "485320"]],
  [/\b(delivery|courier|amazon dsp)/, ["492110", "492210"]],
  [/\b(tow|roadside)/, ["488410"]],
  [/\b(auto|car|atmtve|automotive)\b.*\b(repair|shop|rpr|mechanic|service)|\bmechanic|^automotive$/, ["811111", "811121", "811198", "441330"]],
  [/\b(body shop|collision)/, ["811121"]],
  [/\b(car wash|detailing)/, ["811192"]],
  [/\b(used car|car dealer|auto dealer|dealership)/, ["441120", "441110"]],
  [/\b(auto parts|tire shop|tires)/, ["441330", "441340"]],
  [/\b(barber)/, ["812111"]],
  [/\b(hair|beauty|braid|lash|salon)\b(?!.*nail)/, ["812112", "812113", "812199"]],
  [/\bnail/, ["812113"]],
  [/\b(tattoo|massage|med ?spa|day spa|waxing)/, ["812199"]],
  [/\b(gym|fitness|personal train|yoga|pilates)/, ["713940"]],
  [/\b(martial art|karate|dojo|jiu)/, ["611620"]],
  [/\bbakery|\bbaker\b|\bcakes?\b|\bcupcake/, ["311811", "445291", "722515"]],
  [/\b(food truck|food cart)/, ["722330"]],
  [/\bcater/, ["722320"]],
  [/\b(coffee|cafe|smoothie|ice cream|juice bar)/, ["722515"]],
  [/\b(fast food|pizza|takeout|take.?out|sandwich|counter service)/, ["722513"]],
  [/\brestaurant|\bdiner\b/, ["722511", "722513"]],
  [/\b(bar|nightclub|pub|lounge)$/, ["722410"]],
  [/^food( (&|and) bev(erage)?s?)?$/, ["722511", "722513", "445110", "311999", "424490"]],
  [/\b(convenience|corner store|bodega)/, ["445131", "457110"]],
  [/\bgas station/, ["457110", "457120"]],
  [/\b(grocer|supermarket)/, ["445110"]],
  [/\bliquor/, ["445320"]],
  [/\b(vape|smoke shop|tobacco)/, ["459991"]],
  [/\bwom[ae]n.*cloth|\bboutique|\b(clothing|apparel) (store|shop|retail)|^clothing$/, ["458110"]],
  [/\bfurniture/, ["449110", "337122"]],
  [/\bjewel/, ["458310"]],
  [/\b(online (store|sell|retail)|e.?commerce|amazon sell|shopify|etsy)/, ["455219", "458110", "459999"]],
  [/^(retail|store|retail store)$/, ["455219", "459999", "458110", "445110"]],
  [/\bpool (clean|service|maint)/, ["561790"]],
  [/\bnotary/, ["541199", "812990"]],
  [/\bweld/, ["238190", "811310", "332710"]],
  [/\b(clean|janitor|maid)/, ["561720", "561740", "561790"]],
  [/\b(junk|trash|waste|dumpster)/, ["562111", "562119"]],
  [/\b(scrap|recycl)/, ["423930", "562920"]],
  [/\b(pest|exterminat)/, ["561710"]],
  [/\b(security guard|security service)/, ["561612", "561621"]],
  [/\b(moving compan|movers?\b)/, ["484210"]],
  [/\b(account(ing|ant)|bookkeep|cpa\b)/, ["541211", "541219"]],
  [/\btax(es)?\b/, ["541213"]],
  [/\b(law firm|lawyer|attorney|legal)/, ["541110", "541199"]],
  [/\b(marketing|advertis|social media)/, ["541810", "541613", "541890"]],
  [/^consult(ing|ant|ants)?$|\bbusiness consult/, ["541611", "541618", "541690"]],
  [/\b(photograph)/, ["541921", "541922"]],
  [/\b(website|web design|software|app develop|programming)/, ["541511", "541512"]],
  [/\b(it (service|support|consult)|computer (service|related|repair)|comp rltd|managed service)/, ["541512", "541519", "811210"]],
  [/\b(staffing|temp agency|employment agency)/, ["561320", "561311"]],
  [/\bmedical bill/, ["541219"]],
  [/\bmedical (equipment|suppl)|\bdme\b/, ["423450", "456199", "532283"]],
  [/\b(home health|home care|caregiver)/, ["621610", "624120"]],
  [/\b(health ?care|medical (office|practice)|doctor|physician|clinic)/, ["621111", "621498", "621610", "621399"]],
  [/\bdent(al|ist)/, ["621210"]],
  [/\bchiropract/, ["621310"]],
  [/\b(day ?care|child ?care|preschool)/, ["624410"]],
  [/\b(real ?estate (agent|brok)|realtor)/, ["531210"]],
  [/\b(property manage|asset manage)/, ["531311", "531312"]],
  [/^real ?estate$/, ["531210", "531110", "531120", "531311"]],
  [/\b(office building)/, ["531120"]],
  [/\binsurance (agen|brok)|^insurance$/, ["524210"]],
  [/\b(farm|agricultur)/, ["111998", "112990", "115112"]],
  [/\b(wood ?work|cabinet|millwork)/, ["337110", "238350", "321918"]],
  [/\bappliance (repair|install)/, ["811412"]],
  [/^(wholesale|wholesaler|distributor|distribution)$/, ["423990", "424990", "425120"]],
  [/\b(pet groom|dog groom|kennel|pet care|dog walk)/, ["812910"]],
  [/\bflorist|\bflower shop/, ["459310"]],
  [/\b(dry ?clean|laundr)/, ["812320", "812310"]],
  [/\b(event plan|wedding plan|party rental)/, ["561920", "812990", "532289"]],
  [/\b(dj|musician|band)\b/, ["711130", "711510"]],
  [/\bsolar/, ["238210", "238220"]],
  [/\bt.?shirt|\bscreen print|\bembroider/, ["323113"]],
  [/\bpackag/, ["561910"]],
];

let loaded: Promise<Row[]> | null = null;
/** The list, fetched the first time somebody looks an industry up. A failed load is not remembered. */
function load(): Promise<Row[]> {
  loaded ??= import("../data/naics2022.generated").then((m) =>
    m.NAICS_2022.split("\n").map((line) => {
      const [code, title, list] = line.split("|");
      return { code, title, titleWords: words(title), entries: list ? list.split(";").map((text) => ({ text, words: words(text) })) : [] };
    }),
  );
  loaded.catch(() => { loaded = null; });
  return loaded;
}

const same = (q: string, t: string) => t === q || (q.length >= 4 && t.startsWith(q)) || (t.length >= 5 && q.startsWith(t));

/** One slip away: a letter missing, extra, swapped or wrong. Two for a long word. */
function near(a: string, b: string): boolean {
  const max = a.length >= 9 ? 2 : 1;
  if (Math.abs(a.length - b.length) > max || a[0] !== b[0]) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length] <= max;
}
let vocabulary: Map<string, number> | null = null;
/** The text with misspelt words put right, or null when nothing needed it (or nothing was close). */
function respell(text: string, rows: Row[]): string | null {
  if (!vocabulary) {
    vocabulary = new Map();
    for (const r of rows) for (const t of `${r.title} ${r.entries.map((e) => e.text).join(" ")}`.toLowerCase().match(/[a-z]{4,}/g) ?? []) vocabulary.set(t, (vocabulary.get(t) ?? 0) + 1);
  }
  const vocab = vocabulary;
  let changed = false;
  const out = text.replace(/[a-z]{5,}/g, (w) => {
    let best = "", n = 0;
    for (const [t, count] of vocab) {
      if (t.startsWith(w)) return w; // a real word, or one still being typed
      if (count > n && near(w, t)) { best = t; n = count; }
    }
    if (best) changed = true;
    return best || w;
  });
  return changed ? out : null;
}

/** The likeliest codes for what was typed, best first. Empty = nothing in the list matches those words. */
export async function searchNaics(typed: string, limit = 6): Promise<NaicsHit[]> {
  const text = typed.trim().toLowerCase();
  if (text.length < 3) return [];
  const rows = await load();
  const digits = text.replace(/\s/g, "");
  if (/^\d{3,6}$/.test(digits)) return rows.filter((r) => r.code.startsWith(digits)).slice(0, limit).map((r) => ({ code: r.code, title: r.title, via: "" }));

  const said = SAID.find(([re]) => re.test(text))?.[1] ?? [];
  const query = [...new Set(words(text))];
  // A rare word says more than a common one: "mobile notary" is about the notary.
  const weight = query.map((q) => Math.log(rows.length / (1 + rows.filter((r) => r.entries.some((e) => e.words.some((t) => same(q, t)))).length)) + 0.1);
  const total = weight.reduce((a, b) => a + b, 0);
  const shareOf = (list: string[]) => query.reduce((sum, q, i) => sum + (list.some((t) => same(q, t)) ? weight[i] : 0), 0) / total;
  const scored: { row: Row; score: number; via: string }[] = [];
  for (const row of rows) {
    const inTitle = shareOf(row.titleWords);
    let best = 0;
    let via = "";
    for (const e of row.entries) {
      const share = shareOf(e.words);
      if (share === 0) continue;
      // All the words, in a short entry, beats one word somewhere in a long one.
      const s = share * 10 + (share > 0.999 ? 6 : 0) + 4 * (query.length / Math.max(query.length, e.words.length));
      if (s > best) { best = s; via = e.text; }
    }
    const place = said.indexOf(row.code);
    if (best === 0 && inTitle === 0 && place < 0) continue;
    // A partial match is noise — and more so when we already know what the words mean.
    if (place < 0 && best < 16 && inTitle <= 0.999 && (said.length > 0 || Math.max(inTitle, best / 14) < 0.5)) continue;
    const score = best + inTitle * 8 + (inTitle > 0.999 ? 4 * (query.length / Math.max(1, row.titleWords.length)) : 0) + (place >= 0 ? 100 - place * 5 : 0);
    scored.push({ row, score, via });
  }
  if (scored.length === 0) {
    const fixed = respell(text, rows);
    return fixed ? searchNaics(fixed, limit) : [];
  }
  scored.sort((a, b) => b.score - a.score || a.row.code.localeCompare(b.row.code));
  return scored.slice(0, limit).map((t) => ({ code: t.row.code, title: t.row.title, via: t.via }));
}

/** Codes in the "what people say" table — read by the test that checks every one exists. */
export const SAID_CODES = [...new Set(SAID.flatMap(([, codes]) => codes))];
