// The checks behind scripts/universalAppUi.test.mjs. Each one DRAWS a real
// component to HTML (react-dom/server) and reads what came out.
//
// Every value here is made up. No real merchant, SSN or tax ID — the repo is public.
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import MerchantApplicationView, { type Step } from "@/components/application/MerchantApplicationView";
import AppSendButtons from "@/components/admin/AppSendButtons";
import { ApplicationDoor, OldSendOptions } from "@/components/admin/application/ApplicationDoor";
import { useApplicationSendMode } from "@/hooks/useApplicationSendMode";
import { fieldsFor, PRODUCT_LABELS, type FieldDef, type UProduct } from "@/lib/universalApp";
import type { ApplicationPageApi, Gap, PageLoad, Primitive } from "@/lib/applicationLinkClient";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const LENDING = /loan|lend|borrow/i;
const STEPS: Step[] = ["questions", "review", "disclose", "done"];

const never: ApplicationPageApi = {
  load: () => Promise.reject(new Error("not called in a static render")),
  save: () => Promise.reject(new Error("not called in a static render")),
  finish: () => Promise.reject(new Error("not called in a static render")),
};

function sample(f: FieldDef): Primitive {
  switch (f.input) {
    case "money": return 12500;
    case "number": return 7;
    case "percent": return 50;
    case "yesno": return true;
    case "date": return "2015-03-09";
    case "select": return f.options?.[0] ?? "x";
    case "state": return "FL";
    default: return `test ${f.key}`;
  }
}

/** The worst case for wording: EVERY field of the product is both a question and an answer on file. */
function pageFor(product: UProduct, paper: PageLoad["paper"], over: Partial<PageLoad> = {}): PageLoad {
  const fields = fieldsFor(product);
  const gaps: Gap[] = fields.map((f) => ({ key: f.key, label: f.label, input: f.input, ...(f.options ? { options: f.options } : {}), ...(f.help ? { help: f.help } : {}) }));
  const answers: Record<string, Primitive> = {};
  for (const f of fields) if (!f.key.endsWith("_ssn")) answers[f.key] = sample(f);
  return {
    state: "open",
    businessName: "Test Co LLC",
    product,
    productLabel: PRODUCT_LABELS[product],
    paper,
    view: { answers, sensitive: { owner_ssn: { status: "last4", masked: "•••-••-4321" } } },
    gaps,
    needsFullSsn: true,
    ...over,
  };
}

const draw = (page: PageLoad, step: Step = "questions") => html(<MerchantApplicationView token="test-token" api={never} initial={page} initialStep={step} />);

type Check = { name: string; run: () => void };
function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const around = (s: string, re: RegExp) => {
  const m = re.exec(s);
  return m ? `…${s.slice(Math.max(0, m.index - 60), m.index + 60)}…` : "";
};

function ModeProbe() {
  return <span>{useApplicationSendMode()}</span>;
}

const noop = () => {};
const buttons = (mode: "legacy" | "both" | "universal", doNotContact = false) =>
  html(<AppSendButtons mode={mode} onSendPartial={noop} onSendBlank={noop} onFillApplication={noop} doNotContact={doNotContact} />);

export const checks: Check[] = [
  {
    name: "advance page: no lending word on any step, with every advance field asked and answered",
    run: () => {
      for (const step of STEPS) {
        const out = draw(pageFor("advance", "advance"), step);
        expect(out.length > 300, `step ${step} drew almost nothing`);
        expect(!LENDING.test(out), `step "${step}" of the advance page says a lending word: ${around(out, LENDING)}`);
      }
    },
  },
  {
    name: "advance page: no lending word on the link-problem and finished states",
    run: () => {
      for (const state of ["expired", "revoked", "invalid", "completed"] as const) {
        const out = draw(pageFor("advance", "advance", { state }));
        expect(!LENDING.test(out), `state "${state}" says a lending word: ${around(out, LENDING)}`);
        expect(state === "completed" || out.includes("(754) 233-3461"), `state "${state}" does not show our phone number`);
      }
    },
  },
  {
    name: "advance page: a lending word SENT BY THE SERVER (label, help, product label) is left out, not drawn",
    run: () => {
      const page = pageFor("advance", "advance", {
        productLabel: "Term loan",
        gaps: [{ key: "business_dba", label: "Trade name", input: "text", help: "As it appears on your loan papers" }, { key: "use_of_funds", label: "What is the loan for?", input: "text" }],
      });
      const out = draw(page);
      expect(!LENDING.test(out), `server text leaked: ${around(out, LENDING)}`);
      expect(out.includes("Trade name"), "the question itself is still asked");
    },
  },
  {
    // This is the check that proves the scan above can see words at all.
    name: "loan page: DOES use lending words (so the advance scan is not blind)",
    run: () => {
      const out = draw(pageFor("term_loan", "loan"));
      expect(/Your loan application/.test(out), "the loan page should be titled as a loan application");
      const unknown = draw(pageFor("advance", null));
      expect(!/funding application|loan application/.test(unknown) && /Your application/.test(unknown), "with no paper named, the page uses neither set of words");
    },
  },
  {
    name: "merchant page: the SSN is never put back on screen, and the draft disclosure wording is not printed",
    run: () => {
      for (const step of STEPS) {
        const out = draw(pageFor("advance", "advance"), step);
        expect(!/value="[^"]*4321/.test(out), `step ${step} put the SSN in a box`);
      }
      const review = draw(pageFor("advance", "advance"), "review");
      expect(review.includes("•••-••-4321"), "the review shows the masked number");
      const d = draw(pageFor("advance", "advance"), "disclose");
      expect(d.includes("You will review and initial the broker compensation disclosure in the document you sign"), "the pointer line is shown");
      expect(d.includes("I have read this"), "the tick is shown");
      expect(!/Draft wording|How we are paid|independent sales organization/.test(d), "draft legal wording was printed");
      expect(/<button[^>]* disabled=""[^>]*>Continue to sign/.test(d), "Continue to sign waits for the tick");
    },
  },
  {
    name: "merchant page: last four on file does not wall the merchant; a missing answer does",
    run: () => {
      const ssnOnly = pageFor("advance", "advance", { gaps: [] });
      const a = draw(ssnOnly);
      expect(a.includes("Social Security number"), "the full number is asked for");
      expect(!/<button[^>]* disabled=""[^>]*>Continue to review/.test(a), "Continue should be available with only the full SSN outstanding");
      const b = draw(pageFor("advance", "advance", { gaps: [{ key: "business_dba", label: "Trade name", input: "text" }] }));
      expect(/<button[^>]* disabled=""[^>]*>Continue to review/.test(b), "Continue should wait for an open question");
    },
  },
  {
    name: "legacy mode: the send buttons are exactly the old three — none of the new UI",
    run: () => {
      const out = buttons("legacy");
      for (const old of ["Send partial", "Send blank", "Fill it in for them first"]) expect(out.includes(old), `legacy lost “${old}”`);
      expect(!out.includes("Old send options") && !out.includes("<details") && !/>\s*Application\s*</.test(out), "legacy drew new UI");
      const dnd = buttons("legacy", true);
      expect(!/>\s*Application\s*</.test(dnd) && !dnd.includes("Old send options"), "legacy Do-Not-Contact drew new UI");
    },
  },
  {
    name: "both mode: Application leads, the old sends fold under “Old send options”; universal: Application only",
    run: () => {
      const both = buttons("both");
      expect(/>\s*Application\s*</.test(both), "both has no Application button");
      expect(both.includes("Old send options") && both.includes("Send partial") && both.includes("Send blank"), "both lost the old sends");
      expect(both.indexOf("Application") < both.indexOf("Old send options"), "Application should come first");
      expect(!both.includes("Fill it in for them first"), "the old fill-in button duplicates the Application button");
      const uni = buttons("universal");
      expect(/>\s*Application\s*</.test(uni), "universal has no Application button");
      for (const old of ["Send partial", "Send blank", "Fill it in for them first", "Old send options"]) expect(!uni.includes(old), `universal still shows “${old}”`);
    },
  },
  {
    name: "legacy mode: the door hands back the old screen untouched, and the wrapper adds no element",
    run: () => {
      const old = <div data-old="1">old modal</div>;
      expect(html(<ApplicationDoor mode="legacy" dealId="d" legacy={old} onClose={noop} />) === html(old), "the door changed the legacy screen");
      const kids = <button>old button</button>;
      expect(html(<OldSendOptions mode="legacy" primary={<b>new</b>}>{kids}</OldSendOptions>) === html(kids), "the wrapper changed the legacy buttons");
      const uni = html(<OldSendOptions mode="universal" primary={<b>new</b>}>{kids}</OldSendOptions>);
      expect(uni === "<b>new</b>", `universal should draw only the new button, drew ${uni}`);
    },
  },
  {
    name: "before the setting has been read, every screen is in legacy mode",
    run: () => expect(html(<ModeProbe />) === "<span>legacy</span>", "the default is not legacy"),
  },
];
