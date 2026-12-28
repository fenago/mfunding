// Loanable + Elite Funders on Product Fit (2026-12-28).
//
// Two marketplaces the owner signed up with. Neither is live. The rules under test:
//   · NOT LIVE (the default: no setting, an empty one, a future date) → neither name
//     appears anywhere in a saved Product Fit, and the snapshot is byte-identical to
//     the one the engine produced before this work;
//   · LIVE → they appear ONLY in recommendation.other_marketplaces, after the 1 West
//     backup; everything else in the snapshot is unchanged;
//   · the setting UNREADABLE → treated as not live AND flagged (not the same as absent);
//   · the state broker-registration gate applies to them exactly as it does to 1 West;
//   · a known failed minimum hides the option with its reason; an unknown is "confirm";
//   · consumer products are never offered; an advance is never called a "loan" in our
//     words; paper state is never team-facing.
//
// Run: deno test --allow-read supabase/functions/_shared/marketplaces.test.ts
import { buildUnderwritingFit } from "./productFit/underwritingFit.ts";
import { evaluateProductFit } from "./productFit/productFit.ts";
import { buildOtherMarketplaces } from "./productFit/otherMarketplaces.ts";
import {
  MARKETPLACES, NOT_LIVE_WORDING, ONE_MARKETPLACE_AT_A_TIME, isMarketplaceLive, marketplaceBrokerClass, marketplacesForLine, parseMarketplacesLive,
} from "./productFit/marketplaceCatalog.ts";
import { ONE_WEST_CATALOG } from "./productFit/oneWestCatalog.ts";

// deno-lint-ignore-file no-explicit-any
const read = async (f: string): Promise<any[]> => JSON.parse(await Deno.readTextFile(new URL(f, import.meta.url)));
const FX: any[] = [...(await read("./uwFitHardening.fixtures.json")), ...(await read("./underwritingFit.fixtures.json"))];
const num = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));
const NOW = new Date("2026-12-28T12:00:00Z");
const TODAY = "2026-12-28";
const STATES = [undefined, "FL", "TX", "CA", "ND", "MO"];
const TX_REG = { TX: { advance: { registered_on: "2026-12-01" } } };
const BOTH = { loanable: { live_on: "2026-12-01" }, elite_funders: { live_on: "2026-12-28" } };
const NAMES = /Loanable|Elite Funders|loanableusa|elitefunders/i;

function fit(r: any, state: string | undefined, extra: Record<string, unknown> = {}): any {
  return buildUnderwritingFit({
    ...extra,
    metrics: r.metrics, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
    stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: num(r.time_in_business), creditScore: r.credit_score_range, state: state === undefined ? r.address_state : state, industry: r.industry },
    otherDocs: { count: r.other_docs ?? 0, names: [] }, now: NOW,
  } as any);
}
function ok(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}
const J = (x: unknown) => JSON.stringify(x);
/** Every case: each fixture × each state × with and without the Texas filing. */
function* cases(): Generator<{ r: any; st: string | undefined; reg: Record<string, unknown>; tag: string }> {
  for (const [i, r] of FX.entries()) for (const st of STATES) for (const reg of [{}, { brokerRegistrations: TX_REG }]) yield { r, st, reg, tag: `fixture ${i} (${r.label ?? r.deal_number ?? r.id}) state ${st ?? "own"}${"brokerRegistrations" in reg ? " +TX filing" : ""}` };
}
/** Every string in a value, with the key path. `printed` holds a company's own wording and is skipped when asked. */
function strings(v: unknown, skip: string[] = [], path = ""): { path: string; s: string }[] {
  if (typeof v === "string") return [{ path, s: v }];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, skip, `${path}[${i}]`));
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => (skip.includes(k) ? [] : strings(x, skip, `${path}.${k}`)));
  return [];
}
const without = (s: any) => {
  const c = JSON.parse(J(s));
  if (c.recommendation) delete c.recommendation.other_marketplaces;
  return c;
};

// A synthetic clean file, for the direct option tests.
const BASE = {
  monthlyRevenue: 80_000, revenueSource: "verified" as const, ask: 60_000, avgDailyBalance: 40_000, negDaysLast3: 0, nsfLast3: 0,
  existingPositions: 0, owedOnAdvances: 0, debtServicePct: 0, maxAffordableAdvance: 90_000, useOfFunds: "working_capital" as const, state: "FL", worstMonthRevenue: 70_000,
  monthsInBusiness: 48, creditScore: "680-719",
};
function others(over: Record<string, unknown> = {}, input: Record<string, unknown> = {}): any {
  const i = { ...BASE, ...input } as any;
  return buildOtherMarketplaces({
    result: evaluateProductFit(i), primary: { lineId: "wc", product: "Working-capital advance" }, backupProductId: null,
    state: i.state, monthsInBusiness: i.monthsInBusiness, monthlyRevenue: i.monthlyRevenue, creditScore: i.creditScore, ask: i.ask, need: null,
    brokerRegistrations: null, brokerRegistrationsUnread: false, today: TODAY, marketplacesLive: BOTH, marketplacesLiveUnread: false,
    ...over,
  } as any);
}

Deno.test("the catalog: both marketplaces default to NOT live, and live is read from the setting", () => {
  ok(MARKETPLACES.length === 2, "two marketplaces");
  for (const m of MARKETPLACES) {
    ok(m.live === false, `${m.name} must default to not live`);
    for (const live of [null, undefined, {}, { [m.id]: {} }, { [m.id]: { live_on: null } }, { [m.id]: { live_on: "2027-01-05" } }, { [m.id]: { live_on: "soon" } }])
      ok(!isMarketplaceLive(live as any, m.id, TODAY), `${m.name} live on ${J(live)}`);
    ok(isMarketplaceLive({ [m.id]: { live_on: TODAY } }, m.id, TODAY), `${m.name} live on the day`);
    ok(isMarketplaceLive({ [m.id]: { live_on: "2027-01-05" } }, m.id, "2027-01-05"), `${m.name} goes live on its date`);
  }
  ok(/being set up/.test(NOT_LIVE_WORDING), "the team-facing wording");
});

Deno.test("the setting read: absent, readable and UNREADABLE are three different answers", () => {
  ok(parseMarketplacesLive(null).status === "absent", "no row = absent");
  ok(parseMarketplacesLive({ value: null }).status === "absent", "null value = absent");
  const good = parseMarketplacesLive({ value: { loanable: { live_on: "2027-01-05" } } });
  ok(good.status === "ok" && good.live?.loanable?.live_on === "2027-01-05" && !good.live?.elite_funders, `readable: ${J(good)}`);
  ok(parseMarketplacesLive({ value: {} }).status === "ok", "an empty object is readable — nobody live");
  const failed = parseMarketplacesLive(null, { message: "permission denied" });
  ok(failed.status === "unreadable" && failed.live === null && /permission denied/.test(failed.reason ?? ""), `a failed read: ${J(failed)}`);
  for (const bad of ["yes", ["loanable"], { loanable: true }, { loanable: { live_on: "soon" } }, { elite_funders: { live_on: 20270105 } }]) {
    const r = parseMarketplacesLive({ value: bad });
    ok(r.status === "unreadable" && r.live === null && !!r.reason, `malformed ${J(bad)} must be unreadable, got ${J(r)}`);
  }
});

Deno.test("NOT LIVE: neither name appears anywhere in any saved Product Fit, and nothing changes", () => {
  let n = 0;
  for (const { r, st, reg, tag } of cases()) {
    const base = fit(r, st, reg);
    ok(!NAMES.test(J(base)), `${tag}: a marketplace name in the default snapshot`);
    ok(!("other_marketplaces" in (base.recommendation ?? {})), `${tag}: other_marketplaces present by default`);
    for (const live of [null, {}, { loanable: { live_on: "2027-01-05" }, elite_funders: { live_on: "2027-02-01" } }, { loanable: { live_on: null }, elite_funders: {} }]) {
      const s = fit(r, st, { ...reg, marketplacesLive: live });
      ok(J(s) === J(base), `${tag}: snapshot changed with not-live setting ${J(live)}`);
      n++;
    }
  }
  ok(n > 100, `only ${n} cases ran`);
});

Deno.test("LIVE: they appear only in the 'other marketplaces' position — everything else is unchanged", () => {
  let withOptions = 0, n = 0;
  for (const { r, st, reg, tag } of cases()) {
    const base = fit(r, st, reg);
    const s = fit(r, st, { ...reg, marketplacesLive: BOTH });
    if (s.status !== "ok") {
      ok(J(s) === J(base), `${tag}: a non-ok snapshot changed`);
      continue;
    }
    n++;
    const om = s.recommendation.other_marketplaces;
    ok(om && om.settings === "read", `${tag}: live but no other_marketplaces block: ${J(om)}`);
    ok(om.heading === "Other marketplaces that list this product", `${tag}: heading ${om.heading}`);
    ok(om.caution === ONE_MARKETPLACE_AT_A_TIME, `${tag}: the one-at-a-time caution`);
    ok(J(without(s)) === J(base), `${tag}: something outside other_marketplaces changed`);
    ok(!NAMES.test(J(without(s))), `${tag}: a marketplace name outside other_marketplaces`);
    const rec = s.recommendation;
    ok(!NAMES.test(String(rec.funder)) && !NAMES.test(J(rec.alternatives ?? [])) && !NAMES.test(J(rec.one_west_backup)) && !NAMES.test(rec.headline + rec.detail), `${tag}: a marketplace as the recommendation, an alternative or the backup`);
    ok(!NAMES.test(J(s.rows)), `${tag}: a marketplace in the line table`);
    // after the 1 West backup: the backup is always there when the block is.
    ok(rec.one_west_backup, `${tag}: other marketplaces without a 1 West backup above them`);
    if (om.options.length) withOptions++;
    for (const o of om.options) {
      ok(o.minimums.every((c: any) => c.status !== "fail"), `${tag}: an option shown with a failed minimum ${J(o)}`);
      ok(o.cautions.includes(ONE_MARKETPLACE_AT_A_TIME), `${tag}: option without the one-at-a-time caution`);
      if (o.marketplace_id === "loanable") ok(o.cautions.some((c: string) => /12 months/.test(c) && /directly to a funder/.test(c)), `${tag}: Loanable option without the 12-month caution`);
    }
    const ids = om.options.map((o: any) => o.marketplace_id);
    ok(ids.lastIndexOf("elite_funders") < (ids.indexOf("loanable") === -1 ? Infinity : ids.indexOf("loanable")), `${tag}: order ${ids}`);
  }
  ok(n > 20 && withOptions > 0, `${n} ok cases, ${withOptions} with options — the live path was not exercised`);
});

Deno.test("LIVE one at a time: the one that is not live appears nowhere", () => {
  for (const { r, st, reg, tag } of cases()) {
    const onlyElite = fit(r, st, { ...reg, marketplacesLive: { elite_funders: { live_on: "2026-12-01" }, loanable: { live_on: "2027-03-01" } } });
    ok(!/Loanable|loanableusa/i.test(J(onlyElite)), `${tag}: Loanable shown while not live`);
    const onlyLoanable = fit(r, st, { ...reg, marketplacesLive: { loanable: { live_on: "2026-12-01" } } });
    ok(!/Elite Funders|elitefunders/i.test(J(onlyLoanable)), `${tag}: Elite Funders shown while not live`);
  }
});

Deno.test("UNREADABLE setting: treated as not live, and flagged — not the same as absent", () => {
  let n = 0;
  for (const { r, st, reg, tag } of cases()) {
    const base = fit(r, st, reg);
    // Even with a stale "live" value alongside it: a read that failed shows nobody.
    const s = fit(r, st, { ...reg, marketplacesLive: BOTH, marketplacesLiveUnread: true, marketplacesLiveUnreadReason: "the marketplaces_live setting could not be read (timeout)" });
    if (s.status !== "ok") continue;
    n++;
    const om = s.recommendation.other_marketplaces;
    ok(om && om.settings === "unreadable", `${tag}: unreadable not flagged: ${J(om)}`);
    ok(om.options.length === 0, `${tag}: options offered on an unreadable setting`);
    ok(/could not be read/.test(om.flag ?? "") && /not the same as/.test(om.flag ?? ""), `${tag}: flag wording: ${om.flag}`);
    ok(!NAMES.test(J(om.options)) && J(without(s)) === J(base), `${tag}: the rest changed`);
  }
  ok(n > 20, `${n} cases`);
});

Deno.test("known fail = not shown, with the reason; unknown = confirm", () => {
  // Revenue $15K/mo on a term-loan recommendation: under Loanable's $20,000/mo and $30,000/mo → both hidden, reason given.
  const low = others({ primary: { lineId: "term", product: "Term loan" } }, { monthlyRevenue: 15_000, ask: 40_000 });
  const lo = low.options.filter((o: any) => o.marketplace_id === "loanable");
  ok(lo.length === 0, `Loanable term loans shown under their printed revenue minimum: ${J(lo)}`);
  const why = low.not_shown.filter((x: any) => x.marketplace === "Loanable");
  ok(why.length === 2 && why.every((x: any) => /monthly revenue/.test(x.reason) && /\$15K|\$15,000/.test(x.reason)), `reasons: ${J(why)}`);
  // Elite Funders publishes no merchant minimums: shown, every minimum a confirm.
  const el = low.options.find((o: any) => o.marketplace_id === "elite_funders");
  ok(el, `Elite Funders term loan missing: ${J(low)}`);
  for (const what of [/revenue/i, /credit/i, /time in business/i]) ok(el.minimums.some((c: any) => c.status === "confirm" && what.test(c.label) && /not published/.test(c.detail)), `Elite ${what} must be a confirm: ${J(el.minimums)}`);
  ok(el.facts.minimums.includes("not published"), "Elite minimums read 'not published'");
  // Loanable with the printed minimums met but credit and time in business unknown → shown, as confirms.
  const unk = others({ primary: { lineId: "term", product: "Term loan" }, creditScore: null, monthsInBusiness: null }, { creditScore: null, monthsInBusiness: null });
  const st = unk.options.find((o: any) => o.product_id === "loanable_short_term");
  ok(st, `Loanable short-term loan missing: ${J(unk.not_shown)}`);
  ok(st.minimums.some((c: any) => c.status === "confirm" && /credit/i.test(c.label)), "unknown credit = confirm");
  const tib = st.minimums.find((c: any) => /time in business/i.test(c.label));
  ok(tib && tib.status === "confirm" && /not published/.test(tib.detail), `time in business must be 'not published' → confirm even when known: ${J(tib)}`);
  ok(st.minimums.some((c: any) => c.status === "pass" && /monthly revenue/.test(c.label)), "known revenue passes");
  // Known credit under the printed minimum → hidden with the reason.
  const bad = others({ primary: { lineId: "term", product: "Line of credit" }, creditScore: "550-599" }, { creditScore: "550-599" });
  ok(!bad.options.some((o: any) => o.product_id === "loanable_loc"), "LOC shown under 620");
  ok(bad.not_shown.some((x: any) => x.product === "Business Line of Credit" && /620/.test(x.reason)), `LOC reason: ${J(bad.not_shown)}`);
  // Real estate: Loanable's $5,000,000 bridge minimum.
  const re = others({ primary: { lineId: "asset", product: "Commercial real estate loan" }, ask: 800_000 }, { ask: 800_000 });
  ok(!re.options.some((o: any) => o.product_id === "loanable_re_bridge"), "bridge shown under $5,000,000");
  ok(re.not_shown.some((x: any) => x.product === "Real Estate Bridge Loan" && /\$5M|\$5,000,000/.test(x.reason)), `bridge reason: ${J(re.not_shown)}`);
  ok(re.not_shown.some((x: any) => x.marketplace === "Elite Funders" && /does not list/.test(x.reason)), "Elite Funders lists no real estate product");
});

Deno.test("the broker-registration gate applies to them exactly as it does to 1 West", () => {
  // Same class as 1 West's product of that kind.
  for (const [kind, ow] of [["advance", "working_capital"], ["line_of_credit", "line_of_credit"], ["equipment", "equipment"], ["sba", "sba"], ["receivables", "receivables"], ["real_estate", "real_estate"]] as const)
    ok(marketplaceBrokerClass(kind) === ONE_WEST_CATALOG.find((p) => p.id === ow)!.brokerClass, `${kind} class differs from 1 West's ${ow}`);
  // Texas, advances, no filing held → no advance option from either marketplace, reason names the filing.
  const tx = others({ state: "TX" }, { state: "TX" });
  ok(tx.options.length === 0, `advance options in TX without the filing: ${J(tx.options)}`);
  ok(tx.not_shown.length >= 2 && tx.not_shown.every((x: any) => /not registered to broker advances in Texas/.test(x.reason)), `TX reasons: ${J(tx.not_shown)}`);
  // Filing held → shown, with the registration as a passed check.
  const held = others({ state: "TX", brokerRegistrations: TX_REG }, { state: "TX", brokerRegistrations: TX_REG });
  ok(held.options.length >= 2 && held.options.every((o: any) => o.minimums.some((c: any) => c.status === "pass" && /Registered to broker advances in TX/.test(c.label))), `TX held: ${J(held)}`);
  // Registrations unreadable → a confirm, never a block.
  const unread = others({ state: "TX", brokerRegistrationsUnread: true }, { state: "TX", brokerRegistrationsUnread: true });
  ok(unread.options.length >= 2 && unread.options.every((o: any) => o.minimums.some((c: any) => c.status === "confirm" && /Registered to broker/.test(c.label))), `TX unread: ${J(unread)}`);
  // California term loan without the filing → hidden; Florida → shown.
  const ca = others({ state: "CA", primary: { lineId: "term", product: "Term loan" } }, { state: "CA" });
  ok(ca.options.length === 0 && ca.not_shown.some((x: any) => /California/.test(x.reason)), `CA: ${J(ca)}`);
  ok(others({ primary: { lineId: "term", product: "Term loan" } }).options.length > 0, "FL term loan options");
});

Deno.test("consumer products are never offered", () => {
  const consumer = MARKETPLACES.flatMap((m) => m.products.filter((p) => p.offer === "not_offered"));
  for (const want of [/HELOC/, /Card Stacking/, /Personal loan/]) ok(consumer.some((p) => want.test(p.name)), `${want} must be recorded as not offered`);
  for (const p of consumer) ok(p.kind === null && p.lines.length === 0 && /not offered by us/.test(p.notOfferedReason ?? ""), `${p.name} is selectable: ${J(p)}`);
  for (const line of ["micro", "wc", "bridge", "term", "asset", "gig", "relief"]) for (const x of marketplacesForLine(line)) for (const p of x.products) ok(p.offer === "offered", `${p.name} listed on ${line}`);
  ok(marketplacesForLine("gig").length === 0 && marketplacesForLine("relief").length === 0, "no marketplace on gig or relief");
  const ids = new Set(consumer.map((p) => p.id));
  for (const primary of [{ lineId: "wc", product: "Working-capital advance" }, { lineId: "term", product: "Term loan" }, { lineId: "term", product: "Line of credit" }, { lineId: "term", product: "Equipment financing" }, { lineId: "term", product: "SBA loan" }, { lineId: "asset", product: "Receivables financing" }, { lineId: "asset", product: "Commercial real estate loan" }, { lineId: "gig", product: "Gig advance" }, { lineId: "relief", product: null }, null])
    for (const ask of [20_000, 200_000, 6_000_000]) {
      const o = others({ primary, ask }, { ask });
      for (const x of o.options) ok(!ids.has(x.product_id) && !/HELOC|stacking|personal/i.test(x.product), `consumer product offered: ${J(x)}`);
    }
});

Deno.test("an advance is never called a loan in our words; paper state is never team-facing", () => {
  const LOAN = /\bloans?\b|\blend(er|ing)?s?\b.*\badvance\b.*\bloan\b/i;
  // Every option on an advance recommendation, live, across states and sizes.
  let seen = 0;
  for (const st of ["FL", "OH", "NY"]) for (const ask of [8_000, 60_000, 400_000]) {
    const o = others({ state: st, ask }, { state: st, ask });
    for (const opt of o.options) {
      seen++;
      ok(opt.our_words === "advance", `advance recommendation got ${opt.our_words}`);
      for (const { path, s } of strings(opt, ["printed"])) ok(!/\bloans?\b/i.test(s), `"loan" in our words on an advance option at ${path}: ${s}`);
    }
    for (const { path, s } of strings({ h: o.heading, c: o.caution, n: o.not_shown })) ok(!/\bloans?\b/i.test(s), `"loan" at ${path}: ${s}`);
  }
  ok(seen >= 6, `only ${seen} advance options checked`);
  // The catalog's own advance rows.
  for (const m of MARKETPLACES) for (const p of m.products.filter((x) => x.vocab === "advance")) {
    ok(p.kind === "advance", `${p.name}: vocab advance but kind ${p.kind}`);
    for (const { path, s } of strings({ ...p, name: "" }, ["printed"])) ok(!LOAN.test(s), `${m.name} ${p.id} ${path}: ${s}`);
  }
  const mca = MARKETPLACES.find((m) => m.id === "loanable")!.products.find((p) => p.name === "MCA")!;
  ok(mca.vocab === "advance" && /advance/i.test(mca.ourName), "Loanable's MCA row is described as an advance");
  // Paper state: nothing about agreements, signing, onboarding steps or the guarantee anywhere team-facing.
  const PAPER = /\bagreements?\b|unsigned|not (yet )?signed|onboarding|guarant|\bW-?9\b|identity verification|ACH authori[sz]ation|paperwork|counter-?sign/i;
  for (const { path, s } of strings(MARKETPLACES)) ok(!PAPER.test(s), `paper state in the catalog at ${path}: ${s}`);
  for (const primary of [{ lineId: "wc", product: "Working-capital advance" }, { lineId: "term", product: "Term loan" }, { lineId: "asset", product: "Receivables financing" }])
    for (const { path, s } of strings(others({ primary }))) ok(!PAPER.test(s), `paper state in an option at ${path}: ${s}`);
  ok(!PAPER.test(NOT_LIVE_WORDING), "the not-live wording");
});

Deno.test("where they fit: every covered line lists them, with the routing difference in one line each", () => {
  const on = (line: string) => marketplacesForLine(line).map((x) => x.marketplace.id);
  for (const line of ["micro", "wc", "bridge", "term", "asset"]) ok(on(line).includes("loanable") && on(line).includes("elite_funders"), `${line}: ${on(line)}`);
  const names = (line: string, id: string) => marketplacesForLine(line).find((x) => x.marketplace.id === id)!.products.map((p) => p.name);
  ok(J(names("wc", "loanable")) === J(["MCA"]), `wc/loanable ${names("wc", "loanable")}`);
  for (const want of ["Short Term Business Loan", "Long Term Business Loan (non-SBA)", "Business Line of Credit", "Equipment Financing", "Equipment Sale-Leaseback", "SBA (Fast-Track) 7(a)", "SBA (Boost) 7(a)", "SBA (Core 7(a))", "Consolidation Loan"])
    ok(names("term", "loanable").includes(want), `term/loanable missing ${want}`);
  ok(J(names("asset", "loanable")) === J(["Real Estate Bridge Loan", "Invoice Factoring"]), `asset/loanable ${names("asset", "loanable")}`);
  ok(J(names("asset", "elite_funders")) === J(["Invoice factoring"]), "Elite Funders names no real estate product");
  const [elite, loanable] = MARKETPLACES;
  ok(elite.id === "elite_funders" && /we keep the merchant and close the deal ourselves/.test(elite.routing), elite.routing);
  ok(loanable.id === "loanable" && /referral through our partner link or their portal/.test(loanable.routing) && /50% of what Loanable earns/.test(loanable.routing), loanable.routing);
  // Facts as printed.
  ok(elite.range.min === 10_000 && elite.range.max === 5_000_000 && /6–12 points/.test(elite.howPaid) && /not published/.test(elite.merchantMinimums), "Elite Funders facts");
  ok(/not known whether/.test(loanable.commissionLabel), "the Loanable commission column says what is not known");
  const bridge = loanable.products.find((p) => p.id === "loanable_re_bridge")!;
  ok(bridge.amount!.min === 5_000_000, "the $5,000,000 bridge minimum");
  for (const p of loanable.products.filter((x) => x.offer === "offered" && !/SBA \((Fast|Boost)/.test(x.name))) ok(p.minMonthsInBusiness === null, `${p.name}: time in business is not published`);
});
