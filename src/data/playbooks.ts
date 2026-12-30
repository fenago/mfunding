// Revenue Playbooks — step-by-step closer instructions for the 3 flows that
// generate revenue. Content distilled from the MFunding funnel/follow-up docs,
// the brokerage playbook, and the VCF call scripts.
//
// Channel note: outreach and follow-up are EMAIL + PHONE only right now.
// (Company texting is off — src/lib/smsAvailability.ts. The `smsSend` flags below
// are kept so it comes back in one place.)
// Each step lists the exact app screen to use, the pipeline stage it maps to,
// and the GHL automation that supports it.
//
// TWO APPLICATION PROCESSES, ONE FILE. `platform_settings.application_send_mode`
// decides which the team is on (src/lib/applicationSendMode.ts):
//   legacy            the three send buttons + GoHighLevel workflows. The plain
//                     fields on each step describe THIS, and nothing else.
//   both / universal  the one application: Qualify → Send → Sign → Submit → Fund.
//                     A step's `universal` block replaces its fields, and
//                     `universalOnly` steps appear.
// Screens never read PLAYBOOKS' steps raw for a live deal — they go through
// stepsForMode() / playbookForMode() at the foot of this file, with the same mode
// the send buttons use (useApplicationSendMode).
//
// Automation facts were checked against docs/data/ghl-workflow-inventory-2026-12-29.md
// and the edge functions. Do not write a reminder, a sequence or a workflow name
// here that the inventory does not show.
import type { SendModeView } from "../lib/applicationSendMode";

export type StepTone = "leak" | "win" | "branch" | "speed";

// A structured input the employee fills in AT this step. The value is persisted
// to the named column on either the customer or the deal — so the playbook is
// the only screen they ever touch.
export interface StepField {
  key: string;
  label: string;
  // "date" renders as a native <input type="date"> and persists an ISO date
  // string (YYYY-MM-DD) straight into a `date` column.
  kind: "text" | "number" | "money" | "textarea" | "date";
  target: "customer" | "deal";
  column: string;
  placeholder?: string;
  hint?: string;
}

export interface PlaybookExplain {
  label: string;
  intro?: string;
  rows: [string, string, string][];
}

// Industry sizing heuristic — surfaced as a drop-down wherever the closer
// captures the amount or presents offers, so expectations get set correctly.
export const APPROVAL_SIZING_EXPLAIN: PlaybookExplain = {
  label: "How much will they approve?",
  intro:
    "Rule of thumb: a clean FIRST-position MCA approves ≈ 70–110% of average monthly revenue — funders compute that average themselves from the 4 months of statements. Set the merchant's expectation at about one month of revenue.",
  rows: [
    ["⬇ Existing positions", "The biggest cut — each open advance eats repayment capacity", "2+ open positions → maybe 30–50% of monthly, or a decline (route to VCF)"],
    ["⬇ Weak banking", "Low daily balances, NSFs, lumpy/declining deposits shrink offers", "Funders read the statements harder than the revenue number"],
    ["⬇ C/D paper", "Short time-in-business, rough credit, risky industry", "Expect 50–70% of monthly revenue"],
    ["⛓ The real constraint", "Funders size the PAYMENT, not the amount", "The daily/weekly pull must stay ~8–15% of monthly revenue"],
    ["⬆ Strong file", "Consistent deposits + healthy balances (A/B paper)", "Can clear 100%+ of monthly"],
    ["⬆ Renewals", "Proven repayment history unlocks bigger rounds", "1.2–1.5× monthly at 40–60% paydown — the renewal pipeline's whole play"],
    ["🗣 Say it out loud", "“Funders typically approve around one month's revenue.”", "A $16K offer on $18K/mo then lands as a win, not a letdown"],
  ],
};

// Renewal math — surfaced on the renewal call so the closer frames the offer
// as the NET number (new advance minus the payoff), not the gross. This is the
// single most-fumbled part of a renewal conversation.
export const RENEWAL_NET_EXPLAIN: PlaybookExplain = {
  label: "How renewals size — and the net-funding math",
  intro:
    "A renewal is not a fresh first-position deal. Proven repayment history is the merchant's biggest asset here, and the offer almost always PAYS OFF the current balance first — so quote the NET, never the gross.",
  rows: [
    ["⬆ Proven repayment", "On-time history de-risks the file", "Renewals commonly size 1.2–1.5× monthly revenue — bigger than the original"],
    ["⬆ Incumbent edge", "The funder holding the current advance already knows the payment history", "They usually beat new paper — fastest approval, best terms; give them first look"],
    ["🧮 Net-of-balance", "The new advance retires the remaining balance, merchant pockets the rest", "$60K approval − $22K balance owed = $38K NET into the account"],
    ["🗣 Say the NET number", "Merchants hear 'gross' and panic about the payoff", "“You're approved for sixty; after we clear the twenty-two you still owe, you net about thirty-eight thousand.”"],
    ["⏱ Timing = terms", "Higher paydown → more favorable renewal", "75%+ paid down is the sweet spot — lead with that when it's true"],
  ],
};

export interface PlaybookStep {
  n: number;
  title: string;
  stageKey?: string; // maps to a pipeline stage (label shown from the pipeline def)
  automation?: string; // supporting GHL workflow
  sla?: string;
  do: string[]; // what the closer does — with exact app locations
  say?: string; // verbatim script (email/phone)
  /** Gate for the "Send as a text" composer on this step's script card.
   * TRUE only on genuinely SMS-appropriate steps — stips/document requests,
   * "here's your secure upload link", appointment/confirmation texts,
   * breakup/re-engagement texts, and Google-review / referral asks. Leave
   * absent/false on live phone-opener, rapport, and qualification talk-tracks:
   * those render as a plain read-aloud script card with NO composer. When in
   * doubt, leave it OFF — a call script should not get a text box. */
  smsSend?: boolean;
  collect?: string[]; // docs / info to gather
  fields?: StepField[]; // structured inputs captured inline at this step
  route?: { to: string; label: string }; // primary screen for this step
  tone?: StepTone;
  note?: string;
  /** Override for the save button label when the click DOES something big
   * (e.g. fires the doc send) — so the button says what actually happens. */
  cta?: string;
  /** Collapsible how-to for rare-but-important maneuvers (rendered as a
   * fold-out so it doesn't clutter the happy path). */
  howto?: { title: string; steps: string[]; warn?: string };
  /** Tiny "what does this mean?" popovers next to the title — for jargon like
   * BANT-F or sizing rules. rows = [term, meaning, detail/question]. */
  explain?: PlaybookExplain | PlaybookExplain[];
  /** The one-application process (application_send_mode "both" / "universal").
   * Each field given here REPLACES the same field above; a field set to
   * `undefined` removes it. Never shown in legacy mode. */
  universal?: Partial<Omit<PlaybookStep, "n" | "universal" | "universalOnly">>;
  /** A step that exists only in the one-application process (e.g. Sign). */
  universalOnly?: boolean;
}

// Shared field sets so MCA flows capture the same qualifiers.
const MCA_QUALIFY_FIELDS: StepField[] = [
  { key: "monthly_revenue", label: "Monthly revenue ($)", kind: "money", target: "customer", column: "monthly_revenue", placeholder: "25000" },
  { key: "time_in_business", label: "Time in business (months)", kind: "number", target: "customer", column: "time_in_business", placeholder: "18" },
  { key: "amount_requested", label: "Amount requested ($)", kind: "money", target: "deal", column: "amount_requested", placeholder: "50000" },
  { key: "industry", label: "Industry", kind: "text", target: "customer", column: "industry", placeholder: "Construction, retail…" },
  { key: "use_of_funds", label: "Use of funds", kind: "text", target: "deal", column: "use_of_funds", placeholder: "Working capital, payroll, inventory…" },
];

const VCF_QUALIFY_FIELDS: StepField[] = [
  { key: "vcf_active_positions", label: "# of active positions", kind: "number", target: "deal", column: "vcf_active_positions", placeholder: "3" },
  { key: "vcf_total_balance", label: "Total MCA balance ($)", kind: "money", target: "deal", column: "vcf_total_balance", placeholder: "85000" },
  { key: "vcf_daily_debit", label: "Combined daily/weekly debit ($)", kind: "money", target: "deal", column: "vcf_daily_debit", placeholder: "1200" },
  { key: "vcf_current_funders", label: "Current funders", kind: "text", target: "deal", column: "vcf_current_funders", placeholder: "Funder A, Funder B…" },
  { key: "vcf_hardship_reason", label: "Hardship reason", kind: "text", target: "deal", column: "vcf_hardship_reason", placeholder: "Slow season, big debit, payroll…" },
];

export interface Playbook {
  id:
    | "website"
    | "live-transfer"
    | "web-lead"
    | "aged-transfer"
    | "realtime"
    | "cold-email"
    | "cold-dial"
    | "vcf"
    | "renewal";
  name: string;
  tagline: string;
  pipeline: "mca" | "vcf";
  revenue: string;
  entry: string;
  /** The screen the closer keeps open and types into for this whole flow. */
  workFrom: { screen: string; route: string; appNote: string };
  steps: PlaybookStep[];
}

// Steps 4–9 of the MCA close — SHARED by the Website Lead and Live Transfer
// playbooks (a live transfer just reaches Qualifying faster; the close is
// identical). One source of truth so both flows always match.
const MCA_CLOSE_STEPS: PlaybookStep[] = [
  {
    n: 4,
    title: "Send the application + e-sign docs",
    stageKey: "application_sent",
    automation: "Send buttons → MCA 04 (blank) · MCA 04C (partial) · MCA V2 / LOAN V1 PREFILL (filled in)",
    sla: "Same day; submit target < 24h",
    do: [
      "Send with one of the three buttons on this card — the button IS the send, and it moves the deal to Application Sent. Moving the stage by hand (the pipeline stepper, or “Mark Application Sent done” at the foot of this card) sends NOTHING.",
      "Which button: Send partial (the default) — we prefill what the lead told us and the merchant completes the rest on the document (workflow MCA 04C). Send blank — the merchant fills everything (MCA 04). Fill it in for them first — you fill the application here as they read you the details, and the filled-in document goes out (MCA V2 PREFILL for an advance, LOAN V1 PREFILL for a loan product).",
      "Whichever you press, the merchant gets the same three things: the application to e-sign, the Broker Compensation Disclosure to e-sign, and ONE email with the secure link to the 'Bank Statements & Documents Upload' form for their last 4 months of business bank statements, photo ID and voided check.",
      "There is NO automatic reminder for the application — none of those workflows sends one. If it has not been signed, the follow-up is yours: call, or resend from this card.",
      "Check it went: after the send, this card shows what GoHighLevel actually holds for this merchant, read back, with the document names. Trust that, not the stage.",
      "STAY ON THE LINE until they confirm the email landed. Not in the inbox within ~60 seconds? It's almost certainly in SPAM — have them check spam, drag it to the inbox, and reply 'got it'. That reply + drag is what trains Gmail to trust our sending domain; every merchant who does it makes the next send land cleaner.",
      "Point them at the portal too: everything the email delivers — the application, e-sign, and the upload link — is ALSO in their portal at my.mfunding.net (same email, one-tap sign-in link, no password). The portal is in addition to email, never instead of it.",
    ],
    say: "Based on what you told me, the next step is your application. I'm emailing you the funding application to complete and e-sign, a quick disclosure, and a secure link to upload your documents. Let's knock out the e-signature right now while I'm on with you — it takes about three minutes — and if you can snap photos of your ID and a voided check, we're most of the way there. The bank statements — your last 4 months — you can upload tonight from the same link; it keeps working and each upload just adds on. I just hit send — if it's not in your inbox within a minute, check your spam folder; if it landed there, drag it to your inbox and reply 'got it' so I know you have it. And by the way — everything I just sent also lives in your secure portal at my.mfunding.net. Sign in with this same email, no password needed, and you can upload, e-sign, and watch exactly where your funding stands. Everything still comes by email too.",
    note: "The signed application + disclosure come back automatically into GHL (signed PDFs attach to their contact). Bank statements / ID / voided check are NOT e-signed — they come back via the upload form (see step 5).",
    howto: {
      title: "Need to fix or update a doc you already sent (not signed yet)?",
      steps: [
        "In GHL: Payments → Documents & Contracts → All Documents & Contracts → 'Waiting for others' tab → find their document.",
        "Click the ⋮ menu → 'Move to Draft'. Now you can edit it — fix a value, pre-fill more fields, whatever.",
        "Hit Send again — they get a fresh email with a new signing link.",
      ],
      warn: "The old link stops working the moment you move it to Draft — tell them to use the newest email. Don't use 'Mark as Completed' (that force-completes WITHOUT a signature). And note: updating contact fields does NOT change an already-sent doc — pre-fill freezes at send time, so re-send if you filled fields late.",
    },
    universal: {
      title: "Send the application — one link",
      automation: "Application → Send application (one emailed link; no GoHighLevel workflow)",
      sla: "On the call",
      do: [
        "Press Application on this card. Fill in what you know while the merchant is on the phone, then press Send application — THAT is the send. It emails the merchant ONE link and moves the deal to Application Sent. Moving the stage by hand sends nothing.",
        "Send application refuses until the product is chosen and the qualifying and send answers are in — the Application screen lists exactly what is still missing.",
        "What the merchant sees: their page shows what we already have, asks only what is still missing, then they sign right there in the browser. The broker compensation disclosure is INSIDE the application they sign — there is no separate disclosure to send.",
        "Do NOT ask for the Social Security number. The owner types it themselves on the signing page of the document; our screens do not ask for it.",
        "Check it went: this card shows the link's own record — emailed, GoHighLevel's delivery read-back, opened, questions finished. Until the merchant finishes the questions there is no e-sign document yet; that is expected, not a failed send.",
        "STAY ON THE LINE until they confirm the email landed. Not in the inbox within about a minute? Have them check SPAM, drag it to the inbox, and reply 'got it'.",
        "The link stays open for 14 days. Pressing Send application again re-sends the SAME link and refreshes its life — no second link is created.",
      ],
      say: "Based on what you told me, the next step is your application. I'm emailing you one secure link right now. What we talked about is already filled in — it asks you only for what's still missing, then you review it and sign, right there on your phone or computer. Let's do it together while I'm on the line. I just hit send — if it's not in your inbox within a minute, check your spam folder; if it landed there, drag it to your inbox and reply 'got it' so I know you have it. One thing: on the signing page you'll type your Social Security number yourself — I won't ask you for it over the phone. After you sign, the next step is your last 4 months of business bank statements.",
      note: "One link, one document. The application the merchant signs carries the broker compensation disclosure, so nothing else goes out at this step. Signed is read back from GoHighLevel's completed documents — never assumed from the stage.",
      howto: undefined,
    },
  },
  {
    n: 5,
    universalOnly: true,
    title: "Sign — stay on the line",
    automation: "Signed in the browser · GoHighLevel reports the completed document",
    sla: "On the same call when you can",
    do: [
      "Keep the merchant on the phone while they open the link, answer the few remaining questions and sign. Finishing the questions is what creates the document; they can sign straight away in the browser, and GoHighLevel also emails them the signing link as a backup.",
      "The owner types their own Social Security number on the signing page. Do not take it over the phone and do not type it for them.",
      "Watch it land: the Send step's card and the Application screen show opened → questions finished → signed. “Signed” is read back from GoHighLevel's completed documents. If a status says it could not be read, it means exactly that — not “unsigned”.",
      "Not signing on this call? Get a time from them and call back then. There is no automatic reminder for an unsigned application — the follow-up is yours. Re-sending from Application sends the same link again.",
      "Once the signed application is back, the merchant is asked for their last 4 months of business bank statements (next step).",
    ],
    say: "Do you have the email open? Tap “Open your application”. It only asks what we still need, then it takes you to sign. On the signing page you'll type your Social Security number yourself. Take your time — I'll stay on the line while you finish, in case anything is unclear.",
    note: "Sign is its own step in the one application: Qualify → Send → Sign → Submit → Fund. Nothing is submitted to a funder on an unsigned application.",
  },
  {
    n: 5,
    title: "Collect docs + bank statements",
    stageKey: "bank_statements",
    automation: "MCA 05 (on Docs Collected) · MCA 06 — Bank Statements (on Bank Statements)",
    sla: "One email + one reminder 2 days later — then the chase is yours",
    tone: "leak",
    smsSend: true, // stips/statements chase + secure upload link — text-appropriate
    do: [
      "Get the stips + last 4 months of bank statements via the secure 'Bank Statements & Documents Upload' link.",
      "Review what's in via Admin → Doc Review (/admin/documents) and the deal's Documents tab.",
      "Move Status → Docs Collected, then → Bank Statements as items arrive. What those two moves send: Docs Collected sends ONE email (MCA 05 — “Got your signed application — one last step”, with the connect-bank link). Bank Statements starts MCA 06: ONE email asking for the 4 most recent statements, then ONE reminder two days later if none have arrived. That is all the automation there is — there is no 14-day sequence. After the reminder, the chase is you.",
      "Statements in? Run Product Fit below — it reads the statements and gives you the product recommendation, the affordability verdict, revenue-padding read, red flags, and funder fit BEFORE you burn submissions.",
      "ASK FOR THE DATE — don't leave it open-ended. Get them to name a day for the statements, then type it into “Statements promised by” below. That date is your chase clock: My Day flags the deal the moment it slips.",
      "PORTAL SHORTCUT: if the merchant has portal access (check the Portal chip in the context bar), send their sign-in link and say: 'fastest way is your portal — my.mfunding.net; snap photos right from your phone, no attachments.' The email upload link keeps working too.",
    ],
    collect: ["Merchant Funding Application (completed + e-signed)", "Broker Compensation Disclosure (e-signed)", "Owner photo ID", "Voided business check", "Proof of business ownership", "Last 4 months bank statements (upload)"],
    fields: [
      { key: "stips_promised_by", label: "Statements promised by", kind: "date", target: "deal", column: "stips_promised_by", hint: "The day THEY committed to. If it passes with no statements, My Day surfaces this deal as an overdue chase." },
    ],
    say: "Quick follow-up [First Name] — I'd love to get your file in front of a funder. Upload your last 4 months of business bank statements with the secure link in my email, or reply with photos. When do you think you can get those bank statements over to me — today, or tomorrow? … Perfect, I'll put you down for [day]. Can I count on that? I'll watch for them and follow up with you that afternoon if anything's missing. Fastest way is your portal — my.mfunding.net; snap photos right from your phone, no attachments needed.",
    route: { to: "/admin/documents", label: "Admin → Doc Review" },
    note: "TWO RAILS for docs coming back: (1) the Merchant Funding Application + Broker Compensation Disclosure return automatically e-signed via GHL Documents & Contracts — signed PDFs attach to the contact. (2) Bank statements + ID + voided check + proof of ownership arrive via the GHL 'Bank Statements & Documents Upload' form. PARTIAL IS FINE: the upload link keeps working and every new submission ADDS files to the same contact — get the e-sign + ID + voided check while they're on the phone. MCA 06 sends one email and one reminder; everything still missing after that is yours to chase. #1 FUNNEL LEAK — chase fast.",
    universal: {
      title: "Bank statements — the last 4 months",
      automation: "Automatic statements request after signing · MCA 06 if the deal reaches Bank Statements",
      sla: "No statements, no submission",
      do: [
        "After the signed application comes back, the system emails the merchant ONE request for bank statements — connect the bank, upload, or reply to the email with the PDFs — unless GoHighLevel's own email already went out or statements are already on file. The Sign step on the Application screen shows what happened and whether GoHighLevel delivered it.",
        "What is asked for: the 4 most recent months of business bank statements, for every business account. Submit refuses without them.",
        "Reminders: our own automatic reminder stays off unless the owner switches it on. If the deal is moved to the Bank Statements stage, GoHighLevel's MCA 06 sends one email and one reminder two days later. After that the chase is yours — “Request bank statements” on this card sends the request by email.",
        "Review what's in via Admin → Doc Review (/admin/documents) and the deal's Documents tab.",
        "Statements in? Run Product Fit below — the full run. Submit also refuses without a Product Fit result.",
        "ASK FOR THE DATE — don't leave it open-ended. Get them to name a day for the statements, then type it into “Statements promised by” below. That date is your chase clock: My Day flags the deal the moment it slips.",
        "Bank numbers, a voided check and photo ID belong to the Fund step. Collect them when it is easy, but they never hold up a submission.",
      ],
      collect: ["Signed application (it carries the broker compensation disclosure)", "Last 4 months business bank statements — every business account", "Proof of business ownership", "Owner photo ID (Fund step — never holds up submission)", "Voided business check (Fund step — never holds up submission)"],
      say: "Quick follow-up [First Name] — your signed application is in, thank you. The last piece is your last 4 months of business bank statements, for every business account. The email I sent has a secure link: you can connect your bank, upload the PDFs, or just reply to the email with them attached. When do you think you can get those over to me — today, or tomorrow? … Perfect, I'll put you down for [day]. Can I count on that? I'll watch for them and follow up with you that afternoon if anything's missing.",
      note: "No statements, no submission — 4 months on every deal. Partial is fine while you chase: every upload adds to the same file. Bank numbers, voided check and photo ID are Fund-step items. #1 FUNNEL LEAK — chase fast.",
    },
  },
  {
    n: 6,
    title: "Submit to 3–5 funders",
    stageKey: "submitted_to_funder",
    automation: "Submit to funders (in-app — submit-to-funders; not a GoHighLevel workflow)",
    sla: "5-day SLA per funder",
    do: [
      "Open the deal → Submissions tab. Review the matched lenders (auto-scored) and pick 3–5.",
      "Click Submit to send the package (signed app + statements + stips) to all of them at once; Status moves to Submitted to Funders.",
      "If all decline → resubmit to the tier-2 / specialty set, or route to VCF if stacked.",
    ],
    route: { to: "/admin/deals", label: "Deal → Submissions tab" },
    say: "Great news — your file is with our internal underwriting and is being sent to our top funding partners. They usually respond in 24–48 hours, and I'll email you the moment offers come in.",
    universal: {
      title: "Submit — after statements and Product Fit",
      do: [
        "Open the deal → Submissions tab (or the funder picker on this card). Review the matched funders and pick.",
        "Submit checks the file first and refuses if a rule fails: (1) 4 months of business bank statements, counted from the newest underwriting run — this cannot be overridden, though an admin can confirm the count by hand when underwriting could not read it; (2) a full Product Fit result — cannot be overridden; (3) if Product Fit says nothing fits, a named admin's override with a reason.",
        "Bank numbers, a voided check and photo ID never hold up a submission — they belong to the Fund step.",
        "When Submit refuses, it says which rule and why. Fix that rule; do not work around it.",
        "If all decline → resubmit to the tier-2 / specialty set, or route to VCF if stacked.",
      ],
      say: "Your file is complete on our side and is going to our funding partners now. I'll email you as soon as I hear back from them.",
    },
  },
  {
    n: 7,
    title: "Present offers (always 2+)",
    stageKey: "offer_presented",
    automation: "MCA 09 — Offer Presented",
    sla: "70–80% acceptance",
    explain: APPROVAL_SIZING_EXPLAIN,
    do: [
      "Log each funder offer on the Submissions tab (amount, factor, term, payment) as they arrive; Status → Offer Received.",
      "Email the best 2+ offers side-by-side and walk the merchant through them on a call; Status → Offer Presented.",
    ],
    say: "I've got two options. Option A is more capital with slightly higher payments; Option B is lower payments. Which feels better for your weekly cash flow? I've also put your options side by side in your portal — open my.mfunding.net and we can walk through them together while we're on the phone.",
  },
  {
    n: 8,
    title: "Accept + e-sign",
    stageKey: "offer_accepted",
    automation: "MCA 10 — Offer Accepted",
    do: [
      "Mark the chosen offer Accepted on the Submissions tab; Status → Offer Accepted.",
      "The funder agreement goes to the merchant for e-signature; Ops coordinates funding. Moving to Offer Accepted sends MCA 10's one email — it sends NO reminders, so if the contract sits unsigned, the follow-up is yours.",
    ],
    say: "Perfect — I'm emailing the contract now. Quick e-signature, about 2 minutes. Once you sign, the funder finalizes and you should see funds by [date].",
  },
  {
    n: 9,
    title: "Funded → renewal pipeline",
    stageKey: "funded",
    automation: "MCA 11 — Funded → Renewal",
    tone: "win",
    smsSend: true, // congrats + referral ask — text-appropriate
    do: [
      "When the funder confirms the deposit, move Status → Funded. Commission auto-calculates (see Admin → Commissions).",
      "The Day-1 congrats + Google review + referral-ask email fires automatically.",
      "Renewal triggers arm off Paydown %. Watch them in Admin → Renewals (/admin/renewals).",
    ],
    fields: [
      { key: "amount_funded", label: "Amount funded ($)", kind: "money", target: "deal", column: "amount_funded", placeholder: "50000", hint: "Saving this + marking Funded auto-creates the commission." },
    ],
    route: { to: "/admin/renewals", label: "Admin → Renewals" },
    say: "Congrats [First Name]! The capital should be in your account. If you know any owners who need capital, I'll send you a $100 gift card for every funded referral.",
  },
];

// ─────────────────────────── COLD-DIAL OPENER COPY ───────────────────────────
// ONE source of truth for cold-dial openers: the Cold Dial playbook's step 2 AND
// the Opening-script card on the Playbooks page both read from here, so the two
// can never drift into two different scripts for the same call.
//
// COMPLIANCE RULES BAKED INTO THIS COPY — keep them if you edit it:
//  · An MCA is a PURCHASE OF FUTURE RECEIVABLES, never a loan. Say "funding",
//    "working capital", "capital", "advance". Never "loan".
//  · A cold dial NEVER claims the merchant contacted us. No "you requested",
//    "you applied", "you filled out a form", "thanks for replying".
//  · The UCC opener says a public filing EXISTS. It never names the funder and
//    never states an amount or balance — a UCC filing carries neither, and a
//    filed position may already be paid off.
export type ColdDialVariant = "ucc" | "trigger" | "aged" | "neutral";

/** UCC / filing lead — we know a funding position was filed, nothing more. */
export function uccColdOpener(firstName: string, business: string, you: string): string {
  return (
    `Hi, is this ${firstName}? This is ${you} with Momentum Funding — we haven't spoken before, ` +
    `I'm reaching out directly. I work with business owners on working capital, and public business ` +
    `filings show ${business} has a funding position on record. Owners already carrying an advance are ` +
    `usually the ones who can qualify for additional capital, and we help you compare what options are ` +
    `available so you can make the best choice for your business. Do you have sixty seconds?`
  );
}

/** Trigger / intent data — they shopped for financing somewhere, not with us. */
export function triggerColdOpener(firstName: string, business: string, you: string): string {
  return (
    `Hi, is this ${firstName}? This is ${you} with Momentum Funding. You recently looked into financing ` +
    `options for ${business}, so I wanted to reach out directly — we help owners get working capital fast. ` +
    `Have a quick second?`
  );
}

/** Aged purchased list — they raised a hand for funding once, months ago. */
export function agedColdOpener(firstName: string, business: string, you: string): string {
  return (
    `Hi, is this ${firstName}? This is ${you} with Momentum Funding. You reached out a little while back ` +
    `about working capital for ${business}, so I'm circling back — we've got some new funding programs ` +
    `that may be a better fit now. Do you have a quick minute?`
  );
}

/** Origin genuinely unknown (GHL contact, list with no provenance). Assert
 *  NOTHING about how they got here — ask, and let them tell you. */
export function neutralColdOpener(firstName: string, business: string, you: string): string {
  return (
    `Hi, is this ${firstName}? This is ${you} with Momentum Funding — I work with business owners on ` +
    `working capital. Before I take up your time: have you looked into funding for ${business} recently, ` +
    `or is this the first you're hearing from us?`
  );
}

export const COLD_DIAL_VARIANT_LABEL: Record<ColdDialVariant, string> = {
  ucc: "UCC",
  trigger: "Trigger",
  aged: "Aged",
  neutral: "Unknown",
};

export function coldDialOpener(v: ColdDialVariant, firstName: string, business: string, you: string): string {
  if (v === "ucc") return uccColdOpener(firstName, business, you);
  if (v === "trigger") return triggerColdOpener(firstName, business, you);
  if (v === "aged") return agedColdOpener(firstName, business, you);
  return neutralColdOpener(firstName, business, you);
}

// Which playbook a deal opens into, keyed by its lead_source (mirrors
// inbound_lead_sources.playbook_id). A deal from a real-time lead opens the
// realtime intake; a purchased web lead opens the web-lead intake; etc.
export const LEAD_SOURCE_TO_PLAYBOOK: Record<string, Playbook["id"]> = {
  website: "website",
  website_apply: "website", // the /apply form stamps this — it's a website lead
  live_transfer: "live-transfer",
  web_purchased: "web-lead",
  aged_transfer: "aged-transfer",
  // Aged purchased leads WERE qualified once, so the aged-transfer opener
  // ("we connected a little while back… circling back") is true of them.
  aged_lead: "aged-transfer",
  realtime_appt: "realtime",
  cold_email: "cold-email",
  cold_email_landing: "cold-email",
  renewal: "renewal",

  /* COLD DIALS — nobody contacted us. These used to be deliberately unmapped
     (no cold-dial playbook existed), which meant they fell through to the
     "website" fallback and opened with "you just requested working capital" —
     a flat falsehood on a recorded line, and a compliance problem rather than
     just an awkward opener. The Cold Dial playbook below now says out loud that
     the merchant did NOT contact us, so they all map to it.

     STRING NOTE: the DB writes `ucc_list` (Lead Machine / UCC harvester). The
     singular `ucc_lead` this map used to anticipate is written by nothing — the
     mismatch is exactly why UCC leads, the setters' main book, silently landed
     on the website script. Both keys are mapped so neither can fall through. */
  ucc_list: "cold-dial",
  ucc_lead: "cold-dial",
  trigger_list: "cold-dial",
  cold_call: "cold-dial",
  ph_setter: "cold-dial",

  /* Created by the GHL webhook with no origin pinned — we genuinely do not know
     how this merchant got here. So they get the flow whose script ASKS ("have
     you looked into funding recently, or is this the first you're hearing from
     us?") instead of one that asserts a website form-fill they never filled. */
  ghl_other: "cold-dial",
};

/* Where an UNMAPPED MCA lead_source lands. Must be a flow whose opener asserts
   NOTHING about how the lead arrived — an unknown source is, by definition, one
   we cannot make a claim about. Cold Dial's neutral opener asks instead. */
export const FALLBACK_PLAYBOOK_ID: Playbook["id"] = "cold-dial";

export function playbookIdForLeadSource(leadSource?: string | null): Playbook["id"] | undefined {
  return leadSource ? LEAD_SOURCE_TO_PLAYBOOK[leadSource] : undefined;
}

export const PLAYBOOKS: Playbook[] = [
  // ─────────────────────────────────────────── WEBSITE LEAD ───────────────────────────────────────────
  {
    id: "website",
    name: "Website Lead → Funded",
    tagline: "A merchant fills out the form on the site. Turn it into a funded MCA deal.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission per funded deal (8 pts on $50K)",
    entry: "Inbound: merchant submits the form at /apply (creates a deal at stage New)",
    workFrom: {
      screen: "Open the deal record and work from it the whole call",
      route: "/admin/deals",
      appNote:
        "You live on the deal page (Admin → Deals → click the deal): move the status, collect stips, submit to funders, log every call. KEY: moving a status keeps GoHighLevel in step and sends that stage's follow-up email where the stage has one — but a stage move NEVER sends the application. The application goes out only from the send buttons on the Send step, and that card shows what was actually sent, read back.",
    },
    steps: [
      {
        n: 1,
        title: "Open the deal — this is your workspace",
        stageKey: "new",
        automation: "MCA 01 — Speed to Lead",
        sla: "First touch < 5 min",
        tone: "speed",
        do: [
          "The form already created the deal and fired the auto-response email + round-robin assignment.",
          "Go to Admin → Deals (/admin/deals). The new deal is at stage New, sorted to the top — click it to open the deal page (/admin/deals/:id). Keep this page open for the whole call.",
          "Confirm you're the assigned closer (Closer field, right info panel).",
          "Set Lead Source = Website and pick the Campaign (Campaign dropdown in the info panel) so it counts toward ROI in Admin → Campaigns.",
        ],
        route: { to: "/admin/deals", label: "Admin → Deals → open the deal" },
        note: "Speed matters: every minute of delay costs ~10% contact rate on web leads. Call within 5 minutes.",
      },
      {
        n: 2,
        title: "First contact — call, then log it",
        stageKey: "contacted",
        automation: "MCA 02 — No Answer Nurture (fires if they go dark)",
        sla: "65%+ contact rate; same day",
        do: [
          "Call the merchant (phone on the deal's customer panel; click-to-call or the Customer record at /admin/customers/:id).",
          "If no answer: send the intro email and log the attempt.",
          "On the deal page (/admin/deals/:id) move Status → Contacted using the stage stepper at the top of the deal.",
          "Log what happened in the Activity tab (Add interaction) so the next person has context.",
        ],
        say: "Hi [First Name], it's [Closer] from Momentum Funding — you just requested working capital for [Business Name]. I'm not here to sell you anything, just to understand your situation and see if we're a fit. Do you have 5 minutes?",
        route: { to: "/admin/deals", label: "Open the deal → set Contacted" },
      },
      {
        n: 3,
        title: "Qualify (BANT-F)",
        explain: [{
          label: "What's BANT-F?",
          intro: "The 5 qualification checks — run them before you invest the pitch:",
          rows: [
            ["B — Budget", "Can they support payments?", "“Roughly what's your monthly revenue?” ($15K+ min)"],
            ["A — Authority", "Talking to the decision-maker?", "“Are you the owner?”"],
            ["N — Need", "What's the money actually for?", "“How much are you looking for, and what for?”"],
            ["T — Timeline", "How urgent is it?", "“How soon do you need the funding?”"],
            ["F — Fundability", "Can a funder approve them?", "6+ months in business · industry not prohibited · existing advances (≥2 → route to VCF)"],
          ],
        }, APPROVAL_SIZING_EXPLAIN],
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "On the call, run the 5-question checklist.",
          "On the deal page move Status → Qualifying and record revenue / time-in-business / amount on the Customer record (/admin/customers/:id).",
          "If they're carrying ≥2 active advances or clearly struggling: add the tag route-to-vcf on the deal and switch to the VCF playbook.",
        ],
        say: "Let me ask five quick questions so I can find the right options. How long have you been in business? Roughly what's your monthly revenue? How much are you looking for, and what for? And — are you currently making any daily or weekly payments on other advances?",
        collect: [
          "Time in business (6+ months)",
          "Monthly revenue ($15K+ min, $20K+ preferred)",
          "Amount needed + use of funds",
          "Industry (no cannabis / adult / firearms / nonprofit)",
          "Existing advances? (≥2 → route to VCF)",
        ],
        fields: MCA_QUALIFY_FIELDS,
        tone: "branch",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────────────────── LIVE TRANSFER ───────────────────────────────────────────
  {
    id: "live-transfer",
    name: "Live Transfer Call",
    tagline: "A pre-qualified merchant is phone-transferred to you live. You have 60 seconds.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission per funded deal · lead cost $50–$100/transfer",
    entry: "Vendor transfers a live call (Lead Tycoons, Synergy, Exclusive, MCA Leads Pro, Master MCA)",
    workFrom: {
      screen: "THIS page — start the lead in the green box the second you pick up",
      route: "/admin/playbooks",
      appNote:
        "You don't know who they are yet — so the intake at the top IS the script. Read each line and type the answer in the box right under it (name → business → cell → email); the greeting ASKS for the name, it doesn't assume it. Save lead creates the customer + MCA deal and pushes them into GoHighLevel (fires Speed-to-Lead), then you roll straight into the qualifying steps on this page.",
    },
    steps: [
      {
        n: 2,
        title: "Qualify + lock it in (30s)",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "Rapid-fire, conversational — type each answer into the fields below as they say it. Listen for disqualifiers (exit politely if they fail).",
          "If they pass, prime them for what's coming so the emails don't surprise them — the application to finish and e-sign, then their last 4 months of business bank statements. Saving this step marks them Qualifying.",
        ],
        say: "How long have you been running [Business Name]? … Ballpark monthly revenue? … And what would the capital go toward — payroll, inventory, cash flow? … Based on that, the next step is your application — stay with me two minutes, I'll grab a couple details and email it to you with what you've told me already filled in; you finish anything that's still missing and sign.",
        collect: ["6+ months in business", "$15K+/mo revenue", "Use of funds", "Not a prohibited industry"],
        fields: MCA_QUALIFY_FIELDS,
        explain: APPROVAL_SIZING_EXPLAIN,
        note: "Under 6 months or under $15K/mo → exit politely and tag soft-no (it routes to nurture). One save both captures the qualifiers AND moves them to Qualifying.",
        tone: "branch",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────────────────── WEB LEAD (purchased) ───────────────────────────────────────────
  {
    id: "web-lead",
    name: "Purchased Web Lead → Funded",
    tagline: "You bought a form-fill with full qual data. Verify it fast — these decay by the day.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission · lead cost $1–$3 (fresher = pricier)",
    entry: "Bulk CSV import → deal at New (warm). Arrives WITH revenue, TIB, FICO, funding request in the qual snapshot.",
    workFrom: {
      screen: "Open the deal — the qual they submitted is already on it; you verify, not re-collect",
      route: "/admin/deals",
      appNote:
        "This merchant filled a funding form (on a site or social campaign) and you bought it. The deal is already on the board at New with everything they told the form — revenue, time in business, FICO, funding request — sitting in the deal's qual snapshot. Your job is speed + verification, not a cold pitch: they raised their hand, so confirm the numbers and move to the app. Fresh leads (1–7 days) convert far better than 30-day ones, so the board sorts them fresh-first.",
    },
    steps: [
      {
        n: 1,
        title: "Call fast — they asked for this (< 5 min fresh)",
        stageKey: "new",
        automation: "MCA 01 — Speed to Lead",
        sla: "< 5 min (1–7 day leads) · < 1 hr (older)",
        tone: "speed",
        do: [
          "Open the deal (Admin → Deals, sorted fresh-first). Read the qual snapshot BEFORE you dial — you already know their revenue, TIB, FICO, and what they want.",
          "Confirm you're the assigned closer + set the Campaign for ROI.",
          "Call now. They submitted a form requesting funding — reference it so you're a callback, not a cold call.",
        ],
        route: { to: "/admin/deals", label: "Admin → Deals → open the fresh lead" },
        say: "Hi [First Name], [Closer] from Momentum Funding — you requested about [amount] in working capital for [Business Name]. I've got your info in front of me, just calling to get you options. Good time?",
        note: "Every day a web lead ages, contact + close rates drop. Fresh ones are the priority in your queue.",
      },
      {
        n: 2,
        title: "VERIFY their numbers (don't re-interrogate)",
        stageKey: "contacted",
        do: [
          "You already have revenue / TIB / FICO / funding request from the form — CONFIRM each, don't re-ask cold. 'I show about $Xk/mo and roughly N months in business — still accurate?'",
          "Correct anything that changed; log it on the fields below. Move Status → Contacted.",
        ],
        say: "I've got you at roughly [revenue]/month, about [time in business] in business, looking for [amount]. Is that all still right? Anything changed?",
        collect: ["Confirm revenue", "Confirm time in business", "Confirm amount + use", "Confirm existing advances (≥2 → VCF)"],
        fields: MCA_QUALIFY_FIELDS,
        explain: APPROVAL_SIZING_EXPLAIN,
        tone: "branch",
      },
      {
        n: 3,
        title: "Verified → Qualifying + send the app",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "Numbers check out → Status → Qualifying and send the application same call (< 24h hard).",
          "Set expectations: the application to finish and e-sign, then their last 4 months of business bank statements.",
        ],
        say: "Everything lines up. Two minutes and I'll email your application with what you've told me already filled in — you finish anything that's still missing and sign.",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────────────────── AGED LIVE TRANSFER ───────────────────────────────────────────
  {
    id: "aged-transfer",
    name: "Aged Live Transfer → Funded",
    tagline: "Fully qualified once — but 1–4 months ago. Re-warm and re-confirm; things change.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission · lead cost $3–$5 (by age)",
    entry: "Bulk CSV import → deal at New (warmer). Arrives with the FULL prior live-transfer qualification + the date it was taken.",
    workFrom: {
      screen: "Open the deal — the prior qualification is on it, but treat it as a starting point, not gospel",
      route: "/admin/deals",
      appNote:
        "This merchant was qualified on a live transfer 30–120 days ago; you bought the qual data without the live call. The deal is on the board at New with that prior qualification in the snapshot — but it's MONTHS old. Revenue, positions, and appetite may have moved, so your first job is to re-warm ('we spoke a while back') and RE-CONFIRM before you invest. Warmer than a web lead (they were fully qualified once) but staler than fresh.",
    },
    steps: [
      {
        n: 1,
        title: "Re-engage — 'we connected a while back' (< 30 min)",
        stageKey: "new",
        sla: "< 30 min, same day",
        tone: "speed",
        do: [
          "Open the deal. Note the qualified-date in the snapshot — that's how long ago they were vetted.",
          "Set the Campaign for ROI; confirm you're the closer.",
          "Call with a re-engagement open — they DID look for funding before, so it's a warm reconnect.",
        ],
        route: { to: "/admin/deals", label: "Admin → Deals → open the aged transfer" },
        say: "Hi [First Name], [Closer] with Momentum Funding — we connected a little while back about working capital for [Business Name]. Circling back because programs have improved. Still looking for funding?",
      },
      {
        n: 2,
        title: "RE-CONFIRM the qual (it's months old)",
        stageKey: "contacted",
        do: [
          "Do NOT assume the old numbers hold. Re-verify revenue, positions, and amount — a lot changes in 1–4 months.",
          "Update the fields below with today's reality. Move Status → Contacted.",
          "Watch for NEW positions taken since — could flip them to a VCF (debt relief) candidate.",
        ],
        say: "Last time you were around [revenue]/month looking for [amount]. Where are things today — revenue still there? Taken on any new advances since we spoke?",
        collect: ["Re-confirm revenue", "Re-confirm time in business", "Re-confirm amount + use", "NEW positions since? (≥2 → VCF)"],
        fields: MCA_QUALIFY_FIELDS,
        explain: APPROVAL_SIZING_EXPLAIN,
        tone: "branch",
      },
      {
        n: 3,
        title: "Re-confirmed → Qualifying + send the app",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "Still qualifies on today's numbers → Status → Qualifying and send the app.",
          "Set expectations: the application to finish and e-sign, then their last 4 months of business bank statements.",
        ],
        say: "Perfect — that still lines up. Two minutes and I'll email your application with what you've told me already filled in — you finish anything that's still missing and sign.",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────────── REAL-TIME / APPOINTMENT (hot) ───────────────────────────────────
  {
    id: "realtime",
    name: "Real-Time Lead → Funded",
    tagline: "Synergy emailed it in — nobody is on the phone. Email inside 5 minutes, call when THEY said to.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission · lead cost $10–$20",
    entry: "Synergy emails the lead to sales@ → auto-parsed into a deal at New (HOT) with a 5-minute EMAIL countdown.",
    workFrom: {
      screen: "Open the deal from the top of My Day — the countdown is running",
      route: "/admin/playbooks",
      appNote:
        "This is NOT a live transfer. Nobody is being handed to you on the phone — Synergy pre-qualified this merchant and emailed the lead in. The system parsed it into a deal at New, pinned it to the TOP of your My Day, and dropped their full qual (revenue, FICO, funding request, existing balances) into the snapshot. Two things are true at once and you must do BOTH: speed-to-lead is what we pay for (touch them inside 5 minutes), AND the merchant told us the best time to reach them. Those conflict — so the 5-minute touch is an EMAIL, and the phone call goes at the time they asked for.",
    },
    steps: [
      {
        n: 1,
        title: "EMAIL them inside 5 minutes — then call at THEIR time",
        stageKey: "new",
        automation: "MCA 01 — Speed to Lead",
        sla: "Email out < 5 minutes · call at the merchant's stated best time",
        tone: "speed",
        smsSend: true, // written first-touch confirming their stated call time — a sendable text, not a spoken opener
        do: [
          "Send the intro email NOW — by hand, from the deal's Comms tab. Five minutes is the window, and an email never ambushes anyone.",
          "Then look at 'They asked to be called at …' on the My Day card. That is the merchant's OWN answer to Synergy. Call THEN.",
          "Do not cold-dial a merchant at 9am who asked for 4pm just to beat a stopwatch — you burn a lead we paid for to satisfy a metric.",
          "If they said 'anytime', or their stated window is open right now, call immediately as well as emailing. Best of both.",
          "No answer at their stated time? Redial +15m → +1h → next business day before letting it fall to nurture.",
        ],
        route: { to: "/admin/deals", label: "Open the hot deal (top of My Day)" },
        say: "Hi [First Name] — [Closer] with Momentum Funding. You just spoke with our team about working capital for [Business Name]. I've got your details and I'm pulling your options now. You mentioned [best time] is best to reach you — I'll call then. If you'd rather talk sooner, just reply to this and I'll ring you right away.",
        note: "The 5-minute clock on the card is an EMAIL clock, not a call clock. Live transfers are the ones where someone is actually on the line — those have no countdown at all, because the call IS the event.",
      },
      {
        n: 2,
        title: "Verify Synergy's pre-qual (don't re-interrogate)",
        stageKey: "contacted",
        do: [
          "Synergy already vetted revenue / FICO / funding request / existing balances — it's in the snapshot. CONFIRM, don't re-run a full cold qualify.",
          "Quick verify + update the fields below, then Status → Contacted.",
        ],
        say: "I've got your details in front of me — about [revenue]/month, looking for [amount] for [use]. Just confirming that's all accurate before I pull your options.",
        collect: ["Confirm revenue", "Confirm TIB", "Confirm amount + use", "Confirm existing positions (≥2 → VCF)"],
        fields: MCA_QUALIFY_FIELDS,
        explain: APPROVAL_SIZING_EXPLAIN,
        tone: "branch",
      },
      {
        n: 3,
        title: "Confirmed → Qualifying + send the app (same call)",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "Everything checks → Status → Qualifying and send the app on THIS call while they're hot.",
          "Set expectations: the application to finish and e-sign, then their last 4 months of business bank statements.",
        ],
        say: "That all lines up. Stay with me two minutes — I'll email your application right now with what you've told me already filled in; you finish anything that's still missing and sign.",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────────────────── COLD EMAIL (Instantly) ───────────────────────────────────────────
  {
    id: "cold-email",
    name: "Cold Campaign Reply → Funded",
    tagline: "Someone replied to our cold email campaign. They raised a hand — re-engage warm.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission · list cost $0.01–$0.05/record, emailed at scale",
    entry: "We buy a cold list (Aged/UCC/Trigger) → load it into Instantly → email it → an interested REPLY comes back (garbage filtered) → deal at New (cool).",
    workFrom: {
      screen: "Open the deal — read what they replied to, then re-engage on that thread/offer",
      route: "/admin/deals",
      appNote:
        "This is the ONLY cold path, and it's email-only — nobody dials a cold list. We bought a list (Aged/UCC/Trigger) from Synergy, loaded it into Instantly, and emailed it; this person REPLIED with interest. The system filtered out the 'remove me' / junk, classified this as interested, created a deal at New (cool), tagged with the campaign, and auto-stopped their sequence. They are NOT pre-qualified — they answered an email, not a phone screen. So: reference the specific offer they replied to, then qualify from scratch.",
    },
    steps: [
      {
        n: 1,
        title: "Re-engage the reply (< 15 min — they're at their desk)",
        stageKey: "new",
        automation: "MCA 01 — Speed to Lead",
        sla: "First contact < 15 min of the reply",
        tone: "speed",
        do: [
          "Open the deal; read the campaign tag + their reply so you reference the exact offer they responded to.",
          "They just emailed from their desk — reply/call fast while it's top of mind. Set the Campaign for ROI.",
          "Reply on the same thread or call; either way, be a human following up on THEIR message.",
        ],
        route: { to: "/admin/deals", label: "Admin → Deals → open the cold-email lead" },
        say: "Hi [First Name], [Closer] from Momentum Funding — thanks for replying about [campaign offer]. Happy to walk you through it. Are you the owner of [Business Name], and do you have a couple minutes?",
      },
      {
        n: 2,
        title: "Qualify fresh (they're a cold prospect)",
        stageKey: "contacted",
        do: [
          "They replied to an email — you know nothing yet. Run the full BANT-F, type answers into the fields below.",
          "Move Status → Contacted.",
        ],
        say: "So I can point you at the right option — how long in business, roughly what's monthly revenue, how much are you looking for, and are you making payments on any existing advances?",
        collect: ["6+ months in business", "$15K+/mo revenue", "Amount + use of funds", "Existing advances (≥2 → VCF)"],
        fields: MCA_QUALIFY_FIELDS,
        explain: APPROVAL_SIZING_EXPLAIN,
        tone: "branch",
      },
      {
        n: 3,
        title: "Qualifies → Qualifying + send the app",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "Passed BANT-F → Status → Qualifying and send the application (< 24h).",
          "Set expectations: the application to finish and e-sign, then their last 4 months of business bank statements.",
        ],
        say: "Great — that lines up. Give me two minutes and I'll email your application with what you've told me already filled in; you finish anything that's still missing and sign.",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────── COLD DIAL (UCC / list data) ───────────────────────────────
  {
    id: "cold-dial",
    name: "Cold Dial (UCC / List)",
    tagline: "Public filing data — the merchant has never spoken to us. Earn the first sixty seconds, then qualify from scratch.",
    pipeline: "mca",
    revenue: "≈ $4,000 avg commission · list cost ≈ $0–$0.05/record (UCC data is free government record)",
    entry: "UCC / trigger list load → deal at New (COLD). The merchant did not call us, did not fill out a form, and is not expecting us.",
    workFrom: {
      screen: "THIS page — dial from the New-Lead pipeline, then work the merchant right here",
      route: "/admin/playbooks",
      appNote:
        "This is the setters' main book. The merchant came from a PUBLIC UCC FILING — when a business takes funding, a notice gets filed with the state, and that's the whole reason we have their name. The load already mapped their address and, when the filing named a funder, their existing positions onto this deal. What it did NOT give you: any dollar amount, balance, or proof the position is still open — UCC filings carry no numbers, ever. So: the record tells you they've taken funding before, and nothing else. You qualify everything from scratch on the call, and you never tell them they asked us to call.",
    },
    steps: [
      {
        n: 1,
        title: "Before you dial — know what you actually know",
        stageKey: "new",
        do: [
          "Read the bar above first. The address and the Existing MCA positions card are prefilled from the UCC filing — that's your entire edge on this call.",
          "Know the limits of it: the filing shows a funder was granted a position. It does NOT show the amount, the balance, or whether it's still open. Never state or imply a number you don't have.",
          "Check the Source chip. UCC / Trigger = you have filing data. Unknown / GHL = you have nothing, so use the neutral opener in step 2.",
          "Confirm you're the assigned closer and set the Campaign so this dial counts toward ROI.",
          "DNC: if the record is flagged Do-Not-Call, do not dial it. Move to the next one.",
        ],
        route: { to: "/admin/playbooks", label: "Work the merchant on this page" },
        note: "This merchant did not request a call, has never heard of us, and owes us nothing. Every line below is written so you never have to pretend otherwise — the moment a script claims they contacted us, it stops being a bad opener and becomes a compliance problem on a recorded line.",
      },
      {
        n: 2,
        title: "Dial — the honest cold open (60 seconds)",
        stageKey: "contacted",
        automation: "MCA 02 — No Answer Nurture (fires if they go dark)",
        sla: "3 attempts across different day-parts before it drops to nurture",
        tone: "speed",
        do: [
          "Read the opener below. Never say “you requested”, “you applied”, “you filled out a form”, or “thanks for replying” — none of it is true here.",
          "Use the FILING line only when this deal actually carries UCC data. No filing data (Source = Unknown / GHL)? Use the neutral variant and let them tell you how they got here.",
          "Aged- or trigger-list lead instead? The Opening script card above auto-selects that variant — read it from there.",
          "Reached them → save this step to move Status → Contacted, and log what happened in the Activity tab.",
          "No answer → log the attempt. MCA 02 picks up the nurture; redial at a different hour of the day, not the same one.",
        ],
        say:
          "UCC / filing lead — you know a position was filed:\n" +
          `“${uccColdOpener("[First Name]", "[Business Name]", "[Closer]")}”\n\n` +
          "Unknown origin — no filing data. Assert nothing, ask instead:\n" +
          `“${neutralColdOpener("[First Name]", "[Business Name]", "[Closer]")}”`,
        howto: {
          title: "“Where did you get my information?” — answer it straight",
          steps: [
            "“UCC filings are public record. When a business takes funding, a notice gets filed with the state — that's public, and that's how your name came up.”",
            "“I don't have your balance or your payment; the filing doesn't show any of that. That's exactly why I'm asking you.”",
            "“Not interested” / “stop calling” → “Understood, I'll take you off the list.” Then set the DND toggle on this deal and move on. Do not re-dial.",
          ],
          warn: "Never name the funder from the filing and never guess an amount. You'd be quoting a document that doesn't contain the numbers, and the moment you're wrong the call is over.",
        },
      },
      {
        n: 3,
        title: "Qualify from scratch (BANT-F) — positions is the branch",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        explain: [{
          label: "What's BANT-F?",
          intro: "They filled out nothing, so you know nothing. Run all 5 before you invest the pitch:",
          rows: [
            ["B — Budget", "Can they support payments?", "“Roughly what are the monthly deposits?” ($15K+ min)"],
            ["A — Authority", "Talking to the decision-maker?", "“Are you the owner?”"],
            ["N — Need", "What's the money actually for?", "“How much would actually move the needle, and what for?”"],
            ["T — Timeline", "How urgent is it?", "“How soon do you need it?”"],
            ["F — Fundability", "Can a funder approve them?", "6+ months in business · industry not prohibited · HOW MANY open positions (≥2 → route to VCF)"],
          ],
        }, APPROVAL_SIZING_EXPLAIN],
        do: [
          "Run the full BANT-F conversationally and type each answer into the fields below as they say it.",
          "POSITIONS IS THE BRANCH THAT MATTERS HERE: this merchant is on the list precisely BECAUSE they've taken funding. 1 open position is normal and fundable. 2+ open, or they describe daily debits they can't carry, → tag route-to-vcf on the deal and switch to the VCF playbook.",
          "Correct the Existing MCA positions card above with what they actually tell you — the UCC-seeded version is a guess about the past, their answer is the present.",
          "Saving this step moves Status → Qualifying.",
        ],
        say: "Let me ask you a handful of quick questions so I'm not wasting your time. How long has the business been running? Roughly what are the monthly deposits? How much capital are you actually looking for, and what's it for? And how many advances are you carrying right now — is anybody pulling daily or weekly?",
        collect: [
          "Time in business (6+ months)",
          "Monthly revenue ($15K+ min, $20K+ preferred)",
          "Amount needed + use of funds",
          "Industry (no cannabis / adult / firearms / nonprofit)",
          "OPEN positions right now (≥2 → route to VCF)",
        ],
        fields: MCA_QUALIFY_FIELDS,
        tone: "branch",
        note: "Under 6 months or under $15K/mo → exit politely and tag soft-no (it routes to nurture). A cold dial that qualifies is worth exactly as much as a website lead that qualifies — from step 4 on, this is the same close as every other MCA.",
      },
      ...MCA_CLOSE_STEPS,
    ],
  },

  // ─────────────────────────────────────────── VCF DEBT RELIEF ───────────────────────────────────────────
  {
    id: "vcf",
    name: "VCF Debt Relief",
    tagline: "A merchant drowning in daily MCA payments. White-label debt restructuring (no new loan).",
    pipeline: "vcf",
    revenue: "Commission DISPUTED — 7% of restructured debt per Partner Agreement §3, 3% per VCF's principal on 2026-10-21. Paid monthly, ~the 15th, on what the merchant cleared the prior month",
    entry: "Inbound at /debt-relief, OR own-book outreach to declined / stacked / struggling merchants",
    workFrom: {
      screen: "The VCF deal record (or create one from the customer)",
      route: "/admin/deals",
      appNote:
        "Work from the deal page: log the consult in the Activity tab, record positions/balances/daily debit on the VCF fields, and advance the status. Inbound merchants from /debt-relief arrive as VCF deals automatically; for own-book outreach, create the deal from the customer in Admin → Customers. The merchant uploads their agreements + statements via the secure link you email.",
    },
    steps: [
      {
        n: 1,
        title: "Identify the distressed merchant",
        stageKey: "new_distressed",
        automation: "VCF 01 — New Lead (Distressed)",
        do: [
          "Best source is your own book: Admin → Customers (/admin/customers) — filter for declined MCA applicants and funded merchants who are stacked or went cold.",
          "Inbound: merchants from the /debt-relief form land as VCF deals at stage New Lead.",
          "Open the deal (/admin/deals/:id), confirm deal type is VCF, and tag the Campaign/source.",
        ],
        route: { to: "/admin/customers", label: "Admin → Customers" },
        note: "Warm, zero-cost, highest-converting VCF channel. Never name 'Value Capital Funding' — it's white-label.",
      },
      {
        n: 2,
        title: "Outreach call",
        stageKey: "hardship_consult",
        automation: "VCF 02 — Hardship Consultation",
        do: [
          "Call, or email first to book a time. Open with empathy, not a pitch.",
          "On the deal page move Status → Hardship Review and log the call in the Activity tab.",
        ],
        say: "Hey [First Name], it's [Closer] from Momentum — we spoke a while back about working capital. I'm not calling to sell an advance. A lot of folks who got a 'no' are already carrying advances eating their cash flow, and I now help owners get those payments DOWN. Are you making any daily or weekly payments on advances right now?",
      },
      {
        n: 3,
        title: "Qualify (5 questions)",
        stageKey: "hardship_consult",
        do: [
          "Get the stacking picture. Qualified = $50K+ total MCA/business debt, multiple positions or clear hardship, decision-maker.",
          "Record the numbers on the deal's VCF fields (active positions, total balance, daily debit, current funders, hardship reason).",
        ],
        say: "How many advances/positions are you carrying? … Total balance across all of them? … Combined daily or weekly payment? … Who are the funders? … What's making it hardest right now — slow season, a big debit, payroll?",
        collect: ["# of positions", "Total balance ($50K+ qualifies)", "Combined daily/weekly debit", "Funder names", "Hardship reason"],
        fields: VCF_QUALIFY_FIELDS,
        tone: "branch",
      },
      {
        n: 4,
        title: "Collect the positions",
        stageKey: "positions_analysis",
        automation: "VCF 03 — Positions & Balances Analysis",
        sla: "Chase 14 days by email",
        smsSend: true, // secure upload link + document/statements request — text-appropriate
        do: [
          "Email the secure upload link. Collect every current MCA agreement + 2–3 months of statements showing the debits.",
          "Track what's in via the deal's Documents tab / Admin → Doc Review; move Status → Positions Analysis. Tally every position, balance, and daily/weekly debit.",
          "Get a DAY out of them for the statements and type it into “Statements promised by” below — a distressed merchant is the most likely to go quiet, and that date is what My Day chases on.",
        ],
        collect: ["Every current MCA agreement", "2–3 months bank statements showing the debits", "Hardship note (optional)"],
        fields: [
          { key: "stips_promised_by", label: "Statements promised by", kind: "date", target: "deal", column: "stips_promised_by", hint: "The day THEY committed to. If it passes with no statements, My Day surfaces this deal as an overdue chase." },
        ],
        say: "I'll email you a secure link right now to upload your last few statements and advance agreements. A specialist will call within 24 hours with your plan. What's the best email for that link? … And when can you get those statements back to me? Can I count on [day]?",
        route: { to: "/admin/documents", label: "Admin → Doc Review" },
      },
      {
        n: 5,
        title: "The pitch",
        stageKey: "strategy_proposal",
        automation: "VCF 04 — Strategy & Proposal",
        do: [
          "Explain simply: attorney-led team renegotiates existing advances → one lower payment (often 50–75% less). Optional FDIC bank loan refi. No upfront fees.",
          "On the deal page move Status → Strategy once they agree to see a plan.",
        ],
        say: "You're a strong fit. An attorney-led team renegotiates what you owe with your funders, so instead of crushing daily debits you get one manageable payment — many clients see it drop 50 to 75%. No upfront fees, free review, no obligation. I just need a few documents to build your custom plan, usually within 24 hours. Want me to start today?",
      },
      {
        n: 6,
        title: "Handle objections",
        do: [
          "Is this a loan? → No, the main program reduces what you owe; nothing's added unless it lowers your payment.",
          "What's the cost? → No upfront out-of-pocket fees.",
          "Credit impact? → Often no negative impact; the specialist explains your case.",
          "Is it legit? → Attorney-led, 30+ yrs, $100M+ restructured, free review, decide at the end.",
        ],
      },
      {
        n: 7,
        title: "Send the engagement agreement",
        stageKey: "agreement_sent",
        automation: "VCF 05 — Agreement Sent",
        do: [
          "Send the engagement agreement for e-signature; reminders email at +4h / Day 1 / Day 2.",
          "Clicking below moves Status → Agreement Sent and fires the e-sign automation — the merchant gets the agreement to sign.",
        ],
        route: { to: "/admin/deals", label: "Send the agreement (moves to Agreement Sent)" },
        note: "Nothing goes to the VCF partner until the engagement is signed.",
      },
      {
        n: 8,
        title: "Submit to VCF",
        stageKey: "submitted_to_vcf",
        automation: "VCF 06 — Submitted to VCF",
        do: [
          "Once the engagement is signed, submit the file to the VCF partner and move Status → Submitted to VCF.",
          "The attorney team does all closing — you just refer.",
        ],
        route: { to: "/admin/deals", label: "Advance the VCF deal" },
        note: "All closings are done-for-you by the attorney-led team. Your job ends at a clean submission.",
      },
      {
        n: 9,
        title: "Restructured → servicing",
        stageKey: "restructure_executed",
        automation: "VCF 07 — Restructure Executed · VCF 08 — Servicing & Monitoring",
        tone: "win",
        smsSend: true, // congrats + referral ask — text-appropriate
        do: [
          "When VCF confirms execution, move Status → Restructured. The congrats + review + referral-ask email fires.",
          "Move to Servicing for ongoing check-ins; watch for when they're healthy enough for new funding.",
        ],
        say: "[First Name], your positions are restructured and your payment is way down. When cash flow is healthy again, I'm here to help you grow. Know any owners in the same spot? I can help them too.",
        note: "We are paid monthly, around the 15th, on the payments the merchant actually cleared the month before — Ferne Kornfeld, 2026-10-21. A merchant who drops out stops our money, so keep the relationship warm.",
      },
    ],
  },

  // ─────────────────────────────────────────── RENEWAL → SECOND ADVANCE ───────────────────────────────────────────
  {
    id: "renewal",
    name: "Renewal → Second Advance",
    tagline: "A funded merchant is paying down. Turn their track record into a second advance — the cheapest deal you'll ever close.",
    pipeline: "mca",
    revenue: "6 points on renewal · ≈ $3,000 avg per renewal · 45–60% of funded merchants take one",
    entry: "From Admin → Renewals (/admin/renewals): the MCA 12 automation fires renewal emails at 40%, 60%, 75%, and 100% paydown. Every merchant on that board is already warmed — you're following up, not cold-calling.",
    workFrom: {
      screen: "The Renewals board — pick a merchant, then create their renewal deal",
      route: "/admin/renewals",
      appNote:
        "Start on Admin → Renewals (/admin/renewals): it lists funded merchants by paydown %, and MCA 12 has already emailed them at their trigger. Work the hottest first (75%+). When they say yes, create a NEW deal for that customer with the Renewal box checked (is_renewal = true) — that's what makes it commission at 6 points instead of 8. From there it's the same deal page as any MCA, just lighter: the incumbent funder already holds their history.",
    },
    steps: [
      {
        n: 1,
        title: "Spot the trigger — work the board hottest-first",
        stageKey: "new",
        automation: "MCA 12 — Renewal Triggers (fires at 40 / 60 / 75 / 100% paydown)",
        sla: "Same day the trigger fires",
        tone: "speed",
        do: [
          "Open Admin → Renewals (/admin/renewals). It lists every funded merchant with their live paydown %; the ones at a trigger are flagged.",
          "Call order: 75%+ paid down = HOTTEST (best terms, most eager) → then 100% (advance nearly done) → then 60% → then 40% (earliest, softest ask).",
          "MCA 12 already emailed them at their trigger, so open with that: they've SEEN the 'you may qualify for more' note. You're the follow-up, not a surprise.",
          "When they're interested, create the renewal deal: New deal on their customer with the Renewal box checked (is_renewal = true). Everything downstream keys off that flag.",
        ],
        route: { to: "/admin/renewals", label: "Admin → Renewals" },
        note: "Renewals are the cheapest deals you'll ever fund — no lead cost, no cold call, a merchant who already trusts you and has a funder who already knows them. 45–60% take one. This is the highest-margin motion in the whole business.",
      },
      {
        n: 2,
        title: "The renewal call — match the pitch to their trigger",
        stageKey: "contacted",
        automation: "MCA 12 — Renewal Triggers",
        sla: "65%+ contact rate on your own funded book",
        explain: RENEWAL_NET_EXPLAIN,
        do: [
          "Open the deal (/admin/deals/:id) and move Status → Contacted once you reach them; log the call in the Activity tab.",
          "Use the script for THEIR paydown tier (below) — the ask is different at 40% vs. 100%.",
          "Quote the NET, not the gross. The renewal pays off their remaining balance first; say the number that actually hits their account (see 'How renewals size' above).",
        ],
        say:
          "40% paid down: “[First Name], you're about 40% through your advance and paying like clockwork — that track record means you may already qualify for additional capital. Want me to run the numbers?”\n" +
          "60% paid down: “You're more than halfway paid down, so I can put a renewal offer together right now. It pays off what's left and puts fresh capital on top — want to see the net?”\n" +
          "75% paid down: “This is the best window you'll get — you're 75% paid down, which unlocks our most favorable renewal terms. Let's lock it in before the balance runs off.”\n" +
          "100% paid down: “You've paid this one off in full — congratulations. You've earned the strongest terms we offer. Ready for the next round?”",
        note: "Incumbent funder usually beats new paper on a renewal — faster approval, better terms, because they own the payment history. Frame it as a reward for good repayment, never as 'more debt'.",
      },
      {
        n: 3,
        title: "Re-qualify light — only what changed",
        stageKey: "qualifying",
        automation: "MCA 03 — Qualifying",
        do: [
          "You already know this merchant — do NOT re-run the full BANT-F. Confirm just three things: current monthly revenue, current balance / paydown, and any NEW positions taken since you funded them.",
          "On the deal page move Status → Qualifying and update the numbers on the Customer record (/admin/customers/:id).",
          "CHECK FOR NEW STACKING: if they've taken on 2+ new advances since your deal, the renewal may not clear — size down or, if they're underwater, switch to the VCF playbook.",
        ],
        say: "Just need to refresh a couple numbers since we funded you. Roughly what's monthly revenue running now? And have you taken any other advances since ours — anybody else pulling daily or weekly?",
        collect: [
          "Current monthly revenue (has it grown?)",
          "Current balance / paydown % (confirm against the Renewals board)",
          "Any NEW positions since funding (≥2 new → size down or route to VCF)",
        ],
        fields: [
          { key: "monthly_revenue", label: "Current monthly revenue ($)", kind: "money", target: "customer", column: "monthly_revenue", placeholder: "28000" },
          { key: "amount_requested", label: "Renewal amount requested ($)", kind: "money", target: "deal", column: "amount_requested", placeholder: "60000", hint: "Gross approval target — the net after payoff is what you quote the merchant." },
        ],
        tone: "branch",
        note: "Minimal friction — this is a returning customer, not a fresh lead. The whole point of a renewal is that it's fast.",
      },
      {
        n: 4,
        title: "Docs light — usually 1–2 recent months",
        stageKey: "bank_statements",
        automation: "MCA 06 — Bank Statements (one email + one reminder after 2 days)",
        sla: "Short chase — most of the file already exists",
        tone: "leak",
        smsSend: true, // stips request + secure upload link — text-appropriate
        cta: "Send the upload link (moves to Bank Statements)",
        do: [
          "The incumbent funder already has the original application and history, so a renewal typically needs just the 1–2 MOST RECENT months of statements to show current activity — not a fresh 4-month package.",
          "Send the secure 'Bank Statements & Documents Upload' link (same link as a new deal); move Status → Bank Statements as they arrive.",
          "Review what's in via Admin → Doc Review (/admin/documents). MCA 06 sends one email and one reminder two days later; anything still missing after that is yours to chase — but there's far less to chase here.",
          "Pin them to a day for the statements and type it into “Statements promised by” below — even on an easy renewal, an open-ended “I'll get to it” is how a 48-hour deal turns into a 2-week deal.",
        ],
        collect: ["Last 1–2 months bank statements (upload)", "Updated voided check ONLY if their bank changed"],
        fields: [
          { key: "stips_promised_by", label: "Statements promised by", kind: "date", target: "deal", column: "stips_promised_by", hint: "The day THEY committed to. If it passes with no statements, My Day surfaces this deal as an overdue chase." },
        ],
        say: "Almost nothing to gather since you're already in our system — just your last month or two of statements so the funder sees current activity. I'll email you the secure link; upload takes about a minute. When can you get those over to me? … Great, I'll put you down for [day] — can I count on that?",
        route: { to: "/admin/documents", label: "Admin → Doc Review" },
        note: "Way less friction than a new deal — the funder already holds the original file. Don't over-ask; requesting a full 4-month package on a renewal is the #1 way to stall an easy deal.",
        // The one-application process has ONE statements rule and no renewal
        // exception: submit-to-funders refuses any deal — renewals included —
        // without 4 months (_shared/submitGates.ts, STATEMENT_MONTHS_REQUIRED).
        // So the "1–2 recent months" advice above is legacy-only; here the text
        // matches the gate that is live.
        universal: {
          title: "Statements — the 4 most recent months",
          sla: "No statements, no submission — renewals included",
          do: [
            "A renewal needs the same statements as any other deal: the 4 MOST RECENT months of business bank statements. Submit refuses without them — there is no renewal exception.",
            "Send the secure 'Bank Statements & Documents Upload' link (same link as a new deal); move Status → Bank Statements as they arrive.",
            "Review what's in via Admin → Doc Review (/admin/documents). MCA 06 sends one email and one reminder two days later; anything still missing after that is yours to chase.",
            "Pin them to a day for the statements and type it into “Statements promised by” below — even on an easy renewal, an open-ended “I'll get to it” is how a 48-hour deal turns into a 2-week deal.",
          ],
          collect: ["Last 4 months bank statements (upload)", "Updated voided check ONLY if their bank changed"],
          say: "Not much to gather since you're already in our system — just your last 4 months of business bank statements so the funder sees current activity. I'll email you the secure link; upload takes about a minute. When can you get those over to me? … Great, I'll put you down for [day] — can I count on that?",
          note: "Less friction than a new deal — the funder already holds the original file — but the statements rule is the same on every deal: 4 months, or Submit refuses.",
        },
      },
      {
        n: 5,
        title: "Submit — incumbent funder FIRST",
        stageKey: "submitted_to_funder",
        automation: "Submit to funders (in-app — submit-to-funders; not a GoHighLevel workflow)",
        sla: "Incumbent usually responds fastest",
        do: [
          "Open the deal → Submissions tab. Submit to the INCUMBENT funder first — the one who holds the current advance. They know the payment history, approve fastest, and usually give the best renewal terms.",
          "Only go wide (3–5 funders, like a new deal) if the incumbent's offer is weak or they pass.",
          "When offers land, compare on NET dollars to the merchant, not gross approval — a bigger gross with a bigger payoff can net LESS. Present the net side-by-side.",
        ],
        route: { to: "/admin/deals", label: "Deal → Submissions tab" },
        say: "Good news — I'm putting your renewal in front of your current funder first since they already know your history, which usually means the fastest yes and the best terms. I'll have numbers back to you within a day.",
        note: "Net-funding math matters most here: new advance − remaining balance = what the merchant actually receives. When you compare two offers, rank them by that net number, and that's the only number you quote.",
        universal: {
          do: [
            "Open the deal → Submissions tab. Submit to the INCUMBENT funder first — the one who holds the current advance. They know the payment history, approve fastest, and usually give the best renewal terms.",
            "Submit checks the file first, on renewals too: 4 months of business bank statements (from the newest underwriting run) and a full Product Fit result. Neither can be overridden; if Product Fit says nothing fits, it takes a named admin's override with a reason.",
            "Only go wide (3–5 funders, like a new deal) if the incumbent's offer is weak or they pass.",
            "When offers land, compare on NET dollars to the merchant, not gross approval — a bigger gross with a bigger payoff can net LESS. Present the net side-by-side.",
          ],
        },
      },
      {
        n: 6,
        title: "Fund → restart the clock",
        stageKey: "funded",
        automation: "MCA 11 — Funded → Renewal",
        tone: "win",
        smsSend: true, // renewal congrats + repeat referral ask — text-appropriate
        do: [
          "When the funder confirms the deposit, move Status → Funded. Commission auto-calculates at 6 points × the renewal split (see Admin → Commissions) — because this deal is flagged is_renewal.",
          "The Day-1 congrats + Google review + referral-ask email fires automatically — ask for the referral AGAIN; repeat renewers are your best referral source.",
          "Renewal triggers re-arm automatically off the NEW deal's paydown %. This same merchant reappears on Admin → Renewals for the next round — the flywheel just keeps turning.",
        ],
        fields: [
          { key: "amount_funded", label: "Amount funded — gross ($)", kind: "money", target: "deal", column: "amount_funded", placeholder: "60000", hint: "Gross funded amount. Saving this + marking Funded auto-creates the 6-point renewal commission." },
        ],
        route: { to: "/admin/renewals", label: "Admin → Renewals" },
        say: "Done, [First Name]! Your renewal funded and the net is in your account. Same deal as before — send any owner who needs capital my way and there's a $100 gift card in it for you on every one that funds.",
        note: "Renewal commission is 6 points (≈ $3,000 on $50K) at the renewal split — lower gross than a new deal, but near-zero acquisition cost makes it the highest-margin dollar you earn. And it re-arms itself: fund it, and the next renewal is already scheduled.",
      },
    ],
  },
];

export const getPlaybook = (id: string) => PLAYBOOKS.find((p) => p.id === id);

// ─────────────────────────── WHICH PROCESS IS LIVE ───────────────────────────
/**
 * A playbook's steps as the team should read them in `mode`.
 *
 *   legacy            exactly the steps written above: `universalOnly` steps are
 *                     left out, `universal` blocks are ignored. Every other step
 *                     is returned as the SAME object, so legacy is unchanged.
 *   both / universal  `universalOnly` steps are in, and each step's `universal`
 *                     block replaces the fields it names.
 *   checking / unreadable   the same as universal. The team has cut over, so a
 *                     setting that could not be read never puts the OLD steps
 *                     back on screen; the send controls beside the steps print
 *                     the could-not-read line (SendModeNote).
 *
 * A one-application-only step takes the number of the step it is written in
 * front of, and every later step moves up one — so no two steps share a number.
 * (The page keys a step's saved "collected" ticks by step number, so ticks made
 * on a later step in one process do not carry to the other.)
 */
export function stepsForMode(steps: PlaybookStep[], mode: SendModeView): PlaybookStep[] {
  if (mode === "legacy") {
    // Untouched: the same objects, the same numbers.
    return steps.some((s) => s.universalOnly) ? steps.filter((s) => !s.universalOnly) : steps;
  }
  let added = 0; // one-application-only steps seen so far — each pushes later numbers up by one
  return steps.map((s) => {
    const n = s.n + added;
    if (s.universalOnly) added += 1;
    if (!s.universal) return s.n === n ? s : { ...s, n };
    const merged: PlaybookStep = { ...s, ...s.universal, n };
    // A field the block sets to undefined is REMOVED, not left as an own key.
    for (const k of Object.keys(merged) as (keyof PlaybookStep)[]) if (merged[k] === undefined) delete merged[k];
    return merged;
  });
}

export function playbookForMode(pb: Playbook, mode: SendModeView): Playbook {
  const steps = stepsForMode(pb.steps, mode);
  return steps.length === pb.steps.length && steps.every((s, i) => s === pb.steps[i]) ? pb : { ...pb, steps };
}
