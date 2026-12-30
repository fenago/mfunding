// ─────────────────────────────────────────────────────────────────────────────
// The Momentum product lines — data, not markup
//
// Every product line is DATA so that each one renders through the same shell
// and the "mapping back" is uniform: for every funder slot you can see the
// lender row it points at, the documents the figures came from, whether we
// can submit today, what we get paid, and — the part that matters most —
// what we DO NOT know.
//
// Two rules this file obeys:
//
//  1. `gaps` is never empty where a gap exists. A product sheet that lists
//     only what we hold reads as complete, and a closer then quotes a figure
//     we never had. Missing credit-box fields are printed as missing.
//  2. Vocabulary is declared per line. An MCA is a purchase of future
//     receivables and the word "loan" must never attach to it; term loans and
//     lines of credit are credit and use ordinary lending language.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A portal we log into, as opposed to a route a file goes out on.
 * `unverified` means the URL came from a scrape of the funder's own site and
 * nobody here has opened it — it is shown, and labelled, rather than hidden,
 * because a closer who cannot find a login assumes none exists.
 */
import { BITTY_INDUSTRY_NOTICE, BITTY_PROHIBITED } from "@/components/admin/funder/bittyIndustries";

export type PortalRef = {
  url: string;
  label: string;
  note?: string;
  unverified?: boolean;
  /** A sign-up/onboarding form, not a login — shown as such in the quick links. */
  signup?: boolean;
};

/**
 * An application that goes with a funder for a product — so the right paper
 * goes out with the right product. Every link here was opened and confirmed on
 * 2026-12-06; anything that was not is marked `unverified`.
 *
 *  · ours          — OUR signable application (a GHL document template)
 *  · funder        — the funder's own application form (PDF or portal form)
 *  · merchant-link — the funder's application the MERCHANT fills in (our tracked link)
 *  · missing       — the application this pairing needs is not in our files (amber)
 *  · wrong         — the only application we have is the wrong paper for this product (red)
 *
 * Signed-URL storage links expire, so a funder PDF we hold links to the funder's
 * Documents tab in our app (or to the funder's own public copy, when one exists).
 */
export type AppLink = {
  label: string;
  /** Absent only on `missing` / `wrong`, where there is nothing correct to link to. */
  url?: string;
  kind: "ours" | "funder" | "merchant-link" | "missing" | "wrong";
  /** Which product this application is for — printed in the tooltip. */
  product?: string;
  /** Does the funder insist on this one, or will it take another? */
  required?: "required" | "accepted" | "not-used";
  note?: string;
  unverified?: boolean;
};

// Our signable applications are GHL document templates in the MFunding location.
// The editor URL pattern was read off VibeReach itself (Payments → Documents &
// Contracts → Templates → open a template) on 2026-12-06. The three below are the
// older MCA applications (04B / 04C / fillable), RETIRED as send paths on
// 2026-12-30 (the team sends one emailed application link from the Application
// button) and kept for reference only. As of 2026-12-06 our
// applications are "MCA V2" (advance lines) and "Loan V1" (credit lines) — both
// present in the location's proposals/templates API list (24 templates) 2026-12-06.
const GHL_TEMPLATE = (id: string) =>
  `https://app.vibereach.io/v2/location/t7NmVR4WCy927j4Zon4b/payments/proposals-estimates/templates/edit/${id}`;
export const OUR_MCA_TEMPLATES = {
  prefill: { label: "04B MCA PREFILL", url: GHL_TEMPLATE("6a4e84d34bbf13c4cb87ae44"), how: "pre-filled from the app, sent by workflow MCA 04B" },
  partial: { label: "04C MCA PARTIAL", url: GHL_TEMPLATE("6a5594fa268297575c2770d5"), how: "partly pre-filled, merchant completes the rest, sent by workflow MCA 04C" },
  fillable: { label: "MCA_Merchant_Funding_Application", url: GHL_TEMPLATE("6a457dd566f3ba043829e318"), how: "blank fillable, sent by workflow MCA 04" },
};
/**
 * Our LOAN application — VibeReach template "Loan V1". Lending language; covers
 * term loan, line of credit, equipment, SBA and asset-backed. Owner's ruling
 * 2026-12-06: treat it as wired to the app's Send button.
 */
export const OUR_LOAN_TEMPLATE = {
  label: "Loan V1",
  url: GHL_TEMPLATE("6b15a76a5356805ceb4a366b"),
  how: "our application for credit lines — lending language; never MCA paper on a credit file",
};
/** Our MCA application — VibeReach template "MCA V2", the advance-line sibling of Loan V1. */
export const OUR_MCA_V2_TEMPLATE = {
  label: "MCA V2",
  url: GHL_TEMPLATE("6b15a3e953552ef295973387"),
  how: "our application for advance lines — purchase of future receivables, never a loan",
};
/** A funder's PDF we hold: its Documents tab in our app (storage links expire). */
const LENDER_DOCS = (lenderId: string) => `/admin/lenders/${lenderId}?tab=documents`;

/** Our MCA application, as it goes out on an ADVANCE line. */
function OUR_MCA_APP(required: AppLink["required"], note?: string): AppLink {
  return {
    label: OUR_MCA_V2_TEMPLATE.label,
    url: OUR_MCA_V2_TEMPLATE.url,
    kind: "ours",
    product: "Merchant cash advance",
    required,
    note: (note ? note + " " : "") + "MCA V2 is our application on the advance lines — purchase of future receivables, never a loan.",
  };
}

/** Our loan application, as it goes out on a CREDIT line (term, line, equipment, SBA, asset-backed). */
function OUR_LOAN_APP(required?: AppLink["required"], note?: string): AppLink {
  return {
    label: OUR_LOAN_TEMPLATE.label,
    url: OUR_LOAN_TEMPLATE.url,
    kind: "ours",
    product: "Term loan · line of credit · equipment · SBA · asset-backed",
    required,
    note:
      (note ? note + " " : "") +
      "Loan V1 is our application for credit lines — lending language. Never send MCA paper on a credit file.",
  };
}

export type SubmitRoute = {
  kind: "email" | "portal" | "selfserve";
  value: string;
  note?: string;
};

export type FunderSlot = {
  role: "Primary" | "Secondary";
  name: string;
  lenderId: string;
  /** Can a closer physically send a file today? */
  liveToday: boolean;
  liveNote: string;
  routes: SubmitRoute[];
  /** Broker/ISO portals we log into. Empty array where there is genuinely none. */
  portal: PortalRef[];
  /** Required when `portal` is empty — says so in words rather than rendering nothing. */
  portalNote?: string;
  /** Which application goes with this funder for this line's product — ours, theirs, or a gap. */
  applications?: AppLink[];
  /** Step-by-step walkthrough of submitting to this funder (screenshots). Rendered as a prominent link. */
  tutorial?: { url: string; label: string; note?: string };
  /** Credit box — what they will look at. */
  box: { k: string; v: string; missing?: boolean }[];
  /** What the merchant pays. Same missing-field treatment as the credit box. */
  pricing: { k: string; v: string; missing?: boolean }[];
  pay: { headline: string; basis: string; timing: string };
  /** Used as a checklist section heading, where the full name is too long. */
  shortName?: string;
  /** Submission history, stated plainly including zeros. */
  track: string;
  /** Which documents/records these figures came from — the mapping back. */
  evidence: string[];
  /** What we do NOT know. Never leave empty when something is unknown. */
  gaps: string[];
  contacts: { name: string; title?: string; email?: string; phone?: string }[];
  /**
   * A marketplace's own product list mapped onto OUR lines. Rendered as a
   * collapsible table outside the card's "Show detail" collapse.
   */
  productMap?: ProductMapRow[];
  /** One-line footnote under the product map — sources and inferences. */
  productMapNote?: string;
};

export type ProductMapRow = {
  product: string;
  range: string;
  line: string;
  position: string;
  /** The mapping is our inference, not the funder's words. */
  inferred?: boolean;
  /** This funder is the primary on the mapped line. */
  primary?: boolean;
  /** Do not place. */
  stop?: boolean;
  /** Coming soon — not offered yet, do not place (amber, not red). */
  soon?: boolean;
};

export type LineCheck = {
  id: string;
  group: string;
  label: string;
  why?: string;
  /**
   * A check that needs a tool gets the tool, not a reference to one. `sos`
   * renders the state picker so a closer confirming a registration never
   * leaves the call to go and find the right state's register.
   */
  tool?: "sos";
  /**
   * Which funder on this line the check belongs to. A line with two funders
   * has two credit boxes, and a flat list that interleaves them makes a closer
   * work out mid-call which half applies — which is the one thing a checklist
   * exists to stop them doing.
   *
   * Omit it when the check is true whichever funder the file goes to. Omit it
   * ALSO when we simply do not hold the other funder's value: tagging a check
   * to one funder asserts that the other does not require it, and an unknown
   * must never be rendered as a difference.
   */
  funder?: "primary" | "secondary" | "secondary2" | "last";
  /**
   * The actual items, when the check is "is it on the list". Naming a list and
   * its length without printing it makes the closer go and find it somewhere
   * else, which on a live call means guessing. If a check turns on a list, the
   * list goes here and renders underneath it.
   */
  list?: string[];
  hard?: boolean;
};

export type ProductLine = {
  id: string;
  tab: string;
  name: string;
  /**
   * advance = purchase of receivables (never "loan"); credit = real lending;
   * relief = neither — nothing is borrowed and nothing is purchased, so both
   * vocabularies are wrong and saying either one misdescribes the product.
   */
  vocab: "advance" | "credit" | "both" | "relief";
  range: string;
  tagline: string;
  whoFor: string;
  /**
   * Which application goes out on this line, in one sentence, shown in the line
   * header. `stop` = the line has no correct application of ours.
   */
  applicationNote?: { tone: "ok" | "stop"; text: string; showMcaTemplate?: boolean; showLoanTemplate?: boolean };
  /** Shown as a banner when the line cannot be fully worked yet. */
  warning?: { tone: "stop" | "warn"; title: string; body: string };
  primary: FunderSlot;
  /** Absent where no second funder genuinely exists. Never invent one. */
  secondary?: FunderSlot;
  /** Required when `secondary` is absent — says WHY, in words. */
  noSecondary?: string;
  checklist: LineCheck[];
  /**
   * Which pricing tool this line needs. Two funders let US set the margin —
   * Bitty and Lendini — and those two get a spread calculator. The clean
   * working-capital lane gets a points-and-merchant-cost calculator instead,
   * because there the funder sets the price and we take points off it.
   */
  calculator?: "bitty" | "lendini" | "wc" | "term";
  /**
   * A funder of genuine last resort, kept structurally separate from
   * `secondary` because the ordering is a RULE, not a preference. 1 West
   * shops a file across 45-50 lenders at once; going there first can burn
   * the market before a direct funder ever sees the file.
   */
  lastResort?: FunderSlot;
  /**
   * A second SECONDARY funder, rendered after `secondary` and ranked equal to it.
   * Term & LOC (owner's ruling 2026-12-06): 1 West primary so a file can start
   * immediately; UCS and GoKapital both secondary.
   */
  secondary2?: FunderSlot;
  openQuestions: string[];
};

// ── 1 ── MICRO ───────────────────────────────────────────────────────────────
const MICRO: ProductLine = {
  id: "micro",
  applicationNote: { tone: "ok", showMcaTemplate: true, text: "Advance line — MCA paper is right. Bitty: key the merchant into Bitty's own Merchant Application in the broker portal (have our MCA application signed so every field is to hand). True Advance: our MCA application with 3 statements." },
  tab: "Micro",
  name: "Momentum Micro",
  vocab: "advance",
  range: "$2,000 – $100,000",
  tagline: "Small advances, fast automatic decisions, the files nobody else wants.",
  whoFor:
    "A merchant who needs $2K–$100K and would be ignored by a funder with a $50,000 minimum. Thin revenue is fine; 12 months trading is not negotiable at the primary.",
  primary: {
    role: "Primary",
    name: "Bitty Advance",
    lenderId: "46bcc237-2837-4316-8afc-6939542411e6",
    applications: [
      {
        label: "Bitty Merchant Application (portal form)",
        url: "https://broker.bittyadvance.com/application",
        kind: "funder",
        product: "Merchant cash advance",
        required: "required",
        note: "Bitty's own form, inside the broker portal (Add Application). The portal IS the application: Bitty decides automatically off what is keyed here plus the statements. Opened while signed in, 2026-12-06.",
      },
      OUR_MCA_APP("accepted", "Collect it signed so you have every field to key in. Whether Bitty also wants the signed copy uploaded is not on file."),
    ],
    liveToday: true,
    liveNote:
      "Live. Submission recipe ACTIVE and the broker-portal login is on file — open the portal and key the file in. Nobody has sent Bitty a deal yet, so you would be the first.",
    routes: [
      { kind: "portal", value: "broker.bittyadvance.com", note: "Manual entry marked preferred; API fastest; auto-email fallback" },
    ],
    portal: [
      {
        url: "https://broker.bittyadvance.com/",
        label: "Bitty broker portal",
        note: "The submission route as well as the login. Manual entry is the method they mark preferred. Credentials are below — reveal them here rather than asking around for them.",
      },
    ],
    tutorial: {
      url: "https://claude.ai/artifact/4H9Rr8chAMkLqovmJK8HhL",
      label: "Step-by-step tutorial: how to submit a Bitty application",
      note: "16 marked-up screenshots, from sign-in to the Submit button. Before you start, have all four: signed application, 3 bank statements, driver's license, voided check. No voided check? A bank-portal screenshot showing account holder, account # and routing # works.",
    },
    box: [
      { k: "Funding", v: "$2,000 – $100,000" },
      { k: "Time in business", v: "12 months on every priced tier (6 is only the auto-decline floor)" },
      { k: "Credit", v: "500 floor · 675 for best pricing" },
      { k: "Revenue", v: "$5,000/mo · $15,000/mo for the top three tiers" },
      { k: "Negative days", v: "19+ in prior 3 months is an auto-decline" },
      { k: "Max positions", v: "not recorded", missing: true },
      { k: "Excluded states", v: "not recorded", missing: true },
      { k: "Excluded industries", v: `${BITTY_PROHIBITED.length} prohibited — all of them printed on the industry check below` },
    ],
    pricing: [
      { k: "Factor", v: "1.39 – 1.59 starting, by tier" },
      { k: "Term", v: "50 – 69 weeks maximum, by tier" },
      { k: "Early payoff", v: "30% off at 30 days, 20% off at 60 days" },
    ],
    pay: {
      headline: "Up to 12% (8% on Access)",
      basis: "A SPREAD we set — Funded Amount × (Sell Rate − Buy Rate). Bitty names the buy rate and a cap per approval. The 12% is the cap, not a rate we are owed.",
      timing: "The same day Bitty advances the funds — best in the network.",
    },
    track: "Zero submissions. We have never sent Bitty a file.",
    evidence: [
      "Bitty Underwriting Guide 10-2026.pdf (v10, 2pp) — tiers, auto-declines, industries",
      "Bitty Referral Agreement v6 Full 2026.pdf (15pp) — compensation, clawback, funding window",
      "Bitty Partner Funding Overview.pdf (3pp) — payout timing, Plaid, early-payoff discount",
    ],
    gaps: [
      "Bank statement count is named in NO document — collect 3, be ready for 4",
      "No submission email; portal only",
      "Max positions and excluded states unrecorded",
      "Record says max $250,000; the October guide says $100,000 — unresolved",
    ],
    contacts: [
      { name: "Rosmery Quiroz", title: "Partner Support", email: "rosmery@bitty.com" },
      { name: "Partner Support", email: "partners@bittyadvance.com" },
    ],
  },
  secondary: {
    role: "Secondary",
    name: "True Advance Funding",
    lenderId: "ba3d03cc-6342-433d-a919-fb48cb009265",
    applications: [
      OUR_MCA_APP("required", "Their submission recipe asks for the merchant application + the last 3 statements. True Advance has no application form of its own in our files."),
      {
        label: "apply.trueadvancefunding.com — do NOT send",
        kind: "missing",
        product: "Merchant cash advance",
        note: "A bare host with no ISO code: a merchant who applies there is untracked and we are paid nothing. It is not our application route.",
      },
    ],
    liveToday: true,
    liveNote: "Live vendor, submission recipe ACTIVE. Can submit today.",
    routes: [
      {
        kind: "email",
        value: "submissions@trueadvancefunding.com",
        note: "THE route. Delivery proven — 2 sends, 2 replies",
      },
      {
        kind: "portal",
        value: "https://apply.trueadvancefunding.com",
        note:
          "⚠ DO NOT SEND A MERCHANT HERE. Bare host, no ISO code, no query string — anyone who applies through it is untracked and we are paid nothing. Whether it is even merchant-facing is unrecorded",
      },
    ],
    portal: [
      {
        url: "https://portal.trueadvance.biz",
        label: "ISO login portal",
        note: "Scraped from their own site and recorded as the ISO login. Nobody here has opened it, so try it before you rely on it.",
        unverified: true,
      },
      {
        url: "https://new.trueadvance.biz/iso",
        label: "ISO / partner application",
        note: "Four-step onboarding form, not a login.",
        unverified: true,
        signup: true,
      },
    ],
    box: [
      { k: "Funding", v: "$2,000 – $200,000 — the only other funder reaching $2,000" },
      { k: "Time in business", v: "12 months" },
      { k: "Credit", v: "500" },
      { k: "Revenue", v: "$10,000/mo" },
      { k: "Max positions", v: "5" },
      { k: "Excluded states", v: "TEXAS and NORTH DAKOTA — do not submit" },
      { k: "Statements", v: "3 months" },
      { k: "Excluded industries", v: "not recorded", missing: true },
    ],
    pricing: [
      { k: "Buy rate", v: "from 1.40" },
      { k: "Sell rate", v: "1.40 – 1.50" },
      { k: "Term", v: "2 – 11 months, weekly or daily" },
    ],
    pay: {
      headline: "10 points, rising to 12",
      basis: "“Start 10 pts (up to 12 after a few clean, non-defaulting deals).” A floor that rises — the only one of its kind in the network.",
      timing: "Within 5 business days, no invoice needed. BUT +30 business days while the agreement is under 60 days old, or in any month they fund fewer than 3 of our deals.",
    },
    track: "2 submissions (7/3 and 8/10/2026), both declined.",
    evidence: [
      "True Advance underwriting guidelines — “Funding $2k-$200k”, p.1",
      "lender_programs (mca) — positions, excluded states, term, buy/sell",
      "lenders.commission_structure — the 10→12 point language, verbatim",
    ],
    gaps: [
      "NSF and negative-day limits unrecorded",
      "Excluded industries unrecorded",
    ],
    contacts: [{ name: "John Callandrillo", title: "gave a direct cell line" }],
  },
  calculator: "bitty",
  checklist: [
    { id: "m-tib", group: "Qualify on the call", label: "12+ months in business", hard: true, why: "Both funders require 12 months. Under 6 is an automatic decline at Bitty." },
    { id: "m-fico", group: "Qualify on the call", label: "FICO 500+, no open bankruptcy", hard: true, why: "500 is the floor at both. Below 550 at Bitty means the Access tier and 8% to us instead of 12%." },
    { id: "m-rev", group: "Qualify on the call", label: "$5,000/mo in revenue", hard: true, funder: "primary", why: "Bitty's floor. Half what True Advance wants — so a merchant banking $6,000 is a Bitty file and nothing else on this line." },
    { id: "m-rev-ta", group: "Qualify on the call", label: "$10,000/mo in revenue", hard: true, funder: "secondary", why: "True Advance needs double Bitty's floor. Check which funder the file is actually going to before you promise anybody anything." },
    { id: "m-state", group: "Qualify on the call", label: "Merchant is NOT in Texas or North Dakota", hard: true, why: "True Advance excludes both, so a Texas or North Dakota file has to go to Bitty — whose own excluded states are unrecorded. Ask before you promise." },
    { id: "m-pos", group: "Qualify on the call", label: "5 or fewer open positions", hard: true, why: "True Advance caps at 5. Bitty's position limit is unrecorded — ask before you promise." },
    {
      id: "m-ind",
      group: "Qualify on the call",
      label: "Industry is not one Bitty prohibits",
      hard: true,
      why: "Prohibited means do not submit at all, at any price — these are the whole list, not a sample. Anything not here is fine by Bitty; the preferred/standard split only moves the tier. True Advance publishes no exclusions at all, so for a file going there you have to ask.",
      list: BITTY_PROHIBITED,
    },
    { id: "m-neg", group: "Qualify on the call", label: "Under 19 negative days across the last 3 months", hard: true, why: "Automatic decline at Bitty. Verify in the statements, not just by asking." },
    { id: "m-app", group: "Collect", label: "Signed application — legal name, DBA, EIN, entity type, state", hard: true, why: "Bitty's decision is automatic and keyed to application accuracy. A sloppy app is a slow one." },
    { id: "m-stmt", group: "Collect", label: "3 months of business bank statements", hard: true, why: "3 is True Advance's stated requirement. Bitty names no count anywhere — have a 4th ready." },
    { id: "m-chk", group: "Collect", label: "Business checking account confirmed", hard: true, why: "Bitty requires it on every file. A personal account does not substitute." },
    { id: "m-sos", group: "Collect", label: "Secretary of State active and in good standing", hard: true, tool: "sos", why: "Named explicitly by Bitty as a requirement on every file. Check it yourself rather than asking the merchant — a lapsed registration is a silent decline, and the owner is often the last to know. Pick the state below and the register opens in a tab." },
    { id: "m-web", group: "Collect", label: "Business location or website — home-based needs an online presence", hard: true, why: "A Bitty requirement. Find the online footprint before you submit." },
    { id: "m-ucc", group: "Collect", label: "No unresolved cash-advance UCCs or funding judgments", hard: true, why: "“Unresolved” is the operative word — a paid-off advance still needs a termination letter, and that takes days." },
    { id: "m-own", group: "Collect", label: "Owner name, DOB, SSN, home address, ownership %", hard: true },
    { id: "m-cell", group: "Collect", label: "Owner's mobile is correct and they will answer a text after signing", why: "Bitty auto-texts an ID verification link after signing. Confirm the cell is the owner's own." },
    { id: "m-dl", group: "Collect", label: "Owner's driver's license (front)", why: "Bitty's upload page asks for it, along with a voided check, for priority processing. Get it with the statements so the file goes up complete." },
    { id: "m-void", group: "Collect", label: "Voided check — or a bank-portal screenshot with account holder, account # and routing #", why: "Bitty asks for it for priority processing. The screenshot substitutes for a check; a missing check never holds the file." },
    {
      id: "m-naics",
      group: "Before you submit",
      funder: "primary",
      label: "NAICS code pinned, and the Bitty industry value chosen to match it",
      hard: true,
      why:
        "A HARD STOP — the submission is refused until it is recorded, and there is no override. Bitty's own application says it plainly: \u201C" +
        BITTY_INDUSTRY_NOTICE.quotes[1] +
        "\u201D (" + BITTY_INDUSTRY_NOTICE.source + "). Their decision is automatic, so the industry you pick IS the underwriting. Their worked example: \u201C" +
        BITTY_INDUSTRY_NOTICE.examples[1] +
        "\u201D Work out what the merchant actually DOES, not what the business is called, look the code up at " +
        BITTY_INDUSTRY_NOTICE.lookup +
        " \u2014 the lookup Bitty names \u2014 and then pick the dropdown value that matches it. Note that their dropdown is NOT the list in their guide: both strings in that example are missing from the fourteen/standard/preferred lists we transcribed, so read the dropdown itself and record exactly what you will click. The 16% in their notice is also not a number we hold anywhere else; our record of the October 2026 guide caps us at 12%. Neither has been tested on a funded deal \u2014 quote neither.",
    },
    {
      id: "m-price",
      group: "Before you submit",
      label: "You have priced the file in the Bitty calculator above",
      hard: true,
      why: "Bitty is the only funder here that pays no commission percentage. They quote US a BUY rate on the approval; we quote the MERCHANT a SELL rate above it; the gap between the two is the entirety of what we earn — one factor point is 1% of the funded amount. Nobody is expected to do that in their head: open the calculator at the top of this tab, pick the tier and the amount, and the sell-rate dropdown shows you the dollars beside every legal rate. Submit without having done it and a funded deal can pay us nothing.",
    },
    { id: "m-5day", group: "Before you submit", label: "Merchant can sign within 5 days of approval", hard: true, why: "Bitty's funding window. After five days another agent who closes it takes the commission." },
  ],
  openQuestions: [
    "Ask Bitty how many months of statements they actually want.",
    "Ask both funders their maximum position count.",
    "Ask Bitty which states they will not fund — ours is the only Micro route into Texas and North Dakota.",
    "Confirm the broker-portal login works on first use and stamp the date on the credential.",
    "Ask Bitty for the industry dropdown as the application actually renders it \u2014 their guide's list and their form's list are not the same, and the form is what underwrites.",
    "Ask Bitty which commission figure governs: their application page says 16%, our record of the October 2026 guide caps us at 12%.",
  ],
};

// 1 West appears on four lines, and the same card is used on each so they
// cannot drift apart. It is a function rather than a shared object because
// each line renders its own copy and nothing should be able to mutate a slot
// another line is showing.
//
// On Working Capital and Bridge it is the LAST RESORT, and that is a rule. On
// Term & LOC it is the PRIMARY, ahead of UCS and GoKapital (owner's ruling
// 2026-12-06: "that way we can get started immediately"). On Asset-Backed it is
// the PRIMARY and the only funder we have. On those two lanes nothing on the
// card may say "last resort".

/** The 1 West Partner Guide (filed 2026-10-30) mapped onto our lines. Rendered once, on every 1 West card. */
const ONE_WEST_PRODUCT_MAP: ProductMapRow[] = [
  { product: "Short-term financing", range: "$500 – $2M · funds in 2–24 hours · 3–24 months · 12–99% APR", line: "Working Capital and Bridge", position: "Last resort", inferred: true },
  { product: "Long-term financing (term loan)", range: "$25K – $1M · 3–7 days · 2–7 years · 8–19% APR", line: "Term & Line of Credit", position: "PRIMARY", primary: true },
  { product: "Line of credit", range: "$2.5K – $250K · 2–24 hours · 6–24 months · 12–72% APR", line: "Term & Line of Credit", position: "PRIMARY", primary: true },
  { product: "Equipment financing", range: "$5K – $2M · 1–5 days · 2–7 years · 7–15% APR", line: "Term & Line of Credit", position: "PRIMARY", primary: true },
  { product: "SBA loan", range: "$50K – $10M · 1–2 months · 5–10 years · 8–12% APR", line: "Term & Line of Credit", position: "PRIMARY", primary: true },
  { product: "Asset-backed financing", range: "$100K – $10M · 2–4 weeks · 1–30 years · 8–14% APR", line: "Asset-Backed Lending", position: "PRIMARY", primary: true },
  { product: "Personal loan · Home equity line", range: "$5K – $50K at 9–36% APR · $50K – $10M at 8–14% APR", line: "Owner Personal Credit — coming soon", position: "COMING SOON — not offered yet; do not place", soon: true },
];

/** The same map as printed on the ADVANCE lines (Working Capital, Bridge): the
 *  short-term row is worded as FUNDING, never as a loan or an APR — on an MCA
 *  card a closer must not read advance pricing as loan pricing. The guide's
 *  12–99% APR figure stays on the credit and asset cards only. */
const ONE_WEST_PRODUCT_MAP_ADVANCE: ProductMapRow[] = ONE_WEST_PRODUCT_MAP.map((r, i) =>
  i === 0
    ? { ...r, product: "Short-term funding", range: "$500 – $2M · funds in 2–24 hours · 3–24 months · cost set by the lender that takes the file" }
    : r,
);

const ONE_WEST_PRODUCT_MAP_NOTE =
  "Short-term → our advance lines is INFERRED: the guide never uses the word “advance”. You do not pick the product on 1 West's forms — neither the Lead nor the Package form has a product field, so their lenders decide what to offer. Say what the merchant wants in “Notes for 1West”. Source: 1 West Partner Guide, filed 2026-10-30.";

/** The catch-all — the owner's rule of 2026-12-06. Printed on the page header and on every 1 West card. */
export const ONE_WEST_CATCH_ALL = {
  title: "Doesn't fit anywhere, or not ready? It goes to 1 West as a LEAD.",
  body:
    "A merchant who won't give documents, a file under every direct funder's box, an odd product, anything that fits no Momentum line: submit it as a 1 West Lead — the business plus one contact; 1 West does the rest and we get up to 25% of their compensation. A file that DOES fit a line still follows that line's order. NEVER send consumer credit this way — a personal loan, a home equity line, or anything for an individual's personal use — and never a merchant our hard stops exclude (in a debt-settlement program, or Do Not Contact). The tradeoff: a Lead still puts the merchant in front of 1 West's 45–50 lender pool, after which we have less control, and a later Package of the same merchant may land as a duplicate — check 1 West's Deals list before you send a Package for a merchant already sent as a Lead.",
};

/** How to fill 1 West's "Your notes" fields — the owner's rule of 2026-12-06. Same text everywhere it appears. */
export const ONE_WEST_NOTES_RULE =
  "On EVERY 1 West submission, Lead or Package, fill both “Your notes” fields. “Your salesperson on this deal” = Dr. Ernesto Lee. “Your tracking ID” = our deal number, MF-YYYY-NNNN (e.g. MF-2026-0013). Why: the tracking ID is OUR reference, not theirs — it ties 1 West's deal list and payout reports back to our deal so commission can be reconciled. Every deal row in our app is numbered automatically when it is created (495 of 495 carry one, 2026-12-06), so a raw lead with no number has no deal yet: create the deal in our app first and use the number it gets.";

function ONE_WEST_SLOT(lane: "advance" | "credit" | "asset" = "advance"): FunderSlot {
  // What changes between the lanes is WHICH of their products is in play and
  // therefore which of their numbers matter — and, on the asset lane, where
  // 1 West sits. The rest of the card is identical wherever it appears.
  const credit = lane === "credit";
  const asset = lane === "asset";
  return {
    role: asset || credit ? "Primary" : "Secondary",
    name: asset ? "1 West — the only funder on this line" : credit ? "1 West — primary, so a file can start today" : "1 West — last resort, and that is a rule",
    shortName: "1 West",
    lenderId: "e5e606c8-55dd-4490-9030-69214179a88b",
    // 1 West's own forms are product-neutral: neither the Lead nor the Package
    // form has a product field (their lenders decide what to offer), so the same
    // three links are right on every lane. What changes is OUR paper: an MCA
    // application is right on the advance lane and wrong on credit and asset.
    applications: [
      {
        label: "1 West Package form (partner portal)",
        url: "https://partners.1west.com/portal/deals/new?kind=package",
        kind: "funder",
        product: asset ? "Asset-backed financing" : credit ? "Term loan · line of credit · SBA · equipment" : "Short-term financing (our advance lines)",
        required: "accepted",
        note: "The full file, 50% of 1 West's compensation. 1 West's own form — no product field; say what the merchant wants in “Notes for 1West”. Opened while signed in, 2026-12-06.",
      },
      {
        label: "1 West Lead form (partner portal)",
        url: "https://partners.1west.com/portal/deals/new?kind=lead",
        kind: "funder",
        product: "Any — the catch-all",
        required: "accepted",
        note: "Business + one contact, up to 25%. No application needed — 1 West collects it. Opened while signed in, 2026-12-06.",
      },
      {
        label: "1 West merchant application (our ISO link)",
        url: "https://apply.1west.com/?iso=a10PZ00000socCfYAI",
        kind: "merchant-link",
        product: "Any 1 West product",
        required: "accepted",
        note: "The merchant fills in 1 West's own application and uploads statements. Pays like a Lead. Our ISO code is in the link — never retype or shorten it. Opened 2026-12-06: lands on 1 West's site with “Apply now”.",
      },
      credit || asset
        ? OUR_LOAN_APP("accepted", "On a Package by email (partnersubs@1west.com) the reps asked for “a completed application” — on this lane that is Loan V1, never our MCA application. 1 West has not yet seen a Loan V1 file.")
        : OUR_MCA_APP("accepted", "On the emailed Package route (partnersubs@1west.com) the reps asked for a completed application + 4 months of statements; ours has been accepted there."),
    ],
    liveToday: true,
    liveNote: asset
      ? "Live vendor, recipe ACTIVE, delivery proven on other products — 5 sends, 5 replies. Asset-backed financing is one of the eight products in their Partner Guide (filed 2026-10-30), and 1 West is the only route we have to it, so on this line it is the PRIMARY. We have never sent them an asset-backed file. Our agreement with them carries no clawback and no non-circumvention clause."
      : credit
        ? "Live vendor, recipe ACTIVE, delivery proven — 5 sends, 5 replies. Their VP of Business Development confirmed on a call 2026-10-23 that they broker TERM LOANS, LINES OF CREDIT, SBA and EQUIPMENT, so everything this line sells can go here. It goes here FIRST on this line — owner's ruling 2026-12-06, so a file can start immediately; UCS and GoKapital are the secondaries. Know what that trades: UCS and GoKapital are direct relationships that pay a published rate, 1 West pays a share of a number we never see, and one submission reaches a 45-50 lender pool. Our agreement with them carries no clawback and no non-circumvention clause, which is a real advantage once the file is here."
        : "Live vendor, recipe ACTIVE, delivery proven — 5 sends, 5 replies. Our agreement with them carries NO clawback and NO non-circumvention clause, which is a genuine advantage over every other funder on this shelf. Go here AFTER the direct funders, never before.",
    routes: [
      { kind: "email", value: "partnersubs@1west.com", note: "Brokered route — application + 4 months of statements. Yasemin's team works ISO files" },
      { kind: "selfserve", value: "https://apply.1west.com/?iso=a10PZ00000socCfYAI", note: "Referral route. Our ISO code is inside the link — a retyped or shortened link pays us nothing" },
    ],
    portal: [
      {
        url: "https://partners.1west.com",
        label: "1West Partner Portal (mfunding.net Portal)",
        note: "Login WORKS — signed in 2026-12-06. No password: enter sales@mfunding.net (NOT sales@send.mfunding.net), click \"Email me a sign-in link\", open the email from noreply@1west.com, click Sign in, then Sign in again. The link works once and expires in 30 minutes. The old 1west.my.site.com portal from the July welcome email now only says \"moved\". Access problems: partnersupport@1westfinance.com.",
      },
    ],
    tutorial: {
      url: "https://claude.ai/artifact/VbRvdSuNSRge4ooqgUQqAq",
      label: "Step-by-step tutorial: signing in to 1 West and submitting a Package",
      note: asset
        ? "A product map of everything 1 West can take and how each one maps to our lines, plus 6 marked-up screenshots: the emailed sign-in link, Lead vs Package (up to 25% referred vs 50% brokered) and how to choose, the Package form, and the stop before \"Continue to document upload\". On this line 1 West is the PRIMARY."
        : credit
        ? "A product map of everything 1 West can take and how each one maps to our lines, plus 6 marked-up screenshots: the emailed sign-in link, Lead vs Package (up to 25% referred vs 50% brokered) and how to choose, the Package form, and the stop before \"Continue to document upload\". On this line 1 West is the PRIMARY, and it wants 4 months of statements."
        : "A product map of everything 1 West can take and how each one maps to our lines, plus 6 marked-up screenshots: the emailed sign-in link, Lead vs Package (up to 25% referred vs 50% brokered) and how to choose, the Package form, and the stop before \"Continue to document upload\". On this line 1 West is still LAST RESORT, and it wants 4 months of statements.",
    },
    productMap: lane === "advance" ? ONE_WEST_PRODUCT_MAP_ADVANCE : ONE_WEST_PRODUCT_MAP,
    productMapNote: ONE_WEST_PRODUCT_MAP_NOTE,
    box: [
      ...(asset
      ? [
          { k: "Funding", v: "Receivables financing: $10,000 – $10,000,000 (1 West Accounts Receivable Financing sheet, Updated Nov 2026). Commercial real estate: $100,000 – $20,000,000+ (Real Estate Financing sheet, Updated Nov 2026). Before those sheets were filed on 2026-12-28 this line was recorded as $100K – $10M" },
          { k: "Time to fund", v: "Receivables: about 2 weeks after docs are in. Real estate: 2 – 3 weeks — same sheets" },
          { k: "Term", v: "Receivables: no minimum, tied to invoices (Net 30 to 120), repaid as invoices pay. Real estate: 1 – 30 years, interest-only options — same sheets" },
          { k: "Minimum qualification", v: "Receivables — 1 West says: 2+ years in business · $10K+ monthly revenue · 550+ FICO, and it is not a fit for “No receivables or creditworthy clients” or “Under 2 years in business”. This is lending against receivables, NOT invoice factoring (their rep said no to factoring, 2026-10-23). Real estate — 1 West says: Equity: 50% or more or Down Payment · Collateral: Eligible Real Estate · Credit: Flexible, Program Specific" },
          { k: "Ideal", v: "$250K+/yr · 2+ years · 600+ FICO · $2,500 average daily balance" },
          { k: "Premium", v: "$500K+/yr · 5+ years · 650+ FICO · $5,000 average daily balance" },
          { k: "⚠ One band for all eight products", v: "The guide prints ONE qualification band beneath all eight products, not one per product. It is the door into 1 West, not an asset-backed credit box — the lender that picks the file up will have its own" },
          { k: "Collateral types", v: "Receivables: unpaid client invoices. Real estate: the property, 1st or 2nd lien, commercial only. Anything else — ask 1 West (Mike Bernier, mike@1west.com, (516) 272-2110)" },
          { k: "Documents required", v: "Receivables — 1 West says: A/R aging report · Business debt schedule · 2 years of business tax returns · Interim YTD P&L and balance sheet · Last 4 months of business bank statements. Real estate — 1 West says: 1003 application · Personal financial statement · Real estate schedule · 2 years of business tax returns · Last 4 months of business bank statements" },
          { k: "Excluded states / industries", v: "not published for asset-backed", missing: true },
        ]
      : credit
      ? [
          { k: "What they broker on this line", v: "TERM LOAN, LINE OF CREDIT, SBA and EQUIPMENT — all four confirmed by their VP of Business Development on a call 2026-10-23. NOT invoice factoring, which our record wrongly claimed" },
          { k: "Funding", v: "$5,000 – $1,000,000 — same call" },
          { k: "Time in business", v: "6 months per the VP, though most of their network lenders want a year — and a term lender will want the year" },
          { k: "Credit", v: "550 to get in the door. The long-term and SBA lenders inside their pool price off a great deal more than that" },
          { k: "Revenue", v: "Must exceed $10,000 EVERY month — their VP's wording, not an average" },
          { k: "States", v: "No restricted states" },
          { k: "Statements", v: "4 months on the brokered route" },
          { k: "Why it is first", v: "Owner's ruling 2026-12-06: 1 West is primary on this line so a file can start immediately. The tradeoff: UCS and GoKapital are direct and publish what they pay us per product; here we are paid a share of 1 West's compensation and have never seen that figure on any file" },
          { k: "⚠ Their four credit boxes are one box", v: "Term loan, line of credit, SBA and equipment each have a program row on their record and all four carry IDENTICAL numbers — 550, 6 months, $10,000/mo, $5,000–$1,000,000. That is because the rep gave one marketplace-wide qualification band on the call, not a credit box per product. Do not read the term row as term-loan criteria; it is the door, not the product" },
        ]
      : [
          { k: "Funding", v: "$5,000 – $1,000,000 — confirmed by their VP of Business Development on a call 2026-10-23" },
          { k: "Time in business", v: "6 months per the VP, though most of their network lenders want a year" },
          { k: "Credit", v: "550" },
          { k: "Revenue", v: "Must exceed $10,000 EVERY month — their VP's wording, not an average" },
          { k: "States", v: "No restricted states" },
          { k: "Statements", v: "4 months on the brokered route" },
          { k: "What they also broker", v: "Term loan, line of credit, SBA and equipment — all confirmed on the same call. NOT invoice factoring, which our record wrongly claimed" },
          { k: "Max positions", v: "not recorded", missing: true },
        ]),
      {
        k: "Lead or Package?",
        v: asset
          ? "PACKAGE = the full file, 50% of 1 West's compensation; we then own the stip-chasing. LEAD = the business plus one contact, UP TO 25% at most, and 1 West does the rest. On this line, Package whenever the merchant will give documents. A Lead is right when they won't. The self-serve link pays the same as a Lead. The split is the owner's ruling of 2026-10-30; the portal FAQ says nothing on it"
          : "PACKAGE = the full file, 50% of 1 West's compensation. Send one whenever we already hold a signed application + 4 months of statements: it doubles our share for little extra work, and we then own the stip-chasing. LEAD = contact information only, UP TO 25% at most. Use it only when the merchant won't give us documents or we can't work the file and 1 West would otherwise get nothing. The self-serve link pays the same as a Lead. Either way one submission reaches 45–50 lenders. The portal FAQ says nothing on this; the split is the owner's ruling of 2026-10-30",
      },
      { k: "Doesn't fit anywhere?", v: ONE_WEST_CATCH_ALL.body },
      { k: "“Your notes” — every submission", v: ONE_WEST_NOTES_RULE },
      {
        k: "Lead consent",
        v: "The Lead form ends with a checkbox where WE confirm the business owner agreed to calls, texts and email from 1 West and its lending partners and to their information being shared with lenders, and that we can prove that consent on request (read from the form 2026-12-06). Do not tick it unless the owner actually agreed — on the call, and noted on the deal",
      },
    ],
    pricing: asset
      ? [
          { k: "Shape", v: "A marketplace, not a lender. 1 West runs the file across its partner lenders (“50+ lenders” in the guide; 45–50 per their reps) and the matched lender's own pricing governs" },
          { k: "Published envelope", v: "8–14% APR for asset-backed, across their lender network — 1 West Partner Guide. A range they publish, not a rate to quote a borrower" },
          { k: "Decision", v: "The guide's process says “Get Approved in 24 Hours or Less” for 1 West generally; for asset-backed specifically it gives 2–4 weeks to fund" },
          { k: "Fees to the borrower", v: "not published", missing: true },
        ]
      : credit
      ? [
          { k: "Shape", v: "A marketplace, not a funder. They run the file across 45–50 partner lenders on the ABLE engine; the matched lender's own pricing governs, and 1 West never quotes a rate of its own" },
          { k: "Decision", v: "24 hours or less" },
          { k: "Published envelope — credit products", v: "Their partner guide prices long-term at 8–19% APR, line of credit 12–72%, equipment 7–15%, SBA 8–12% and asset-backed 8–14%. Those are the ranges ACROSS their lender network, not a box 1 West underwrites to. The 12–72% LOC band is wide enough that quoting its bottom end to a borrower would be a guess" },
          { k: "What we cannot price", v: "A 1 West file, at all. We take 50% of their compensation when we broker it and up to 25% when we refer it, and nobody has ever asked what that compensation is. The calculator on this tab refuses to print a figure rather than borrow one" },
        ]
      : [
          { k: "Shape", v: "A marketplace, not a funder. They run the file across 45–50 partner lenders on the ABLE engine; the matched lender's own pricing governs" },
          { k: "Decision", v: "24 hours or less" },
          { k: "Published envelope", v: "Short-term funding: $500 – $2M, funded in 2–24 hours, cost set by the lender that takes the file. 1 West does not quote a price of its own. Talk about funding, capital or an advance with the merchant until the offer comes back and shows what it is" },
        ],
    pay: {
      headline: "50% brokered (Package) · up to 25% referred (Lead)",
      basis: asset
        ? "A share of 1 WEST'S compensation, not points on the funded amount — and we do not know what 1 West's compensation is on an asset-backed deal. Nobody has asked. So no dollar figure is printed for this line, and none should be quoted or forecast until Mike Bernier answers."
        : "A share of 1 WEST'S compensation, not points on the funded amount. Broker it ourselves — take the application, chase the stips, work the file — and we get 50%. Send a Lead (contact details only) or hand the merchant the self-serve link and let 1 West do the work, and we get up to 25% at most. Owner's ruling, settled. Either way it is a share of a number we never see, so a 1 West file cannot be forecast the way a direct one can.",
      timing: "Within 30 calendar days of 1 West receiving its own compensation.",
    },
    track: asset
      ? "Zero asset-backed submissions. Across all products: 5 submissions, 5 declines, zero funded."
      : "5 submissions, 5 declines, zero funded. Three came back on a single day, and one of them read “Declined from Ondeck.” — a partner's answer printed as their own.",
    evidence: [
      "Processor worksheet 2026-10-27 — confirmed on a call with Michael Bernier, VP of Business Development, 2026-10-23",
      "1 West Partner Guide (filed 2026-10-30) — 8 products with APR ranges and a qualification band",
      "ISO Application With W9_ACH.pdf, 07/24/2026 — the referral-rate language",
      "funder_replies — the five declines, verbatim",
      "partners.1west.com New Deal → Lead form, read 2026-12-06 (nothing submitted) — the “Your notes” fields and the consent checkbox",
    ],
    gaps: asset
      ? [
          "WHICH ASSETS. The guide names no collateral type. Do not tell a borrower that equipment, receivables, inventory, real estate or anything else qualifies until 1 West says so",
          "What 1 West's compensation is on asset-backed — we take 50% or up to 25% of a number nobody has asked for",
          "What documents an asset-backed file needs — 1 West publishes no list. The “application + 4 months of statements” on our brokered route came from their reps about MCA files",
          "The qualification band is marketplace-wide, not asset-backed-specific, so the floor the actual lender applies is unknown",
          "Their partner guide also lists a PERSONAL LOAN and a HOME EQUITY LINE. Those are Owner Personal Credit — COMING SOON, not offered yet; place neither",
        ]
      : credit
      ? [
          "🚨 THE LOCKOUT. A decline here can mean their whole 45–50 lender pool declined, not one funder. Ask the borrower who already has their file before you send. Whether UCS or GoKapital sit inside 1 West's pool is unknown — so whether a 1 West decline also closes them is unknown",
          "🚨 Their partner guide lists a PERSONAL LOAN and a HOME EQUITY LINE among its eight products. Those are Owner Personal Credit — COMING SOON, not offered yet. Do not place, quote or mention either until it is cleared (see the Coming soon tab)",
          "We are paid a share of 1 West's compensation and we do not know what 1 West's compensation IS on a term loan, a line, SBA or equipment. Nobody has asked. Until somebody does, no term file routed here can be forecast",
          "The qualification band in their partner guide is not attached to any one product — so which floor applies to a term loan rather than an advance is unstated",
          "Four different time-in-business floors now exist across our records and their documents — 1, 3, 6 months and a year. The VP said 6, and a long-term lender inside their pool will want more",
        ]
      : [
          "🚨 THE LOCKOUT. A decline here can mean their whole 45–50 lender pool declined, not one funder. Ask the merchant who already has their file, and prefer direct funders first — this is why 1 West is last",
          "We are paid a share of 1 West's compensation and we do not know what 1 West's compensation IS. Nobody has asked",
          "Their partner guide lists a PERSONAL LOAN and a HOME EQUITY LINE among eight products. Those are Owner Personal Credit — COMING SOON, not offered yet. Do not place, quote or mention either until it is cleared (see the Coming soon tab)",
          "Four different time-in-business floors now exist across our records and their documents — 1, 3, 6 months and a year. The VP said 6",
        ],
    contacts: [
      { name: "Michael Bernier", title: "VP Business Development — confirmed the box on a call 2026-10-23", email: "mike@1west.com", phone: "(516) 272-2110" },
      { name: "Yasemin & team", title: "ISO inquiries and submissions", email: "partnersubs@1west.com" },
      { name: "Ria Khan", title: "Funding Specialist", email: "ria.khan@1west.com", phone: "(956) 818-8335" },
    ],
  };
}

// ── 2 ── WORKING CAPITAL (clean paper) ───────────────────────────────────────
// The MCA shelf splits here. One line for a merchant whose bank statement
// stands up, one for a merchant whose does not — and the dividing line is the
// STATEMENT, not the credit score. Across these four funders FICO barely
// separates anything (550 / 500 / none), while revenue and time in business
// separate them completely: $20,000/mo and a year at Green Note against
// $4,000-$6,000 and three to six months on the other side.
const WORKING_CAPITAL: ProductLine = {
  id: "wc",
  applicationNote: { tone: "ok", showMcaTemplate: true, text: "Advance line — our MCA application goes to Reliant and Green Note (both have underwritten it). Reliant's own prescribed form is not on file. 1 West last: its Package form or our ISO link." },
  tab: "Working Capital",
  name: "Momentum Working Capital",
  vocab: "advance",
  range: "$10,000 – $2,000,000",
  tagline: "The merchant whose bank statement stands up. The cheapest money we have.",
  whoFor:
    "A trading business with real deposits — six months or more, $4,000/mo at the floor and $20,000/mo to reach the best pricing. If the statements are clean and the owner is not drowning in positions, the file belongs here and nowhere else. This is where a merchant gets a 1.20 factor instead of a 1.50 one.",
  primary: {
    role: "Primary",
    name: "Reliant Funding",
    lenderId: "9e82cb23-5bb0-4a19-980b-28bb67431151",
    applications: [
      OUR_MCA_APP("accepted", "Reliant has underwritten files on our application."),
      {
        label: "Reliant's own prescribed form — not on file",
        kind: "missing",
        product: "Merchant cash advance",
        note: "The Reliant ISO agreement asks for a completed application on a form Reliant prescribes; that form is not in our files. The “Merchant_Funding_Application.pdf” on Reliant's record is OUR blank application, not theirs (same title and layout). Ask Lisnet Rodriguez for it.",
      },
    ],
    liveToday: true,
    liveNote:
      "Live vendor, submission recipe ACTIVE. Can submit today. Reliant is the PRIME arm of The LCF Group — same parent since 2023 — so a file that turns out not to be clean does not get lost, it moves across to LCF on the Bridge line.",
    routes: [
      {
        kind: "email",
        value: "submissions@reliantfunding.com",
        note: "The route. Their own ISO instruction is to copy lrodriguez@reliantfunding.com and gverma@reliantfunding.com on every file",
      },
    ],
    portal: [],
    portalNote: "No broker portal and no login. Everything with Reliant goes by email.",
    box: [
      { k: "Funding", v: "$10,000 – $300,000" },
      { k: "Time in business", v: "6 months" },
      { k: "Revenue", v: "$4,000/mo — the LOWEST revenue floor anywhere in our network ($48,000/yr)" },
      { k: "Credit", v: "No minimum FICO required — their own published position, not a gap in our record" },
      { k: "Collateral", v: "None, and no personal guarantee" },
      { k: "States", v: "All 50" },
      { k: "Statements", v: "3 months, plus a completed application" },
      { k: "Max positions", v: "not recorded — ask before you promise a stacked merchant anything", missing: true },
      { k: "NSF / negative days", v: "not recorded", missing: true },
      { k: "Excluded industries", v: "not recorded", missing: true },
    ],
    pricing: [
      { k: "Factor", v: "from 1.20 — the cheapest paper on any line in this book" },
      { k: "Term", v: "2 – 24 months, daily or weekly" },
      { k: "Early payoff", v: "Prepayment discount available, and it is real — their material says it can take the effective rate down substantially" },
      { k: "Fees", v: "Origination fee varies by customer and advance size — never published to us", missing: true },
      { k: "Speed", v: "Approval in as little as 30 minutes; same-day funding available" },
    ],
    pay: {
      headline: "6 – 10 points",
      basis:
        "Points on the funded amount, recorded as a 6–10 range on the Reliant row. Where a given file lands in that range is not documented anywhere we hold — nobody has asked whether it is volume-driven, file-driven or negotiable.",
      timing:
        "⚠ The signed LCF ISO agreement contradicts itself: Schedule A says ACH within 5 business days of funding, section 2 says 30 business days after LCF receives the executed Merchant Agreement, and Schedule A states the Agreement prevails. Unresolved.",
    },
    track:
      "ZERO submissions. Reliant has never been sent a file, although its sister entity LCF has — and LCF produced the only approval in our entire history.",
    evidence: [
      "lender_programs (mca) — $10K–$300K, 6mo TIB, $4,000/mo, factor from 1.20, 2–24 months, 6–10 points",
      "lenders.commission_notes — the 6%–10% range, verbatim",
      "LCF ISO Agent Sales Agreement — the commission and timing clauses, and the contradiction between them",
    ],
    gaps: [
      "Our submission recipe for Reliant has NO required stips and NO special instructions recorded — the profile is active but empty. It is the thinnest recipe of any live funder on this shelf",
      "Max positions, NSF tolerance and excluded industries are all unrecorded",
      "Where a file lands inside the 6–10 point range, and what moves it",
      "The origination fee the merchant pays is never published — you cannot tell them the real cost",
    ],
    contacts: [
      { name: "Lisnet Rodriguez", title: "ISO — copy on every file", email: "lrodriguez@reliantfunding.com" },
      { name: "G. Verma", title: "ISO — copy on every file", email: "gverma@reliantfunding.com" },
    ],
  },
  secondary: {
    role: "Secondary",
    name: "Green Note Capital",
    lenderId: "75e0c40a-0ab7-40ab-a576-a527a3b1938f",
    applications: [OUR_MCA_APP("accepted", "Green Note has underwritten our application four times. No Green Note form exists in our files.")],
    liveToday: true,
    liveNote:
      "Live vendor, recipe ACTIVE. Dean Simms is the single most responsive ISO manager in the network and the only funder in live conversation with us this month. Confirmed on a call 2026-10-23.",
    routes: [
      {
        kind: "email",
        value: "underwriting@greennotecapitalpartners.com",
        note: "The route. CC Dean Simms — he works the file personally",
      },
    ],
    portal: [],
    portalNote: "No broker portal and no login. Email only, and DocuSign for contracts.",
    box: [
      { k: "Funding", v: "$10,000 – $2,000,000 — no stated maximum beyond this; the biggest ceiling on the shelf" },
      { k: "Time in business", v: "12 months" },
      { k: "Revenue", v: "$20,000/mo in deposits — the HIGHEST floor of any funder on this line. This is the gate" },
      { k: "Credit", v: "550" },
      { k: "NSFs", v: "Maximum 5" },
      { k: "Ownership", v: "51% owner equity required" },
      { k: "Tradelines", v: "4 open, 0 active defaults" },
      { k: "Max positions", v: "NONE — they will stack, and they cross-collateralise" },
      { k: "States", v: "All 50" },
      { k: "Statements", v: "3 months" },
    ],
    pricing: [
      { k: "Buy rate", v: "1.3% buy rate (~1.30 factor) — the second-cheapest money on this shelf after Reliant" },
      { k: "Term", v: "Up to 12 months" },
      { k: "Payments", v: "Daily or weekly" },
      { k: "Speed", v: "~2-hour approvals, same-day funding" },
      { k: "Early payoff", v: "Discount available; syndication offered" },
    ],
    pay: {
      headline: "UNKNOWN — we have no commission figure for Green Note at all",
      basis:
        "Both the rate and the structure are empty on their record. Not a range, not a note — nothing. We cannot tell a closer what a Green Note deal pays, and we cannot build the margin side of the calculator until Dean gives us a rate card. He answers, so this is one email.",
      timing: "Also unrecorded.",
    },
    track:
      "ZERO submissions. Never sent a file, despite being the only funder in live conversation with us in October.",
    evidence: [
      "lender_programs (mca) — the full credit box, buy rate, term, speed and stip list",
      "funder_submission_profiles — the recipe, the light-stip list and the collections rule",
      "Processor worksheet 2026-10-27 — confirmed on a call with Dean Simms (ISO Manager) on 2026-10-23: MCA only, no debt restructuring or reverse consolidation, 550 FICO, 12mo TIB, $20K–$25K/mo for most industries, $10K–$2M, all states",
      "Dean Simms email 2026-09-30 on MF-2026-0166 — the collections rule, verbatim",
    ],
    gaps: [
      "🚨 NO COMMISSION DATA OF ANY KIND. Ask Dean — it is one line in an email and it unblocks the calculator",
      "They confirmed MCA ONLY — no debt restructuring and no reverse consolidation, so a drowning merchant is not a Green Note file",
    ],
    contacts: [
      { name: "Dean Simms", title: "ISO Manager — responsive, works files personally", email: "dean@greennotecapitalpartners.com", phone: "(347) 477-6127 cell" },
      { name: "Dean Simms — direct line", phone: "(312) 819-4083" },
    ],
  },
  lastResort: ONE_WEST_SLOT(),
  calculator: "wc",
  checklist: [
    { id: "c-shopped", group: "Ask FIRST", label: "You have asked who else already has this merchant's file", hard: true, why: "The highest-value question on any MCA call. If a marketplace has shopped them, dozens of funders have already seen the file and a fresh submission comes back as “ineligible due to recent decline”." },
    { id: "c-which", group: "Ask FIRST", label: "You know which funder this file is for before you collect anything", hard: true, why: "Reliant takes $4,000/mo and 6 months. Green Note needs $20,000/mo and 12 months. That is a five-fold difference in the revenue gate — ask the deposits question early and you will not waste an hour collecting for the wrong funder." },
    { id: "c-dep", group: "Qualify on the call", label: "Average monthly DEPOSITS, not revenue — and you have a number", hard: true, why: "Deposits are what gets underwritten. A merchant who says “we do $30,000 a month” and banks $12,000 of it is a Reliant file, not a Green Note one." },
    { id: "c-tib", group: "Qualify on the call", label: "6+ months trading", hard: true, funder: "primary", why: "The shorter of the two bars on this line by half a year." },
    { id: "c-tib-gn", group: "Qualify on the call", label: "12+ months trading", hard: true, funder: "secondary", why: "Double Reliant's. A merchant eight months in is a Reliant file, not a Green Note one." },
    { id: "c-fico", group: "Qualify on the call", label: "No FICO floor to clear", hard: true, funder: "primary", why: "Reliant publishes no FICO minimum at all. That is a real position of theirs, not a gap in our record — so a thin credit file is not what stops a Reliant deal." },
    { id: "c-fico-gn", group: "Qualify on the call", label: "FICO 550+", hard: true, funder: "secondary", why: "Green Note's 550 is firm." },
    { id: "c-nsf", group: "Qualify on the call", label: "5 NSFs or fewer, 51% ownership, no active defaults", hard: true, funder: "secondary", why: "Count the NSFs in the statements yourself. Six is a decline and the merchant will not volunteer it." },
    { id: "c-coll", group: "Qualify on the call", label: "NO collections activity and NO debt-settlement servicer debit in the statements", hard: true, why: "Green Note hard-declines these. Dean Simms, 2026-09-30, verbatim: “we dont fund when ram payments is in there as that is collections.” Look for RAM Payment / RAM PMT, Global Holdings / GLOBAL GHLLC.COM and similar escrow processors. If you find one, this is not a dead file — it is a Momentum Debt Relief file. Move it, do not nurture it." },
    { id: "c-ind", group: "Qualify on the call", label: "Industry is not on Green Note's prohibited list", hard: true, funder: "secondary", why: "Prohibited at Green Note: Credit Repair, Check Cashing, ACH Processors, Bail Bonds, Auctions, Notary, Casinos, Non-Profits, Ticket Brokers, Adult Entertainment. Their preferred list is worth knowing too — Medical, Auto Repair, Laboratory, Pharmacy, IT Services, Pet Care, Restaurants, Laundromat, Marketing, Plumbing, Retail, Electricians, E-Commerce, Manufacturing, Funeral Home. Reliant publishes no exclusions at all, so you have to ask." },
    { id: "c-app", group: "Collect", label: "Signed application", hard: true },
    { id: "c-stmt", group: "Collect", label: "3 months of business bank statements", hard: true, why: "Three satisfies both funders. Collect a fourth anyway — it costs the merchant nothing and 1 West needs four if the file ends up there." },
    { id: "c-id", group: "Collect", label: "Photo ID and a voided check", hard: true, funder: "secondary", why: "Part of Green Note's light-stip list. Reliant does not ask for either — and a screenshot of the merchant's bank portal satisfies the voided check, so it never blocks a submission." },
    { id: "c-sos", group: "Collect", label: "Secretary of State active and in good standing", hard: true, tool: "sos", why: "Check it yourself rather than asking the merchant — a lapsed registration is a silent decline and the owner is usually the last to know. Pick the state and the register opens in a tab. Read the STATUS field: active is not the same as in good standing." },
    { id: "c-pos", group: "Before you submit", label: "You have counted the open positions and know where they are going", hard: true, why: "Green Note will stack and has no position limit, which is unusual and useful. Reliant's limit is unrecorded — ask, do not assume it is the same." },
    { id: "c-price", group: "Before you submit", label: "You have priced it in the calculator above", hard: true, why: "Reliant pays 6–10 points on the funded amount. Green Note's commission is unknown to us entirely, so you cannot forecast that one at all — say so internally rather than guessing." },
    { id: "c-respond", group: "AFTER you submit", label: "Somebody owns the reply and will act on an approval the same day", hard: true, why: "The sister entity LCF approved a file in 5 hours 25 minutes and then chased us five times over four days. Nobody requested the contract and the deal died. That is the only approval this company has ever had." },
  ],
  openQuestions: [
    "🚨 Ask Dean Simms what Green Note pays an ISO. We have no commission figure of any kind for them, so the margin half of this line is unknowable and the calculator cannot show it.",
    "Reliant's recipe has no stips and no instructions recorded — the thinnest of any live funder. Ask Lisnet Rodriguez what they actually want in a package.",
    "Where does a file land inside Reliant's 6–10 points, and what moves it?",
    "Reliant's max positions, NSF tolerance and excluded industries are all unrecorded.",
    "Commission timing on the LCF/Reliant paper: 5 business days or 30? The signed agreement says both, in two different places.",
  ],
};

// ── 3 ── BRIDGE (thin file, distressed, or declined elsewhere) ───────────────
const BRIDGE: ProductLine = {
  id: "bridge",
  applicationNote: { tone: "ok", showMcaTemplate: true, text: "Advance line — our MCA application goes to Lendini (accepted as their submission form) and LCF. 1 West last: its Package form or our ISO link." },
  tab: "Bridge",
  name: "Momentum Bridge",
  vocab: "advance",
  range: "$5,100 – $300,000",
  tagline: "Thin revenue, short history, imperfect statements. The file the clean lane turns down.",
  whoFor:
    "A merchant trading three to eight months, or banking $5,000–$6,000 a month, or carrying positions and NSFs that put them outside Working Capital. Nothing here is a consolation prize — this lane pays us roughly double the clean one, and Lendini is the only funder besides Bitty where WE set the price.",
  warning: {
    tone: "stop",
    title: "California files through Lendini need a licence we may not hold",
    body:
      "Lendini's own partner guidelines state that for California submissions the ISO must be a CA DFPI-licensed broker under the California Financing Law. Nobody has confirmed whether Momentum holds that licence. Until somebody does, do not submit a California merchant to Lendini — send it to LCF, who fund all states. This is not a preference and it is not Lendini being difficult; brokering without a required state licence is the kind of problem that outlives the deal.",
  },
  primary: {
    role: "Primary",
    name: "Lendini / Funding Metrics",
    lenderId: "4009c261-a881-4142-982a-6c36997edc37",
    applications: [OUR_MCA_APP("accepted", "Lendini asked for our blank application at onboarding as “your submission form”. MCA only — Lendini takes no term loans.")],
    liveToday: true,
    liveNote:
      "Live vendor, recipe ACTIVE, delivery proven — they underwrote and answered MF-2026-0166 on 2026-08-12. Confirmed on a call with Account Manager Mia Stephenson 2026-10-23.",
    routes: [
      {
        kind: "email",
        value: "submissions@lendini.com",
        note: "CC MIA STEPHENSON on every single file — both the signed ISO agreement and their setup email require it, and we were not doing it because nobody had captured her address until the 10/23 call",
      },
      {
        kind: "portal",
        value: "https://portal.fundingmetrics.com/dashboard",
        note: "THE portal — Funding Metrics is Lendini's legal entity, and this is the one we hold a login for. Desk hours 9am–8pm EST, Monday to Friday",
      },
    ],
    portal: [
      {
        url: "https://portal.fundingmetrics.com/dashboard",
        label: "Funding Metrics broker portal",
        note: "Login WORKS — signed in 2026-12-06 as sales@send.mfunding.net (password vaulted below). Submit Now is a single-page form; see the tutorial.",
      },
      {
        url: "https://partners.lendini.com",
        label: "partners.lendini.com",
        note: "A second address listed in their partner guidelines. No login was ever issued for it and nobody here has opened it. Use the Funding Metrics portal above.",
        unverified: true,
      },
    ],
    tutorial: {
      url: "https://claude.ai/artifact/RSyQMyqW2ZRYbHQQKr5m1z",
      label: "Step-by-step tutorial: how to submit to Lendini (Funding Metrics portal)",
      note: "8 marked-up screenshots, sign-in to the Submit button, on one page. Have the signed application, 3 bank statements, the per-month numbers from our underwriting, and each open advance's date and amount. CC Mia Stephenson.",
    },
    box: [
      { k: "Funding", v: "$5,100 – $300,000" },
      { k: "Time in business", v: "8 months at Lendini · 5 months through Quick Fix Capital, their sister brand" },
      { k: "Revenue", v: "$5,100/mo" },
      { k: "Credit", v: "500" },
      { k: "Excluded states", v: "TEXAS and NORTH DAKOTA — no longer funded. Send those to LCF. UTAH is excluded too, per our lender record (sourced there to the lendini.com FAQ, 2026-12-27)" },
      { k: "Statements", v: "3 months PLUS month-to-date for most states · 4 MONTHS for CALIFORNIA and NEW YORK" },
      { k: "Average daily balance", v: "$500" },
      { k: "Negative days", v: "No more than 6 in the most recent month, and no more than 20 across the most recent 3. Count them yourself" },
      { k: "Ownership", v: "51%+ collective ownership on the application" },
      { k: "Max positions", v: "LENDINI: 1st to 4th positions. A 5th-position merchant is a decline here. (Their sheet also carries a “No position cap” headline — that belongs to QUICK FIX CAPITAL's column on the same page, not to Lendini. Do not quote it at Lendini.)" },
      { k: "Max positions — Quick Fix", v: "No funding position limit, per the same sheet. So a deeply stacked merchant goes to Quick Fix or to LCF, not to Lendini" },
      { k: "Industry caps", v: "⚠ Construction: no 1st positions and a $50k cap, but the TIB floor is DISPUTED — Mia Stephenson said 2 years on 2026-10-23, their written guidelines say 5. Assume 5 and ask. · Roofing: 5yr · Restaurants under 3.5yr: $20k cap · Florida: 3.5yr · Hair/Skin/Nails: $30k cap" },
      { k: "Texas", v: "⚠ Their own sheet contradicts itself — it lists Texas under a 4-year TIB floor in one place and under restricted states in another, and Mia said restricted on the call. Treat Texas as an LCF file" },
      { k: "Excluded industries", v: "The longest prohibited list we hold — ~37 on their written sheet, ~70 on the call. Both are long; check before you collect, not after" },
    ],
    pricing: [
      { k: "Buy rate", v: "Starting at 1.25 (Lendini) · 1.35 (Quick Fix Capital) — published in their own ISO guidelines" },
      { k: "Term", v: "Estimated up to 200 days" },
      { k: "Speed", v: "Offers in as few as 3 hours; ~9 of 10 applications pre-approved within hours; same-day funding available" },
      { k: "Payments", v: "Daily Monday–Friday, or weekly ACH" },
    ],
    pay: {
      headline: "Up to 15 points of upsell over a 1.25 buy rate — we set it",
      basis:
        "The highest commission in the network, and the second funder after Bitty whose margin is ours to choose. Their guidelines give two bullets and no mechanic: “15 Point maximum upsell” and “Buy Rates Starting at 1.25”. Reading those as a spread we set — sell above their buy rate, keep the difference, up to fifteen points — is what the word upsell normally means in this trade and is almost certainly right, but THEY NEVER SAY IT. Get Mia to confirm the mechanic before anyone puts it in writing to a sub-ISO. Note too that 1.25 is a FLOOR, not a quoted rate: the buy rate on a given file can come back worse and the sheet never says what moves it, so 15 points is a ceiling, not an expectation. A referral-only lead earns a negotiated referral fee instead. Quick Fix buys from 1.35.",
      timing:
        "Their words: ISO commission by ACH, “typically received the business day following origination.” The fastest in the book. BUT 100% is clawed back if the merchant defaults within 30 days of funding, returned only once Lendini has received 90% of the RTR and only if the account was cured inside a 48-hour window — that clawback is still sourced to a third-party review, not to a Lendini document.",
    },
    track:
      "1 submission. MF-2026-0166 went out 2026-08-12 at 13:38 UTC and came back with a per-file ineligibility reply at 14:19 — 41 minutes. They answer.",
    evidence: [
      "Processor worksheet 2026-10-27 — confirmed on a call with Mia Stephenson 2026-10-23: the box, the restricted states, the full industry list, the caps and the statement rule",
      "lender_programs (mca) — commission structure, clawback, CA licensing requirement, portal and desk hours",
      "funder_submission_profiles — the recipe and the cc requirement",
      "Lendini “Revenue-Based Financing Submission Guidelines” (lendini_mailchimpsites.pdf, 3pp, © Funding Metrics LLC) — filed on the funder record 2026-10-30. FIRST-PARTY source for the 1.25 and 1.35 buy rates, the 15-point maximum upsell, next-business-day ACH, the 200-day term, no position cap, the $500 average daily balance, the negative-day limits and the 51% ownership rule",
    ],
    gaps: [
      "🚨 The CLAWBACK is unconfirmed by Lendini. Their guidelines are COMPLETELY SILENT on it — no clawback, default, reversal, cure or RTR language anywhere on any page. Our 100%-inside-30-days / 48-hour-cure / 90%-of-RTR term rests on a third-party review and whatever is in the signed agreement. On C/D paper an early default is the expected case rather than the tail, so this is an unpriced liability sitting directly under the commission model — close it first",
      "Whether the 15 points is a spread WE set is our inference from the word “upsell”. The document never defines the mechanic, never says who sets the sell rate and never says whether points are reckoned on the funded amount or the factor",
      "Their written guidelines are a print of the LEGACY partner site and carry their own “consult your Account Manager” caveat. Where they and the 2026-10-23 call disagree — construction TIB, the length of the industry list, Texas — the call is newer but nobody has reconciled them",
      "🚨 Whether Momentum holds the CA DFPI broker licence Lendini requires for California files",
      "Max position count, except that Construction takes no first positions",
    ],
    contacts: [
      { name: "Mia Stephenson", title: "Account Manager — cc on EVERY submission; handles approvals and denials", email: "mia.stephenson@lendini.com", phone: "(484) 842-4005" },
      { name: "Orange Team", title: "Lendini desk", phone: "(215) 965-1071" },
      { name: "Carly Padilla", title: "Funding Metrics — earlier contact", email: "carly.padilla@fundingmetrics.com", phone: "267-569-7035" },
    ],
  },
  secondary: {
    role: "Secondary",
    name: "The LCF Group",
    lenderId: "60cba11b-bf10-435d-b041-9feb3aa894bb",
    applications: [OUR_MCA_APP("accepted", "LCF asks for a completed, signed application (Titan email trail) and no LCF form exists in our files, so ours goes.")],
    liveToday: true,
    liveNote:
      "Live vendor, recipe ACTIVE. LCF is the catcher for this whole line: it funds all states, all industries and all risk factors, which is precisely the set Lendini refuses.",
    routes: [
      {
        kind: "email",
        value: "submissions@thelcfgroup.com",
        note: "CC kmaimaron@thelcfgroup.com and prm@thelcfgroup.com",
      },
    ],
    portal: [],
    portalNote:
      "No broker portal and no login. The one approval we have ever had put the offer behind a “View Offers” link inside their reply — that is a per-deal link in an email, not an account, and nobody opened it.",
    box: [
      { k: "Funding", v: "$25,000 – $300,000 — note the FLOOR is five times Lendini's. A $6,000/mo merchant may not support the minimum advance" },
      { k: "Time in business", v: "3 months — the shortest on any line" },
      { k: "Revenue", v: "$6,000/mo" },
      { k: "Credit", v: "No minimum FICO required" },
      { k: "States", v: "ALL — including Texas and North Dakota, which Lendini will not fund" },
      { k: "Industries", v: "ALL. Their own description: funds all states, industries and risk factors" },
      { k: "Statements", v: "3 months, plus a completed application" },
      { k: "Max positions", v: "not recorded — the one gap that matters most on a stacked file", missing: true },
      { k: "NSF / negative days", v: "not recorded", missing: true },
    ],
    pricing: [
      { k: "Term", v: "Short — approximately 30 to 120 fixed daily payments" },
      { k: "Payments", v: "Fixed daily" },
      { k: "Fees", v: "Origination approximately 3–10% deducted from the advance — INFERRED from observed deal shapes, never published to us", missing: true },
      { k: "Speed", v: "80% approved in under 2 hours; approval in as little as 30 minutes; same-day funding possible" },
    ],
    pay: {
      headline: "UNKNOWN — no commission recorded on the LCF entity",
      basis:
        "The LCF row carries no commission rate and no structure. The 6–10 points we hold belongs to Reliant, their prime arm, and should not be assumed to apply here. Ask prm@thelcfgroup.com.",
      timing:
        "⚠ The signed ISO agreement contradicts itself — Schedule A says ACH within 5 business days of funding, section 2 says 30 business days after LCF receives the executed Merchant Agreement, and Schedule A states the Agreement prevails.",
    },
    track:
      "2 submissions, 2 replies, ZERO declines ever — and the only approval in this company's history: MF-2026-0196, Titan Event Consultants, $30,000, approved in 5 hours 25 minutes on 2026-09-11. No contract was requested and the deal went to nurture.",
    evidence: [
      "lender_programs (mca) — the box, the term shape, the speed and the subprime positioning",
      "LCF ISO Agent Sales Agreement — commission spread, clawback, non-interference, and the timing contradiction",
      "funder_replies on MF-2026-0196 — the approval and five chase emails, verbatim",
    ],
    gaps: [
      "🚨 NO COMMISSION RECORDED. Do not borrow Reliant's 6–10 points for an LCF file",
      "Max position count and NSF tolerance — both unrecorded, on the funder most likely to see a stacked merchant",
      "The origination fee the merchant pays is inferred from deal shapes, never published",
      "Their 24-month non-interference clause is live and it collides with the Debt Relief line — see that tab",
    ],
    contacts: [
      { name: "Kajal Das Gupta", title: "Partner Relationship Manager", email: "kgupta@thelcfgroup.com", phone: "888-499-2939 x312" },
      { name: "Kurt Maimaron", email: "kmaimaron@thelcfgroup.com", phone: "866-604-4519" },
      { name: "Partner desk", email: "prm@thelcfgroup.com" },
    ],
  },
  lastResort: ONE_WEST_SLOT(),
  calculator: "lendini",
  checklist: [
    { id: "b-shopped", group: "Ask FIRST", label: "You have asked who else already has this merchant's file", hard: true, why: "A merchant on this line has usually been shopped already. If a marketplace has had it, dozens of funders have seen it and a fresh submission comes back as “ineligible due to recent decline”." },
    { id: "b-ca", group: "Ask FIRST", label: "The merchant is NOT in California — or you have confirmed our DFPI licence", hard: true, why: "Lendini requires the ISO to be a CA DFPI-licensed broker under the California Financing Law for California files. Nobody has confirmed we hold it. A California merchant goes to LCF until somebody does." },
    { id: "b-state", group: "Ask FIRST", label: "If the merchant is in TEXAS or NORTH DAKOTA, this is an LCF file", hard: true, why: "Lendini no longer funds either state. LCF funds all fifty, so the file is not lost — it just goes to the other inbox. Do not submit it to Lendini and wait." },
    { id: "b-tib", group: "Qualify on the call", label: "8+ months trading — or 5 through Quick Fix Capital, their sister brand", hard: true, funder: "primary", why: "Quick Fix is the way in for a merchant between five and eight months. Same house, lower bar, and it buys at 1.35 rather than 1.25." },
    { id: "b-tib-lcf", group: "Qualify on the call", label: "3+ months trading", hard: true, funder: "secondary", why: "The shortest trading history any funder on this shelf will take. A merchant too new for everything else is an LCF file." },
    { id: "b-rev", group: "Qualify on the call", label: "$5,100/mo in revenue", hard: true, funder: "primary" },
    { id: "b-rev-lcf", group: "Qualify on the call", label: "$6,000/mo in revenue", hard: true, funder: "secondary" },
    { id: "b-size", group: "Qualify on the call", label: "You have checked the advance size against the right floor", hard: true, why: "Lendini starts at $5,100 and LCF starts at $25,000. A thin merchant who needs $8,000 has exactly one option here, and it is not LCF." },
    { id: "b-fico", group: "Qualify on the call", label: "FICO 500+", hard: true, funder: "primary" },
    { id: "b-fico-lcf", group: "Qualify on the call", label: "No FICO minimum to clear", hard: true, funder: "secondary", why: "LCF publishes no credit floor. Credit is not what stops a file here." },
    { id: "b-neg", group: "Qualify on the call", funder: "primary", label: "6 or fewer negative days last month, 20 or fewer across three", hard: true, why: "Straight off their submission guidelines. Count them in the statements rather than asking: a merchant who has been juggling debits rarely knows the number, and this is the kind of thing that comes back as a decline two days later." },
    { id: "b-adb", group: "Qualify on the call", funder: "primary", label: "$500 average daily balance and 51%+ collective ownership", hard: true, why: "Both are named requirements on their sheet. The ownership one bites when two partners each hold 40% and nobody on the application clears the bar." },
    { id: "b-stack", group: "Qualify on the call", funder: "primary", label: "Count the positions — Lendini takes 1st to 4th, and no further", hard: true, why: "Five or more open positions is a Lendini decline. Their sheet does carry a “No position cap” headline, but that is QUICK FIX CAPITAL's column, not Lendini's — reading it as Lendini's is the single easiest way to generate declines on this line. A deeply stacked merchant goes to Quick Fix (no position limit, buys at 1.35) or to LCF. Construction is a separate rule: Lendini takes no FIRST positions there at all." },
    { id: "b-ind", group: "Qualify on the call", funder: "primary", label: "Industry is not on Lendini's prohibited list, and not under one of their caps", hard: true, why: "Lendini's exclusion list runs to roughly 70 categories — the longest we hold — and the caps bite hard: Construction needs 2 years, takes no first positions and caps at $50k; Roofing needs 5 years; a Restaurant under 3.5 years caps at $20k; Florida merchants need 3.5 years; Hair, Skin and Nails caps at $30k. California is restricted for sole proprietorships and import/export/wholesale. Anything Lendini throws out, LCF will look at — they fund all industries." },
    { id: "b-app", group: "Collect", label: "Signed application", hard: true },
    { id: "b-stmt", group: "Collect", label: "Statements — 3 months plus MONTH-TO-DATE for Lendini; 4 months if California or New York", hard: true, why: "The month-to-date statement is the one people forget and it holds the file up. LCF wants 3 months and no MTD." },
    { id: "b-idck", group: "Collect", funder: "primary", label: "Photo ID and a voided check, before funding", hard: true, why: "Their guidelines list both as required on every funding, not just on request. Collecting them with the statements saves a day at the end." },
    { id: "b-sos", group: "Collect", label: "Secretary of State active and in good standing", hard: true, tool: "sos", why: "On a thin file this matters more, not less — a 3-month-old business may not have finished registering. Pick the state and the register opens in a tab. Read the STATUS field: active is not the same as in good standing." },
    { id: "b-one", group: "Before you submit", funder: "primary", label: "ONE email, labelled PDFs, summary at the top, reference number in the subject", hard: true, why: "Their written partner guideline. Split the package across emails and it sits in a queue. If it is a rush, put the deadline in the email." },
    { id: "b-cc", group: "Before you submit", funder: "primary", label: "Mia Stephenson is CC'd on the submission", hard: true, why: "Required by the signed ISO agreement and their setup email. We were not doing it for months because nobody had captured her address — she gave it on the 10/23 call." },
    { id: "b-price", group: "Before you submit", label: "You know the points you intend to take", hard: true, why: "At Lendini the commission is built into the factor rate, so it shrinks the moment you cut the rate to win the deal. Up to 15 points — the most any funder pays us — but only if you price it deliberately. Use the calculator above." },
    { id: "b-30", group: "AFTER you submit", label: "You understand the 30-day clawback before you spend the commission", hard: true, why: "Lendini pays within 24 hours of origination, which is the fastest in the book — and takes 100% of it back if the merchant defaults inside 30 days. It is returned once Lendini receives 90% of the RTR, and only if the account was cured within a 48-hour window. Fast money with a string on it." },
  ],
  openQuestions: [
    "🚨 Does Momentum hold a California DFPI broker licence? Lendini requires one for CA files and nobody has checked. This blocks a whole state.",
    "Get Lendini's CLAWBACK terms in writing from Mia Stephenson. The 15-point upsell and the 1.25 buy rate are confirmed in their own guidelines; the 100%/30-day clawback is not, and it is the term that decides whether a fresh commission is safe to spend.",
    "Reconcile Lendini's written guidelines against the 2026-10-23 call — construction TIB says 2 years on the call and 5 on the sheet, the industry list is ~37 written and ~70 spoken, and their sheet puts Texas under both a 4-year floor and the restricted list.",
    "Ask prm@thelcfgroup.com what LCF pays. The row is empty, and Reliant's 6–10 points must not be assumed to apply.",
    "Lendini's and LCF's maximum position counts — unrecorded on the two funders most likely to see a stacked merchant.",
    "Commission timing on the LCF paper: 5 business days or 30? The signed agreement says both.",
  ],
};

// ── 4 ── TERM & LINE OF CREDIT ───────────────────────────────────────────────
const TERM: ProductLine = {
  id: "term",
  applicationNote: { tone: "ok", showLoanTemplate: true, text: "Credit line — our application is Loan V1 (lending language). Never send MCA paper on a term, line, equipment or SBA file. The funders' own forms still work: 1 West's Package form / ISO link, UCS's Merchant Application (signed within 30 days), GoKapital's Loan Application." },
  tab: "Term & LOC",
  name: "Momentum Term & Line of Credit",
  vocab: "credit",
  range: "$1,000 – $10,000,000",
  tagline: "Real credit, for the borrower who does not want an advance.",
  whoFor:
    "A stronger borrower with time: 12+ months trading, $25,000/mo, 575+ credit. They want a fixed end date or a revolving facility, not a daily split off receivables.",
  warning: {
    tone: "warn",
    title: "1 West primary, UCS and GoKapital secondary — and the line of credit pays on a different basis at each",
    body:
      "1 West first, so a file can start immediately (owner's ruling 2026-12-06); UCS and GoKapital are the secondaries. All three can take a term file today. Know the tradeoff: UCS and GoKapital are direct and publish what they pay us per product, while 1 West is a marketplace that runs one submission across 45–50 lenders at once and pays us a share of a number we never see. On the line of credit specifically, read the basis before you route: UCS pays 1–3% ON THE INITIAL DRAW ONLY, with no residual on any later draw, while GoKapital pays 2.5% of the TOTAL APPROVED AND ACCEPTED facility. A borrower approved for $100,000 who draws $20,000 is worth $600 at UCS and $2,500 at GoKapital — so the rule that sends term loans to UCS reverses on a line. The calculator shows it.",
  },
  primary: ONE_WEST_SLOT("credit"),
  secondary: {
    role: "Secondary",
    name: "United Capital Source",
    lenderId: "f73a9f64-d776-47a4-a0ac-b0a25a559faa",
    applications: [
      {
        label: "UCS Fillable ISO Merchant Application",
        url: LENDER_DOCS("f73a9f64-d776-47a4-a0ac-b0a25a559faa"),
        kind: "funder",
        product: "Term loan · line of credit · equipment · SBA · factoring",
        required: "required",
        note: "UCS's checklist: “a fully completed Merchant Application that is Signed and Dated within last 30 days” for every product — theirs or ours. Their form is product-neutral (it says “funding”, not advance). PDF on the UCS record → Documents tab.",
      },
      OUR_LOAN_APP("accepted", "UCS takes “either your application or ours”, signed and dated within 30 days."),
    ],
    liveToday: true,
    liveNote: "Live vendor, recipe ACTIVE. Can submit today. Agreement fully executed 01 Mar 2026.",
    routes: [
      {
        kind: "email",
        value: "isosubmissions@unitedcapitalsource.com",
        note: "Subject: the exact legal or DBA business name. Attach the most recent 4 months of bank statements as PDFs plus a completed application (ours or their fillable form), signed and dated within the last 30 days, and a voided merchant check (ISO Agreement §5E). The email body is their “Merchant Information Sheet” (page 2 of their checklist). UCS calls the merchant directly — tell the merchant before you submit",
      },
    ],
    portal: [],
    portalNote:
      "None. Their onboarding email, Referral Submission Checklist 2025, Compensation Schedule A and ISO Agreement are all email-only, and no login was ever issued. Submissions go to isosubmissions@unitedcapitalsource.com by email.",
    box: [
      { k: "Term loan", v: "$5,000 – $10,000,000 · 3 months to 10 years · daily, weekly or monthly" },
      { k: "Line of credit", v: "$1,000 – $1,000,000 · up to 36 months · weekly or monthly" },
      { k: "Also", v: "SBA $50K–$5M (lender_programs: 675 FICO, 5yr TIB; their 2025 checklist says 650+) · Equipment to $10M (575 FICO, 3mo TIB)" },
      { k: "Time in business", v: "12 months (term and LOC)" },
      { k: "Credit", v: "575" },
      { k: "Revenue", v: "about $25,000/mo · $300,000/yr" },
      { k: "Max positions", v: "2 open positions (term and LOC, per their checklist)" },
      { k: "Disqualifiers", v: "Any previous or current default · an open bankruptcy" },
      { k: "Term loan documents", v: "3–4 months of statements · over $100K, add a year-to-date P&L and balance sheet" },
      { k: "Line of credit documents", v: "Same box as term · over $150K, add the year-to-date P&L and balance sheet" },
      { k: "SBA documents", v: "650+ credit · 2–3 years of business and personal tax returns · year-to-date P&L and balance sheet · debt schedule · personal financial statement" },
      { k: "Equipment documents", v: "3+ months in business · 575+ credit · the invoice or quote · a tax return if over $150K" },
      { k: "NSF", v: "not recorded", missing: true },
      { k: "Excluded states / industries", v: "not recorded", missing: true },
    ],
    pricing: [
      { k: "Term loan", v: "From 1–4% per month" },
      { k: "Line of credit", v: "From 1% per month, interest-only available" },
      { k: "Speed", v: "1–3 business days to decision" },
    ],
    pay: {
      headline: "Term up to 10% · LOC 1–3%",
      basis:
        "Per the UCS ISO Compensation schedule: MCA up to 10% by rate sold, business term loan up to 10%, line of credit 1–3% ON THE INITIAL DRAW ONLY, SBA 50 basis points, equipment up to 10%. Paid on NET funded, not gross. Renewals pay 50% of that.",
      timing: "Schedule A says 5 business days; Agreement §2 says 30 business days, and the Agreement prevails — plan on 30. Separately: a default inside 30 days of funding claws back the whole lump sum, and UCS may set it off against anything else it owes us.",
    },
    track: "1 submission ever — an MCA, MF-2026-0013 Brideau Insurance, declined 2026-07-09. Zero term files have ever been sent. No contact attempt appears in our systems since 2026-07-09.",
    evidence: [
      "UCS ISO Compensation.pdf, Schedule A Rev 04-2018 — the per-product commission grid",
      "UCS ISO Agreement — FULLY EXECUTED: the PandaDoc certificate reads “completed by all parties” on 01 Mar 2026 (Ernesto Lee and Jared Weitz)",
      "UCS ISO Agreement — an ACTIVE-status quota of two merchants a month that “receive cash advances”, a 30-day referral clock, a 30-day default clawback, 24-month non-interference (§7)",
      "UCS Referral Submission Checklist 2025 — the email format and the per-product requirements",
      "UCS onboarding email and our GHL threads with Donald Romano and Colleen Spizuoco (July 2026)",
      "lender_programs — five product rows: term, LOC, MCA, SBA, equipment",
    ],
    gaps: [
      "ACTIVE status (§2) needs “two new merchants … each calendar month that receive cash advances” — whether term and line-of-credit deals count is unclear. Ask Donald",
      "Does the 30-day referral clock apply to term files, where underwriting legitimately runs longer? If the merchant has not signed within 30 days of our referral, we lose the commission",
      "Commission timing: Schedule A says 5 business days, Agreement §2 says 30, and the Agreement prevails — confirm with Donald",
      "Notice address: the Agreement says 1001 Franklin Ave; everywhere else says 1399 Franklin Ave Ste 200",
      "24-month non-interference clause (§7) — matters before any restructuring work touches a UCS merchant",
      "Their brand clause is UNREAD — relevant before anything Momentum-branded is printed",
      "The term desk is entirely unproven: no term file has ever been submitted",
    ],
    contacts: [
      { name: "Donald Romano", title: "Account Executive (signs as “Funding Associate”) — worked our only file, replied 2026-07-09. Call first", email: "donaldr@goucs.com", phone: "646-448-1709" },
      { name: "Colleen Spizuoco", title: "Business Development — replied 7/7 and 7/9, but only after a follow-up", email: "colleens@goucs.com", phone: "646-448-1711" },
      { name: "ISO submissions inbox", title: "first answer came only after a 7/7 nudge that copied Colleen", email: "isosubmissions@unitedcapitalsource.com" },
      { name: "Main line", email: "info@unitedcapitalsource.com", phone: "855-933-8638" },
    ],
  },
  secondary2: {
    role: "Secondary",
    name: "GoKapital",
    lenderId: "e5516b47-9167-4236-895c-0a108f0f7352",
    applications: [
      {
        label: "GoKapital Loan Application",
        url: "https://www.gokapital.com/wp-content/uploads/2022/07/GoKapitalLoanApplication.pdf",
        kind: "funder",
        product: "Term loan · line of credit · equipment",
        required: "accepted",
        note: "GoKapital's own LOAN APPLICATION — public PDF on gokapital.com, same text as the copy on their record (checked 2026-12-06). Adds a second owner, which ours lacks. Email it with the file to deals@gokapital.com; the form's own apply@gokapital.com is untested. SBA files use the SBA application instead (SBA-PFS-1 is on their record).",
      },
      OUR_LOAN_APP(undefined, "Not yet confirmed that GoKapital takes ours in place of their own Loan Application — send theirs if in doubt."),
    ],
    liveToday: true,
    liveNote: "Live vendor, recipe ACTIVE, five product rows. Can submit today by email.",
    routes: [
      {
        kind: "email",
        value: "deals@gokapital.com",
        note: "Replied the same morning on 2026-07-03, signed “GoKapital Processing”. Always include statements through the last full month. Their application form also lists apply@gokapital.com — untested, do not use it",
      },
    ],
    portal: [],
    portalNote:
      "None. Their welcome email “Thank You For Registering As A Broker” (from deals@gokapital.com, Feb 12 2026) says “START SUBMITTING DEALS: Via e-mail: deals@gokapital.com”. It also mentions an affiliate link for online applications, but that URL was lost and we do not have it. Ask for it.",
    box: [
      { k: "Term loan — CONTESTED", v: "Three sources disagree. Live broker-agreement page today: $30K–$350K, up to 10 years, 660. lender_programs: $10,000 – $350,000 · 1–5 years · monthly · 660 FICO · 24 months TIB · $250,000/yr. 2022 PDF: $10K–$250K, 500, 3 months TIB", missing: true },
      { k: "Line of credit — CONTESTED", v: "Three sources disagree. Live broker-agreement page today: $5K–$150K, 12 months, 660. lender_programs: $5,000 – $350,000 · 12–36 months per draw · weekly · 650 FICO · 36 months TIB · $15,000/mo · $5,000 average daily balance. 2022 PDF: $5K–$55K, 550, 2 years", missing: true },
      { k: "Why a LINE comes here, not to UCS", v: "Their LOC commission is paid on the TOTAL APPROVED AND ACCEPTED facility, where UCS pays on the first draw alone. On a lightly-drawn line that is four times the money to us for the same work — the one product on this line where GoKapital beats UCS outright" },
      { k: "Also", v: "MCA $20K–$5M (6% to us) · Equipment $20K–$5M (4%) · SBA $30K–$5M (1%)" },
      { k: "Term loan documents", v: "Application · 3 months of statements · a phone call with their analyst · 30 eligible states only, NOT FL, TX or NY" },
      { k: "Line of credit documents", v: "Application · 4 months of statements · driver's license · voided check" },
      { k: "SBA 7(a) documents", v: "SBA application · 12 months of statements · 2 years of business and personal taxes · year-to-date P&L and balance sheet · credit report" },
      { k: "Equipment documents", v: "Application · 4–6 months of statements · equipment invoice" },
      { k: "Max positions / NSF", v: "not recorded", missing: true },
      { k: "Excluded industries", v: "not recorded", missing: true },
    ],
    pricing: [
      { k: "Term loan", v: "6% – 25%" },
      { k: "Line of credit", v: "Draw fee 1.99–2.99%, from under 1% per month simple" },
      { k: "Speed", v: "Term: 24h to approve, 1–2 weeks to fund · LOC: same-day decision, next business day" },
    ],
    pay: {
      headline: "Term 2.5% · LOC 2.5% · MCA 6%",
      basis:
        "Published broker grid (Broker Referral Agreement, Exhibit A), broker tier / affiliate tier: MCA and revenue-based 6% / 2%; business term loan 2.5% / 0.5% on net funded; business line of credit 2.5% / 0.5% ON THE TOTAL APPROVED AND ACCEPTED amount, paid after the first draw; equipment leasing 4% / 1%; SBA 7(a) 1% / 0.5%; personal and start-up 3% / 1%; hard money real estate 2% / 0.25%; commercial mortgage 2% / 0.25%. Broker tier means we own the file through funding; affiliate tier means we supplied the lead only — on a term loan that is a five-fold difference, so work the file. Confirmed against GoKapital's public Broker Referral Agreement PDF (2022), Exhibit A — our own signed copy is NOT on file.",
      timing: "Paid on the 1st or the 15th. A file GoKapital classes as high-risk is held 45 business days. First agent with a signed contract and docs wins a duplicate submission. CLAWBACK (§5): “In the event a Client defaults within 45 business days of funding, Agent shall return to GK any and all commissions paid … within 10 days of written notice.”",
    },
    track: "1 submission (July 2026). It reached a decision, which is more than most. We have never had a named rep.",
    evidence: [
      "GoKapital welcome email “Thank You For Registering As A Broker” (deals@gokapital.com, Feb 12 2026) — registration and the email submission route",
      "GoKapital Broker Referral Agreement (public 2022 PDF), Exhibit A — the commission grid; §5 — the 45-business-day clawback",
      "Direct-deposit form, signed 2/1/2026",
      "GoKapital's live broker-agreement page — today's term and LOC box",
      "lender_programs — five product rows with full credit boxes",
      "GHL thread — deals@gokapital.com replied the same morning on 2026-07-03",
    ],
    gaps: [
      "NO signed Broker Referral Agreement and no W-9 are on file — we are registered (welcome email) and the direct-deposit form is signed, nothing more",
      "The term and line-of-credit credit box is CONTESTED: their live page, lender_programs and the 2022 PDF all disagree. Ask which is current before qualifying a borrower on it",
      "A GoKapital affiliate link for online applications is mentioned in the welcome email but the URL was lost — we may be leaving self-serve volume untracked",
      "Term pays a QUARTER of UCS — route term files to UCS unless UCS declines, or unless the borrower fits GoKapital and not UCS",
      "What makes a file “high-risk” — and therefore held 45 business days instead of paid on the 1st or 15th — is not defined anywhere we hold; §5's wording there is vague",
      "No named rep, ever. Four October emails to broker@ (singular, from 2022 PDFs) got no reply — they asked about a “debt restructuring program” GoKapital does not offer, and nobody ever called",
      "Address conflict: email signatures say 2150 Coral Way Suite 1; the website says 3191 Coral Way Ste 402-A",
    ],
    contacts: [
      { name: "Deals inbox", title: "submissions — has replied", email: "deals@gokapital.com" },
      { name: "Broker desk", title: "brokers@ is PLURAL — per the welcome email and their live site", email: "brokers@gokapital.com" },
      { name: "Direct line", phone: "305-749-5299" },
      { name: "Toll-free", phone: "866-257-2973" },
    ],
  },
  calculator: "term",
  checklist: [
    { id: "t-order", group: "Qualify", label: "You are going 1 West first, then UCS or GoKapital", hard: true, why: "Owner's ruling 2026-12-06: 1 West is primary on this line so a file can start immediately. UCS and GoKapital are the secondaries — pick between them on the product and the commission basis (the calculator). Know the tradeoff: one 1 West submission puts the file in front of 45–50 lenders at once, and it pays us a share of a number we have never seen." },
    { id: "t-product", group: "Qualify", label: "You know whether this is a term loan or a line of credit", hard: true, why: "Different boxes and very different commission, and the two funders pay a line of credit on DIFFERENT BASES. UCS: 1–3% of the first draw only, nothing on any later draw. GoKapital: 2.5% of the whole approved facility. The rule that sends term loans to UCS reverses on a line — price it before you route it." },
    { id: "t-tib", group: "Qualify", label: "12 months trading", hard: true, funder: "secondary" },
    { id: "t-fico", group: "Qualify", label: "FICO 575+", hard: true, funder: "secondary" },
    { id: "t-rev", group: "Qualify", label: "$25,000/mo · $300,000/yr", hard: true, funder: "secondary" },
    { id: "t-tib-gk", group: "Qualify", label: "24 months trading for a term loan · 36 for a line of credit", hard: true, funder: "secondary2", why: "Far higher than UCS on both. A borrower eighteen months in clears UCS and fails here, so check this before you route rather than after. These are the lender_programs figures, and GoKapital's box is CONTESTED — their live page and the 2022 PDF say different things. See the credit box." },
    { id: "t-fico-gk", group: "Qualify", label: "FICO 660 for a term loan · 650 for a line of credit", hard: true, funder: "secondary2", why: "CONTESTED. Their live page says 660 for both; the 2022 PDF says 500 term and 550 line. See the credit box." },
    { id: "t-rev-gk", group: "Qualify", label: "$250,000/yr for a term loan · $15,000/mo for a line of credit", hard: true, funder: "secondary2" },
    { id: "t-adb", group: "Qualify", label: "$5,000 average daily balance, on a line of credit", hard: true, funder: "secondary2" },
    { id: "t-time", group: "Qualify", label: "The borrower understands this is NOT same-day money", hard: true, why: "Term funds in 1–2 weeks at GoKapital. SBA runs 30–60 days. Set that expectation on call one." },
    { id: "t-app", group: "Collect", label: "Signed application", hard: true },
    { id: "t-stmt", group: "Collect", label: "4 months of statements — covers UCS and every GoKapital product except SBA", hard: true },
    { id: "t-fin", group: "Collect", label: "YTD P&L and balance sheet for anything over $250,000", why: "Standard for real credit, and the reason term files take longer than advances." },
    { id: "t-fuse", group: "Before you submit", funder: "secondary", label: "You know the 30-day referral fuse is running", hard: true, why: "If the merchant does not sign a Merchant Agreement within 30 days of referral, UCS owes us nothing. Term underwriting routinely runs past that." },
    { id: "t-lang", group: "Before you submit", label: "You are using LENDING language, not advance language", hard: true, why: "These are real credit products. Loan, borrower, term, draw, origination fee are all correct here — and must never be used on the Micro or MCA lines." },
    { id: "t-consumer", group: "Before you submit", label: "You are NOT placing a personal loan or a home equity line", hard: true, why: "Two of the products on offer through this line are consumer credit, not commercial: 1 West's partner guide carries a PERSONAL LOAN and a HOME EQUITY LINE among its eight products with no licensing caveat of any kind, and GoKapital's grid prices “personal and start-up” at 3%. Momentum is a commercial broker and nobody here has established that we are permitted to place consumer paper. Do not place it, and do not offer it, until somebody has. Owner Personal Credit is on the Coming soon tab — not offered yet." },
    { id: "t-price", group: "Before you submit", label: "You have priced it in the calculator above", hard: true, why: "This is the only line where both funders publish a per-product grid, and where the same borrower can be worth four times as much at one of them. A term loan pays up to 10% at UCS and 2.5% at GoKapital. SBA pays 50 basis points — $750 on a $150,000 file against $15,000 for a term loan of the same size. A line of credit flips the whole rule because of the basis. Run it before you route it; none of this is holdable in your head." },
    { id: "t-west", group: "Before you submit", funder: "primary", label: "You have told whoever forecasts that this file cannot be forecast", hard: true, why: "We are paid 50% of 1 West's own compensation when we broker the file and up to 25% when we refer it — and we have never seen that compensation figure on any deal. A 1 West file has real value and an unknown one. Record it as unknown rather than letting a pipeline figure be invented for it." },
  ],
  openQuestions: [
    "🚨 Ask Michael Bernier what 1 West's own compensation is on a term loan, a line of credit, SBA and equipment. We take 50% of it brokered and up to 25% referred, and we have never seen the number — so every file routed to 1 West — the primary on this line — is unpriceable, and the calculator says so rather than guessing.",
    "NEXT ACTION, UCS: call Donald Romano at 646-448-1709 and ask about Active-status counting, the 30-day clock on term files, and 5 vs 30 business days.",
    "Ask UCS whether term-loan volume counts toward ACTIVE status, or only cash advances. Their agreement says a month without two merchants who “receive cash advances” forfeits upfront AND residual compensation across the whole portfolio — on its face a term-only relationship here could earn nothing.",
    "Ask UCS whether the 30-day referral fuse applies to term files. It bites this line hardest: P&L and balance-sheet stips routinely push referral-to-signature past 30 days, and past 30 days the commission is gone however the deal funds.",
    "Ask GoKapital what makes a file high-risk — those are held 45 business days instead of paying on the 1st or 15th. §5's wording there is vague.",
    "NEXT ACTION, GoKapital: call 305-749-5299, then 866-257-2973, and ask for the broker account manager by name. Then email brokers@gokapital.com cc deals@gokapital.com from a Momentum identity, about term and line-of-credit only, asking for: a named rep; the affiliate link; our signed agreement copy; which credit box is current.",
    "Establish whether Momentum may place CONSUMER credit at all. Two of the products reachable through this line — 1 West's personal loan and home equity line, GoKapital's personal and start-up loan — are consumer products sold to us with no licensing caveat attached. Until this is answered the checklist says do not place them.",
    "🚨 Our submission recipes have no product dimension — one recipe per funder, and all three of these are MCA-shaped (application plus bank statements). A UCS term loan needs an application signed inside the last 30 days; a GoKapital term loan wants 3 months of statements plus a call with their analyst; 1 West's rep said 3–4 months depending on which lender picks it up. None of that can be stored today, so a term file pushed through the submit flow goes out on the advance recipe. Until that is fixed, package term files by this checklist and not by the recipe.",
    "Read UCS's and GoKapital's brand clauses before printing anything Momentum-branded.",
  ],
};

// ── 5 ── GIG ─────────────────────────────────────────────────────────────────
// The only line whose funder we have never spoken to. It is here because the
// link works and the borrower is one no other line can serve — not because
// the relationship is real. Everything unknown about it is printed.
const GIG: ProductLine = {
  id: "gig",
  applicationNote: { tone: "ok", text: "No application of ours. The merchant fills in Giggle's own application through our tracked link — nothing is signed with us." },
  tab: "Gig",
  name: "Momentum Gig",
  vocab: "advance",
  range: "up to $15,000 new · $20,000 repeat",
  tagline: "The self-employed borrower every other line turns away.",
  whoFor:
    "A 1099 contractor, sole proprietor, rideshare or delivery driver, or creator with 3 months of self-employed income. No FICO requirement and a PERSONAL bank account is accepted — this is the only line that can say either of those.",
  warning: {
    tone: "warn",
    title: "This line works, but we do not know what it pays",
    body:
      "Giggle's referral link is live and attribution is verified. But we hold NO commission rate, NO named contact, and we have never exchanged a single email with them. Zero files have gone through. Treat this as a tested link with unknown economics, not a funder relationship — and get a rate in writing before you build a campaign on it.",
  },
  primary: {
    role: "Primary",
    name: "Giggle Finance",
    lenderId: "7f0397ba-6367-43de-8c77-113c016a9477",
    applications: [
      {
        label: "Giggle application (our tracked link)",
        url: "https://flash.gigglefinance.com/frontend/home?flash_channel_id=679&flash_campaign_id=128&plid=146720",
        kind: "merchant-link",
        product: "Gig-worker advance",
        required: "required",
        note: "The merchant applies on Giggle's own form and connects their bank — Giggle: “Partners do not collect applications, bank statements…”. Opened 2026-12-06: lands on Giggle's apply page. Send the FULL link; plid=146720 is the only thing that pays us.",
      },
      {
        label: "Our application — not used",
        kind: "missing",
        product: "Gig-worker advance",
        required: "not-used",
        note: "Nothing of ours is signed on this line. Do not send the MCA application to a Giggle merchant.",
      },
    ],
    liveToday: true,
    liveNote: "Live vendor. Referral link works today — but it is the ONLY route; nothing is packaged or submitted.",
    routes: [
      {
        kind: "selfserve",
        value: "https://flash.gigglefinance.com/frontend/home?flash_channel_id=679&flash_campaign_id=128&plid=146720",
        note: "SEND THIS ONE. Our record flags it as the link to give a merchant",
      },
      {
        kind: "selfserve",
        value: "https://partners.gigglefinance.com/agentic-voice-inc/ernesto-lee",
        note: "Softer co-branded intro page; its “Let’s Get Funded” button forwards to the link above",
      },
    ],
    portal: [
      {
        url: "https://partners.gigglefinance.com",
        label: "Giggle partner portal (Partner.io)",
        note: "There IS a partner login: Partner.io emails a one-time sign-in link — no password. Accounts under sales@send.mfunding.net and sales@mfunding.net (approved 2026-07-03). It shows our referred leads (created, approved, won, churned) and training. Nothing is submitted here; merchants apply through our partner link.",
      },
    ],
    box: [
      { k: "Funding", v: "Up to $15,000 new · $20,000 on a repeat. Minimum NOT published" },
      { k: "Time in business", v: "3 months of 1099 or business income" },
      { k: "Credit", v: "NO FICO REQUIREMENT — “credit score is not a factor”; they judge banking history" },
      { k: "Revenue", v: "$2,500/mo · $3,000+ sitting in the account · 4+ deposits last month" },
      { k: "Account type", v: "PERSONAL bank accounts accepted — unique on this shelf" },
      { k: "Who does NOT qualify", v: "W-2-only earners" },
      { k: "Excluded states", v: "NEW YORK, CALIFORNIA and OREGON — do not send" },
      { k: "Documents", v: "None. Online application plus a bank-account connection" },
    ],
    pricing: [
      { k: "Shape", v: "Revenue-based advance, weekly payments that adjust with fluctuating income" },
      { k: "Speed", v: "Funded in minutes" },
      { k: "Factor / cost / term", v: "NOT RECORDED — we have never captured what this costs the borrower" },
    ],
    pay: {
      headline: "UNKNOWN",
      basis:
        "Our record says only “commission on funded deals plus ongoing renewal commission, tracked to plid=146720 — no rate published.” No points, no percentage, no structure has ever been recorded.",
      timing: "Not recorded.",
    },
    track:
      "Zero submissions, zero referrals recorded, and NO email from Giggle has ever been received. The only entry is an internal research note from 2026-07-29.",
    evidence: [
      "lenders.commission_notes — the referral link and the attribution warning, verbatim",
      "gigglefinance.com terms / FAQ / who-qualifies / partnerships, read 2026-08-11 (first-party, confidence high)",
    ],
    gaps: [
      "What they pay us — entirely unrecorded. The single blocking question",
      "Cost to the borrower: factor, fees and term all unrecorded, so we cannot explain the product honestly",
      "Minimum funding amount not published",
      "No named contact and no email ever exchanged — nothing that fixes a commission rate",
      "Our own record disagrees with itself on the URL: the funder record and the submission profile both hold the short gigglefinance.com/?plid=146720 form, which is NOT the full flash link above that the same record says to send",
    ],
    contacts: [],
  },
  noSecondary:
    "Confirmed twice, the second time by searching the credit BOXES rather than the vocabulary, because the first sweep had only keyword-matched. Of 125 lenders, 39 match something gig-adjacent and 36 of those are noise — “revenue-based” is boilerplate on 31 MCA records, “lyft” is a substring of “Uplyft”, and Capital Express’s 1099/independent-contractor/personal-account hits all describe OUR ISO relationship, not any merchant. Three lenders genuinely touch this borrower. FUNDERIAL was the one candidate the box search surfaced that keywords missed, and it does NOT belong here: a 500 FICO floor, four months of statements, no personal-account language anywhere, and a decline citing “Zelle/Cash Deposits”. It is a low-minimum business funder, not a gig funder. FUNDO holds the lowest box we have anywhere — $500–$10,000, 3 months, $1,500/mo — but our partner application has been DEAD FOR 90 DAYS: emailed support@fundo.com on 2026-07-29, and the only thing back was a Zendesk ticket-closed survey on 2026-08-12, which is not an approval. Their portal is post-approval only, so there is no way in until they let us in. Chasing (866) 393-8636 is the single action that would give this line a second funder. DAVID ALLEN CAPITAL has a literal gig product but our record says AVOID — an MLM-style agent-recruiting marketplace where agents earn 3–4% against our 8 points, never contacted. UPLYFT matched only on a stray substring and is a $5K–$5M workhorse, not a gig funder. Until Fundo answers, Giggle is a single point of failure for this entire line.",
  checklist: [
    { id: "g-type", group: "Qualify", label: "They earn 1099 or self-employed income — NOT W-2 only", hard: true, why: "A W-2-only earner does not qualify, full stop. This is the first question." },
    { id: "g-state", group: "Qualify", label: "They are NOT in New York, California or Oregon", hard: true, why: "Excluded, corroborated twice. Note this removes Sacramento — one of our six target markets — from this line entirely." },
    { id: "g-tib", group: "Qualify", label: "3 months of 1099 or business income", hard: true },
    { id: "g-rev", group: "Qualify", label: "$2,500/mo income, $3,000+ in the account, 4+ deposits last month", hard: true, why: "The balance and deposit-count tests are as real as the income test — they underwrite the bank connection, not a statement." },
    { id: "g-amt", group: "Qualify", label: "They need $15,000 or less", hard: true, why: "$15,000 new, $20,000 only on a repeat. Above that, this is the wrong line." },
    { id: "g-credit", group: "Qualify", label: "You have NOT asked about their credit score", why: "Credit is not a factor here. Asking creates an objection the funder does not have." },
    { id: "g-bank", group: "Set expectations", label: "They can connect a bank account on the spot", hard: true, why: "There are no bank statements to collect. The bank connection IS the underwriting, and it funds in minutes." },
    { id: "g-link", group: "Send it", label: "You sent the FULL flash.gigglefinance.com link with every parameter intact", hard: true, why: "Attribution is the plid=146720 parameter and nothing else. A shortener, a link preview or a merchant retyping it silently costs us the commission — and the application still works, which is what makes it easy to miss." },
    { id: "g-nocopy", group: "Send it", label: "You did NOT shorten, retype or paste it into a tool that rewrites links", hard: true, why: "Same reason. Send it in a channel that preserves query strings exactly." },
    { id: "g-log", group: "After", label: "You logged the referral against the deal yourself", hard: true, why: "Nothing comes back from Giggle — no email, no portal notification, no submission record. If you do not log it, there is no trace it happened." },
  ],
  openQuestions: [
    "What do they actually pay us, and when? Nothing is recorded, so every Gig referral today is unpriced.",
    "Get a named contact. We have never spoken to a human at Giggle.",
    "What does this cost the borrower? We cannot describe the product honestly without the factor and term.",
    "Fix the URL inconsistency: the record's own “send this one” link differs from the two fields the app surfaces.",
    "Chase Fundo on (866) 393-8636 — our partner application has sat dead for 90 days and they are the only possible second funder for this line.",
  ],
};

// ── 6 ── DEBT RELIEF ─────────────────────────────────────────────────────────
// The only line on this page where we are not placing capital. The merchant is
// already stacked and cannot take another advance; the product is getting the
// advances they ALREADY have renegotiated, or refinanced out with bank money.
//
// Two things make this line different from every other one here, and both are
// written onto the page rather than left to be learned:
//
//  1. It is WHITE-LABEL. The merchant is never told the partner's name. "VCF"
//     is an internal code and nothing else — it is in our pipeline stage labels
//     by mistake, not by design.
//  2. It must not be marketed publicly on this brand. Debt relief is a
//     PROHIBITED content category for A2P 10DLC, the public pages were pulled
//     for exactly that reason, and our SMS registration has been refused
//     repeatedly. Working a file is fine. Advertising the line is not.
const RELIEF: ProductLine = {
  id: "relief",
  applicationNote: { tone: "ok", text: "Neither product uses our application. Restructuring: VCF's Debt Restructuring Application + DR Debt Schedule. Bank term loan: VCF's Working Capital Application — VCF's cheat sheet says ours may stand in, and on a bank loan ours means Loan V1, never MCA paper." },
  tab: "Debt Relief",
  name: "Momentum Debt Relief",
  vocab: "relief",
  range: "$50,000+ of existing debt",
  tagline: "For the merchant who is already stacked and cannot take another advance.",
  whoFor:
    "A merchant being bled by daily or weekly debits on advances they already have. Being BEHIND is a qualifier here, not a disqualifier — this is the one line in the book that wants the file everybody else declines. It is also where a declined MCA merchant goes instead of into nurture.",
  warning: {
    tone: "stop",
    title: "Do not advertise this line on the Momentum brand",
    body:
      "Debt relief is a PROHIBITED content category for A2P 10DLC — not restricted, prohibited. The public /debt-relief page and the relief calculators were deliberately unrouted for that reason, and our SMS registration has been refused more than once. Working a file that comes to us is fine. Putting this product on mfunding.net, or texting a merchant about it, risks the registration the whole company needs. If this line is ever marketed, it needs its own domain and its own brand.",
  },
  primary: {
    role: "Primary",
    name: "MCA Debt Restructuring",
    lenderId: "ea733ace-66de-4804-8ed8-eb6da259a2d2",
    applications: [
      {
        label: "VCF Debt Restructuring Application",
        url: LENDER_DOCS("ea733ace-66de-4804-8ed8-eb6da259a2d2"),
        kind: "funder",
        product: "MCA debt restructuring",
        required: "required",
        note: "VCF's own DR Application — two owners, two signatures, “do not alter any portion”. Send with the VCF DR Business Debt Schedule (fillable). Both PDFs are on the VCF record → Documents tab.",
      },
      {
        label: "Our application — not used",
        kind: "missing",
        product: "MCA debt restructuring",
        required: "not-used",
        note: "Our MCA application is the wrong document here: nothing is advanced and nothing is lent. Use VCF's DR Application only.",
      },
    ],
    liveToday: true,
    liveNote:
      "Live vendor, onboarded, named contact who emailed us directly. Partner program is open to us.",
    routes: [
      {
        kind: "email",
        value: "partnerprogram@valuecapitalfunding.com",
        note: "The partner desk. Same address as our named contact",
      },
    ],
    portal: [],
    portalNote:
      "No portal and no login. The URL on the funder record is their public marketing page, not a submission portal — do not treat it as one.",
    box: [
      { k: "Qualifier", v: "$50,000+ of MCA and other high-cost business debt, combined. Confirmed by their principal on 2026-10-21 as the only hard number" },
      { k: "Business", v: "Must be US-based. Her words" },
      { k: "Credit", v: "No minimum FICO — confirmed on the call, not just published" },
      { k: "Collateral", v: "None" },
      { k: "Already behind?", v: "A QUALIFIER, not a disqualifier. Current-but-struggling, behind, and in default all qualify" },
      { k: "Minimum positions", v: "None. Her example was 3 advances totalling $50,000+, but the count is not the test — the combined balance is" },
      { k: "Maximum debt", v: "None stated. She was asked and gave no ceiling" },
      { k: "Approval", v: "They claim 90%+ approved, reviewed in 1–2 hours — their figure, not ours" },
      { k: "Revenue floor", v: "still not published by them and not recorded by us", missing: true },
      { k: "Time in business", v: "still not published by them and not recorded by us", missing: true },
      { k: "Excluded states", v: "still not published by them and not recorded by us", missing: true },
    ],
    pricing: [
      { k: "Shape", v: "Attorney-led renegotiation of the advances the merchant ALREADY has, with their current funders" },
      { k: "New borrowing", v: "None. Nothing is added to the balance sheet" },
      { k: "Upfront cost", v: "None. Published on their ISO page and confirmed by their principal on the 10/21 call: “No upfront costs or fees. Program fees are included in the merchant’s payments”" },
      { k: "How the fee is paid", v: "VCF’s own words: “built into your new lower weekly payment, inclusive of our fee from day one, and fully disclosed in a written, no-obligation proposal.” Pay-as-you-go, no enrolment fee. Do NOT describe it as free" },
      { k: "What VCF charges", v: "They publish no fee schedule on purpose — “every business we help is different”", missing: true },
    ],
    pay: {
      headline: "⚠ DISPUTED — the agreement says 7% to us, their principal says 3%",
      basis:
        "Two sources, and they do not agree. THE SIGNED AGREEMENT, §3 p.2: “For any Debt Restructuring/Debt Settlement cases successfully closed, Referral will receive a fee of seven percent (7%) of the amount of debt being restructured.” Flat 7%, no tier, no Schedule A, and no split — unlike the bank program in the very next sentence, which does state a 50/50. THEIR PRINCIPAL, Ferne Kornfeld, on a call with our processor on 2026-10-21: total compensation is 6% of the enrolled debt, split 50/50, so we receive 3% — her own example was $100,000 enrolled paying us $3,000. On a $150,000 book that is $10,500 by the paper and $4,500 by the phone call. Nobody here has resolved it, so do not promise a closer either number. The executed agreement is the governing instrument; the call is more recent and came from a principal, not a rep.",
      timing:
        "The agreement is SILENT — §3 says only “successfully closed”. Ferne Kornfeld answered it on the 10/21 call: paid MONTHLY, around the 15th, calculated on the payments the merchant actually cleared the previous month. So it arrives as a trickle across the life of the program and stops if the merchant drops out. That is her word, not a term of the contract. The “12–24 months” in our playbook and economics page was written by us; it matches her shape but no document.",
    },
    track:
      "ZERO. Not one deal has ever carried deal_type = vcf, nothing has ever been submitted to them, and nothing has ever been funded or serviced — despite a built pipeline, an intake function, a call playbook and a unit-economics calculator all standing ready. Every number on this card is what we were told or what they publish. None of it is something we have seen happen.",
    evidence: [
      "lenders.description — the onboarding email from Ferne Kornfeld, verbatim",
      "Partner Agreement (PA_-_W9_-_Revised.pdf) §3, p.2 — the compensation clause, quoted above verbatim. Five pages, no Schedule A, no rate table",
      "VCF ISO partner page (go.valuecapitalfunding.com) — attorney-led, $50K qualifier, no FICO, no collateral, no upfront fees",
      "valuecapitalfunding.com/pricing-and-fees/, modified 2026-08-27 — how the merchant pays, and their refusal to publish a schedule",
      "lenders.category — our 2026-08-11 web extraction, which already flags not_a_funder: true",
      "Processor funder worksheet, 2026-10-27 — a confirmed call with Ferne Kornfeld (Principal) on 2026-10-21 covering compensation, payment timing, qualification and the merchant document list. Everything on this card marked “confirmed on the call” comes from it, including the 6% / 50-50 figure",
    ],
    gaps: [
      "🚨 WHAT WE ARE ACTUALLY PAID. The signed agreement says 7% to us with no split; their principal said 6% total split 50/50, so 3% to us. That is more than double, and it is unresolved. Promise a closer nothing until Ferne confirms in writing which one governs",
      "What VCF itself charges the merchant — they deliberately publish no fee schedule, so we cannot sanity-check our 7% against their take",
      "Our lender_programs row for VCF is entirely null and marked inactive, so nothing in the app can match a merchant to this product automatically",
      "Positions, revenue floor, time in business and excluded states are all unpublished by them",
      "Whether a restructuring touches a funder we have a non-interference clause with — UCS carries 24 months and LCF carries one too. This is a lawyer question, not a closer question",
    ],
    contacts: [
      { name: "Ferne Kornfeld", title: "Principal — spoke with us 2026-10-21", email: "fernek@valuecapitalfunding.com", phone: "561-288-4510 office" },
      { name: "Ferne Kornfeld — text", phone: "561-486-9731" },
      { name: "Partner desk — submissions", email: "partnerprogram@valuecapitalfunding.com" },
      { name: "Partner desk — toll free", phone: "800-944-6280" },
    ],
  },
  secondary: {
    role: "Secondary",
    name: "Bank Term Loan & Line of Credit",
    lenderId: "ea733ace-66de-4804-8ed8-eb6da259a2d2",
    applications: [
      {
        label: "VCF Working Capital Application (Bank Term Loan)",
        url: LENDER_DOCS("ea733ace-66de-4804-8ed8-eb6da259a2d2"),
        kind: "funder",
        product: "Bank term loan / line of credit",
        required: "accepted",
        note: "VCF's own fillable form, sent with the VCF Business Debt Schedule (Bank Term Loan). Both PDFs are on the VCF record → Documents tab.",
      },
      OUR_LOAN_APP("accepted", "Bank term loan / line of credit only. VCF's cheat sheet says our own application may stand in for theirs — on a bank loan that means Loan V1, never MCA paper. Their Working Capital Application stays the first choice."),
    ],
    liveToday: true,
    liveNote:
      "Same partner, same desk, different program. Try this one FIRST when the merchant is still current on their payments — that is VCF's own triage rule.",
    routes: [
      { kind: "email", value: "partnerprogram@valuecapitalfunding.com", note: "Same desk — say which program you want" },
    ],
    portal: [],
    portalNote: "No portal and no login.",
    box: [
      { k: "⚠ Two of their own pages disagree", v: "Their merchant site and their ISO partner page state DIFFERENT boxes today. Both are below. Quote the ISO column — the merchant column will pre-qualify people their desk then turns down", missing: true },
      { k: "Credit", v: "640+ on all three bureaus — both pages agree" },
      { k: "Time in business", v: "ISO page 2+ years · merchant site says 1 year" },
      { k: "Revenue", v: "ISO page $250,000/yr · merchant site says $100,000/yr. Positive net income on both" },
      { k: "Amount", v: "ISO page: minimum $100,000, no maximum stated · merchant site: up to $350,000" },
      { k: "States", v: "All 50 — both pages agree, and neither names an excluded state" },
      { k: "Ownership", v: "51%+ US-citizen owned" },
      { k: "Excluded industries", v: "Transportation, logistics and cannabis. Both pages agree" },
    ],
    pricing: [
      { k: "Shape", v: "A 3–10 year bank or bank-style term loan whose purpose is to pay the MCA lenders off directly. Their words: not SBA, not an MCA" },
      { k: "Rate", v: "ISO page 15–22% APR · merchant site says 13–22%" },
      { k: "Term", v: "3 – 10 years" },
      { k: "Speed", v: "ISO page: decision 1–3 days, close 2–3 weeks · merchant site: pre-approval 3–4 days, funds 10–14 days" },
      { k: "Merchant’s fee", v: "A one-time success fee in points on a sliding scale by loan size, invoiced AFTER funding and usually paid from the proceeds. Their words: “not rolled into the loan balance, and never charged upfront.” The percentage is not published" },
    ],
    pay: {
      headline: "~2% net to us",
      basis:
        "Partner Agreement §3: “For the FDIC Bank Financing Program, funded transactions will pay 50% of the comp paid to VCF to the Referral.” So our half floats with whatever VCF earns — we do not set it and we do not see it. The ~2% net comes from the up-to-4% total on their ISO partner page, which §3 cites by link.",
      timing: "Not stated in the agreement.",
    },
    track: "ZERO, same as the restructuring program. No file has ever been sent.",
    evidence: [
      "VCF ISO bank-term-loan page (go.valuecapitalfunding.com/isobanktermloans) — the ISO column above",
      "valuecapitalfunding.com/mca-debt-refinancing/, modified 2026-09-04 — the merchant column above",
      "Partner Agreement (PA_-_W9_-_Revised.pdf) §3, p.2 — the 50/50 on this program, verbatim",
    ],
    gaps: [
      "Their two public pages contradict each other on four fields. Nobody has asked them which is current",
      "Which bank actually lends. “FDIC” describes a bank's deposit insurance, NOT this loan — never call it an FDIC-insured loan",
      "Commission timing unrecorded",
    ],
    contacts: [
      { name: "Ferne Kornfeld", email: "partnerprogram@valuecapitalfunding.com", phone: "561-288-4510" },
    ],
  },
  checklist: [
    { id: "r-white", group: "Before you open your mouth", label: "You will NOT name the partner to the merchant", hard: true, why: "This line is white-label. The merchant buys Momentum Debt Relief. “VCF” is an internal code — it appears in our own pipeline stage labels by mistake, so do not read your screen aloud." },
    { id: "r-nosms", group: "Before you open your mouth", label: "You are calling, not texting", hard: true, why: "Debt relief is a prohibited A2P 10DLC category. A text about this line risks the SMS registration the whole company is waiting on. No exceptions, no templates." },
    { id: "r-noclaim", group: "Before you open your mouth", label: "You will not quote a savings percentage or a dollar figure", hard: true, why: "The “50–75%” in the old call script and the playbook has NO substantiation behind it — our own disclosure file still has the source as an empty placeholder. Say payments may be reduced and that a specialist reviews their actual numbers first." },
    { id: "r-nolawyer", group: "Before you open your mouth", label: "You have said we are not a law firm and you are not giving legal advice", hard: true, why: "The program is attorney-led on their side. We are the referral. Blur that and you are practising law." },
    { id: "r-debt", group: "Qualify", label: "$50,000 or more of combined MCA and high-cost business debt", hard: true, why: "The one hard qualifier. Under it, this line does not apply." },
    { id: "r-which", group: "Qualify", label: "You know whether they are CURRENT or BEHIND on payments", hard: true, why: "It picks the program. Current → try the bank refinance first. Behind, stacked, or already declined → restructuring. That is VCF's own triage rule." },
    { id: "r-640", group: "Qualify", label: "For the bank refinance only — 640+ FICO, 2+ years trading, $250,000/yr, positive net income", hard: true, why: "Use the ISO-page figures. Their merchant site publishes a softer box that their own desk does not honour." },
    { id: "r-risk", group: "Qualify", label: "You have told them the risks, not just the upside", hard: true, why: "Renegotiating can mean collections activity, a breach claim from a funder, exposure under a personal guaranty, and possible tax on any amount reduced. A merchant who hears only the upside may stop paying on their own, and that is the worst outcome on this line." },
    { id: "r-stop", group: "Qualify", label: "You have NOT told them to stop paying anybody", hard: true },
    { id: "r-pos", group: "Collect", label: "Every open position: funder, balance, payment amount, frequency", hard: true, why: "The positions analysis is the whole file. A missing position is a plan that falls apart in week two." },
    { id: "r-stmt", group: "Collect", label: "Bank statements showing the debits", hard: true },
    { id: "r-agr", group: "Collect", label: "The merchant's existing advance agreements", hard: true, why: "The renegotiation is against those contracts. Without them the attorney is guessing." },
    { id: "r-conflict", group: "Before you submit", label: "You have checked whether any position is held by a funder WE placed", hard: true, why: "We are an MCA broker helping unwind MCAs. If one of those positions is with UCS or LCF we may have a non-interference clause of our own in the way. Escalate — do not decide this on a call." },
    { id: "r-app", group: "Collect", label: "The one-page application", hard: true, why: "Their principal named exactly four things on the 10/21 call: a one-page application, the merchant's MCA contracts, a couple of bank statements, and the position detail. That is the whole file — it is a short one." },
    { id: "r-attorney", group: "Before you submit", label: "The merchant knows an attorney will speak with them before they enrol", hard: true, why: "It is a step in VCF's own process, not a courtesy — their assigned attorney talks to the merchant before anything is signed, and the merchant is shown the program details, the fees and the payment structure first. Say it on the call: it is the most reassuring true thing about this program." },
    { id: "r-expect", group: "Before you submit", label: "You have quoted NOBODY a commission figure on this line", hard: true, why: "What we earn is in dispute — the signed agreement says 7% of the restructured debt to us, their principal said on 10/21 that it is 6% total split 50/50, so 3%. Both are on this card. Until it is settled in writing, quote neither to a closer and never to a merchant. What IS settled is the shape: paid monthly, around the 15th, on what the merchant actually cleared the month before — so if they drop out, our money stops." },
  ],
  openQuestions: [
    "🚨 FIRST. Get Ferne Kornfeld to confirm our compensation in writing. The executed Partner Agreement §3 says 7% of the restructured debt to us with no split; she told our processor on 2026-10-21 that it is 6% total split 50/50, so 3%. Until that is settled, the economics of this entire line are unknown to within a factor of two.",
    "Fill in the lender_programs row — every field is null and it is marked inactive, so no merchant can be matched to this product by the app.",
    "Ask VCF which of their two published boxes is current — their merchant site and their ISO page disagree on time in business, revenue, maximum amount and APR.",
    "Counsel question, one sentence: does helping a merchant renegotiate an advance held by a funder we have a non-interference clause with (UCS, 24 months; LCF) breach that clause?",
    "Which bank actually makes the term loan?",
    "Kill the “50–75% payment reduction” claim in playbooks.ts and the call scripts, or get written substantiation from VCF for it.",
    "Our funder record classifies VCF as an MCA funder. They fund nothing — fix funding_products and lender_types so nothing routes them a deal they cannot take.",
  ],
};

// ── 7 ── ASSET-BACKED LENDING ────────────────────────────────────────────────
// Owner's decision 2026-12-06. A credit product, so lending language is
// correct. 1 West is the ONLY funder we have for it, so it is the PRIMARY here
// and nowhere else. Every figure comes from the 1 West Partner Guide (filed
// 2026-10-30, lender_documents 6626a9c3), which is one page and says nothing
// about collateral types, documents or what 1 West earns — so those are
// printed as unknown rather than filled in.
const ASSET: ProductLine = {
  id: "asset",
  applicationNote: { tone: "ok", showLoanTemplate: true, text: "Credit line — our application is Loan V1 (lending language). Never send MCA paper on an asset-backed file. Or use 1 West's Package form, or send the borrower our 1 West ISO link so they sign 1 West's own application." },
  tab: "Asset-Backed",
  name: "Momentum Asset-Backed Lending",
  vocab: "credit",
  range: "$10,000 – $10,000,000 (receivables) · $100,000+ (commercial property)",
  tagline: "Credit secured by the business's unpaid invoices or by commercial property, placed through 1 West.",
  whoFor:
    "Two kinds of file, both from 1 West's Nov 2026 product sheets. (1) A B2B business, 2+ years old, with unpaid client invoices that needs $10,000 or more: receivables financing, about 2 weeks, repaid as the invoices pay. 1 West says the minimums are 2+ years in business, $10K+ monthly revenue and 550+ FICO, and that client creditworthiness matters most. It is lending against receivables, not invoice factoring. (2) A business buying, renovating or borrowing against COMMERCIAL property, $100,000 or more: 2–3 weeks, 1–30 years, equity of 50% or more or a down payment. Not known whether the business invoices other businesses? Ask before offering this line.",
  warning: {
    tone: "warn",
    title: "One funder, never used for this product, and we do not know what it pays",
    body:
      "1 West is the only route we have to asset-backed financing, and we have never sent them an asset-backed file. Three things are unknown and are printed below as unknown: which collateral types they accept, what 1 West earns on the deal (we get 50% of it brokered, up to 25% referred), and which documents the file needs. Do not quote a rate, a timeline beyond their published 2–4 weeks, or a dollar commission.",
  },
  primary: ONE_WEST_SLOT("asset"),
  noSecondary:
    "1 West is the only funder in our network with an asset-backed product, per the owner's decision of 2026-12-06. No second funder is listed rather than padding the slot with one that cannot take the file.",
  checklist: [
    { id: "a-amt", group: "Qualify on the call", label: "They need $10,000 or more against invoices, or $100,000 or more against commercial property", hard: true, why: "1 West's Accounts Receivable Financing sheet starts at $10K and its Real Estate Financing sheet at $100K (both Updated Nov 2026). Receivables financing needs a B2B business with unpaid invoices and 2+ years in business — ask before you offer it." },
    { id: "a-band", group: "Qualify on the call", label: "Receivables: 2+ years in business, $10K+ monthly revenue, 550+ FICO. Property: 50%+ equity or a down payment", hard: true, why: "1 West's minimums to submit, from the Accounts Receivable Financing and Real Estate Financing sheets (Updated Nov 2026). 1 West says receivables financing is not a fit for “No receivables or creditworthy clients” or “Under 2 years in business”." },
    { id: "a-asset", group: "Qualify on the call", label: "You know what secures it: unpaid B2B invoices (get the A/R aging report) or a commercial property", hard: true, why: "1 West says of receivables: “Client creditworthiness matters most. Stable or growing income and a clean A/R report make the strongest file.” Residential property is not a fit for their real-estate product. Any other kind of collateral: ask 1 West (Mike Bernier, mike@1west.com) before promising anything." },
    { id: "a-time", group: "Qualify on the call", label: "The borrower understands this takes 2–4 weeks", hard: true, why: "1 West's published time to fund for asset-backed. It is not same-day money." },
    { id: "a-lang", group: "Qualify on the call", label: "You are using LENDING language", why: "This is credit. Loan, borrower, term, collateral, APR are all correct here — never on the advance lines." },
    { id: "a-lop", group: "Decide", label: "Package if they will give documents; Lead if they won't", hard: true, why: "Package = the full file and 50% of 1 West's compensation. Lead = business plus one contact, up to 25%, and 1 West does the rest. A Lead still reaches 1 West's whole lender pool, and a later Package for the same merchant may be a duplicate — check 1 West's Deals list first." },
    { id: "a-docs", group: "Collect", label: "Receivables: A/R aging report, business debt schedule, 2 years of business tax returns, interim YTD P&L and balance sheet, last 4 months of business bank statements", hard: true, why: "1 West's docs-to-submit list on the Accounts Receivable Financing sheet (Updated Nov 2026). For commercial property the sheet lists: 1003 application, personal financial statement, real estate schedule, 2 years of business tax returns, last 4 months of business bank statements. Every 1 West deal needs at least 4 months of statements: “No statements, no submission.”" },
    { id: "a-ssn", group: "Collect", label: "Owner's SSN", why: "1 West's reps required it on brokered files. It is optional on our own form." },
    { id: "a-consent", group: "Before you submit", label: "The owner agreed to be contacted by 1 West and its lenders, and the deal records how, when and on which number", hard: true, why: "The Lead form makes US confirm that consent — calls, texts and email from 1 West and its lending partners — and say we can prove it. Record the date, the channel (signed application or the call), the mobile number and who took it. Never tick that box on an assumption." },
    { id: "a-notes", group: "Before you submit", label: "\u201CYour salesperson\u201D = Dr. Ernesto Lee · \u201CYour tracking ID\u201D = our MF- deal number", hard: true, why: ONE_WEST_NOTES_RULE },
    { id: "a-nofig", group: "Before you submit", label: "You have quoted NOBODY a commission figure on this line", hard: true, why: "We take a share of 1 West's compensation, and we do not know what that is on an asset-backed deal. Record it as unknown." },
  ],
  openQuestions: [
    "Which collateral types does 1 West accept on asset-backed financing? The Partner Guide names none. Ask Mike Bernier (mike@1west.com, (516) 272-2110).",
    "What is 1 West's own compensation on an asset-backed deal? We get 50% of it brokered and up to 25% referred, and nobody has asked what it is — so nothing on this line can be forecast.",
    "Which documents does an asset-backed file need? 1 West publishes no list.",
    "Does the marketplace-wide qualification band apply to asset-backed as printed, or does the lender that takes the file set its own floor?",
    "There is no merchant one-pager for this line yet. (Product Fit scores it since 1fff8e9 — but the asset-to-pledge check can never pass until 1 West names its collateral types, so the best it can say is \"fits if…\".)",
  ],
};

/**
 * Lines that are NOT offered yet. Deliberately NOT in LINES: Product Fit reads
 * LINES (and its own fixed LINE_IDS), so nothing here can ever be scored,
 * recommended or routed. The page renders these as a "Coming soon" tab only.
 */
export type ComingSoonLine = {
  id: string;
  tab: string;
  name: string;
  products: string;
  status: string;
  points: { k: string; v: string }[];
};
export const COMING_SOON_LINES: ComingSoonLine[] = [
  {
    id: "soon-personal",
    tab: "Coming soon",
    name: "Owner Personal Credit",
    products: "Personal loan · home equity line",
    status: "Not offered yet — do not submit, do not quote",
    points: [
      { k: "Status", v: "COMING SOON. Not offered yet. Do not submit a file, do not quote a rate or a range, do not promise it to an owner." },
      { k: "Why not yet", v: "This is CONSUMER credit, not commercial. A home equity line needs mortgage-originator licensing; personal-loan referrals need counsel's state-by-state sign-off. Neither is in place." },
      { k: "When it is cleared", v: "It routes to 1 West as a LEAD (1 West's partner guide lists both products). Until then the 1 West product map marks both rows COMING SOON." },
      { k: "If an owner asks today", v: "Say it is not something we offer yet. Work the business-side need on the lines that fit." },
    ],
  },
];

export const LINES: ProductLine[] = [MICRO, WORKING_CAPITAL, BRIDGE, TERM, ASSET, GIG, RELIEF];

// ─────────────────────────────────────────────────────────────────────────────
// State coverage — DATA for Product Fit's state gate (one mechanism, every slot)
//
// One row per funder slot (optionally per product on that slot). Product Fit
// reads this table and nothing else to decide a state gate:
//
//   · `all`      — the funder's box says it funds every state        → PASS
//   · `excludes` — the box names states it will not fund              → PASS / FAIL
//   · `only`     — the funder publishes a list of eligible states     → PASS / FAIL
//   · no row     — coverage is NOT on file                            → UNKNOWN:
//                  "Confirm <funder> funds <state>". Never a fail, never a pass.
//
// THIS IS A COPY. The system of record is lender_programs.excluded_states
// ([] = all states, sourced · NULL = not on file · [..] = excluded). Product Fit is
// pure and also runs in the browser, so it cannot read the database; drift is caught
// by `deno run -A scripts/check-state-coverage-drift.ts` (read-only, exits 1 on any
// state that differs). Last reconciled against the DB: 2026-12-27.
//
// To record another funder's states, ADD A ROW — no code changes. `citeKey` is
// the box row the rule was read from (so the gate shows the funder's own text);
// `source` says where the list itself came from when the box row only summarises
// it, and `verifiedNote` says how fresh it is. Do not add a row from memory: a
// wrong `all` turns a real exclusion into a pass.
// ─────────────────────────────────────────────────────────────────────────────
export type StateCoverageRule =
  | { kind: "all" }
  /** `states` = the FUNDER's own exclusions (must equal lender_programs.excluded_states).
   *  `ours` = states WE hold back for our own reasons — gated the same, but not a funder rule. */
  | { kind: "excludes"; states: string[]; ours?: string[] }
  | { kind: "only"; states: string[] };

export type StateCoverageRow = {
  line: string;
  slot: "primary" | "secondary" | "secondary2" | "last";
  /** When set, the row applies only to this product on the slot ("Term loan"). */
  product?: string;
  rule: StateCoverageRule;
  /** Box row (FunderSlot.box[].k) the rule was read from. */
  citeKey: string;
  /** Where the state list came from, when it is not spelled out in the box row. */
  source?: string;
  /** How fresh the rule is, in words — shown next to a fail so nobody reads an old list as today's. */
  verifiedNote?: string;
};

/** GoKapital's Business Term Loan footprint — 2022 Business Loan Product Summary (research/FUNDER_MASTER_REFERENCE.md §5). */
export const GOKAPITAL_TERM_LOAN_STATES = [
  "AL", "AZ", "CA", "DC", "DE", "HI", "ID", "IA", "IL", "IN", "KS", "KY", "LA", "MD", "ME",
  "MS", "MO", "NE", "NH", "NJ", "NM", "NC", "OH", "OR", "SC", "UT", "VA", "WA", "WI", "WY",
];

export const STATE_COVERAGE: StateCoverageRow[] = [
  // Micro — Bitty's excluded states are "not recorded": deliberately NO row.
  { line: "micro", slot: "secondary", rule: { kind: "excludes", states: ["TX", "ND"] }, citeKey: "Excluded states" },
  // Working Capital
  { line: "wc", slot: "primary", rule: { kind: "all" }, citeKey: "States" },
  { line: "wc", slot: "secondary", rule: { kind: "all" }, citeKey: "States" },
  { line: "wc", slot: "last", rule: { kind: "all" }, citeKey: "States" },
  // Bridge — TX/ND are Lendini's own exclusions. CA is OURS: Lendini requires a
  // CA DFPI-licensed broker and nobody has confirmed we hold that licence (see the
  // line warning), so California is treated as excluded until somebody does.
  // UT: lender_programs (2026-12-27), sourced there to the lendini.com FAQ ("excluding Utah").
  {
    line: "bridge", slot: "primary", rule: { kind: "excludes", states: ["TX", "ND", "UT"], ours: ["CA"] }, citeKey: "Excluded states",
    source: "TX, ND: Lendini's guidelines and the 2026-10-23 call · UT: lendini.com FAQ, per lender_programs",
    verifiedNote: "until our CA DFPI broker licence is confirmed",
  },
  { line: "bridge", slot: "secondary", rule: { kind: "all" }, citeKey: "States" },
  { line: "bridge", slot: "last", rule: { kind: "all" }, citeKey: "States" },
  // Term & LOC — 1 West: no restricted states. UCS: "not recorded" → NO row.
  { line: "term", slot: "primary", rule: { kind: "all" }, citeKey: "States" },
  // GoKapital: per PRODUCT. The 30-state list is the TERM LOAN only — it must never
  // block their other programs (their MCA program funds Texas).
  {
    line: "term", slot: "secondary2", product: "Term loan", rule: { kind: "only", states: GOKAPITAL_TERM_LOAN_STATES }, citeKey: "Term loan documents",
    source: "GoKapital 2022 Business Loan Product Summary — the 30 eligible states",
    verifiedNote: "their 2022 Business Loan Product Summary; not re-verified on their current site, which only says “Not every program is available in every state”",
  },
  {
    line: "term", slot: "secondary2", product: "Line of credit", rule: { kind: "excludes", states: ["VT", "ND", "SD"] }, citeKey: "Line of credit — CONTESTED",
    source: "gokapital.com/business-line-of-credit, per lender_programs (2026-12-27)",
  },
  // Asset-Backed — "not published for asset-backed" → NO row.
  // Gig
  { line: "gig", slot: "primary", rule: { kind: "excludes", states: ["NY", "CA", "OR"] }, citeKey: "Excluded states" },
  // Debt Relief — restructuring (primary): "still not published" → NO row. Bank refinance (secondary): all 50.
  { line: "relief", slot: "secondary", rule: { kind: "all" }, citeKey: "States" },
];

// ─────────────────────────────────────────────────────────────────────────────
// BROKER REGISTRATION — which state × product class needs US to hold a broker
// filing before we may broker (or refer) the deal. Owner's rule 2026-12-28: "in
// product fit and the product, we need to make sure that we take this into
// account, and it has to be per product."
//
// SOURCE AND STATUS OF THIS TABLE: read from primary statute text on 2026-12-28 by
// a research pass. It is NOT yet confirmed by counsel. Do not treat a row here as
// legal advice; treat it as the working rule until counsel answers.
//
// FACT (owner, 2026-12-28): the company holds NO state broker registration or
// licence anywhere today. What we hold is a SETTING, not code:
// platform_settings key `broker_registrations` (see BrokerRegistrations below).
// An absent key means "registered nowhere".
//
// Reading the table:
//   · a state × class that is NOT listed needs no filing;
//   · "filing_needed" + not registered → that path is not recommendable for that
//     merchant (a known fact — it blocks);
//   · "unclear" → never a block; a "confirm with counsel" item;
//   · `upTo` → the filing applies only up to that amount (CT ≤ $250,000,
//     MO ≤ $500,000, VT under $1,000,000). Above it, no filing. `upTo` is set only
//     where the research stated a threshold for that product class.
//   · `route` → a possible lawful route that is NOT a pass; shown as a note.
// ─────────────────────────────────────────────────────────────────────────────
export type BrokerProductClass = "advance" | "loan" | "sba" | "equipment" | "relief";

export type BrokerFilingRow = {
  state: string;
  product: BrokerProductClass;
  status: "filing_needed" | "unclear";
  /** The statute, as the research pass cited it. */
  cite: string;
  /** The filing applies only up to this amount. */
  upTo?: { amount: number; inclusive: boolean };
  note?: string;
  /** A possible route that does NOT clear the gate — surfaced as a note. */
  route?: string;
};

/** In plain words, for the reason text. */
export const BROKER_CLASS_WORDS: Record<BrokerProductClass, string> = {
  advance: "advances",
  loan: "term loans and lines of credit",
  sba: "SBA loans",
  equipment: "equipment financing",
  relief: "debt-relief referrals",
};

export const BROKER_STATE_NAMES: Record<string, string> = {
  TX: "Texas", VA: "Virginia", CT: "Connecticut", MO: "Missouri", ND: "North Dakota", CA: "California", VT: "Vermont",
};

const NO_REFERRAL_CARVE_OUT = "Referring the merchant instead of brokering does not clear this — the statute has no referral carve-out.";
const MO_ROUTE = "Possible route (not a pass): a flat-fee referral. Confirm with counsel before using it.";
const CA_ROUTE =
  "Possible route (not a pass): passing contact details only to a licensed lender, on a loan at 36% APR or under. Confirm with counsel before using it.";

export const BROKER_FILING: BrokerFilingRow[] = [
  // ── Advances / sales-based financing: Working Capital, Micro, Bridge, Gig, and any 1 West advance ──
  { state: "TX", product: "advance", status: "filing_needed", cite: "Tex. Fin. Code ch. 398", route: NO_REFERRAL_CARVE_OUT },
  { state: "VA", product: "advance", status: "filing_needed", cite: "Va. Code § 6.2-2230", route: NO_REFERRAL_CARVE_OUT },
  { state: "CT", product: "advance", status: "filing_needed", cite: "Conn. Gen. Stat. §§ 36a-861, 36a-870", upTo: { amount: 250_000, inclusive: true }, route: NO_REFERRAL_CARVE_OUT },
  { state: "MO", product: "advance", status: "filing_needed", cite: "RSMo § 427.300", upTo: { amount: 500_000, inclusive: true }, note: "The filing carries a $10,000 bond.", route: MO_ROUTE },
  { state: "ND", product: "advance", status: "unclear", cite: "N.D.C.C. § 13-04.1-02", route: NO_REFERRAL_CARVE_OUT },

  // ── Term loan, line of credit, asset-backed lending ──
  { state: "MO", product: "loan", status: "filing_needed", cite: "RSMo § 427.300", upTo: { amount: 500_000, inclusive: true }, route: MO_ROUTE },
  { state: "CA", product: "loan", status: "filing_needed", cite: "Cal. Fin. Code § 22100", route: CA_ROUTE },
  { state: "ND", product: "loan", status: "filing_needed", cite: "N.D.C.C. § 13-04.1-02", route: NO_REFERRAL_CARVE_OUT },
  { state: "VT", product: "loan", status: "filing_needed", cite: "8 V.S.A. §§ 2200, 2201", upTo: { amount: 1_000_000, inclusive: false }, route: "Referring the merchant instead of brokering does not clear this — a referral is expressly inside the Vermont statute." },

  // ── SBA ──
  { state: "ND", product: "sba", status: "filing_needed", cite: "N.D.C.C. § 13-04.1-02", route: NO_REFERRAL_CARVE_OUT },
  { state: "VT", product: "sba", status: "filing_needed", cite: "8 V.S.A. §§ 2200, 2201", route: "Referring the merchant instead of brokering does not clear this — a referral is expressly inside the Vermont statute." },
  { state: "MO", product: "sba", status: "unclear", cite: "RSMo § 427.300" },
  { state: "CA", product: "sba", status: "unclear", cite: "Cal. Fin. Code § 22100" },

  // ── Equipment financing ──
  { state: "CA", product: "equipment", status: "filing_needed", cite: "Cal. Fin. Code § 22100", note: "Applies to equipment loans.", route: CA_ROUTE },
  { state: "ND", product: "equipment", status: "filing_needed", cite: "N.D.C.C. § 13-04.1-02", note: "Applies to equipment loans.", route: NO_REFERRAL_CARVE_OUT },
  { state: "VT", product: "equipment", status: "filing_needed", cite: "8 V.S.A. §§ 2200, 2201", note: "Applies to equipment loans.", route: "Referring the merchant instead of brokering does not clear this — a referral is expressly inside the Vermont statute." },
  { state: "MO", product: "equipment", status: "filing_needed", cite: "RSMo § 427.300", note: "Applies to equipment LOANS; equipment leases are excluded.", route: MO_ROUTE },

  // ── Debt relief / restructuring referral ──
  { state: "TX", product: "relief", status: "unclear", cite: "Tex. Fin. Code ch. 398" },
  { state: "MO", product: "relief", status: "unclear", cite: "RSMo § 427.300" },
  { state: "VT", product: "relief", status: "unclear", cite: "8 V.S.A. §§ 2200, 2201" },
  { state: "ND", product: "relief", status: "unclear", cite: "N.D.C.C. § 13-04.1-02", note: "Filing likely needed." },
];

/**
 * What we hold — the VALUE of platform_settings.broker_registrations.
 *   { "TX": { "advance": { "registered_on": "2027-01-05" } } }
 * A cell counts as registered when `registered_on` is a date on or before today
 * and `expires_on` (optional) has not passed. Absent key / state / class = not registered.
 */
export type BrokerRegistrations = Record<string, Partial<Record<BrokerProductClass, { registered_on?: string | null; expires_on?: string | null; reference?: string | null }>>>;
export const BROKER_REGISTRATIONS_SETTING_KEY = "broker_registrations";

/** Which registration class a line's product falls in. */
export function brokerClassOf(lineId: string, product?: string | null): BrokerProductClass {
  if (lineId === "relief") return "relief";
  if (lineId === "term") {
    if (product && /equipment/i.test(product)) return "equipment";
    if (product && /\bsba\b/i.test(product)) return "sba";
    return "loan";
  }
  if (lineId === "asset") return "loan";
  return "advance"; // wc, micro, bridge, gig — and 1 West as last resort on those lines
}
