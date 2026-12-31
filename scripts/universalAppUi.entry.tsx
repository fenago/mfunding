// The checks behind scripts/universalAppUi.test.mjs. Each one DRAWS a real
// component to HTML (react-dom/server) and reads what came out.
//
// Every value here is made up. No real merchant, SSN or tax ID — the repo is public.
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import MerchantApplicationView, { ALSO_EMAILED, CONFIRMING, OPEN_TO_SIGN_LABEL, OPENING_TO_SIGN, SIGN_LABEL, SIGNED_EMAIL_NEXT, SIGNED_THANKS, SUPPORT_PHONE, type Step } from "@/components/application/MerchantApplicationView";
import ApplicationPage from "@/pages/ApplicationPage";
import ConnectBankPage from "@/pages/ConnectBankPage";
import { FIND_BUTTON } from "@/components/application/FindMyStatementsPage";
import { statementsPathFor } from "@/lib/applicationLinkClient";
import ApplicationSignedPage, { SIGNED_ONE_MOMENT, SIGNED_PLAIN_HEADLINE } from "@/pages/ApplicationSignedPage";
import AppSendButtons from "@/components/admin/AppSendButtons";
import { ApplicationDoor, OldSendOptions, SendModeNote } from "@/components/admin/application/ApplicationDoor";
import { playbookForMode, PLAYBOOKS } from "@/data/playbooks";
import { useApplicationSendMode } from "@/hooks/useApplicationSendMode";
import { fieldsFor, PRODUCT_LABELS, type FieldDef, type UProduct } from "@/lib/universalApp";
import { confirmSigned, CONFIRM_AT_MS, forgetToken, looksLikeToken, recallToken, rememberToken, REMEMBERED_TOKEN_KEY, mergeSignFacts, parseDelivery, parsePageLoad, parseSend, parseSignFacts, signState, parseStart, parseStatus, type ApplicationPageApi, type Gap, type PageLoad, type Primitive } from "@/lib/applicationLinkClient";
import { liveSteps, AFTER_SIGNING, NOT_CHECKED } from "@/components/admin/application/liveSteps";
import { stageStatus } from "@/lib/universalApp";
import { parseStatementsRequest, statementsRequestLine, type StatementsRequest } from "@/components/admin/application/statementsRequest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { readFileSync } from "node:fs";
import ConsentBanner from "@/components/ConsentBanner";
import { isFramed, isFramedStart, isStartPath, shouldPrompt } from "@/lib/measure";
import { HelmetProvider } from "react-helmet-async";
import { ThemeProvider } from "@/lib/theme-context";
import StartPage from "@/pages/StartPage";
import StatementsStep from "@/components/application/StatementsStep";
import { safeStatementsUrl, STATEMENTS_BUTTON, STATEMENTS_RECEIVED, statementsAsk } from "@/components/application/statementsStepWords";
import StartApplicationForm, { FINISH_LABEL, NEXT_HEADLINE, NEXT_LABEL, type StartOutcome } from "@/components/application/StartApplicationForm";
import ApplyPage from "@/pages/ApplyPage";
import { START_EXISTING } from "@/lib/applicationLinkClient";
import { momentumName, MOMENTUM_NAMES, START_WORDS, checkStart, composeCampaign, EMPTY_START, formatMoneyTyped, formatPhoneTyped, nextFromQuery, NO_FEE_LINE, partnerAfterLine, partnerLine, productFromQuery, startBody, START_NEXT, START_NEXT_CAMPAIGN, START_PRODUCTS, type StartNext, type StartProduct } from "@/lib/startApplication";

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
    signingUrl: null,
    stage: null,
    signedAt: null,
    statementsUrl: null,
    ...over,
  };
}

const draw = (page: PageLoad, step: Step = "questions") => html(<MerchantApplicationView token="test-token" api={never} initial={page} initialStep={step} />);

type Check = { name: string; run: () => void | Promise<void> };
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
const buttons = (mode: "legacy" | "both" | "universal" | "checking" | "unreadable", doNotContact = false) =>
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
const applyPage = (mode?: "legacy" | "both" | "universal" | "checking" | "unreadable", url = "/apply") => html(<HelmetProvider><ThemeProvider><MemoryRouter initialEntries={[url]}><ApplyPage mode={mode} /></MemoryRouter></ThemeProvider></HelmetProvider>);
/** What a person reads: tags, styles and scripts out. (The site menu links to /business-loans; the link says "Funding".) */
const seen = (markup: string) => markup.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ");
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

const partnerForm = (outcome?: StartOutcome, product?: StartProduct, next: StartNext = "1west") => html(<StartApplicationForm next={next} product={product} initialOutcome={outcome} />);
const startPage = (url: string) => html(<HelmetProvider><MemoryRouter initialEntries={[url]}><StartPage /></MemoryRouter></HelmetProvider>);

const SIGN_URL = "https://link.example.com/documents/v1/test-reference?locale=en-US";
const afterFinish = (product: UProduct, paper: PageLoad["paper"], f: { signingUrl: string | null; emailed: boolean }) =>
  html(<MerchantApplicationView token="test-token" api={never} initial={pageFor(product, paper)} initialFinish={f} />);
const back = (over: Partial<PageLoad>, product: UProduct = "advance", paper: PageLoad["paper"] = "advance", withStatements = true) =>
  html(<MerchantApplicationView token="test-token" api={never} initial={pageFor(product, paper, { state: "completed", gaps: [], ...over })}
    statements={withStatements ? (p) => <div data-statements={p.view.stage ?? ""}>statements step for {p.token}</div> : undefined} />);

export const checks: Check[] = [
  {
    name: "sign in the browser: after finishing, the page opens the document — with a link to it, and 'also emailed' only when the server says so",
    run: () => {
      const out = afterFinish("advance", "advance", { signingUrl: SIGN_URL, emailed: true });
      expect(out.includes(OPENING_TO_SIGN) && OPENING_TO_SIGN === "Opening your application to sign…", "the opening line");
      expect(out.includes(`<a href="${SIGN_URL}"`) && out.includes(`>${OPEN_TO_SIGN_LABEL}</a>`) && OPEN_TO_SIGN_LABEL === "Open my application to sign", "the link to the document is the way through if the move is blocked");
      expect(out.includes("We&#x27;ve also emailed you the same link.") && ALSO_EMAILED === "We've also emailed you the same link.", "the also-emailed line");
      expect(!out.includes("<iframe"), "the document is opened, never framed");
      const notEmailed = afterFinish("advance", "advance", { signingUrl: SIGN_URL, emailed: false });
      expect(notEmailed.includes(`<a href="${SIGN_URL}"`) && !/emailed/i.test(seen(notEmailed)), "an email is claimed that the server did not report");
      for (const bad of ["javascript:alert(1)", "http://link.example.com/x", "//link.example.com/x", "not a link"]) {
        const o = afterFinish("advance", "advance", { signingUrl: bad, emailed: true });
        expect(!o.includes(OPEN_TO_SIGN_LABEL) && !o.includes("alert(1)") && o.includes("emailed you the document to sign"), `"${bad}" was offered as the document`);
      }
      expect(!/minute/i.test(seen(afterFinish("advance", "advance", { signingUrl: null, emailed: true }))), "a signing time nobody measured");
    },
  },
  {
    name: "coming back: a document waiting is one button — Sign my application; signed says thank you; unknown claims neither",
    run: () => {
      const toSign = back({ signingUrl: SIGN_URL, stage: "awaiting_signature" });
      expect(toSign.includes('data-app-state="to-sign"') && new RegExp(`<a href="${SIGN_URL.replace(/[.?]/g, "\\$&")}"[^>]*>${SIGN_LABEL}</a>`).test(toSign) && SIGN_LABEL === "Sign my application", "Sign is not the primary action");
      expect(!/<input|<select|Continue to|Step \d of/.test(toSign) && count(toSign, /<a href="https:/g) === 1, "the questions are shown again");
      expect(back({ signingUrl: SIGN_URL }).includes(SIGN_LABEL), "a stored link with no stage is still a document to sign");
      for (const over of [{ stage: "signed_need_statements" }, { stage: "statements_received" }, { signedAt: "2026-12-29T15:00:00Z" }, { signedAt: "2026-12-29T15:00:00Z", signingUrl: SIGN_URL }] as Partial<PageLoad>[]) {
        const out = back(over);
        expect(out.includes('data-app-state="signed"') && out.includes(SIGNED_THANKS) && SIGNED_THANKS === "Signed — thank you", `${JSON.stringify(over)}: no thank-you`);
        expect(!out.includes(SIGN_LABEL) && !out.includes(SIGN_URL), `${JSON.stringify(over)}: a signed application still offers signing`);
        expect(out.includes("data-statements=") === !!over.stage, `${JSON.stringify(over)}: the statements step is mounted on the server's stage and only then`);
      }
      expect(!back({ stage: "signed_need_statements" }, "advance", "advance", false).includes("data-statements") && back({ stage: "signed_need_statements" }, "advance", "advance", false).includes("We will be in touch"), "with no statements step the signed state is the thank-you alone");
      for (const over of [{}, { stage: "something_new" }, { stage: "awaiting_signature" }] as Partial<PageLoad>[]) {
        const out = back(over);
        expect(out.includes('data-app-state="finished"') && !out.includes(SIGN_LABEL) && !out.includes(SIGNED_THANKS), `${JSON.stringify(over)}: the page claims something the server did not say`);
      }
      // What the server sends is read as sent; a link that is not https is not a link.
      const read = parsePageLoad({ ok: true, state: "completed", view: { stage: "statements_received" }, gaps: [], signingUrl: "javascript:alert(1)" });
      expect(read?.stage === "statements_received" && read.signingUrl === null && signState(read) === "signed", "stage is read from the view when it is there");
      const top = parsePageLoad({ ok: true, state: "completed", view: null, gaps: [], stage: "awaiting_signature", signingUrl: SIGN_URL, signedAt: null });
      expect(top?.signingUrl === SIGN_URL && signState(top) === "to_sign", "a top-level stage and link");
      expect(signState(parsePageLoad({ ok: true, state: "completed", view: null, gaps: [] })!) === "unknown", "today's answer says neither");
    },
  },
  {
    name: "back from the document: a readable 'signed' moves the page on with the statements step; an unreadable answer changes nothing",
    run: () => {
      const waiting = pageFor("advance", "advance", { state: "completed", gaps: [], stage: "awaiting_signature", signingUrl: SIGN_URL });
      const bank = "https://my.mfunding.net/connect-bank/abcdefghijklmnop1234";
      const signed = parseSignFacts({ ok: true, state: "completed", stage: "signed_need_statements", signingUrl: null, signedAt: "2026-12-29T15:00:00Z", statementsUrl: bank, checked: true });
      expect(signed && signed.stage === "signed_need_statements" && signed.statementsUrl === bank, "the checkSigned answer is read");
      const after = mergeSignFacts(waiting, signed!);
      expect(signState(after) === "signed" && after.signingUrl === null && after.statementsUrl === bank, "a signed answer moves the page on");
      const real = html(<MerchantApplicationView token="test-token" api={never} initial={after} statements={(p) => <StatementsStep token={p.token} view={p.view} />} />);
      expect(real.includes(SIGNED_THANKS) && real.includes('data-statements-step="needed"') && real.includes(`<a href="${bank}"`) && real.includes(STATEMENTS_BUTTON) && !real.includes(SIGN_LABEL), "signed: the thank-you with the real statements step under it");
      expect(!LENDING.test(real), `the signed advance page says a lending word: ${around(real, LENDING)}`);
      const got = html(<MerchantApplicationView token="test-token" api={never} initial={{ ...after, stage: "statements_received" }} statements={(p) => <StatementsStep token={p.token} view={p.view} />} />);
      expect(got.includes(STATEMENTS_RECEIVED) && got.includes(SIGNED_THANKS), "statements received");
      // Not signed yet, asked inside the minute, or unreadable: the page stays exactly as it was.
      const same = mergeSignFacts(waiting, parseSignFacts({ ok: true, stage: "awaiting_signature", signingUrl: SIGN_URL, signedAt: null, statementsUrl: null, checked: false, retryAfterSeconds: 40 })!);
      expect(signState(same) === "to_sign" && same.signingUrl === SIGN_URL, "still waiting stays waiting");
      const blank = mergeSignFacts(waiting, parseSignFacts({ ok: true, stage: null, signingUrl: null, signedAt: null, statementsUrl: null, checked: true })!);
      expect(blank.stage === "awaiting_signature" && blank.signingUrl === SIGN_URL && signState(blank) === "to_sign", "an answer that says nothing erased what the page knew");
      expect(parseSignFacts({ ok: false, reason: "rate_limited", message: "x" }) === null && parseSignFacts("nonsense") === null, "a refusal is not an answer");
      // An open link now says "answering": that is the questions, not a claim about signing.
      const answering = draw(pageFor("advance", "advance", { stage: "answering" }));
      expect(answering.includes("Step 1 of 3") && !answering.includes(SIGNED_THANKS) && !answering.includes(SIGN_LABEL), "an open link is the questions");
    },
  },
  {
    name: "signing states: an advance never says a lending word; the loan page does (so the scan is not blind)",
    run: () => {
      const all = (product: UProduct, paper: PageLoad["paper"]) => [
        afterFinish(product, paper, { signingUrl: SIGN_URL, emailed: true }), afterFinish(product, paper, { signingUrl: null, emailed: true }), afterFinish(product, paper, { signingUrl: null, emailed: false }),
        back({ signingUrl: SIGN_URL }, product, paper), back({ stage: "signed_need_statements" }, product, paper), back({ signedAt: "2026-12-29T15:00:00Z" }, product, paper), back({}, product, paper),
        draw(pageFor(product, paper, { gaps: [{ key: "business_dba", label: "Trade name", input: "text" }] }), "disclose"),
      ];
      for (const out of all("advance", "advance")) expect(!LENDING.test(out), `an advance signing state says a lending word: ${around(out, LENDING)}`);
      expect(all("term_loan", "loan").some((o) => /loan application/.test(o)), "the loan page should say loan application");
    },
  },
  {
    name: "questions: one progress line, the reason the sign button is off, and the right keyboard for each box",
    run: () => {
      const gaps: Gap[] = [
        { key: "owner_email", label: "Owner email", input: "email" }, { key: "owner_phone", label: "Owner phone", input: "phone" },
        { key: "monthly_revenue", label: "Monthly revenue", input: "money" }, { key: "business_zip", label: "Business ZIP", input: "text" },
        { key: "owner2_email", label: "Second owner email", input: "email" }, { key: "owner_first_name", label: "Owner first name", input: "text" },
      ];
      const q = draw(pageFor("advance", "advance", { gaps }));
      expect(/<strong data-progress="1">6 of 6 left\.<\/strong>/.test(q) && count(q, /data-progress/g) === 1, "one progress line");
      expect(q.includes("Still to answer: <strong>Owner email, Owner phone, Monthly revenue, Business ZIP, Second owner email, Owner first name</strong>"), "what is left is named under the button");
      const box = (key: string) => (q.match(new RegExp(`<input[^>]*id="q-${key}"[^>]*>`)) ?? [""])[0];
      expect(/type="email"/.test(box("owner_email")) && /inputMode="email"/i.test(box("owner_email")) && /autoComplete="email"/i.test(box("owner_email")), `email box: ${box("owner_email")}`);
      expect(/type="tel"/.test(box("owner_phone")) && /autoComplete="tel"/i.test(box("owner_phone")), `phone box: ${box("owner_phone")}`);
      expect(/inputMode="numeric"/i.test(box("monthly_revenue")) && /inputMode="numeric"/i.test(box("business_zip")) && /autoComplete="postal-code"/i.test(box("business_zip")), "money and ZIP open the number pad");
      expect(/autoComplete="given-name"/i.test(box("owner_first_name")) && /autoComplete="off"/i.test(box("owner2_email")), "the visitor's own details are offered for their own boxes only");
      const d = draw(pageFor("advance", "advance", { gaps: [gaps[0], gaps[2]] }), "disclose");
      expect(/<button[^>]* disabled=""[^>]*>Continue to sign/.test(d) && d.includes("Before you can sign, still needed: <strong>Owner email, Monthly revenue</strong>"), "the sign button is off without saying what is missing");
      const tick = draw(pageFor("advance", "advance", { gaps: [] }), "disclose");
      expect(/<button[^>]* disabled=""[^>]*>Continue to sign/.test(tick) && tick.includes("Tick “I have read this” to continue.") && !tick.includes("still needed"), "with nothing missing, the reason is the tick");
    },
  },
  {
    name: "partner page (next=1west): the partner line, neutral words whatever the product, and no lending word in any state",
    run: () => {
      for (const product of [undefined, "term_loan", "sba"] as const) {
        for (const o of START_OUTCOMES) {
          const out = partnerForm(o, product);
          expect(!LENDING.test(out), `partner form (${product ?? "default"}, ${o?.kind ?? "form"}) says a lending word: ${around(out, LENDING)}`);
        }
        const form = partnerForm(undefined, product);
        expect(form.includes("Start your funding request"), "the partner heading is the neutral one");
        expect(partnerLine("1west") === "After you submit, you'll continue to an application on the website of 1 West, a separate company that is not Momentum Funding. Your details are entered there, and 1 West may send your application to its network of funders. Momentum Funding is a broker and does not make the funding decision.", "the 1 West line under the button was changed");
        expect(seen(form).includes(partnerLine("1west").replace("'", "&#x27;")), "the partner line is under the button");
        expect(form.indexOf("sa-partner\"") > form.indexOf("<button"), "the partner line comes after the button");
      }
      const page = startPage("/start?next=1west&product=term_loan");
      expect(page.includes("on the website of 1 West, a separate company that is not Momentum Funding") && !LENDING.test(page), "the /start page in partner mode");
      for (const next of ["1west", "giggle"] as const) {
        for (const o of START_OUTCOMES) expect(!/funding partner/i.test(partnerForm(o, undefined, next)), `${next} (${o?.kind ?? "form"}) still says "funding partner"`);
        expect(!/funding partner/i.test(startPage(`/start?next=${next}`)), `the ${next} /start page still says "funding partner"`);
        for (const o of [START_OUTCOMES[1], START_OUTCOMES[2]]) expect(partnerForm(o, undefined, next).includes(partnerAfterLine(next)), `${next}: the after-submit line`);
      }
      expect(partnerAfterLine("1west") === "We have your details. The next step is an application on the website of 1 West, a separate company." && partnerAfterLine("giggle") === "We have your details. The next step is an application on the website of Giggle Finance, a separate company.", "the after-submit lines were changed");
      expect(!startForm().includes("1 West"), "without next, nothing about a partner is shown");
    },
  },
  {
    name: "partner page: a new application AND one we already hold both show the continue link; ours is never offered; failures do not forward",
    run: () => {
      const dest = START_NEXT["1west"];
      expect(dest === "https://mfunding.1west.com/intro" && !/[?#&=]/.test(dest) && new URL(dest).search === "", "the destination is one fixed address with nothing after it");
      for (const o of [START_OUTCOMES[1], START_OUTCOMES[2]]) {
        const out = partnerForm(o);
        expect(out.includes(NEXT_HEADLINE) && out.includes(`<a href="${dest}" target="_top"`) && out.includes(NEXT_LABEL), `${o!.kind}: no continue link to the application`);
        expect(count(out, /href="https?:/g) === 1, `${o!.kind}: a second outside link is drawn`);
        expect(!out.includes(FINISH_LABEL) && !out.includes("example.com/application") && !out.includes("We already have your application") && !out.includes("<form"), `${o!.kind}: our own application or the form is still shown`);
      }
      for (const o of [START_OUTCOMES[3], START_OUTCOMES[4], START_OUTCOMES[5]]) {
        const out = partnerForm(o);
        expect(out.includes("<form") && !out.includes(NEXT_HEADLINE) && !out.includes(`href="${dest}"`), `${o!.kind}: forwarded without a submit that went through`);
      }
    },
  },
  {
    name: "gig page (next=giggle): the tracked address exactly, its own words and labels, no lending word, nothing of the visitor's added",
    run: () => {
      const dest = START_NEXT.giggle;
      expect(dest === "https://flash.gigglefinance.com/frontend/home?flash_channel_id=679&flash_campaign_id=128&plid=146720", `the tracked address was changed: ${dest}`);
      expect(Object.keys(START_NEXT).join() === "1west,giggle", "the named destinations");
      const asHtml = dest.replace(/&/g, "&amp;");
      for (const product of [undefined, "term_loan"] as const) {
        for (const o of START_OUTCOMES) {
          const out = partnerForm(o, product, "giggle");
          expect(!LENDING.test(out), `gig form (${product ?? "default"}, ${o?.kind ?? "form"}) says a lending word: ${around(out, LENDING)}`);
        }
      }
      const form = partnerForm(undefined, undefined, "giggle");
      const read = seen(form);
      expect(read.includes("Funding for self-employed and gig workers"), "the gig heading");
      expect(read.includes("Business or trade name (your own name is fine)") && !/>Business name</.test(form), "the business question is relabelled");
      expect(read.includes("Monthly income deposited") && !read.includes("Monthly revenue"), "the revenue question is relabelled");
      expect(partnerLine("giggle") === "After you submit, you'll continue to an application on the website of Giggle Finance, a separate company that is not Momentum Funding. Your details are entered there. Momentum Funding is a broker and does not make the funding decision.", "the Giggle line under the button was changed");
      expect(read.includes(partnerLine("giggle").replace("'", "&#x27;")) && !read.includes("1 West"), "the gig partner line");
      expect(count(form, /data-question=/g) === 6, "still six questions");
      expect(!/credit|approv|\b24\b|\b48\b|same day|\brate|up to|\$\d/i.test(read.replace(/express written consent[\s\S]*?Terms/, "")), "a claim about amounts, speed, credit or approval");
      for (const o of [START_OUTCOMES[1], START_OUTCOMES[2]]) {
        const out = partnerForm(o, undefined, "giggle");
        expect(out.includes(`<a href="${asHtml}" target="_top"`) && out.includes(NEXT_LABEL) && out.includes("Giggle Finance"), `${o!.kind}: no continue link to the tracked address`);
        expect(count(out, /href="https?:/g) === 1 && !out.includes(FINISH_LABEL) && !out.includes("<form"), `${o!.kind}: something other than the one link is offered`);
      }
      expect(partnerForm(START_OUTCOMES[5], undefined, "giggle").includes("<form") && !partnerForm(START_OUTCOMES[5], undefined, "giggle").includes(asHtml), "a failed send does not forward");
      // The 1 West page keeps the usual labels, and its address has nothing after it.
      const west = partnerForm();
      expect(/>Business name</.test(west) && seen(west).includes("Monthly revenue") && !west.includes("Giggle"), "the relabels leaked into the 1 West page");
      const page = startPage("/start?next=giggle&utm_source=fb&campaign=X&product=sba");
      expect(page.includes("Giggle Finance") && !LENDING.test(page) && !page.includes("gigglefinance.com"), "the /start page in gig mode");
      expect(composeCampaign(null, "", START_NEXT_CAMPAIGN.giggle) === "lp-gig", "the gig campaign when none is given");
    },
  },
  {
    name: "/start: nothing floats over the form — the consent card is under it when opened directly, and absent when framed",
    run: () => {
      // The card is never written into build-time HTML (no browser there), so render
      // the way a browser opened directly on the page would: with a window.
      const g = globalThis as { window?: unknown };
      const had = "window" in g, was = g.window;
      let page = "", floating = "";
      try {
        g.window = { self: 1, top: 1 };
        page = startPage("/start");
        floating = html(<MemoryRouter><ConsentBanner pathname="/" /></MemoryRouter>);
      } finally {
        if (had) g.window = was; else delete g.window;
      }
      const card = page.indexOf('data-consent-banner="in-flow"');
      expect(card > page.indexOf("Send my request") && page.indexOf("Send my request") > 0, "opened directly, the consent card should come after the button");
      expect(/data-consent-banner="in-flow"[^>]*style="[^"]*position:static/.test(page), "the card on /start is not in the page flow");
      expect(!/style="[^"]*position:\s*(fixed|sticky)/.test(page) && !/class="[^"]*\b(fixed|sticky)\b/.test(page), "something on /start is fixed or sticky");
      expect(page.includes("Yes, that’s fine") && page.includes("No thanks"), "the card keeps both answers");
      // Every other route: the card is exactly as it was.
      expect(floating.includes('data-consent-banner="floating"') && /style="position:fixed;left:1rem;z-index:70;/.test(floating) && floating.includes("bottom-[5.5rem] sm:bottom-4 "), "the floating card changed on other routes");
      // Framed: never asked, never measured.
      const framed = { self: 1, top: 2 };
      const alone = { self: 1, top: 1 };
      expect(isStartPath("/start") && isStartPath("/start/") && !isStartPath("/starting") && !isStartPath("/apply"), "which path is /start");
      expect(isFramed(framed) && !isFramed(alone), "framed or not");
      expect(isFramed({ get self(): unknown { throw new Error("blocked"); }, top: 1 }), "a parent we cannot look at is still a parent");
      expect(isFramedStart("/start", framed) && !isFramedStart("/start", alone) && !isFramedStart("/apply", framed), "only /start, only framed");
      try {
        g.window = framed;
        expect(shouldPrompt("/start") === false, "framed /start asks for consent");
        expect(shouldPrompt("/") === true && shouldPrompt("/apply") === true, "a framed page that is not /start lost its consent card");
        g.window = alone;
        expect(shouldPrompt("/start") === true, "opened directly, /start should still ask");
      } finally {
        if (had) g.window = was; else delete g.window;
      }
    },
  },
  {
    name: "/start: the chat widget is never loaded there — and still is everywhere else",
    run: () => {
      const shell = readFileSync("index.html", "utf8");
      const script = [...shell.matchAll(/<script type="text\/javascript">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((t) => t.includes("embed.tawk.to"));
      expect(script, "the chat loader was not found in index.html");
      const listenersOn = (pathname: string) => {
        const added: string[] = [];
        new Function("location", "addEventListener", "window", script!)({ pathname }, (name: string) => added.push(name), {});
        return added;
      };
      expect(listenersOn("/start").length === 0 && listenersOn("/start/").length === 0, `the chat loader is armed on /start: ${listenersOn("/start").join()}`);
      for (const p of ["/", "/apply", "/starting", "/start/x", "/application/abc"]) expect(listenersOn(p).includes("load") && listenersOn(p).includes("pointermove"), `the chat loader is no longer armed on ${p}`);
    },
  },
  {
    name: "partner page: only the named key is honoured — an address in the query string is ignored",
    run: () => {
      expect(nextFromQuery("?next=1west") === "1west", "the named key");
      expect(nextFromQuery("?next=giggle") === "giggle", "the second named key");
      for (const bad of ["?next=https://evil.example", "?next=//evil.example", "?next=1WEST", "?next=Giggle", "?next=gigglefinance", "?next=https://flash.gigglefinance.com/frontend/home", "?next=", "?next=constructor", "?next=__proto__", ""]) expect(nextFromQuery(bad) === null, `"${bad}" was honoured`);
      const evil = startPage("/start?next=https%3A%2F%2Fevil.example");
      expect(!/evil\.example|1 West|1west|Giggle/.test(evil) && evil.includes("Send my request"), "an address as next changed the page");
      expect(composeCampaign(null, "", START_NEXT_CAMPAIGN["1west"]) === "lp-1west-partner", "the partner campaign when none is given");
      expect(composeCampaign(null, "?campaign=LP-9", "lp-1west-partner") === "LP-9" && composeCampaign(null, "?utm_source=fb", "lp-1west-partner") === "lp-1west-partner | utm fb", "a given campaign wins; utm values still follow");
    },
  },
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
    name: "start form: exactly six questions, one consent tick, one button — nothing else is asked",
    run: () => {
      const out = startForm();
      const asked = [...out.matchAll(/data-question="([a-z]+)"/g)].map((m) => m[1]);
      expect(asked.join() === "name,business,mobile,email,amount,revenue", `the questions are ${asked.join()}`);
      const trapAt = out.indexOf('class="sa-trap"');
      const consentAt = out.indexOf('class="sa-consent');
      expect(trapAt > 0 && consentAt > trapAt, "the trap box and the consent tick were not found");
      const people = out.slice(0, trapAt) + out.slice(consentAt);
      expect(count(people, /<input(?![^>]*type="checkbox")/g) === 7, `expected 7 boxes to type in (first, last, business, mobile, email, amount, revenue), drew ${count(people, /<input(?![^>]*type="checkbox")/g)}`);
      expect(count(out, /<select/g) === 0 && count(out, /type="checkbox"/g) === 1 && count(out, /<button/g) === 1, "no select, one tick, one button");
      expect(!/how long|in business|months/i.test(seen(out)), "time in business is not asked");
      expect(/sa-trap[^>]*aria-hidden="true"/.test(out) && /tabindex="-1"[^>]*name="company_url"|name="company_url"[^>]*tabindex="-1"/i.test(out), "the trap box is hidden from people");
      expect(out.includes("express written consent") && out.includes('target="_blank"'), "the site's own consent wording, policy links in a new tab");
      expect(NO_FEE_LINE === "We charge no upfront fees for our service." && out.includes(NO_FEE_LINE) && startForm(START_OUTCOMES[1]).includes(NO_FEE_LINE), "the fee line is about our own service, on the form and after it");
      for (const text of [out, startForm(START_OUTCOMES[1]), startForm(undefined, "term_loan"), partnerForm(), partnerForm(undefined, undefined, "giggle"), applyPage("universal"), applyPage("universal", "/apply?product=sba")]) {
        expect(!/no upfront fees(?! for our service)/i.test(text), `the broad fee claim is still printed: ${around(text, /no upfront fees(?! for our service)/i)}`);
      }
      expect(applyPage("legacy").includes("No upfront fees."), "the legacy /apply page is not to change");
      expect(!/credit|approv|24|48|same day|rate/i.test(seen(out).replace(/express written consent[\s\S]*?Terms/, "")), "no claim beyond the ones the site already makes");
    },
  },
  {
    name: "start form: each answer from the server draws its own message",
    run: () => {
      const link = startForm(START_OUTCOMES[1]);
      expect(link.includes("Got it — we’ll be in touch") && link.includes(FINISH_LABEL), "a new application: the confirmation and the one optional button");
      expect(FINISH_LABEL === "Finish my application now" && />Finish my application now<\/a>/.test(link) && !/minute/i.test(seen(link)), "the finish button claims a time nobody measured");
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
    name: "/apply: legacy is the old form with none of the new one; the new one replaces it; before the setting is read, and when it cannot be read, it is the NEW start form",
    run: () => {
      const legacy = applyPage("legacy");
      expect(legacy.includes("Submit application") && legacy.includes("Business type") && legacy.includes("Bank verification"), "legacy lost the old form");
      expect(!/sa-root|sa-card|data-question|Send my request/.test(legacy), "legacy drew part of the new form");
      for (const mode of ["both", "universal"] as const) {
        const out = applyPage(mode);
        expect(out.includes("sa-root") && out.includes("Send my request") && count(out, /data-question=/g) === 6, `${mode} did not draw the start form`);
        expect(!out.includes("Business type") && !out.includes("Submit application"), `${mode} still shows the old form`);
        expect(!LENDING.test(seen(out)), `${mode}: the advance /apply page says a lending word: ${around(seen(out), LENDING)}`);
      }
      expect(/Start your line of credit request/.test(applyPage("universal", "/apply?product=line_of_credit")), "?product= picks the product");
      expect(/Start your funding request/.test(applyPage("universal", "/apply?product=nonsense")), "an unknown product is an advance");
      // Seen red 2026-12-30 against the old default (unread = legacy → the old long form).
      for (const unknown of [undefined, "checking", "unreadable"] as const) {
        const out = applyPage(unknown);
        expect(out.includes("sa-root") && out.includes("Send my request"), `${unknown ?? "not read yet"}: the start form is not drawn`);
        expect(!out.includes("Business type") && !out.includes("Submit application") && !out.includes("Bank verification"), `${unknown ?? "not read yet"}: the OLD form is on a page whose setting was not read`);
      }
    },
  },
  {
    name: "start: typing is formatted, the server's limits are applied, and the call carries what the server reads",
    run: () => {
      expect(formatMoneyTyped("50000") === "50,000" && formatMoneyTyped("$1,250,0") === "12,500" && formatMoneyTyped("abc") === "", "money as typed");
      expect(formatPhoneTyped("7542333461") === "(754) 233-3461" && formatPhoneTyped("1754233") === "(754) 233" && formatPhoneTyped("75") === "75", "phone as typed");
      expect(checkStart(EMPTY_START).length === 8, "an empty form fails every answer and the tick");
      const good = { first: "Ana", last: "Test", business: "Test Co LLC", phone: "(555) 010-0199", email: "owner@example.com", amount: "50,000", revenue: "40,000", consent: true };
      expect(checkStart(good).length === 0, `a complete form passes, failed ${checkStart(good).join()}`);
      expect(checkStart({ ...good, amount: "999" }).join() === "amount_requested" && checkStart({ ...good, consent: false }).join() === "consent", "the amount floor and the tick");
      const body = startBody(good, "advance", "TEST-1", "bot");
      expect(body.amount_requested === 50000 && body.monthly_revenue === 40000 && body.consent === true && body.product === "advance", "numbers go as numbers");
      expect(body.company_url === "bot" && body.campaign === "TEST-1", "the trap box goes in the field the server checks");
      expect(!("time_in_business_months" in body), "months in business is not asked, so nothing is sent for it — never a made-up count");
      expect(!("handoff" in body), "our own application sends no hand-off, so the link email goes out");
      expect(startBody(good, "advance", "lp-gig", "", "giggle").handoff === "giggle" && startBody(good, "advance", "lp-1west-partner", "", "1west").handoff === "1west", "a partner page says which partner, so the server makes the record and emails no link");
      expect(productFromQuery("?product=sba") === "sba" && productFromQuery("") === "advance", "product from the query string");
      expect(composeCampaign("SYN-RT-2026-001", "?utm_source=google&utm_medium=cpc") === "SYN-RT-2026-001 | utm google/cpc", "campaign first, utm after");
      expect(composeCampaign(null, "?utm_campaign=spring&utm_source=fb") === "spring | utm fb" && composeCampaign(null, "?campaign=A&utm_campaign=B") === "A", "campaign from the query string");
      expect(composeCampaign(null, "") === null && (composeCampaign("x".repeat(200), "") ?? "").length === 120, "nothing is nothing; never over 120");
    },
  },
  {
    name: "statements step: shows only what the server said — the button goes to our own bank-statements page, and nothing is drawn for a stage it was not given",
    run: () => {
      const link = "https://my.mfunding.net/connect-bank/abcdefabcdefabcdefabcdefabcdefabcdef";
      const step = (stage: string | null, statementsUrl: string | null = link) => html(<StatementsStep token="test-token" view={{ stage, statementsUrl }} />);
      const needed = step("signed_need_statements");
      expect(needed.includes(STATEMENTS_BUTTON) && needed.includes(`href="${link}"`), "the button, to the merchant's own link");
      expect(/4 most recent months of business bank statements/.test(needed) && /Connect your bank or upload/.test(needed) && /reply to any email from us/.test(needed), "what to send and the three ways");
      expect(!/target=/.test(needed), "same tab");
      expect(!/\b(loans?|lend\w*|borrow\w*|approv\w*|guarantee\w*|rates?|fast|quick\w*|instant\w*|credit)\b/i.test(needed.replace(link, "")), `a lending word or a promise: ${around(needed, /\b(loans?|lend\w*|approv\w*|rates?|credit)\b/i)}`);
      // No link from the server: no button is invented, and connecting a bank is not offered.
      const noLink = step("signed_need_statements", null);
      expect(!noLink.includes(STATEMENTS_BUTTON) && !/href="https/.test(noLink) && !/Connect your bank/.test(noLink) && /Reply to any email from us/.test(noLink), "without a link, only the way that needs none");
      // A link that is not our bank-statements page is never put behind the button.
      for (const bad of ["https://elsewhere.example/connect-bank/abcdefabcdefabcdefabcdef", "javascript:alert(1)", "https://my.mfunding.net/connect-bank/short", "http://my.mfunding.net/connect-bank/abcdefabcdefabcdefabcdef"]) {
        expect(safeStatementsUrl(bad) === null && !step("signed_need_statements", bad).includes(STATEMENTS_BUTTON), `a foreign link was used: ${bad}`);
      }
      const received = step("statements_received");
      expect(received.includes(STATEMENTS_RECEIVED) && !received.includes(STATEMENTS_BUTTON), "received: the thank-you, not the request");
      for (const other of ["awaiting_signature", "answering", "signed", null]) expect(step(other) === "", `drew something for ${other}`);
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
    // Seen red 2026-12-30: each `expect` below failed when the unknown modes were
    // let through as "legacy" (OldSendOptions / ApplicationDoor / AppSendButtons /
    // the hook default), and the playbook one when stepsForMode treated them as legacy.
    name: "before the setting has been read the answer is “checking”, never legacy — and no old send control is drawn",
    run: () => {
      expect(html(<ModeProbe />) === "<span>checking</span>", `the default is ${html(<ModeProbe />)}`);
      const OLD = ["Send partial", "Send blank", "Fill it in for them first", "Old send options", "old button", "old modal"];
      const old = <div data-old="1">old modal</div>;
      const kids = <button>old button</button>;
      const checking = [
        buttons("checking"), buttons("checking", true),
        html(<OldSendOptions mode="checking" primary={<b>new</b>}>{kids}</OldSendOptions>),
        html(<ApplicationDoor mode="checking" dealId="d" legacy={old} onClose={noop} />),
      ].join("|");
      for (const o of OLD) expect(!checking.includes(o), `checking drew “${o}”`);
      expect(!checking.includes("could not read"), "checking is not a failure and must not say so");
    },
  },
  {
    name: "a setting that could not be read: no old send control, the new Application stays, and the screen says so",
    run: () => {
      const SAYS = "We could not read which application the team is using";
      const kids = <button>old button</button>;
      const wrap = html(<OldSendOptions mode="unreadable" primary={<b>new</b>}>{kids}</OldSendOptions>);
      expect(wrap.includes("<b>new</b>") && !wrap.includes("old button") && !wrap.includes("Old send options"), `the wrapper drew ${wrap}`);
      for (const dnc of [false, true]) {
        const out = buttons("unreadable", dnc);
        expect(/>\s*Application\s*</.test(out), "unreadable lost the Application button");
        for (const o of ["Send partial", "Send blank", "Fill it in for them first", "Old send options"]) expect(!out.includes(o), `unreadable drew “${o}”`);
      }
      const note = html(<SendModeNote mode="unreadable" />);
      expect(note.includes(SAYS) && note.includes("nothing was sent") && note.includes("Reload"), `the note says: ${note}`);
      for (const m of ["legacy", "both", "universal", "checking"] as const) expect(html(<SendModeNote mode={m} />) === "", `${m} drew the could-not-read note`);
      // The door never hands back the old modal, and says the setting was not read.
      const door = html(<ApplicationDoor mode="unreadable" dealId="d" legacy={<div>old modal</div>} onClose={noop} />);
      expect(!door.includes("old modal") && door.includes(SAYS), "the door on an unreadable setting");
      // The playbook steps are the one application's, not the old three-way send.
      const lt = PLAYBOOKS.find((p) => p.id === "live-transfer")!;
      const uni = JSON.stringify(playbookForMode(lt, "universal").steps);
      for (const m of ["checking", "unreadable"] as const) expect(JSON.stringify(playbookForMode(lt, m).steps) === uni, `${m}: the playbook is not the one application's`);
      expect(JSON.stringify(playbookForMode(lt, "legacy").steps) !== uni, "legacy and universal playbooks should differ (or this check proves nothing)");
    },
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
      const unsigned = [{ stage: "sign", ready: false, missing: ["broker_disclosure_ack"], blockers: ["The merchant has not signed yet."] }];
      const at = (s: "signed" | "unsigned" | "unknown" | "loading") => liveSteps(local, unsigned, null, undefined, s).find((c) => c.stage === "sign")!;
      expect(at("signed").ready && at("signed").blockers.length === 0, "a signature on record settles the step, whatever the server's answers-only list says");
      expect(at("unsigned").blockers.includes("The merchant has not signed yet.") && !at("unsigned").ready, "read as unsigned: said");
      for (const s of ["unknown", "loading"] as const) expect(!at(s).ready && !at(s).blockers.join().includes("has not signed"), `${s}: never called unsigned`);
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
  // ── Back from signing: /application/signed ──
  {
    name: "the token memory keeps one token, newest wins, never anything that is not a token, and forgets only the link that died",
    run: () => {
      const A = "0b0e7a52-1111-4222-8333-444455556666.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
      const B = "0b0e7a52-9999-4222-8333-444455556666.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
      const kept = new Map<string, string>();
      const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
      expect(!looksLikeToken("signed") && !looksLikeToken("test-token") && !looksLikeToken("") && !looksLikeToken(`${A}/x`) && looksLikeToken(A), "what counts as a token");
      for (const junk of ["signed", "test-token", "<script>", "a.b"]) rememberToken(junk, store);
      expect(kept.size === 0 && recallToken(store) === null, "something that is not a token was kept");
      rememberToken(A, store);
      rememberToken(B, store);
      expect(recallToken(store) === B && kept.size === 1 && [...kept.keys()][0] === REMEMBERED_TOKEN_KEY, "one key, newest wins");
      expect([...kept.values()].join("") === B, "only the token is stored — nothing about the person");
      forgetToken(A, store);
      expect(recallToken(store) === B, "an old dead link erased the newer one");
      forgetToken(B, store);
      expect(recallToken(store) === null && kept.size === 0, "a dead link is still remembered");
      kept.set(REMEMBERED_TOKEN_KEY, "signed");
      expect(recallToken(store) === null, "a stored value that is not a token was handed back");
      expect(recallToken(null) === null, "no storage is no token, not a crash");
      const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
      rememberToken(A, broken);
      forgetToken(A, broken);
      expect(recallToken(broken) === null, "blocked storage is no token, not a crash");
    },
  },
  {
    name: "/application/signed: a remembered link goes back to it; none is a plain thank-you with the phone number; 'signed' is never a token",
    run: () => {
      const T = "0b0e7a52-1111-4222-8333-444455556666.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
      const at = (el: ReactElement) => html(<MemoryRouter initialEntries={["/application/signed"]}>{el}</MemoryRouter>);
      const backTo = at(<ApplicationSignedPage recall={() => T} />);
      expect(backTo.includes('data-signed-return="back"') && backTo.includes(SIGNED_ONE_MOMENT) && SIGNED_ONE_MOMENT === "Thank you — one moment…", "no 'one moment'");
      expect(backTo.includes(`href="/application/${T}"`), "no way through to the remembered link");
      const plain = at(<ApplicationSignedPage recall={() => null} />);
      expect(plain.includes('data-signed-return="plain"') && plain.includes(SIGNED_PLAIN_HEADLINE) && plain.includes(FIND_BUTTON) && plain.includes('type="email"') && !plain.includes("subject"), "no way on to connect or upload");
      const bank = html(<MemoryRouter initialEntries={["/connect-bank"]}><Routes><Route path="/connect-bank" element={<ConnectBankPage />} /></Routes></MemoryRouter>);
      expect(bank.includes(FIND_BUTTON) && bank.includes("Email them instead") && bank.indexOf(FIND_BUTTON) < bank.indexOf("Email them instead") && /<details>(?![\s\S]*<details)[\s\S]*Put this in the subject/.test(bank), "after signing, email is not the folded-away last resort");
      const own = html(<MemoryRouter initialEntries={["/connect-bank/" + "a".repeat(64)]}><Routes><Route path="/connect-bank/:token" element={<ConnectBankPage />} /></Routes></MemoryRouter>);
      expect(own.indexOf("Option 1 — Connect your bank") > 0 && own.indexOf("Option 1 — Connect your bank") < own.indexOf("Option 2") && own.indexOf("Option 2") < own.indexOf("Option 3"), "not bank first, upload second, email last");
      expect(plain.includes(SUPPORT_PHONE) && plain.includes('href="tel:+17542333461"'), "no phone number");
      expect(!plain.includes("/application/") && !plain.includes('role="alert"'), "the plain page links to an application or reads as an error");
      for (const out of [backTo, plain]) expect(!LENDING.test(out.replace(/<style[\s\S]*?<\/style>/g, "")), `a lending word: ${around(out, LENDING)}`);
      // The param route itself, handed the word: the signed page, not "Opening your application…" for a token called "signed".
      const viaParam = html(<MemoryRouter initialEntries={["/application/signed"]}><Routes><Route path="/application/:token" element={<ApplicationPage />} /></Routes></MemoryRouter>);
      expect(viaParam.includes("data-signed-return=") && !viaParam.includes("Opening your application"), "'signed' was treated as a token");
      const router = readFileSync("src/router/index.tsx", "utf8");
      const lit = router.indexOf('path: "/application/signed"'), par = router.indexOf('path: "/application/:token"');
      expect(lit > 0 && par > 0 && lit < par, "the literal route is not registered before the :token route");
    },
  },
  {
    name: "straight after signing: the remembered application opens its own bank page; an old or unsigned one does not",
    run: async () => {
      const url = "https://my.mfunding.net/connect-bank/" + "a".repeat(64), now = () => Date.parse("2026-12-31T16:00:00Z"), wait = () => Promise.resolve();
      const fact = (over: object) => ({ signingUrl: null, stage: "signed_need_statements", signedAt: "2026-12-31T15:59:30Z", statementsUrl: url, ...over });
      const go = (answers: (object | null)[]) => { let i = 0; return statementsPathFor("t", { now, wait, ask: () => Promise.resolve((answers[i++] ?? null) as never) }); };
      expect((await go([fact({})])) === "/connect-bank/" + "a".repeat(64), "just signed");
      expect((await go([fact({ stage: "awaiting_signature", signedAt: null }), null, fact({})])) !== null, "did not wait for the signature to be readable");
      expect((await go([fact({ signedAt: "2026-12-20T15:00:00Z" })])) === null, "an old signature in a shared browser was used");
      expect((await go([null, null, null, null])) === null, "unreadable was treated as signed");
      expect((await go([fact({ statementsUrl: "https://evil.example/connect-bank/" + "a".repeat(64) })])) === null, "left our own site");
    },
  },
  {
    name: "back from signing: asks at 0s, 5s, 15s, 30s, quietly, and stops on the server's own 'signed'",
    run: async () => {
      expect(JSON.stringify(CONFIRM_AT_MS) === "[0,5000,15000,30000]", "the times");
      const notYet = { signingUrl: SIGN_URL, stage: "awaiting_signature", signedAt: null, statementsUrl: null };
      const signed = { signingUrl: null, stage: "signed_need_statements", signedAt: "2026-12-29T15:00:00Z", statementsUrl: null };
      const run = async (answers: (typeof notYet | typeof signed | null | "throw")[]) => {
        const waits: number[] = [], seenFacts: unknown[] = [];
        let calls = 0;
        const ok = await confirmSigned(
          () => { const a = answers[calls++]; return a === "throw" ? Promise.reject(new Error("down")) : Promise.resolve(a ?? null); },
          { wait: (ms) => { waits.push(ms); return Promise.resolve(); }, onFacts: (f) => seenFacts.push(f) },
        );
        return { ok, calls, waits, seenFacts };
      };
      const third = await run([notYet, null, signed, signed]);
      expect(third.ok === true && third.calls === 3 && JSON.stringify(third.waits) === "[5000,10000]", `stopped late or waited wrong: ${JSON.stringify(third)}`);
      expect(third.seenFacts.length === 2, "an unreadable answer was passed on as a fact");
      const never_ = await run([notYet, "throw", null, notYet]);
      expect(never_.ok === false && never_.calls === 4 && JSON.stringify(never_.waits) === "[5000,10000,15000]", `did not ask four times: ${JSON.stringify(never_)}`);
      const first = await run([signed]);
      expect(first.ok === true && first.calls === 1 && first.waits.length === 0, "the first ask waited");
      let alive = true, n = 0;
      const gone = await confirmSigned(() => { n++; alive = false; return Promise.resolve(notYet); }, { wait: () => Promise.resolve(), alive: () => alive });
      expect(gone === false && n === 1, "kept asking after the page was left");
    },
  },
  {
    name: "back from signing, on the application page: 'confirming' while asking, the statements step when confirmed, and never an error when it is not",
    run: () => {
      const view = (over: Partial<PageLoad>, props: Record<string, unknown> = {}, api: ApplicationPageApi = { ...never, checkSigned: () => Promise.resolve(null) }) =>
        html(<MerchantApplicationView token="test-token" api={api} initial={pageFor("advance", "advance", { state: "completed", gaps: [], ...over })} statements={(p) => <StatementsStep token={p.token} view={p.view} />} confirmSignature {...props} />);
      const waiting = { signingUrl: SIGN_URL, stage: "awaiting_signature" };
      const asking = view(waiting);
      expect(asking.includes('data-app-state="confirming"') && asking.includes("We&#x27;re confirming your signature…") && CONFIRMING === "We're confirming your signature…", "no 'confirming your signature'");
      expect(!asking.includes(SIGN_LABEL) && !asking.includes(SIGN_URL) && !asking.includes('role="alert"'), "asked to sign again while confirming");
      const done = view({ stage: "signed_need_statements", signedAt: "2026-12-29T15:00:00Z", statementsUrl: "https://my.mfunding.net/connect-bank/abcdefghijklmnop1234" });
      expect(done.includes('data-app-state="signed"') && done.includes(STATEMENTS_BUTTON), "confirmed, and no statements button");
      const after = view(waiting, { initialConfirm: "unconfirmed" });
      expect(after.includes('data-app-state="signed-unconfirmed"') && after.includes("Signed — thank you. We&#x27;ll email your next step shortly.") && SIGNED_EMAIL_NEXT === "Signed — thank you. We'll email your next step shortly.", "the words after the retries");
      expect(after.includes(statementsAsk(false)) && !after.includes('role="alert"') && !/couldn|error|try again/i.test(after), "no reply-by-email line, or it reads as an error");
      expect(after.includes(OPEN_TO_SIGN_LABEL) && after.includes(SIGN_URL), "nobody who has not signed can get to the document");
      expect(!view({ stage: "awaiting_signature" }, { initialConfirm: "unconfirmed" }).includes(OPEN_TO_SIGN_LABEL), "a sign link with no document behind it");
      expect(view(waiting, {}, never).includes('data-app-state="signed-unconfirmed"'), "with no way to ask it should go straight to 'we'll email your next step'");
      // Still answering: it cannot have been signed, so the ordinary page is shown.
      const answering = html(<MerchantApplicationView token="test-token" api={never} initial={pageFor("advance", "advance")} confirmSignature />);
      expect(!answering.includes("confirming your signature") && !answering.includes("Signed —") && answering.includes("Step 1 of 3"), "an unfinished application says it is signed");
      // Not arrived from the signed page: exactly as before.
      expect(back(waiting).includes(SIGN_LABEL) && !back(waiting).includes("confirming"), "the ordinary return changed");
      for (const out of [asking, done, after]) expect(!LENDING.test(out), `a lending word on advance paper: ${around(out, LENDING)}`);
    },
  },
  // ── Our product names ──
  {
    name: "product names: Momentum Working Capital, Momentum Term & Line of Credit — <product>, Momentum Gig; equal to the product lines; never a lending word on an advance",
    run: () => {
      const lines = readFileSync("src/components/admin/products/lines.ts", "utf8");
      for (const n of Object.values(MOMENTUM_NAMES)) expect(lines.includes(`name: "${n}"`), `"${n}" is not a product line name`);
      expect(momentumName("advance") === "Momentum Working Capital", "advance");
      expect(momentumName("term_loan") === "Momentum Term & Line of Credit — term loan" && momentumName("line_of_credit") === "Momentum Term & Line of Credit — line of credit", "term / line of credit");
      expect(momentumName("equipment") === "Momentum Term & Line of Credit — equipment financing" && momentumName("sba") === "Momentum Term & Line of Credit — SBA loan", "equipment / SBA");
      expect(momentumName("nonsense") === null && momentumName(null) === null && momentumName("constructor") === null, "a name was made up");
      const amp = (t: string) => t.replace(/&/g, "&amp;");
      // The start form.
      for (const p of START_PRODUCTS) {
        const out = startForm(undefined, p);
        expect(out.includes(`data-product-name="1">${amp(START_WORDS[p].name)}</p>`) && START_WORDS[p].name === momentumName(p), `${p}: the start form does not carry our name`);
      }
      expect(!LENDING.test(startForm().replace(/<style[\s\S]*?<\/style>/g, "")), "the advance start form has a lending word");
      const gig = partnerForm(undefined, undefined, "giggle");
      expect(gig.includes('data-product-name="1">Momentum Gig</p>') && !gig.includes("Momentum Working Capital"), "the gig page is not Momentum Gig");
      expect(!partnerForm().includes("data-product-name"), "the 1 West page was given a product name");
      expect(applyPage("universal", "/apply").includes("Momentum Working Capital") && applyPage("universal", "/apply?product=equipment").includes(amp("Momentum Term & Line of Credit — equipment financing")), "/apply");
      // The merchant's application page.
      for (const p of Object.keys(PRODUCT_LABELS) as UProduct[]) {
        const paper = p === "advance" ? "advance" : "loan";
        for (const st of ["questions", "review", "disclose"] as Step[]) {
          const out = draw(pageFor(p, paper), st);
          expect(out.includes(`data-product-line="1">Test Co LLC · ${amp(momentumName(p)!)}</p>`), `${p}/${st}: the application page does not carry our name`);
          expect(!out.includes(`· ${PRODUCT_LABELS[p]}<`), `${p}/${st}: the generic label is still shown`);
        }
      }
      expect(draw(pageFor("advance", "advance", { businessName: null })).includes('data-product-line="1">Momentum Working Capital</p>'), "no business name hid the product name");
      // A credit name can never reach advance paper, and an unknown product falls back to the server's own label.
      expect(!draw(pageFor("term_loan", "advance")).includes("Momentum Term"), "a credit name on advance paper");
      expect(draw({ ...pageFor("advance", "neutral"), product: "something_new", productLabel: "Something new" }).includes("Test Co LLC · Something new"), "an unknown product lost the server's label");
    },
  },
  {
    name: "statements request: one line, and only what was read back is claimed",
    run: () => {
      const fmt = (iso: string | null) => (iso ? "Dec 29, 3:00 PM" : null);
      const base: StatementsRequest = { state: "sent", at: "2026-12-29T15:00:00Z", source: "edge", sentTo: "owner@example.com", delivery: "confirmed", deliveryDetail: "GoHighLevel email record status: delivered.", detail: "Sent to owner@example.com." };
      const line = (over: Partial<StatementsRequest>, signed = true) => statementsRequestLine({ ...base, ...over }, signed, fmt);

      const ok = line({});
      expect(ok?.text === "Bank statements requested — sent to owner@example.com Dec 29, 3:00 PM · delivered" && ok.tone === "good", `sent+confirmed: ${ok?.text}`);
      const un = line({ delivery: "unconfirmed" });
      expect(un?.text.endsWith("· delivery not confirmed") && un.tone === "wait" && !/· delivered/.test(un.text), `unconfirmed must not say delivered: ${un?.text}`);
      const bounced = line({ delivery: "failed", deliveryDetail: "GoHighLevel email record status: bounced — GoHighLevel's reason: “550 mailbox unavailable”." });
      expect(bounced?.tone === "bad" && bounced.text.endsWith("· delivery failed") && bounced.quote?.includes("550 mailbox unavailable"), `failed delivery: ${JSON.stringify(bounced)}`);
      for (const d of ["unreadable", null, "something new"]) {
        const l = line({ delivery: d });
        expect(l?.text.endsWith("· could not check delivery") && l.tone === "unknown" && !/· delivered/.test(l.text), `delivery ${d} must read as could-not-check: ${l?.text}`);
      }
      const noEmail = line({ sentTo: null, at: null });
      expect(noEmail?.text === "Bank statements requested · delivered", `missing address/time are left out, not invented: ${noEmail?.text}`);

      const ghl = line({ state: "found_existing", source: "ghl_existing", sentTo: null });
      expect(ghl?.text === "Bank statements requested by the GoHighLevel email Dec 29, 3:00 PM · delivered", `found_existing: ${ghl?.text}`);
      const skipped = line({ state: "skipped", delivery: null });
      expect(skipped?.text === "Statements already on file — no request sent" && skipped.tone === "good", `skipped: ${skipped?.text}`);
      const failed = line({ state: "failed", delivery: null, detail: "GoHighLevel refused the email (HTTP 422)." });
      expect(failed?.tone === "bad" && failed.text === "Statements request NOT sent" && failed.quote === "GoHighLevel refused the email (HTTP 422).", `failed: ${JSON.stringify(failed)}`);
      const claimed = line({ state: "claimed", delivery: null });
      expect(claimed?.tone === "wait" && /being sent/.test(claimed.text) && !/delivered|sent to/.test(claimed.text), `claimed is not a send: ${claimed?.text}`);

      const unreadable = line({ state: "unreadable", delivery: null, detail: "Could not read the statements request: timeout" }, false);
      expect(unreadable?.text === "Could not read whether statements were requested" && unreadable.tone === "unknown" && unreadable.quote?.includes("timeout"), `unreadable: ${JSON.stringify(unreadable)}`);
      expect(!/not requested/i.test(unreadable!.text), "unreadable must never read as not requested");
      const odd = line({ state: "brand_new_state", delivery: null });
      expect(odd?.text === "Could not read whether statements were requested", "a state this screen does not know is could-not-read, not a guess");

      expect(line({ state: "none", delivery: null }, false) === null, "nothing before the signature");
      const after = line({ state: "none", delivery: null }, true);
      expect(after?.text === "Bank statements: not requested yet" && after.tone === "wait", `none after signature: ${after?.text}`);
      expect(statementsRequestLine(null, true, fmt) === null, "an older server that sends nothing shows nothing");
    },
  },
  {
    name: "statements request: read additively from the status answer",
    run: () => {
      const st = { ok: true, link: { state: "open" }, delivery: null };
      expect(parseStatus(st)?.statementsRequest === null, "absent → null");
      const got = parseStatus({ ...st, statementsRequest: { state: "sent", at: "2026-12-29T15:00:00Z", source: "edge", sentTo: "owner@example.com", delivery: "confirmed", deliveryDetail: "d", detail: "x" } })?.statementsRequest;
      expect(got?.state === "sent" && got.sentTo === "owner@example.com" && got.delivery === "confirmed", "present → parsed");
      expect(parseStatementsRequest("nope") === null && parseStatementsRequest({ at: "x" }) === null, "not an object with a state → null");
    },
  },
];
