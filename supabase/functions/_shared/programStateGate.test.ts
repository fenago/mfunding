// Per-program state gate for the underwriting funder shortlist.
// Rows below are the REAL lender_programs.excluded_states values read on 2026-12-27
// (GoKapital, Bitty, Lendini, Reliant, UCS). Merchant inputs are the 3G Imaging run's:
// Texas, high-confidence state, product signals ["mca"].
// Run: deno test supabase/functions/_shared/programStateGate.test.ts
import { readProgramStateGate, type ProgramStateRow } from "./programStateGate.ts";

const GK = "e5516b47-9167-4236-895c-0a108f0f7352", BITTY = "46bcc237-2837-4316-8afc-6939542411e6", LENDINI = "4009c261-a881-4142-982a-6c36997edc37",
  RELIANT = "9e82cb23-5bb0-4a19-980b-28bb67431151", UCS = "f73a9f64-d776-47a4-a0ac-b0a25a559faa";
const GK_TERM_EXCLUDED = ["AK", "AR", "CO", "CT", "FL", "GA", "MA", "MI", "MN", "MT", "NV", "NY", "ND", "OK", "PA", "RI", "SD", "TN", "TX", "VT", "WV", "PR"];
const P: ProgramStateRow[] = [
  { lender_id: GK, product_type: "mca", excluded_states: [] },
  { lender_id: GK, product_type: "term_loan", excluded_states: GK_TERM_EXCLUDED },
  { lender_id: GK, product_type: "line_of_credit", excluded_states: ["VT", "ND", "SD"] },
  { lender_id: GK, product_type: "equipment_financing", excluded_states: [] },
  { lender_id: BITTY, product_type: "mca", excluded_states: null },
  { lender_id: LENDINI, product_type: "mca", excluded_states: ["TX", "ND", "UT"] },
  { lender_id: RELIANT, product_type: "mca", excluded_states: [] },
  { lender_id: UCS, product_type: "mca", excluded_states: null },
  { lender_id: UCS, product_type: "term_loan", excluded_states: null },
];
const GK_MENU = ["mca", "term_loan", "line_of_credit", "sba_loan", "real_estate_cre", "equipment_financing"];
function ok(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}
const J = (x: unknown) => JSON.stringify(x);
const TX = { merchantState: "TX", merchantStateConfidence: "high" };

Deno.test("3G inputs (TX, mca): GoKapital's term-loan rule does NOT block its MCA program", () => {
  const r = readProgramStateGate({ programs: P, lenderId: GK, funderProducts: GK_MENU, wanted: ["mca"], ...TX, funderCoverageKnown: true });
  ok(r.hard === null, `must stay on the list: ${J(r)}`);
  ok(r.unverified.length === 0 && r.stateVerify === null, `nothing unverified: ${J(r)}`);
  ok(r.why.some((w) => /MCA program funds TX/.test(w)), `why: ${J(r.why)}`);
});

Deno.test("GoKapital matched ONLY on its term loan in TX → excluded, in the excluded_note style", () => {
  const r = readProgramStateGate({ programs: P, lenderId: GK, funderProducts: GK_MENU, wanted: ["term_loan"], ...TX, funderCoverageKnown: true });
  ok(r.hard === "does not fund TX on their term loan program — merchant is in TX", `hard: ${J(r.hard)}`);
  // …and in a state on the 30-state list it is open.
  const ca = readProgramStateGate({ programs: P, lenderId: GK, funderProducts: GK_MENU, wanted: ["term_loan"], merchantState: "CA", merchantStateConfidence: "high", funderCoverageKnown: true });
  ok(ca.hard === null && ca.why.some((w) => /term loan program funds CA/.test(w)), `CA: ${J(ca)}`);
});

Deno.test("GoKapital matched on MCA + term loan in TX → kept, and the note says which program is out", () => {
  const r = readProgramStateGate({ programs: P, lenderId: GK, funderProducts: GK_MENU, wanted: ["mca", "term_loan"], ...TX, funderCoverageKnown: true });
  ok(r.hard === null, `kept: ${J(r)}`);
  ok(r.why.some((w) => w === "their term loan program does not fund TX — matched on MCA only"), `why: ${J(r.why)}`);
});

Deno.test("line of credit is its own rule: TX open, ND excluded", () => {
  const tx = readProgramStateGate({ programs: P, lenderId: GK, funderProducts: GK_MENU, wanted: ["line_of_credit"], ...TX, funderCoverageKnown: true });
  ok(tx.hard === null, `TX LOC: ${J(tx)}`);
  const nd = readProgramStateGate({ programs: P, lenderId: GK, funderProducts: GK_MENU, wanted: ["line_of_credit"], merchantState: "ND", merchantStateConfidence: "high", funderCoverageKnown: true });
  ok(/^does not fund ND on their line of credit program/.test(nd.hard ?? ""), `ND LOC: ${J(nd)}`);
});

Deno.test("3G inputs: Bitty (program NULL, funder-level coverage blank) is KEPT with a confirm note — not failed, not silently passed", () => {
  const r = readProgramStateGate({ programs: P, lenderId: BITTY, funderProducts: ["mca", "term_loan"], wanted: ["mca"], ...TX, funderCoverageKnown: false });
  ok(r.hard === null, `never a fail: ${J(r)}`);
  ok(r.unverified.includes("funder state coverage never verified — confirm they fund TX"), `unverified: ${J(r.unverified)}`);
  ok(r.stateVerifyKind === "coverage" && /confirm this funder funds TX/.test(r.stateVerify ?? ""), `stateVerify: ${J(r)}`);
  // When the funder-level record already settles the footprint, a NULL program adds nothing.
  const known = readProgramStateGate({ programs: P, lenderId: UCS, funderProducts: ["mca", "term_loan"], wanted: ["mca"], ...TX, funderCoverageKnown: true });
  ok(known.hard === null && known.unverified.length === 0, `UCS with funder-level coverage known: ${J(known)}`);
});

Deno.test("Lendini (mca excludes TX/ND/UT): TX and UT excluded, FL open", () => {
  const g = (st: string) => readProgramStateGate({ programs: P, lenderId: LENDINI, funderProducts: ["mca"], wanted: ["mca"], merchantState: st, merchantStateConfidence: "high", funderCoverageKnown: true });
  ok(/does not fund TX on their MCA program/.test(g("TX").hard ?? ""), J(g("TX")));
  ok(/does not fund UT on their MCA program/.test(g("UT").hard ?? ""), J(g("UT")));
  ok(g("FL").hard === null, J(g("FL")));
});

Deno.test("a weak or missing merchant state never excludes; an unreadable table never passes silently", () => {
  const weak = readProgramStateGate({ programs: P, lenderId: LENDINI, funderProducts: ["mca"], wanted: ["mca"], merchantState: "TX", merchantStateConfidence: "low", funderCoverageKnown: true });
  ok(weak.hard === null && weak.stateVerifyKind === "merchant", `area-code state: ${J(weak)}`);
  const none = readProgramStateGate({ programs: P, lenderId: LENDINI, funderProducts: ["mca"], wanted: ["mca"], merchantState: null, funderCoverageKnown: true });
  ok(none.hard === null && none.stateVerifyKind === "merchant" && none.unverified.length === 1, `no state: ${J(none)}`);
  const unread = readProgramStateGate({ programs: null, lenderId: BITTY, funderProducts: ["mca"], wanted: ["mca"], ...TX, funderCoverageKnown: false });
  ok(unread.hard === null && /could not be read/.test(unread.unverified[0] ?? ""), `unreadable: ${J(unread)}`);
  // Reliant: [] is SOURCED all-states — open, no note.
  const rel = readProgramStateGate({ programs: P, lenderId: RELIANT, funderProducts: ["mca"], wanted: ["mca"], ...TX, funderCoverageKnown: false });
  ok(rel.hard === null && rel.unverified.length === 0, `Reliant: ${J(rel)}`);
});
