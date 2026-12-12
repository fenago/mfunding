// Lead Tycoons — second lead partner evaluated alongside Synergy. Catalog + pricing
// for the Lead Partner page (catalog render + calculator).
//
// EVERY fact below was read off leadtycoons.com on 2026-12-12 (source URL on each
// product). Nothing is inferred: where the site does not publish a term (exclusivity
// on data, delivery format, guarantee terms, contact person) the copy says
// "Not published — ask". Fund / show rates are OUR assumptions, labelled as such.

import type { LeadProduct } from "./synergyLeads";

const VERIFIED = "2026-12-12";
const NOT_PUBLISHED = "Not published — ask";

export const LEAD_TYCOONS = {
  name: "Lead Tycoons",
  contactName: "Contact person: not on file",
  email: "info@leadtycoons.com",
  phone: "1-877-730-5323 (call or text)",
  address: "Suite 309, Orlando, FL 32801",
  website: "leadtycoons.com",
  // Source: https://leadtycoons.com/faq/ (verified 2026-12-12)
  howToOrder:
    "Data / aged lists: order online on the pricing page. Live transfers + appointments: use the contact form. Pay-as-you-go, no monthly contract — but you sign a Lead Order Agreement. Leads are exclusive \"as long as you remain a customer\"; fictitious leads are replaced on request.",
  faqUrl: "https://leadtycoons.com/faq/",
  badges: ["Sponsor of DailyFunder", "Pay-as-you-go", "Calls recorded", "Campaign Protection replacement"],
  // Pre-screen applied to live transfers + appointments.
  baseQuals: [
    "US business",
    "6+ months in business",
    "$10,000+ revenue",
    "Requesting funding within 30 days",
    "Business checking account",
    "Custom add-on screening by request",
  ],
} as const;

// Shared buyer gate for the live-transfer packs — shown prominently on the page.
export const LT_TRANSFER_GATE = {
  title: "Buyer eligibility gate — Lead Tycoons must approve US before selling transfers",
  items: ["3+ sales reps", "2+ years verifiable time in business (the brokerage, not the merchant)"],
};

export const LT_PRODUCTS: LeadProduct[] = [
  // ── Live transfers ─────────────────────────────────────────────────────────
  // Source: https://leadtycoons.com/live-transfer-calls/ (verified 2026-12-12)
  {
    id: "lt-live-transfer",
    name: "Live Transfer Calls",
    tier: "calls",
    badge: "One-time packs · $30/call",
    unit: "call",
    pricing: "pack",
    exclusivity: "Exclusive as long as you remain a customer (FAQ)",
    delivery: "Live calls, real-time pre-screening notifications, dashboard + call recordings, IVR.",
    signal: "Pre-screened merchant transferred live, requesting funding within 30 days.",
    description:
      "Packs of 200 or 300 live transfer calls at $30 each. One-time packs, not a monthly contract (per FAQ). Backed by a \"Quality-Control Backed Guarantee\" whose terms are not published.",
    packs: [
      { label: "Option 1", qty: 200, total: 6000, pace: "8–12 calls/day" },
      { label: "Option 2", qty: 300, total: 9000, pace: "15–20 calls/day" },
    ],
    returnPolicy: "Fictitious leads replaced on request (FAQ). Quality-Control Backed Guarantee — terms not published, ask.",
    eligibility: LT_TRANSFER_GATE,
    defaultFundRate: 8,
    accent: "text-emerald-600",
    source: { url: "https://leadtycoons.com/live-transfer-calls/", verified: VERIFIED },
  },

  // ── Appointments ───────────────────────────────────────────────────────────
  // Source: https://leadtycoons.com/appointment-leads/ (verified 2026-12-12)
  {
    id: "lt-appointments",
    name: "Pre-Set Appointments",
    tier: "appointments",
    badge: "Month-to-month · cancel anytime",
    unit: "appointment",
    pricing: "pack",
    exclusivity: "Exclusive as long as you remain a customer (FAQ)",
    delivery: "Booked into our calendar via a secure link; merchant gets confirmation + reminders with our branding.",
    signal: "Pre-screened merchant who booked a call time with us.",
    description:
      "Appointments booked straight onto our calendar. A pre-screening questionnaire is sent to the merchant and calls are recorded. No buyer eligibility requirements listed.",
    packs: [
      { label: "50 appointments", qty: 50, total: 1500, pace: "2–3/day" },
      { label: "100 appointments", qty: 100, total: 2900, pace: "4–5/day" },
    ],
    returnPolicy: "Fictitious leads replaced on request (FAQ). Other replacement terms not published — ask.",
    defaultShowRate: 60,
    highlight: "Recommended starting test — 50 appointments, $1,500",
    defaultFundRate: 6,
    accent: "text-indigo-600",
    source: { url: "https://leadtycoons.com/appointment-leads/", verified: VERIFIED },
  },

  // ── Online data store ──────────────────────────────────────────────────────
  // Source for every product in this block: https://leadtycoons.com/pricing/ (verified 2026-12-12)
  {
    id: "lt-very-recent-aged",
    name: "Very Recent Aged Leads (24h–10 days)",
    tier: "data",
    badge: "Data store · 100-lead file",
    unit: "lead",
    pricing: "pack",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. Delivery format: not published — ask.",
    signal: "Business-funding lead generated 24 hours to 10 days ago.",
    description:
      "Includes contact name, company, phone, email and estimated revenue. Add-ons: +10% mobile-only, +10% DNC & litigator scrub. Active-line scan 98%+.",
    packs: [{ label: "100 leads", qty: 100, total: 750 }],
    returnPolicy: "Campaign Protection: one free replacement file per month (see below).",
    defaultFundRate: 1,
    accent: "text-blue-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-signal-data",
    name: "Very Recent Business Funding Signal Data",
    tier: "data",
    badge: "Data store · flat price",
    unit: "record",
    pricing: "flat",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. " + NOT_PUBLISHED,
    signal: "Contents not published — ask.",
    description: "Listed at $200. Record count and contents are not published, so it is not in the calculator.",
    flat: { total: 200, note: "Record count not published" },
    defaultFundRate: 1,
    accent: "text-sky-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-recent-aged",
    name: "Recent Aged Leads (10+ days)",
    tier: "data",
    badge: "Data store · 100-lead file",
    unit: "lead",
    pricing: "pack",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. Delivery format: not published — ask.",
    signal: "Business-funding lead 10+ days old.",
    description: "100 leads aged 10+ days.",
    packs: [{ label: "100 leads", qty: 100, total: 400 }],
    returnPolicy: "Campaign Protection: one free replacement file per month (see below).",
    defaultFundRate: 0.5,
    accent: "text-amber-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-30-day-aged",
    name: "30+ Days Aged Lead Lists",
    tier: "data",
    badge: "Data store · 500-lead file",
    unit: "lead",
    pricing: "pack",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. Delivery format: not published — ask.",
    signal: "Business-funding lead 30+ days old.",
    description: "500 leads aged 30+ days.",
    packs: [{ label: "500 leads", qty: 500, total: 500 }],
    returnPolicy: "Campaign Protection: one free replacement file per month (see below).",
    defaultFundRate: 0.5,
    accent: "text-orange-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-mobile-data",
    name: "Business Owner Mobile Line Data",
    tier: "data",
    badge: "Data store · 5,000 records",
    unit: "record",
    pricing: "pack",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. Delivery format: not published — ask.",
    signal: "Business owner mobile numbers (no funding-intent signal stated).",
    description: "5,000 business-owner mobile line records.",
    packs: [{ label: "5,000 records", qty: 5000, total: 500 }],
    returnPolicy: "Campaign Protection: one free replacement file per month (see below).",
    defaultFundRate: 0.1,
    accent: "text-rose-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-ucc",
    name: "UCC Records",
    tier: "data",
    badge: "Data store · 1,000 records",
    unit: "record",
    pricing: "pack",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. Delivery format: not published — ask.",
    signal: "Business with a UCC filing on record.",
    description: "1,000 UCC records.",
    packs: [{ label: "1,000 records", qty: 1000, total: 175 }],
    returnPolicy: "Campaign Protection: one free replacement file per month (see below).",
    defaultFundRate: 0.2,
    accent: "text-purple-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-essential-industries",
    name: "Essential Industries Targeted B2B Data",
    tier: "data",
    badge: "Data store · flat price",
    unit: "record",
    pricing: "flat",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. " + NOT_PUBLISHED,
    signal: "Targeted B2B data for essential industries. Record count not published — ask.",
    description: "Listed at $200. Record count not published, so it is not in the calculator.",
    flat: { total: 200, note: "Record count not published" },
    defaultFundRate: 0.1,
    accent: "text-teal-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
  {
    id: "lt-email-lists",
    name: "Business E-Mail Lists",
    tier: "data",
    badge: "Data store · 10,000 records",
    unit: "record",
    pricing: "pack",
    exclusivity: NOT_PUBLISHED,
    delivery: "Order online. Delivery format: not published — ask.",
    signal: "Business email addresses (no funding-intent signal stated).",
    description: "10,000 business email records.",
    packs: [{ label: "10,000 records", qty: 10000, total: 400 }],
    returnPolicy: "Campaign Protection: one free replacement file per month (see below).",
    defaultFundRate: 0.05,
    accent: "text-fuchsia-600",
    source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
  },
];

export const LT_TIER_META: Record<string, { title: string; sub: string }> = {
  calls: { title: "Live Transfer Calls", sub: "One-time packs at $30/call — buyer eligibility gate applies." },
  appointments: { title: "Pre-Set Appointments", sub: "Booked onto our calendar. Month-to-month, cancel anytime." },
  data: { title: "Online Data Store", sub: "Order online from the pricing page. Campaign Protection covers file purchases." },
};

// Source: https://leadtycoons.com/business-funding-live-transfer-free-trial/ (verified 2026-12-12)
export const LT_FREE_TRIAL = {
  title: "Free 1-week live-transfer trial",
  requirements: [
    "Verified online footprint",
    "2+ reps and 1+ year operating (verifiable)",
    "VOIP that rings multiple extensions during business hours",
    "Commit to 100+ live transfers/month after the trial (≈ $3,000/mo at $30/call)",
    "Company offers multiple financing products",
  ],
  source: { url: "https://leadtycoons.com/business-funding-live-transfer-free-trial/", verified: VERIFIED },
};

// Source: https://leadtycoons.com/vault/ (verified 2026-12-12)
export const LT_VAULT = {
  title: "LT Vault capsules",
  sub: "Bundles. Delivered within 2–24h, Mon–Fri. Account required.",
  capsules: [
    { name: "Blue", total: 500, contents: "Two bundle variants: fresh/aged leads, UCC or business mobile records" },
    { name: "Gold", total: 1000, contents: "100–200 leads, 24h+ old" },
    { name: "Platinum", total: 1500, contents: "200–300 leads, 24h+ old" },
    { name: "Diamond", total: 2000, contents: "300–400 leads, 24h+ old + aged/mobile" },
  ],
  source: { url: "https://leadtycoons.com/vault/", verified: VERIFIED },
};

// Source: https://leadtycoons.com/pricing/ (verified 2026-12-12)
export const LT_CAMPAIGN_PROTECTION = {
  title: "Campaign Protection (data / lead file purchases)",
  terms: [
    "One free replacement file per month — max 12 per year",
    "Only after 5 full business days of good-faith outreach",
    "Request by day 30",
    "Replacement only — no refund, no credit",
  ],
  source: { url: "https://leadtycoons.com/pricing/", verified: VERIFIED },
};
