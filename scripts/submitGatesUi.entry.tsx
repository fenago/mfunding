// Checks for scripts/submitGatesUi.test.mjs — the submit-gates panel drawn to HTML.
import { renderToStaticMarkup } from "react-dom/server";
import SubmitGatesPanel from "@/components/admin/funder/SubmitGates";
import { evaluateSubmitGates, type OverrideRow, type SubmitGateInput, type UwRunRow } from "@/lib/submitGates";

const T0 = "2026-12-20T10:00:00Z";
const run = (months: number, kind = "line"): UwRunRow => ({ version: 2, created_at: T0, metrics: { months_covered: months }, per_statement: [], product_fit: { status: "ok", recommendation: { kind } } });
const gates = (o: Partial<SubmitGateInput> & { r?: UwRunRow | null; ov?: OverrideRow[] }) => evaluateSubmitGates({
  mode: o.mode ?? "universal", run: { ok: true, value: o.r === undefined ? run(5) : o.r }, attempt: { ok: true, value: null }, overrides: { ok: true, value: o.ov ?? [] },
});
const admin = { id: "u1", name: "Ada Admin", isAdmin: true };
const closer = { id: "u2", name: "Cal Closer", isAdmin: false };
const draw = (result: ReturnType<typeof evaluateSubmitGates> | null, viewer: typeof admin | null) =>
  renderToStaticMarkup(<SubmitGatesPanel dealId="d1" result={result} onRecorded={() => {}} viewer={viewer} />);
const expect = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };

export const checks = [
  { name: "legacy mode draws nothing at all", run() { expect(draw(gates({ mode: "legacy", r: null }), admin) === "", "legacy rendered something"); } },
  { name: "while the reads are in flight it says it is checking — never a pass", run() {
    const h = draw(null, admin);
    expect(/Checking the statements/.test(h), h);
  } },
  { name: "a passing file shows both gates and the Fund-step line", run() {
    const h = draw(gates({}), closer);
    expect(/5 months of business bank statements/.test(h) && /Product Fit result on file/.test(h), h);
    expect(/photo ID are needed before funding/.test(h), "Fund-step line missing");
    expect(!/Admin:/.test(h), "an admin form on a passing file");
  } },
  { name: "a readable shortfall offers NO hand confirmation, to anyone", run() {
    for (const v of [admin, closer]) {
      const h = draw(gates({ r: run(3) }), v);
      expect(/read 3 months/.test(h), h);
      expect(!/confirm the months by hand/i.test(h.replace(/An admin can confirm the months by hand\./g, "")), "confirmation offered on a readable count");
      expect(!/Months on file/.test(h), "form shown");
    }
  } },
  { name: "unreadable months: an admin gets the form, a closer is told who can", run() {
    const a = draw(gates({ r: null }), admin);
    expect(/Months on file/.test(a) && /What you counted/.test(a), "admin form missing");
    const c = draw(gates({ r: null }), closer);
    expect(!/Months on file/.test(c), "closer got the form");
    expect(/Only an admin or super admin can do this/.test(c), "closer not told who can");
  } },
  { name: "nothing fits: an admin gets the override form, a closer is told who can", run() {
    const a = draw(gates({ r: run(5, "none") }), admin);
    expect(/Why this should go to a funder anyway/.test(a), "override form missing");
    const c = draw(gates({ r: run(5, "none") }), closer);
    expect(!/Why this should go to a funder anyway/.test(c) && /Only an admin or super admin/.test(c), "closer view wrong");
  } },
  { name: "an unreadable profile shows no admin form and says why", run() {
    const h = draw(gates({ r: null }), null);
    expect(!/Months on file/.test(h) && /could not read your role/.test(h), h);
  } },
  { name: "the panel never says 'loan'", run() {
    for (const r of [gates({}), gates({ r: null }), gates({ r: run(2) }), gates({ r: run(5, "none") })]) {
      for (const v of [admin, closer]) expect(!/\bloans?\b/i.test(draw(r, v)), "lending word on the submit panel");
    }
  } },
];
