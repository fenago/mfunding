// State rules, the personal-account route, and the industry searches staff use.
// Bundled by scripts/applicationRoutes.test.mjs (the "@/" paths need it). Run that file.
import { accountRoute, staffReview, stateFlags, type Registrations } from "@/lib/applicationRoutes";
import { alternativesFor, evaluateFlags, type Answers, type UProduct } from "@/lib/universalApp";
import { NAICS_2022 } from "@/data/naics2022.generated";
import { SAID_CODES, searchNaics } from "@/lib/naics";
import { closestBitty, searchBitty } from "@/components/admin/applicationPreview/bittySearch";

const NOW = new Date("2026-12-31T12:00:00Z");
const NONE: Registrations = { brokerRegistrations: {}, brokerRegistrationsUnread: false };
let failed = 0, passed = 0;
const t = async (name: string, run: () => void | Promise<void>) => {
  try { await run(); passed++; console.log("ok     ", name); } catch (e) { failed++; console.log("FAILED ", name, "\n   ", (e as Error).message); }
};
const ok = (c: unknown, m: string) => { if (!c) throw new Error(m); };
const A = (over: Answers): Answers => ({ amount_requested: 40_000, monthly_revenue: 60_000, time_in_business_months: 70, business_checking_account: true, ...over });
const at = (state: string, product: UProduct = "advance", over: Answers = {}, regs = NONE) => stateFlags(A({ business_state: state, ...over }), product, regs, NOW);
const red = (f: ReturnType<typeof at>) => f.some((x) => x.level === "red");
const review = (over: Answers, product: UProduct = "advance") => {
  const a = A(over);
  return staffReview(evaluateFlags(a, product, NOW), alternativesFor(a, product, NOW), a, product, NONE, NOW);
};

await t("advances: Texas and Virginia are red, in any spelling; California and Florida are not", () => {
  for (const s of ["TX", "tx", "Texas", "VA", "Virginia"]) ok(red(at(s)), s);
  for (const s of ["FL", "CA", "NY", "GA"]) ok(!red(at(s)), s);
  ok(at("TX").some((f) => /can't do an advance in Texas/.test(f.message) && !/\bloan/i.test(f.message)), JSON.stringify(at("TX")));
  ok(at("TX").every((f) => f.fieldKey === "business_state"), "not on the state field");
});
await t("size limits: Missouri and Connecticut are red under their limit and open above it", () => {
  ok(red(at("MO")) && !red(at("MO", "advance", { amount_requested: 600_000 })), "MO");
  ok(red(at("CT")) && !red(at("CT", "advance", { amount_requested: 300_000 })), "CT");
  ok(!red(at("CT", "advance", { amount_requested: undefined })) && at("CT", "advance", { amount_requested: undefined }).some((f) => f.level === "amber"), "CT with no amount is a question");
});
await t("loans: California is red, Texas is not; blank says nothing, a typo is a question", () => {
  ok(red(at("CA", "term_loan")) && !red(at("TX", "term_loan")), "loan states");
  ok(at("").length === 0 && at("T").length === 0, "blank");
  const typo = at("Texsa");
  ok(typo.length === 1 && typo[0].level === "amber", "typo");
});
await t("a registration we hold clears the red; one we cannot read is a question, never a clear", () => {
  ok(!red(at("TX", "advance", {}, { brokerRegistrations: null, brokerRegistrationsUnread: true })), "unread is not 'not registered'");
  ok(at("TX", "advance", {}, { brokerRegistrations: null, brokerRegistrationsUnread: true }).some((f) => f.level === "amber" && /could not be read/.test(f.message)), "unread");
});
await t("California names the funders that will not take it, with the disclosure; New York asks counsel", () => {
  const ca = at("CA").map((f) => f.message).join(" | ");
  ok(/Giggle/.test(ca) && /Lendini/.test(ca) && /disclosure/.test(ca), ca);
  ok(at("NY").some((f) => /Check with counsel/.test(f.message)), "NY");
  ok(at("FL", "advance", { amount_requested: 600_000 }).every((f) => !/disclosure/.test(f.message)), "over Florida's limit");
});
await t("nothing offered as a way out is itself blocked in that state", () => {
  const r = review({ business_state: "TX" });
  ok(r.alternatives.length > 0 && r.alternatives.every((a) => a.product !== "advance"), JSON.stringify(r.alternatives));
});
await t("personal account: red AND a way forward to Giggle, on every product", () => {
  for (const p of ["advance", "term_loan", "line_of_credit", "sba", "equipment"] as UProduct[]) {
    const r = review({ business_checking_account: false, business_state: "FL" }, p);
    ok(r.accountRoute?.open && r.accountRoute.link?.includes("gigglefinance.com"), `${p}: no Giggle route`);
    ok(r.flags.some((f) => f.fieldKey === "business_checking_account" && /Giggle/.test(`${f.path} ${f.message}`)), `${p}: the flag is a dead end`);
  }
  ok(review({ business_checking_account: false, business_state: "FL" }).flags.some((f) => f.fieldKey === "business_checking_account" && f.level === "red"), "advance: not red");
});
await t("personal account where Giggle is closed: says so, gives no link; business or unasked shows nothing", () => {
  for (const s of ["CA", "NY", "OR", "TX"]) { const r = accountRoute(A({ business_checking_account: false, business_state: s }), NONE, NOW); ok(r && !r.open && !r.link && /business checking account/.test(r.why), s); }
  ok(accountRoute(A({}), NONE, NOW) === null && accountRoute(A({ business_checking_account: undefined }), NONE, NOW) === null, "shown for a business account");
  const short = accountRoute(A({ business_checking_account: false, business_state: "FL", time_in_business_months: 1, monthly_revenue: undefined }), NONE, NOW)!;
  ok(short.checks[0].ok === false && short.checks[1].ok === null, "one month is a miss; revenue not asked is not a pass");
});
await t("NAICS: every hand-written code is in the official list, and plain words find the right one first", async () => {
  const codes = new Set(NAICS_2022.split("\n").map((l) => l.split("|")[0]));
  const missing = SAID_CODES.filter((c) => !codes.has(c));
  ok(SAID_CODES.length > 20 && missing.length === 0, `not in the 2022 list: ${missing.join(", ")}`);
  for (const [said, prefix] of [["bakery", "311811"], ["trucking", "484"], ["roofing", "238160"], ["hair salon", "8121"], ["resturant", "7225"], ["restaraunt", "7225"], ["plumbling", "238220"], ["landscapping", "561730"], ["dentist", "621210"]]) {
    const hit = (await searchNaics(said))[0];
    ok(hit?.code.startsWith(prefix), `${said} → ${hit?.code} ${hit?.title}`);
  }
  ok((await searchNaics("zzqxv")).length === 0, "nonsense found a code");
});
await t("Bitty industry: typing narrows it", () => {
  for (const [q, want] of [["truck", /Truck/], ["roofing", /Roofing/], ["plumber", /Plumbing/], ["dent", /Dentist/]] as [string, RegExp][]) { const h = searchBitty(q); ok(h.length > 0 && h.length < 6 && h.some((x) => want.test(x)), `${q}: ${h}`); }
  const all = searchBitty("");
  for (const q of ["bakery", "coffee shop", "gym", "liquor store", "church", "daycare"]) { const h = searchBitty(q).length ? searchBitty(q) : closestBitty(q); ok(h.length > 0 && h.every((x) => all.includes(x)), `${q} is a dead end`); }
  ok(searchBitty("bakery").length === 0 && closestBitty("bakery").length > 0, "bakery must be marked as a guess");
});
await t("Texas: nothing points the rep at Bitty, which only does advances; Florida keeps the suggestion", () => {
  const over = { business_checking_account: false, monthly_revenue: 5_000 };
  const tx = review({ ...over, business_state: "TX" });
  ok(tx.flags.every((f) => !/Bitty/.test(f.path ?? "")) && !/Bitty/.test(tx.accountRoute!.why), JSON.stringify(tx));
  const fl = review({ ...over, business_state: "FL" });
  ok(fl.flags.some((f) => /Bitty/.test(f.path ?? "")), JSON.stringify(fl.flags));
});

console.log(`\n${failed ? "FAILED" : "ok"} | ${passed} passed | ${failed} failed`);
if (failed) process.exitCode = 1;
