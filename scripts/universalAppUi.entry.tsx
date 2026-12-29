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
import { parseDelivery, parsePageLoad, parseSend, parseStart, parseStatus, type ApplicationPageApi, type Gap, type PageLoad, type Primitive } from "@/lib/applicationLinkClient";
import { liveSteps, AFTER_SIGNING, NOT_CHECKED } from "@/components/admin/application/liveSteps";
import { stageStatus } from "@/lib/universalApp";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { ThemeProvider } from "@/lib/theme-context";
import StartApplicationForm, { FINISH_LABEL, type StartOutcome } from "@/components/application/StartApplicationForm";
import ApplyPage from "@/pages/ApplyPage";
import { START_EXISTING } from "@/lib/applicationLinkClient";
import { checkStart, composeCampaign, EMPTY_START, formatMoneyTyped, formatPhoneTyped, productFromQuery, startBody, START_PRODUCTS, TENURE_CHOICES, type StartProduct } from "@/lib/startApplication";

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
    view: { answers, sensitive: { owner_ssn: { status: "last4", masked: "•••-••-4321" }, ein: { status: "full", masked: "••-•••6789" } } },
    gaps,
    editable: ["business_legal_name", "owner_first_name", "owner_last_name", "business_dba"],
    message: null,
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

// ── The public start form ────────────────────────────────────────────────────
const START_OUTCOMES: (StartOutcome | undefined)[] = [
  undefined,
  { kind: "link", url: "https://example.com/application/test-token" },
  { kind: "existing" },
  { kind: "invalid", fields: ["owner_email", "amount_requested"], message: "Please check the highlighted answers and try again." },
  { kind: "refused", message: "Too many attempts. Please wait a few minutes and try again, or call us." },
  { kind: "network" },
];
const startForm = (outcome?: StartOutcome, product?: StartProduct) => html(<StartApplicationForm product={product} campaign="TEST-1" initialOutcome={outcome} />);
const applyPage = (mode?: "legacy" | "both" | "universal", url = "/apply") => html(<HelmetProvider><ThemeProvider><MemoryRouter initialEntries={[url]}><ApplyPage mode={mode} /></MemoryRouter></ThemeProvider></HelmetProvider>);
/** What a person reads: tags, styles and scripts out. (The site menu links to /business-loans; the link says "Funding".) */
const seen = (markup: string) => markup.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ");
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

export const checks: Check[] = [
  {
    name: "start form: an advance (and the default) never says a lending word — the form and every answer it can show",
    run: () => {
      for (const product of [undefined, "advance"] as const) {
        for (const o of START_OUTCOMES) {
          const out = startForm(o, product);
          expect(out.length > 300, `outcome ${o?.kind ?? "form"} drew almost nothing`);
          expect(!LENDING.test(out), `the ${product ?? "default"} start form says a lending word (${o?.kind ?? "form"}): ${around(out, LENDING)}`);
        }
      }
    },
  },
  {
    // Proves the scan above can see words on this form at all.
    name: "start form: a loan product DOES use lending words, and the product is never asked",
    run: () => {
      expect(/Start your term loan request/.test(startForm(undefined, "term_loan")), "the term loan form should say so");
      expect(/Start your SBA loan request/.test(startForm(undefined, "sba")), "the SBA form should say so");
      for (const p of START_PRODUCTS) expect(!/name="product"|sa-product/.test(startForm(undefined, p)), `${p}: the product is asked`);
    },
  },
  {
    name: "start form: exactly six questions plus how-long-in-business, one consent tick, one button",
    run: () => {
      const out = startForm();
      const asked = [...out.matchAll(/data-question="([a-z]+)"/g)].map((m) => m[1]);
      expect(asked.join() === "name,business,mobile,email,amount,revenue,tenure", `the questions are ${asked.join()}`);
      const trapAt = out.indexOf('class="sa-trap"');
      const consentAt = out.indexOf('class="sa-consent');
      expect(trapAt > 0 && consentAt > trapAt, "the trap box and the consent tick were not found");
      const people = out.slice(0, trapAt) + out.slice(consentAt);
      expect(count(people, /<input(?![^>]*type="checkbox")/g) === 7, `expected 7 boxes to type in (first, last, business, mobile, email, amount, revenue), drew ${count(people, /<input(?![^>]*type="checkbox")/g)}`);
      expect(count(out, /<select/g) === 1 && count(out, /type="checkbox"/g) === 1 && count(out, /<button/g) === 1, "one select, one tick, one button");
      expect(TENURE_CHOICES.every((t) => out.includes(t.label)), "the four time-in-business choices");
      expect(/sa-trap[^>]*aria-hidden="true"/.test(out) && /tabindex="-1"[^>]*name="company_url"|name="company_url"[^>]*tabindex="-1"/i.test(out), "the trap box is hidden from people");
      expect(out.includes("express written consent") && out.includes('target="_blank"'), "the site's own consent wording, policy links in a new tab");
      expect(out.includes("No upfront fees") && !/credit|approv|24|48|same day|rate/i.test(seen(out).replace(/express written consent[\s\S]*?Terms/, "")), "no claim beyond the ones the site already makes");
    },
  },
  {
    name: "start form: each answer from the server draws its own message",
    run: () => {
      const link = startForm(START_OUTCOMES[1]);
      expect(link.includes("Got it — we’ll be in touch") && link.includes(FINISH_LABEL), "a new application: the confirmation and the one optional button");
      expect(/<a href="https:\/\/example\.com\/application\/test-token" target="_top"/.test(link), "the finish button opens the application in the top window");
      expect(!link.includes("<form") && count(link, /class="sa-btn"/g) === 1, "a new application: the form is gone, one button");
      const existing = startForm({ kind: "existing" });
      expect(existing.includes(START_EXISTING) && existing.includes("(754) 233-3461") && !existing.includes(FINISH_LABEL), "existing: check your email or call, and no link");
      const invalid = startForm(START_OUTCOMES[3]);
      expect(count(invalid, /sa-input sa-input-bad/g) === 2, `invalid: two boxes marked, drew ${count(invalid, /sa-input sa-input-bad/g)}`);
      expect(invalid.includes("enter a valid email") && invalid.includes("enter an amount of $1,000 or more") && invalid.includes("Please check the highlighted answers"), "invalid: the named fields say what to fix");
      const refused = startForm(START_OUTCOMES[4]);
      expect(refused.includes("Too many attempts. Please wait a few minutes and try again, or call us.") && refused.includes("<form"), "refused: the server's own words, the form stays");
      const net = startForm({ kind: "network" });
      expect(net.includes("Your answers are still here") && />Try again</.test(net) && net.includes("<form"), "network failure: the form stays and offers Try again");
    },
  },
  {
    name: "/apply: legacy is the old form with none of the new one; the new one replaces it; nothing is drawn before the setting is read",
    run: () => {
      const legacy = applyPage("legacy");
      expect(legacy.includes("Submit application") && legacy.includes("Business type") && legacy.includes("Bank verification"), "legacy lost the old form");
      expect(!/sa-root|sa-card|data-question|Send my request|How long in business/.test(legacy), "legacy drew part of the new form");
      for (const mode of ["both", "universal"] as const) {
        const out = applyPage(mode);
        expect(out.includes("sa-root") && out.includes("Send my request") && count(out, /data-question=/g) === 7, `${mode} did not draw the start form`);
        expect(!out.includes("Business type") && !out.includes("Submit application"), `${mode} still shows the old form`);
        expect(!LENDING.test(seen(out)), `${mode}: the advance /apply page says a lending word: ${around(seen(out), LENDING)}`);
      }
      expect(/Start your line of credit request/.test(applyPage("universal", "/apply?product=line_of_credit")), "?product= picks the product");
      expect(/Start your funding request/.test(applyPage("universal", "/apply?product=nonsense")), "an unknown product is an advance");
      const unread = applyPage();
      expect(!/sa-root|Submit application/.test(unread) && unread.includes("os-root"), "before the setting is read the page draws neither form");
    },
  },
  {
    name: "start: typing is formatted, the server's limits are applied, and the call carries what the server reads",
    run: () => {
      expect(formatMoneyTyped("50000") === "50,000" && formatMoneyTyped("$1,250,0") === "12,500" && formatMoneyTyped("abc") === "", "money as typed");
      expect(formatPhoneTyped("7542333461") === "(754) 233-3461" && formatPhoneTyped("1754233") === "(754) 233" && formatPhoneTyped("75") === "75", "phone as typed");
      expect(checkStart(EMPTY_START).length === 9, "an empty form fails every answer and the tick");
      const good = { first: "Ana", last: "Test", business: "Test Co LLC", phone: "(555) 010-0199", email: "owner@example.com", amount: "50,000", revenue: "40,000", tenure: "12", consent: true };
      expect(checkStart(good).length === 0, `a complete form passes, failed ${checkStart(good).join()}`);
      expect(checkStart({ ...good, amount: "999" }).join() === "amount_requested" && checkStart({ ...good, consent: false }).join() === "consent", "the amount floor and the tick");
      const body = startBody(good, "advance", "TEST-1", "bot");
      expect(body.amount_requested === 50000 && body.monthly_revenue === 40000 && body.time_in_business_months === 12 && body.consent === true && body.product === "advance", "numbers go as numbers");
      expect(body.company_url === "bot" && body.campaign === "TEST-1", "the trap box goes in the field the server checks");
      expect(TENURE_CHOICES.map((t) => t.months).join() === "3,6,12,24", "each choice sends the lowest month count it can mean");
      expect(productFromQuery("?product=sba") === "sba" && productFromQuery("") === "advance", "product from the query string");
      expect(composeCampaign("SYN-RT-2026-001", "?utm_source=google&utm_medium=cpc") === "SYN-RT-2026-001 | utm google/cpc", "campaign first, utm after");
      expect(composeCampaign(null, "?utm_campaign=spring&utm_source=fb") === "spring | utm fb" && composeCampaign(null, "?campaign=A&utm_campaign=B") === "A", "campaign from the query string");
      expect(composeCampaign(null, "") === null && (composeCampaign("x".repeat(200), "") ?? "").length === 120, "nothing is nothing; never over 120");
    },
  },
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
      for (const state of ["expired", "revoked", "invalid", "unavailable", "completed"] as const) {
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
    name: "merchant page: the SSN is never asked for or shown; the draft disclosure wording is not printed",
    run: () => {
      // Every field is a gap here, owner_ssn included — the server still lists it.
      for (const step of STEPS) {
        const out = draw(pageFor("advance", "advance"), step);
        expect(!out.includes("4321"), `step ${step} shows the stored SSN`);
        expect(!/Owner SSN|q-owner_ssn/.test(out), `step ${step} asks for the SSN`);
      }
      const q = draw(pageFor("advance", "advance"));
      expect(q.includes("on the document when you sign"), "the page says where the SSN is entered");
      const review = draw(pageFor("advance", "advance"), "review");
      expect(review.includes("••-•••6789"), "the review shows the masked tax ID");
      const d = draw(pageFor("advance", "advance"), "disclose");
      expect(d.includes("You will review and initial the broker compensation disclosure in the document you sign"), "the pointer line is shown");
      expect(d.includes("I have read this"), "the tick is shown");
      expect(!/Draft wording|How we are paid|independent sales organization/.test(d), "draft legal wording was printed");
      expect(/<button[^>]* disabled=""[^>]*>Continue to sign/.test(d), "Continue to sign waits for the tick");
    },
  },
  {
    name: "merchant page: an SSN gap alone does not wall the merchant; a real open question does",
    run: () => {
      const ssnOnly = draw(pageFor("advance", "advance", { gaps: [{ key: "owner_ssn", label: "Owner SSN", input: "text" }] }));
      expect(!/<button[^>]* disabled=""[^>]*>Continue to review/.test(ssnOnly), "Continue should be available when only the SSN is outstanding");
      const b = draw(pageFor("advance", "advance", { gaps: [{ key: "business_dba", label: "Trade name", input: "text" }] }));
      expect(/<button[^>]* disabled=""[^>]*>Continue to review/.test(b), "Continue should wait for an open question");
    },
  },
  {
    name: "merchant page: only what the server says is editable gets a Change button",
    run: () => {
      const review = draw(pageFor("advance", "advance"), "review");
      const changes = (review.match(/>Change</g) ?? []).length;
      expect(changes === 4, `expected 4 Change buttons (the editable list), drew ${changes}`);
      const none = draw(pageFor("advance", "advance", { editable: [] }), "review");
      expect(!/>Change<|>Add</.test(none), "with nothing editable there should be no Change button");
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
  {
    name: "delivery: never-emailed, bounced and could-not-check are three different answers",
    run: () => {
      expect(parseDelivery(null) === "none", "null means never emailed, not unreadable");
      expect(parseDelivery("failed") === "failed", "failed is its own state");
      expect(parseDelivery("confirmed") === "confirmed" && parseDelivery("unconfirmed") === "unconfirmed", "the two sent states");
      expect(parseDelivery("something new") === "unreadable" && parseDelivery({ state: "confirmed" }) === "unreadable", "anything unknown is could-not-check");
      const st = parseStatus({ ok: true, link: { state: "open", sentAt: "2026-12-29T15:00:00Z", sentTo: "owner@example.com" }, url: "https://example.com/a", gapCount: 2, delivery: "failed", deliveryDetail: "550 mailbox unavailable", sensitive: {}, steps: [{ stage: "sign", ready: false, missing: ["ein", "owner_ssn"], blockers: [] }] });
      expect(st?.delivery === "failed" && st.deliveryDetail === "550 mailbox unavailable", "the bounce reason is kept word for word");
      expect(st?.steps?.[0].missing.join() === "ein,owner_ssn", "the server's missing keys are read");
      expect(parseStatus({ ok: false, reason: "unreadable", message: "x" }) === null, "a refused status is not a status");
    },
  },
  {
    name: "a refusal shows the server's own message; page states come from reason or state",
    run: () => {
      const r = parseSend({ ok: false, reason: "email_failed", message: "The email could not be sent to owner@example.com.", attempted_email: "owner@example.com" });
      expect(r && !r.ok && r.message === "The email could not be sent to owner@example.com.", "send refusal message");
      const nr = parseSend({ ok: false, reason: "not_ready", message: "Not ready.", missing: ["owner_email"] });
      expect(nr && !nr.ok && nr.missing.join() === "owner_email", "missing list is kept");
      expect(parsePageLoad({ ok: false, reason: "invalid_link", state: "invalid", message: "m" })?.state === "invalid", "bad token");
      expect(parsePageLoad({ ok: false, reason: "expired", state: "expired", message: "m" })?.state === "expired", "expired");
      const lane = parsePageLoad({ ok: false, reason: "lane_required", message: "Your application isn't ready to open yet." });
      expect(lane?.state === "unavailable" && lane.message === "Your application isn't ready to open yet.", "a refusal with no state is shown with its message");
      const done = parsePageLoad({ ok: true, state: "completed", view: null, gaps: [] });
      expect(done?.state === "completed" && Object.keys(done.view.answers).length === 0, "a completed link has no view");
      expect(parsePageLoad({ nonsense: true }) === null, "an answer that is not one is not guessed at");
    },
  },
  {
    name: "step cards: Sign is the server's word; Submit and Fund are never worked out on this screen",
    run: () => {
      const local = stageStatus({}, {}, "advance", "one_west", { productFitRun: false });
      const cards = liveSteps(local, [{ stage: "sign", ready: false, missing: ["ein", "owner_ssn"], blockers: ["Not signed yet."] }], null, (k) => (k === "ein" ? "Tax ID" : k));
      const sign = cards.find((c) => c.stage === "sign")!;
      expect(sign.blockers.includes("Not signed yet.") && sign.blockers.some((b) => b.includes("Tax ID")), "sign shows the server's blockers and the missing answers by label");
      expect(!sign.blockers.join(" ").includes("owner_ssn") && !/SSN/i.test(sign.blockers.join(" ")), "the SSN is not listed as something to chase");
      for (const st of ["submit", "fund"] as const) {
        const c = cards.find((x) => x.stage === st)!;
        expect(c.blockers.length === 1 && c.blockers[0] === AFTER_SIGNING && c.missingDocs.length === 0 && c.missingFields.length === 0, `${st} made a claim about documents it cannot see`);
      }
      const blind = liveSteps(local, null, null).find((c) => c.stage === "sign")!;
      expect(blind.blockers[0] === NOT_CHECKED && !blind.ready, "with no server answer, Sign says it could not check");
    },
  },
  {
    name: "start: an existing application hands out no link; invalid answers are named; a new one opens",
    run: () => {
      expect(parseStart({ ok: true, url: null, existing: true })?.kind === "existing", "existing");
      expect(parseStart({ ok: true, url: null })?.kind === "existing", "no url is never treated as a link");
      const link = parseStart({ ok: true, url: "https://example.com/application/t" });
      expect(link?.kind === "link" && link.url.endsWith("/t"), "new application");
      const bad = parseStart({ ok: false, reason: "invalid", message: "Please check the highlighted answers and try again.", invalid: ["owner_email"] });
      expect(bad?.kind === "invalid" && bad.fields.join() === "owner_email", "invalid fields are named");
      const wait = parseStart({ ok: false, reason: "rate_limited", message: "Too many attempts. Please wait a few minutes and try again, or call us." });
      expect(wait?.kind === "refused" && wait.message.startsWith("Too many attempts"), "the wait message is the server's");
    },
  },
];
