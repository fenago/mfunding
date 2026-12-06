// ─────────────────────────────────────────────────────────────────────────────
// Womb to tomb — every product line's process, what the application must
// carry, and what documents each funder on the line wants.
//
// Built 2026-12-06 from a read-only sweep of lender_programs,
// funder_submission_profiles, funder_doc_facts and lenders.submission_notes
// (every item carries its source in `src`). Two rules:
//
//  1. Our application is ONE form, built for an MCA (MerchantApplicationModal
//     AppForm / mca_applications / application-fields.ts). Anything a line
//     needs that the form does not capture is marked `gap: true` — that list
//     is the whole point of this file. Never quietly drop a gap.
//  2. Where two sources disagree the item says so (`conflict`). We do not pick
//     a winner on a funder's behalf.
// ─────────────────────────────────────────────────────────────────────────────

export type Who = "Setter" | "Closer" | "Processor" | "Funder" | "Merchant";

export type FlowStep = {
  title: string;
  who: Who;
  detail: string;
  /** Things that stop the file at this step. */
  stops?: string[];
  /** Where a file goes instead when this step fails. */
  fallback?: string;
};

export type CollectItem = {
  label: string;
  /** true = our MCA application does NOT capture this today. */
  gap?: boolean;
  why?: string;
};

export type DocItem = {
  doc: string;
  when: "submit" | "contract" | "funding" | "post-approval";
  /** When it is only needed sometimes. */
  condition?: string;
  /**
   * How we can file it today. `type` = has its own document type;
   * `other` = no document type, can only go in as "other"; `none` = not
   * something we collect at all (the funder handles it).
   */
  file: "type" | "other" | "none";
  conflict?: string;
  src: string;
};

export type FunderDocs = {
  funder: string;
  product?: string;
  route: string;
  docs: DocItem[];
  notes?: string[];
};

export type LineFlow = {
  steps: FlowStep[];
  collect: CollectItem[];
  funders: FunderDocs[];
  /** Plain statement of what blocks this line today, if anything. */
  blockers?: string[];
};

/** What the one application we have captures today — shown once, on every line. */
export const OUR_APP_COLLECTS: { group: string; fields: string[] }[] = [
  { group: "Business", fields: ["Legal name", "DBA", "Entity type", "EIN", "Start date", "Phone", "Email", "Address", "Website", "Industry"] },
  { group: "Owner — ONE only", fields: ["Name", "Title", "Ownership %", "SSN (optional)", "DOB", "Email", "Cell", "Home address", "Driver's licence # + state"] },
  { group: "Bank", fields: ["Bank name", "Routing", "Account", "Account type"] },
  { group: "Funding", fields: ["Amount", "Use of funds", "Monthly revenue", "Avg daily balance", "# open positions", "Total existing balance"] },
  { group: "Financials", fields: ["Annual revenue", "Monthly deposits", "Employees", "Bankruptcy Y/N", "Tax liens / judgments Y/N", "Notes"] },
];

const APP = "MerchantApplicationModal AppForm · application-fields.ts";

// ── 1 ── MICRO ───────────────────────────────────────────────────────────────
// Corrected 2026-12-06 from a full read of every Bitty and True Advance file
// (Underwriting Guide v10, Partner Funding Overview, Referral Agreement v6,
// True Advance guidelines + agreement) and their email trail.
const MICRO: LineFlow = {
  steps: [
    {
      title: "Qualify on the call",
      who: "Setter",
      detail:
        "Bitty: 12+ months on every priced tier, FICO 500+, $15K+/mo for the top three tiers (Premier, Preferred, Select) or $5K+/mo for Standard, Essential and Access. Maximum $100,000. Business checking account. True Advance: FICO 500+, $10K+/mo, 1+ year, 1st–5th position, no more than 4 negative days a month.",
      stops: [
        "Bitty auto-declines: under 6 months in business · FICO under 500 or open bankruptcy · 19+ negative days in the prior 3 months · prohibited industry · unresolved cash-advance UCCs or business funding judgments",
        "True Advance: Texas and North Dakota; finance, used-auto sales, collections, accountants, lawyers, home-based construction",
      ],
    },
    {
      title: "Send the MCA application and get it signed",
      who: "Closer",
      detail:
        "Bitty decides automatically \"off the accuracy of the merchant application and the bank statements\". Whether Bitty accepts our form or only what is keyed into its portal is not on file — the portal is the application.",
    },
    {
      title: "Collect statements",
      who: "Processor",
      detail:
        "No Bitty file states a count; the 3-month negative-day rule means at least 3 — send 3, hold a 4th. True Advance: 3 most recent months, 4–12 months for California and New York. Send files as attachments, never download links.",
    },
    {
      title: "Pre-flight before submitting",
      who: "Processor",
      detail:
        "Secretary of State active and in good standing; a website or location (home-based needs an online presence); no unresolved advance UCCs or judgments. Getting a termination letter for a paid-off advance is OUR practice for clearing that rule — no Bitty file names the document.",
    },
    {
      title: "Submit",
      who: "Processor",
      detail:
        "Bitty: key it into broker.bittyadvance.com (manual entry is their preferred method; they also offer API and an auto-email submission, but no email address appears in any file). True Advance: email.",
      fallback: "True Advance by email when Bitty declines (not TX or ND)",
    },
    {
      title: "Decision and pricing",
      who: "Funder",
      detail:
        "Bitty names a buy rate and a rate cap; we set the sell rate. ⚠ The Underwriting Guide prints a flat 12% / 8% commission while the Referral Agreement pays a buy/sell spread — the two Bitty documents disagree.",
    },
    {
      title: "Present and sign within 5 days",
      who: "Closer",
      detail:
        "Bitty's funding window is 5 days from approval, or another agent who closes it takes the commission (§6d). Bitty texts the owner an ID-verification link and uses Plaid on every approval — with a fallback to decision logic or manual login if Plaid fails.",
    },
    { title: "Funded", who: "Funder", detail: "Bitty pays us the same day it advances. True Advance charges the merchant a 10% origination fee plus a $50 wire fee." },
    {
      title: "Watch the first 20% of payback",
      who: "Closer",
      detail:
        "Bitty claws back the whole commission if any scheduled debit is returned, or the merchant defaults or becomes insolvent, before 20% of payback (§6e). This is a commission risk, not an underwriting rule — but a merchant who bounces payments makes it near-certain.",
    },
  ],
  collect: [
    { label: "Everything on our MCA application", why: "The base for both funders." },
    { label: "Business checking confirmed (not personal)", gap: true, why: "Bitty requires it on every file; our form records an account type but not business vs personal." },
    { label: "Credit score / Bitty tier", gap: true, why: "Decides the tier (FICO 500–675) and our commission (8% on Access). Not on our form." },
    { label: "Home-based? If so, the web presence", gap: true, why: "Bitty: home-based merchants need an online presence. Our form has a website field but no home-based question." },
    { label: "Secretary of State status (we look it up)", gap: true, why: "Bitty requires good standing on every file." },
  ],
  funders: [
    {
      funder: "Bitty Advance",
      route: "Portal — broker.bittyadvance.com (API and auto-email also offered; no address on file)",
      docs: [
        { doc: "Merchant application (keyed into the portal)", when: "submit", file: "type", src: "Bitty Partner Funding Overview p.1" },
        { doc: "Business bank statements — count not stated; send 3, hold a 4th", when: "submit", file: "type", src: "Underwriting Guide v10 p.1 (3-month negative-day rule)" },
        { doc: "Secretary of State good-standing check (we look it up)", when: "submit", file: "none", src: "Underwriting Guide v10 p.1" },
        { doc: "Termination letter for a paid-off advance UCC", when: "submit", condition: "our practice for clearing the UCC rule", file: "other", conflict: "No Bitty file names this document.", src: "Underwriting Guide v10 p.1 (UCC rule)" },
        { doc: "ID verification — Bitty texts the owner", when: "contract", file: "none", src: "Partner Funding Overview p.1" },
        { doc: "Plaid bank link (fallback if Plaid fails)", when: "contract", file: "none", src: "Partner Funding Overview p.1" },
      ],
      notes: [
        "Maximum is $100,000 (Underwriting Guide v10). The $250K appears only in the marketing overview, which defers to the guidelines; our Referral Agreement §6a/§17 says the current guidelines govern.",
      ],
    },
    {
      funder: "True Advance",
      route: "Email submissions@trueadvancefunding.com, cc jc@trueadvance.biz — attachments, not links",
      docs: [
        { doc: "Merchant application", when: "submit", file: "type", src: "True Advance welcome email" },
        { doc: "3 most recent bank statements (4–12 months for CA / NY)", when: "submit", file: "type", src: "True Advance guidelines p.1 · agreement" },
      ],
      notes: [
        "Not TX or ND. They state they \"fund defaults with ZBLS\" — the opposite of Green Note on troubled files.",
        "Merchant pays a 10% origination fee plus $50 wire.",
      ],
    },
  ],
};

// ── 2 ── WORKING CAPITAL ─────────────────────────────────────────────────────
// Corrected 2026-12-06 from every Reliant and Green Note file + email trail.
// NOTE: no Reliant file states a credit box. Reliant's guidelines were emailed
// to us (2/9, "Please find our Reliant guidelines attached") and never filed.
const WC: LineFlow = {
  blockers: [
    "Reliant's credit box (6 months, $4K/mo, no FICO floor, $10K–$300K) exists only in our database — Reliant's own guidelines were emailed to us on 2/9 and never saved. Treat those figures as unverified until that attachment is found.",
  ],
  steps: [
    {
      title: "Qualify on the call",
      who: "Setter",
      detail:
        "Green Note: 12+ months, $20K+/mo deposits ($50K+/mo for construction), FICO 550 (a 526 was declined), 5 or fewer NSFs, owner holds 51%+, 4 open tradelines, 0 active defaults. Reliant: see the warning above.",
      stops: [
        "Green Note declines settlement payments as collections: \"we dont fund when ram payments is in there as that is collections\"",
        "Green Note flags open lawsuits (from a real decline)",
        "Reliant: no deal that encumbers 100%+ of revenue, and no second advance within 30 days without their consent (agreement §2c)",
      ],
    },
    {
      title: "Application",
      who: "Closer",
      detail:
        "Green Note has underwritten our form four times. Reliant's agreement requires a form \"prescribed by\" Reliant that is not on file — they have underwritten our form anyway.",
    },
    {
      title: "Collect statements",
      who: "Processor",
      detail:
        "Green Note: \"the full application and statements\"; 3 months is from a rep worksheet, not a Green Note file; 4–12 months for California and New York (agreement §42, §44). Attach the files — never send download links.",
    },
    {
      title: "Email the file",
      who: "Processor",
      detail:
        "Reliant: submissions@reliantfunding.com and cc lrodriguez@ and gverma@ (their request — our recipe has neither). Green Note: underwriting@, cc dean@ and IsaacH@ (their welcome sheet — our recipe leaves out IsaacH@).",
      fallback: "A file that is not clean goes to LCF on the Bridge line",
    },
    {
      title: "Offer — we choose the sell rate",
      who: "Funder",
      detail:
        "Reliant pays factor minus buy rate, capped at a maximum sell rate (Schedule A). Green Note pays points off a grid set by the sell rate and origination fee we choose.",
    },
    { title: "Contracts", who: "Closer", detail: "Green Note: driver's licence, voided check, phone number and email at contract (welcome sheet); DocuSign." },
    { title: "Funding stips", who: "Processor", detail: "Green Note: accounts receivable and 1 month of card-processing statements (welcome sheet — no \"if they take cards\" condition is printed)." },
  ],
  collect: [
    { label: "Everything on our MCA application", why: "The base." },
    { label: "Owner equity 51%+ — and co-owners if no single owner holds 51%", gap: true, why: "Green Note's floor. Our form holds one owner, so a 50/50 business cannot show it." },
    { label: "Open tradelines (4) and active defaults (0)", gap: true, why: "Green Note's sheet. Our form asks about bankruptcy and liens, not defaults or tradelines." },
    { label: "Open lawsuits", gap: true, why: "Green Note declined a real file on one." },
  ],
  funders: [
    {
      funder: "Reliant Funding",
      route: "Email submissions@reliantfunding.com, cc lrodriguez@ and gverma@",
      docs: [
        { doc: "Completed application (agreement wants Reliant's prescribed form — not on file)", when: "submit", file: "type", conflict: "Reliant's own form is not in our files.", src: "Reliant ISO agreement" },
        { doc: "3 most recent bank statements", when: "submit", file: "type", conflict: "Database only — Reliant's emailed guidelines were never saved.", src: "lender_programs" },
      ],
      notes: ["Whether Reliant needs ID or a voided check is not in any Reliant file."],
    },
    {
      funder: "Green Note Capital",
      route: "Email underwriting@greennotecapitalpartners.com, cc dean@ and IsaacH@ — attachments, not links",
      docs: [
        { doc: "Full application", when: "submit", file: "type", src: "Dean, email 9/30" },
        { doc: "Bank statements — 3 months (rep); 4–12 for CA / NY", when: "submit", file: "type", src: "Rep worksheet 10/27 · agreement §42, §44" },
        { doc: "Driver's licence", when: "contract", file: "type", conflict: "Our recipe asks for it at submission; their sheet puts it at contract.", src: "Welcome to Greennote (image)" },
        { doc: "Voided check", when: "contract", file: "type", conflict: "Our recipe asks for it at submission; their sheet puts it at contract.", src: "Welcome to Greennote (image)" },
        { doc: "Accounts receivable", when: "funding", file: "other", src: "Welcome to Greennote (image)" },
        { doc: "1 month of card-processing statements", when: "funding", file: "other", src: "Welcome to Greennote (image)" },
      ],
    },
  ],
};

// ── 3 ── BRIDGE ──────────────────────────────────────────────────────────────
// Corrected 2026-12-06 from every Lendini/Funding Metrics and LCF file + email.
const BRIDGE: LineFlow = {
  blockers: [
    "LCF's box ($6K/mo, 3 months, $25K floor) exists only in our database. LCF's guidelines were promised by email and there is no sign they arrived.",
    "Our two ISO applications disagree on whether we hold a California CFL licence (No on Reliant's, Yes on LCF's). Lendini requires it for California files — don't send Lendini a California file until this is settled.",
  ],
  steps: [
    {
      title: "Qualify on the call",
      who: "Setter",
      detail:
        "Lendini: FICO 500, $5,000/mo on their sheet ($5,100 per the rep), 3+ monthly deposits, 1 year on their sheet (8 months per the rep), 1st–4th position, 6 or fewer negative days last month and 20 or fewer across three, $500+ average balance.",
      stops: [
        "Lendini: Texas, North Dakota; California sole proprietorships; import/export",
        "Lendini: Florida under 3.5 years · roofing under 5 years · construction 5 years (sheet) vs 2 (rep), no 1st positions, $50K cap",
        "Lendini caps: restaurants $20K if under 3.5 years · hair/skin/nails $30K · 36 restricted industries on their sheet",
      ],
    },
    {
      title: "Application",
      who: "Closer",
      detail:
        "Lendini asked for our blank application at onboarding as \"your submission form\" — our form is accepted. Their portal also asks for each existing advance (funder, start date, amount, daily payment), property owned or leased, the account name exactly as on the statement, and the SSN.",
    },
    {
      title: "Collect statements",
      who: "Processor",
      detail:
        "Lendini: 3 most recent months, month-to-date preferred (not required), 4 months per account for California. Processing statements (the agreement attaches no condition). LCF: application and statements; the \"3 most recent\" instruction came from Reliant, not LCF.",
    },
    {
      title: "Submit",
      who: "Processor",
      detail:
        "Lendini: submissions@lendini.com, cc Mia Stephenson — they warn email submissions move to API or portal \"in the very near future\". LCF: submissions@thelcfgroup.com, cc kurt.maimaron@ (dotted, as in real emails).",
      fallback: "LCF — funds all states and industries per our record; $25K floor",
    },
    {
      title: "Offer — we choose the sell rate",
      who: "Funder",
      detail: "Lendini lets us set the price, as do Bitty, Reliant, LCF and Green Note. LCF puts offer terms behind a \"View Offers\" link in its reply.",
    },
    {
      title: "Before funding",
      who: "Processor",
      detail:
        "Lendini: valid photo ID and voided check — \"required for all fundings\" — plus a merchant interview and ID verification. LCF: confirm the SSN; contracts come through LCF's offers link.",
    },
  ],
  collect: [
    { label: "Everything on our MCA application", why: "Lendini accepts our form." },
    { label: "Each existing advance: funder, start date, amount, daily payment (up to 5)", gap: true, why: "Lendini's portal. We store a count and a total only." },
    { label: "Every business bank account", gap: true, why: "Lendini wants statements per account; our form records one account." },
    { label: "Property owned or leased", gap: true, why: "Lendini portal field." },
    { label: "Account name exactly as on the statement", gap: true, why: "Lendini portal field." },
    { label: "SSN — required, not optional", gap: true, why: "Lendini portal; LCF asked for it before contracts. Optional on our form today." },
    { label: "Co-owners to reach 51%", gap: true, why: "Lendini's 51% rule; our form holds one owner." },
  ],
  funders: [
    {
      funder: "Lendini / Funding Metrics",
      route: "Email submissions@lendini.com, cc mia.stephenson@lendini.com (moving to API / portal soon)",
      docs: [
        { doc: "Signed application (ours is accepted)", when: "submit", file: "type", src: "Lendini onboarding email" },
        { doc: "3 most recent statements; month-to-date preferred", when: "submit", file: "type", src: "Lendini guidelines (mailchimpsites) p.2" },
        { doc: "4 months per account", when: "submit", condition: "California", file: "type", src: "Funding Metrics CA Addendum" },
        { doc: "Processing statements", when: "submit", file: "other", src: "Lendini agreement" },
        { doc: "Valid photo ID", when: "funding", file: "type", src: "Lendini guidelines p.2 — \"required for all fundings\"" },
        { doc: "Voided check", when: "funding", file: "type", src: "Lendini guidelines p.2 — \"required for all fundings\"" },
        { doc: "Merchant interview + ID verification", when: "funding", file: "none", src: "Funding Metrics portal deck p.14" },
      ],
    },
    {
      funder: "The LCF Group",
      route: "Email submissions@thelcfgroup.com, cc kurt.maimaron@",
      docs: [
        { doc: "Completed, signed application", when: "submit", file: "type", src: "LCF email trail (Titan file)" },
        { doc: "Bank statements", when: "submit", file: "type", conflict: "No LCF file states a count; \"3 most recent\" came from Reliant.", src: "lender_programs" },
        { doc: "SSN confirmation", when: "contract", file: "none", src: "LCF email trail (Titan approval)" },
      ],
      notes: ["LCF's guidelines were promised by email and never arrived. The record's cc prm@ has never appeared in a real email; kgupta@ worked our file."],
    },
  ],
};

// ── 4 ── TERM & LOC ──────────────────────────────────────────────────────────
// Corrected 2026-12-06 from all 21 UCS / GoKapital / 1 West files (every page
// rendered) and 74 GHL emails. UCS Referral Submission Checklist 2025 is the
// governing document for what to send UCS — their rep calls it "a gauge and
// barrier" for submissions.
const TERM: LineFlow = {
  blockers: [
    "A term file needs a credit application, never our MCA one. Ours is Loan V1 (lending language). UCS accepts ours or theirs (\"either use your application or ours\"), signed and dated within 30 days.",
    "Every submission recipe on this line is MCA-shaped. The UCS template hard-codes \"Product sought: Merchant Cash Advance\" and \"Defaults: none known\"; GoKapital's says \"purchase of future receivables (MCA) — not a loan\". Email term files by hand until the recipes are split by product.",
    "No document type exists for a P&L, balance sheet, AR/AP report or credit report — they file as \"other\". We hold zero tax returns on any file.",
  ],
  steps: [
    {
      title: "Pick the product on the call",
      who: "Setter",
      detail:
        "Term loan (fixed payback, bigger amount) · line of credit (recurring purchases — draw, repay, draw) · equipment financing (the money buys a vehicle or machine) · receivables factoring (UCS only — sell invoices for cash) · SBA (cheapest, slowest, heaviest paperwork). This choice decides every document below.",
      stops: ["UCS, every product: no previous or current defaults, no open bankruptcy"],
    },
    {
      title: "Qualify",
      who: "Setter",
      detail:
        "UCS term / line / factoring: FICO 575+, 12+ months, $25K+/mo, 2 or fewer open positions. UCS equipment: 575+, 3+ months (their merchant guide says 6 months and 475 — qualify on the checklist). UCS SBA: 650+ (guide: 675, 640 for commercial real estate, 5 years).",
      fallback: "1 West is PRIMARY on this line (owner's ruling 2026-12-06) — it can take the file today. UCS and GoKapital are the secondaries; GoKapital term loans are 29 states + DC only (NOT AK, AR, CO, CT, FL, GA, MA, MI, MN, MT, NV, NY, ND, OK, PA, RI, SD, TN, TX, VT, WV)",
    },
    {
      title: "Credit application signed and dated within 30 days",
      who: "Closer",
      detail:
        "UCS rejects an application older than 30 days, on every product. Capture what our MCA form lacks (list below) — UCS's own form asks for FICO per owner, length of ownership, real estate owned, landlord or mortgage, and an additional owner.",
    },
    {
      title: "Collect the documents for that product",
      who: "Processor",
      detail:
        "UCS term: 4 months of statements; YTD P&L and balance sheet over $100K. Line: 4 months; P&L and balance sheet over $150K. Equipment: invoice or quote; tax return over $150K. Factoring: AR/AP or work-in-progress report, tax return, P&L, balance sheet. Plus a voided check (UCS ISO Agreement §5E).",
    },
    {
      title: "Submit to 1 West first — the primary on this line",
      who: "Processor",
      detail:
        "Owner's ruling 2026-12-06: 1 West is PRIMARY so the file can start immediately. Package (Loan V1 + 4 months of statements, 50% of 1 West's compensation) in the partner portal, or a Lead if the borrower won't give documents. Fill both “Your notes” fields. Ask the borrower who already has their file before you send — one submission reaches 45–50 lenders.",
      fallback: "1 West declines or can't place it → UCS (next step), or GoKapital on a line of credit",
    },
    {
      title: "Secondary: email UCS — as the product, not as an MCA",
      who: "Processor",
      detail:
        "isosubmissions@unitedcapitalsource.com. Subject = the exact legal / DBA name. Fill the Merchant Information Sheet (checklist p.2) and send it with every file.",
    },
    {
      title: "UCS works the file",
      who: "Funder",
      detail: "Referral model — UCS talks to the borrower directly. Decision in 1–3 business days.",
    },
    {
      title: "Funded and paid",
      who: "Funder",
      detail:
        "UCS pays up to 10% on term, equipment and MCA; 1–3% of the FIRST draw only on a line; 50 basis points on SBA; nothing stated for factoring. Paid within 30 business days (the agreement overrides Schedule A's 5). Our UCS agreement IS counter-signed (completed by all parties 03-01-2026).",
    },
  ],
  collect: [
    { label: "Everything on our MCA application", why: "The base. UCS, GoKapital and 1 West have all worked files on it." },
    { label: "Product requested: term / line / equipment / factoring / SBA", gap: true, why: "Decides the funder, the box and every document." },
    { label: "Additional owners (name, SSN, DOB, %, address, credit score)", gap: true, why: "UCS's and GoKapital's applications both have a second-owner block. We capture one owner." },
    { label: "Date the application was signed", gap: true, why: "UCS: signed and dated within the last 30 days." },
    { label: "Credit score — per owner", gap: true, why: "UCS's application asks FICO per owner; every box on this line gates on it." },
    { label: "Previous or current defaults", gap: true, why: "UCS hard rule. Our form asks bankruptcy and liens only." },
    { label: "Lenders behind the existing balances", gap: true, why: "UCS's application. We store a count and a total." },
    { label: "Length of ownership", gap: true, why: "UCS's application." },
    { label: "Real estate owned (residential / commercial / both)", gap: true, why: "UCS's application." },
    { label: "Own or rent; landlord or mortgage company, contact, phone, payment", gap: true, why: "UCS and GoKapital applications." },
    { label: "Monthly card-processing volume; AmEx acceptance", gap: true, why: "GoKapital (processing volume) and UCS (two AmEx questions)." },
    { label: "State of incorporation", gap: true, why: "GoKapital's application." },
    { label: "SSN — required, not optional", gap: true, why: "1 West requires the owner's SSN. Optional on our form." },
    { label: "Equipment: description, vendor, cost, new or used, private sale?", gap: true, why: "Equipment financing (UCS invoice or quote; bill of sale if private)." },
    { label: "Net income / profit", gap: true, why: "SBA (GoKapital: 10%+ profit on returns)." },
  ],
  funders: [
    {
      funder: "1 West — primary",
      route: "Email our Loan V1 application + 4 months of statements to partnersubs@1west.com, or our ISO-coded link",
      docs: [
        { doc: "Completed application — with the owner's SSN", when: "submit", file: "type", src: "Ria Khan 7/7 · Pankaj Pandey 9/10" },
        { doc: "4 months of statements", when: "submit", file: "type", src: "Ria Khan 7/7" },
      ],
      notes: [
        "PRIMARY on this line (owner's ruling 2026-12-06) so a file can start immediately. A marketplace: one submission goes to 45–50 lenders at once.",
        "Minimum time in business differs by file: 6 months, 1 year, 3 months. No state list in any file.",
      ],
    },
    {
      funder: "United Capital Source",
      product: "Term loan",
      route: "Email isosubmissions@unitedcapitalsource.com — subject = exact legal/DBA name",
      docs: [
        { doc: "Application signed and dated within 30 days (ours or theirs)", when: "submit", file: "type", src: "UCS Checklist 2025 p.1 · rep onboarding email" },
        { doc: "Merchant Information Sheet", when: "submit", file: "other", src: "UCS Checklist 2025 p.2" },
        { doc: "4 months of business bank statements", when: "submit", file: "type", src: "UCS Checklist 2025 p.1" },
        { doc: "YTD P&L + balance sheet", when: "submit", condition: "over $100K", file: "other", src: "UCS Checklist 2025 p.1 — \"For deals over 100k\"" },
        { doc: "Voided check", when: "funding", file: "type", src: "UCS ISO Agreement §5E" },
      ],
      notes: ["No tax return or debt schedule at any amount for a term loan — our database record says otherwise and is wrong."],
    },
    {
      funder: "United Capital Source",
      product: "Line of credit",
      route: "Same inbox — state the product",
      docs: [
        { doc: "Application signed within 30 days", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "Merchant Information Sheet", when: "submit", file: "other", src: "Checklist p.2" },
        { doc: "4 months of statements", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "YTD P&L + balance sheet", when: "submit", condition: "over $150K", file: "other", src: "Checklist p.1" },
        { doc: "Voided check", when: "funding", file: "type", src: "ISO Agreement §5E" },
      ],
      notes: ["Pays 1–3% of the first draw only."],
    },
    {
      funder: "United Capital Source",
      product: "Equipment financing",
      route: "Same inbox — state the product",
      docs: [
        { doc: "Application signed within 30 days", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "Merchant Information Sheet", when: "submit", file: "other", src: "Checklist p.2" },
        { doc: "3–4 months of statements", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "Equipment invoice or quote (bill of sale if a private sale)", when: "submit", file: "other", src: "Checklist p.1" },
        { doc: "Most recent tax return", when: "submit", condition: "over $150K", file: "type", src: "Checklist p.1" },
        { doc: "Voided check", when: "funding", file: "type", src: "ISO Agreement §5E" },
      ],
    },
    {
      funder: "United Capital Source",
      product: "Receivables factoring",
      route: "Same inbox — state the product",
      docs: [
        { doc: "Application signed within 30 days", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "3–4 months of statements", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "Current AR/AP report or work-in-progress report", when: "submit", file: "other", src: "Checklist p.1" },
        { doc: "Most recent tax return, YTD P&L and balance sheet", when: "submit", file: "other", src: "Checklist p.1" },
      ],
      notes: ["$10K–$25M, 12 months, 575+, $25K/mo. A merchant already factoring (Flints Trucking) — ask UCS how they handle the existing factor. No commission rate is stated for factoring."],
    },
    {
      funder: "United Capital Source",
      product: "SBA",
      route: "Same inbox — state the product",
      docs: [
        { doc: "Application signed within 30 days", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "3–4 months of statements", when: "submit", file: "type", src: "Checklist p.1" },
        { doc: "2–3 years full business AND personal tax returns", when: "submit", file: "other", src: "Checklist p.1" },
        { doc: "YTD P&L + balance sheet", when: "submit", file: "other", src: "Checklist p.1" },
        { doc: "Business debt schedule", when: "submit", file: "other", src: "Checklist p.1" },
        { doc: "Personal financial statement", when: "submit", file: "other", src: "Checklist p.1" },
        { doc: "REO schedule, business plan, purchase agreement", when: "submit", condition: "if buying a business or property", file: "other", src: "Checklist p.1" },
      ],
      notes: ["Checklist: 650+. Product Guide: 675+ (640+ commercial real estate), 5+ years."],
    },
    {
      funder: "GoKapital",
      product: "Term loan",
      route: "Email deals@gokapital.com",
      docs: [
        { doc: "Application (ours has been worked; theirs adds a second owner)", when: "submit", file: "type", src: "Brideau file · GoKapitalLoanApplication.pdf" },
        { doc: "3 months of statements", when: "submit", file: "type", src: "Product Summary 2022 p.1" },
        { doc: "Phone call with their analyst", when: "submit", file: "none", src: "Product Summary 2022 p.1" },
      ],
      notes: [
        "29 states + DC only — not Florida, Texas, New York, Pennsylvania or 17 others.",
        "File box: $10K–$250K, 500 FICO, 3 months, $20K/mo. Their live site says 660 and $30K–$350K. Post-approval documents and what they pay us are in no file we hold.",
      ],
    },
    {
      funder: "GoKapital",
      product: "Line of credit",
      route: "Email deals@gokapital.com",
      docs: [
        { doc: "Application", when: "submit", file: "type", src: "Product Summary 2022 p.1" },
        { doc: "4 months of statements", when: "submit", file: "type", src: "Product Summary 2022 p.1" },
        { doc: "Driver's licence", when: "submit", file: "type", src: "Product Summary 2022 p.1" },
        { doc: "Voided check", when: "submit", file: "type", src: "Product Summary 2022 p.1" },
      ],
      notes: ["File box: $5K–$55K, 550 FICO, 2 years. Live site: 660, $5K–$150K."],
    },
  ],
};

// ── 5 ── GIG ─────────────────────────────────────────────────────────────────
// Corrected 2026-12-06 from Giggle's partner emails and its live pages.
const GIG: LineFlow = {
  blockers: [
    "What Giggle pays us is in no file. Before any commission is paid, we must watch Giggle's Customer Journey Video, complete the Partner.io compliance course and connect Stripe — whether that is done is not recorded.",
  ],
  steps: [
    {
      title: "Qualify on the call",
      who: "Setter",
      detail:
        "3+ months of 1099 / self-employed income; $2,500+/mo deposited with 4+ deposits in the past month. W-2-only does not qualify; W-2 + 1099 hybrids can. Online banking connectable by Plaid. Giggle reviews overdrafts, negative balances, chargebacks and average daily balance.",
      stops: ["New York, California or Oregon", "W-2 income only"],
    },
    {
      title: "Send our Giggle link",
      who: "Closer",
      detail:
        "Our tracked link (plid=146720), our co-branded page, or the partner portal's quick refer. A retyped link pays us nothing. Tell the merchant to apply ONCE. Wording: advance, cash advance or working capital advance — never \"loan\".",
    },
    {
      title: "Merchant applies and connects their bank",
      who: "Merchant",
      detail:
        "Giggle: \"Partners do not collect applications, bank statements…\". ⚠ Their partnerships page accepts a personal account; their homepage says business bank account. \"Credit score is not a factor\", but their terms let them pull credit.",
    },
    {
      title: "Giggle decides and funds",
      who: "Funder",
      detail: "Up to $15K new, $20K repeat, weekly payments. Merchant support is help@gigglefinance.com.",
    },
    {
      title: "We are paid",
      who: "Funder",
      detail: "On the 15th for the prior month, via Stripe, plus renewal income. The rate is not in any file.",
    },
  ],
  collect: [{ label: "Nothing — the merchant applies on Giggle's own site", why: "We send the link; Giggle collects everything." }],
  funders: [
    {
      funder: "Giggle Finance",
      route: "Tracked link · co-branded page · portal quick refer",
      docs: [{ doc: "Bank connection via Plaid on Giggle's site", when: "submit", file: "none", src: "Giggle welcome email" }],
    },
  ],
};

// ── 6 ── DEBT RELIEF ─────────────────────────────────────────────────────────
// Corrected 2026-12-06 from VCF's "ISO CASE FILE CHEAT SHEET" (emailed 10-01,
// never filed), VCF's four forms, both ISO partner pages and the signed
// Partner Agreement (04/07/2026).
const RELIEF: LineFlow = {
  blockers: [
    "VCF's cheat sheet and all four of its forms arrived by email on 10-01 and were never filed — they are not in our funder documents. Nobody has ever sent VCF a file.",
    "Our VCF submission recipe is MCA-shaped: subject \"New MCA Submission\", body \"purchase of future receivables (MCA)\", a tax return on every file. Email VCF by hand until it is fixed.",
    "What VCF pays on restructuring is disputed: the signed Partner Agreement §3 says 7% of the debt restructured; VCF's own sheet, ISO page and the 10-21 call say a 3% ISO split paid monthly over 12–24 months.",
  ],
  steps: [
    {
      title: "Triage: current or behind?",
      who: "Setter",
      detail: "Still current on every payment → try the Bank Term Loan program first (VCF's own rule). Behind, or buried in advance payments → Restructuring.",
    },
    {
      title: "Qualify for the program",
      who: "Setter",
      detail:
        "Restructuring: US business, $50K+ of debt, no FICO floor, being behind is fine. Bank term loan: $100K minimum, FICO 640+, positive net income, 51% owned by US citizens or legal permanent residents. ⚠ Their ISO page says 2+ years and $250K+ revenue; their merchant site says 1 year, $100K and 640 on all three bureaus.",
      stops: [
        "Bank term loan excludes transportation / logistics and cannabis",
        "Never text a merchant about this product — debt relief is prohibited content for our SMS registration",
        "⚠ $50K: VCF's page counts \"MCA and other high-cost business debt combined\"; on the call they said MCA debt only",
      ],
    },
    {
      title: "Fill the forms",
      who: "Closer",
      detail:
        "Restructuring: VCF's DR Application (two owners, two signatures — \"do not alter any portion\") and the DR Debt Schedule. Bank program: VCF's Working Capital Application OR our own application in its place, plus the Term-Loan Debt Schedule.",
      stops: ["Never have the client call their MCA company for duplicate contracts — VCF \"can proceed around missing contracts\""],
    },
    {
      title: "Collect the documents",
      who: "Processor",
      detail:
        "Restructuring: every signed funding contract, last month's statement + month-to-date, driver's licence front and back, any legal or collection notices. Bank: full Experian report (all pages, every owner with 20%+), 6 statements one PDF per month, business tax return, licence front and back, MCA contracts if refinancing them.",
    },
    {
      title: "Email VCF",
      who: "Processor",
      detail: "partnerprogram@valuecapitalfunding.com, subject \"New Case File Submission\" (their own template). No portal.",
    },
    {
      title: "What happens next",
      who: "Funder",
      detail:
        "Restructuring: reviewed in 1–2 hours; an attorney speaks with the merchant, who sees the fees before enrolling. VCF's headline is \"no new loans, ever\". Bank: yes/no in 1–3 days, closing in 2–3 weeks, no hard pull until closing, personal guarantee usually, UCC lien common, 15–22% APR over 3–10 years.",
    },
    {
      title: "We are paid",
      who: "Funder",
      detail: "Restructuring: 3% (VCF) vs 7% (signed agreement) — see the warning. Bank: typically 2% of the funded amount (4% total, split 50/50).",
    },
  ],
  collect: [
    { label: "Second owner (name, DOB, SSN, phones, email, home address, %)", gap: true, why: "Both VCF applications have an Owner 2 block. Our form holds one owner." },
    { label: "What the business does; last calendar year revenue; year-to-date revenue", gap: true, why: "VCF DR Application." },
    { label: "Debt to restructure vs total business debt", gap: true, why: "VCF DR Application." },
    { label: "DR schedule, per advance: lender, payback amount, original date, remaining balance, payment, plan (daily/weekly/monthly), type", gap: true, why: "VCF DR Debt Schedule. Our application stores a count and a total (the retired debt-relief intake also stored daily debit and current funders)." },
    { label: "Term schedule, per debt: type, original amount, balance, rate, payment, open and maturity dates, secured?, current or delinquent, collateral", gap: true, why: "VCF Term-Loan Debt Schedule (bank program) — a different form, with no MCA option." },
    { label: "State of incorporation, rent or own, owner FICO", gap: true, why: "VCF Working Capital Application." },
    { label: "Net income (positive) and US citizen / permanent resident ownership", gap: true, why: "Bank program requirements." },
  ],
  funders: [
    {
      funder: "VCF",
      product: "MCA Debt Restructuring",
      route: "Email partnerprogram@valuecapitalfunding.com — subject \"New Case File Submission\"",
      docs: [
        { doc: "VCF DR Application — signed, unaltered", when: "submit", file: "type", src: "VCF ISO Case File Cheat Sheet p.2" },
        { doc: "VCF DR Debt Schedule", when: "submit", file: "other", src: "Cheat Sheet p.2 · DR Debt Schedule form" },
        { doc: "All signed funding contracts (VCF can work around missing ones)", when: "submit", file: "other", src: "Cheat Sheet p.2" },
        { doc: "Most recent month's statement + month-to-date", when: "submit", file: "type", src: "Cheat Sheet p.2" },
        { doc: "Driver's licence front and back", when: "submit", file: "type", src: "Cheat Sheet p.2" },
        { doc: "Legal or collection notices", when: "submit", condition: "if any", file: "other", src: "Cheat Sheet p.2" },
      ],
    },
    {
      funder: "VCF",
      product: "Bank Term Loan / Line",
      route: "Same inbox, same subject",
      docs: [
        { doc: "VCF Working Capital Application — or our own application in its place", when: "submit", file: "type", src: "Cheat Sheet p.1" },
        { doc: "Free Experian report, all pages — each owner with 20%+", when: "submit", file: "other", src: "Cheat Sheet p.1" },
        { doc: "6 months of statements, one PDF per month", when: "submit", file: "type", src: "Cheat Sheet p.1 · ISO bank page" },
        { doc: "VCF Term-Loan Debt Schedule", when: "submit", file: "other", src: "Cheat Sheet p.1" },
        { doc: "Most recent business tax return", when: "submit", file: "type", src: "Cheat Sheet p.1" },
        { doc: "Driver's licence front and back", when: "submit", file: "type", src: "Cheat Sheet p.1" },
        { doc: "MCA contracts", when: "submit", condition: "if refinancing advances", file: "other", src: "Cheat Sheet p.1" },
      ],
      notes: ["States: restructuring — not in any file (\"US-based business\"); bank program — all 50 per the merchant site only."],
    },
  ],
};

// ── 7 ── ASSET-BACKED ────────────────────────────────────────────────────────
// Built 2026-12-06 from the 1 West Partner Guide (filed 2026-10-30) and a
// read-only look at partners.1west.com's New Deal forms. 1 West publishes no
// document list for asset-backed, so the documents below are what their reps
// told us for the brokered route on other products — marked as such.
const ASSET: LineFlow = {
  blockers: [
    "Collateral types, 1 West's compensation and the required documents are all unpublished for asset-backed. Ask Mike Bernier (mike@1west.com, (516) 272-2110) before promising a borrower anything.",
  ],
  steps: [
    {
      title: "Qualify on the call",
      who: "Setter",
      detail:
        "Needs $100,000 – $10,000,000 and can wait 2–4 weeks. 1 West's minimum: $100K/yr annual gross revenue, 6+ months in business, 550+ FICO, $1,000 average daily balance. Ask what asset they would put up — and promise nothing about it.",
      stops: ["Under $100,000", "The asset is the owner's home — that is 1 West's home equity line, consumer credit, which we do not place"],
      fallback: "Under $100K or not asset-backed → check the other lines first. Fits none (and is not consumer credit or a hard stop) → a 1 West Lead, the catch-all rule",
    },
    {
      title: "Decide Lead or Package",
      who: "Closer",
      detail:
        "Package (full file, 50% of 1 West's compensation) whenever the borrower will give documents. Lead (business + one contact, up to 25%) when they won't. Check 1 West's Deals list first so a Package does not duplicate an earlier Lead.",
    },
    {
      title: "Collect the file",
      who: "Processor",
      detail:
        "Signed application with the owner's SSN and 4 months of statements — the brokered-route baseline from 1 West's reps. Then ask 1 West what an asset-backed lender needs on top; they publish no list.",
    },
    {
      title: "Submit on partners.1west.com",
      who: "Processor",
      detail:
        "New Deal → Lead or Package. Under \u201CYour notes\u201D: salesperson = Dr. Ernesto Lee, tracking ID = our MF- deal number. Say \u201Casset-backed\u201D and describe the asset in \u201CNotes for 1West\u201D — the forms have no product field. Tick the consent box only if the owner actually agreed.",
    },
    {
      title: "1 West matches a lender",
      who: "Funder",
      detail: "A marketplace: the file goes across their lender pool and the matched lender's own terms govern. Published envelope 8–14% APR, 1–30 years, monthly payments — a range across their network, not a rate to quote.",
    },
    {
      title: "Borrower reviews offers and signs",
      who: "Merchant",
      detail: "Per 1 West's guide: review offers, order the contract, sign, get funded. 2–4 weeks to fund for asset-backed.",
    },
    {
      title: "We are paid",
      who: "Funder",
      detail: "50% (Package) or up to 25% (Lead) of 1 West's compensation, within 30 calendar days of 1 West receiving it. The compensation figure itself is unknown. The MF- tracking ID is how the payout is matched to our deal.",
    },
  ],
  collect: [
    { label: "Everything on our application", why: "The base for a Package." },
    { label: "SSN — required, not optional", gap: true, why: "1 West's reps require the owner's SSN on brokered files. Optional on our form." },
    { label: "What the asset is, and who owns it", gap: true, why: "Our application has no collateral field. Which assets 1 West's lenders accept is unpublished." },
    { label: "Owner's consent to contact by 1 West and its lenders", gap: true, why: "The 1 West Lead form makes us attest to it. Note it on the deal." },
  ],
  funders: [
    {
      funder: "1 West — primary",
      product: "Asset-backed financing",
      route: "partners.1west.com → New Deal → Package (full file) or Lead (business + one contact)",
      docs: [
        { doc: "Completed application — with the owner's SSN", when: "submit", file: "type", src: "1 West reps on the brokered route (Ria Khan 7/7 · Pankaj Pandey 9/10) — not asset-backed specific" },
        { doc: "4 months of statements", when: "submit", file: "type", src: "Ria Khan 7/7 — not asset-backed specific" },
        { doc: "Evidence of the asset", when: "submit", condition: "inferred — 1 West publishes no list", file: "other", src: "Our inference; ask 1 West" },
      ],
      notes: [
        "1 West Partner Guide (2026-10-30): $100K–$10M, 2–4 weeks, 1–30 years, monthly, 8–14% APR.",
        "Collateral types not published — ask 1 West (Mike Bernier, mike@1west.com, (516) 272-2110).",
      ],
    },
  ],
};

export const FLOWS: Record<string, LineFlow> = {
  micro: MICRO,
  wc: WC,
  bridge: BRIDGE,
  term: TERM,
  asset: ASSET,
  gig: GIG,
  relief: RELIEF,
};

export const APP_SOURCE = APP;
