// Campaign TYPES — the archetypes every campaign is compared under on the
// Campaign Scorecard (campaigns.campaign_type, migration 20261229k).
//
// A campaign = one lead SOURCE × one team WORKING it × one period. The type is
// the archetype; `worked_by` is the team; `list_source` + `market` say where the
// list came from. Picking a type in the campaign form pre-fills the channel, the
// team, which tracking fields matter, and a cost template — every value stays
// editable. Nothing here is a DB truth except the slug list (CHECKed in SQL).
import type { CampaignChannel, CampaignType, ServicingMode } from "./campaignService";
import type { CostKind } from "./scorecardService";

/**
 * Default cost RATES used to pre-fill cost templates. Owner-stated figures
 * (Dec 2026). They are editable defaults on every form, not hardcoded truths —
 * change them here, in one place.
 */
export const CAMPAIGN_COST_DEFAULTS = {
  /** In-house (PH) setter, per person per week. */
  setterWeeklyPerPerson: 240,
  /** WAVV dialer, per seat per month. */
  wavvSeatPerMonth: 300,
  /** Synergy telemarketing agents (Kyle), per agent-hour. */
  outsourcedHourly: 12,
  /** Synergy, per lead (live transfer / real-time). */
  vendorPerLead: 10,
} as const;

/**
 * Kyle IS Synergy — his telemarketing agents are Synergy's product, not a
 * separate team. One label for every Synergy-run dial floor / transfer team.
 */
export const SYNERGY_TEAM = "Synergy telemarketers (Kyle)";
export const SYNERGY_PARTNER = "Synergy Direct";

/** Team suggestions for `worked_by` (free text — anything else is allowed). */
export const WORKED_BY_SUGGESTIONS = [
  "In-house setters (PH)",
  SYNERGY_TEAM,
  "Closers",
  "Automation",
];

export type TrackingField = "dial_tag" | "tracking_phone" | "tracking_email" | "instantly_id" | "utm";

/** One pre-filled cost line. amount = quantity × unit_cost; both editable. */
export interface CostTemplateLine {
  key: string;
  kind: CostKind;
  description: string;
  unit: string;
  /** what to type in the quantity box, e.g. "people × weeks" */
  qtyHint: string;
  unit_cost: number | null;
  /** quantity to pre-fill; "leads_purchased" = copy the form's leads purchased */
  defaultQty?: number | "leads_purchased";
  /** ticked by default */
  on: boolean;
}

export interface CampaignTypeMeta {
  label: string;
  hint: string;
  /** chip shown on the scorecard */
  chip: string;
  short: string;
  channel: CampaignChannel;
  /** other channels that fit this type (the channel select stays editable) */
  channels: CampaignChannel[];
  worked_by: string | null;
  /** partner pre-filled on create (else the form keeps "House") */
  partner?: string;
  servicing_mode: ServicingMode;
  utm: { source: string | null; medium: string };
  tracking: TrackingField[];
  costs: CostTemplateLine[];
}

const R = CAMPAIGN_COST_DEFAULTS;

const listLine = (on: boolean): CostTemplateLine => ({
  key: "list", kind: "list_purchase", description: "List purchase", unit: "record",
  qtyHint: "records bought", unit_cost: null, on,
});

export const CAMPAIGN_TYPE_META: Record<CampaignType, CampaignTypeMeta> = {
  list_dial_inhouse: {
    label: "Purchased list → our setters dial",
    hint: "Aged / UCC / trigger list loaded into GHL, dialed by our PH setters in WAVV.",
    short: "LIST·US", chip: "bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-200",
    channel: "outbound_dial", channels: ["outbound_dial", "ucc", "aged", "trigger"],
    worked_by: "In-house setters (PH)", servicing_mode: "broker",
    utm: { source: null, medium: "phone" },
    tracking: ["dial_tag"],
    costs: [
      listLine(true),
      { key: "labor", kind: "hourly_labor", description: "Setter labor", unit: "person-week", qtyHint: "people × weeks", unit_cost: R.setterWeeklyPerPerson, on: true },
      { key: "wavv", kind: "tooling", description: "WAVV dialer seats", unit: "seat-month", qtyHint: "seats × months", unit_cost: R.wavvSeatPerMonth, on: true },
    ],
  },
  list_dial_outsourced: {
    label: "Purchased list → outsourced telemarketers dial",
    hint: "Synergy's telemarketing agents (Kyle) dial a list on an hourly schedule and transfer/book to us.",
    short: "LIST·OUT", chip: "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-900/40 dark:text-fuchsia-200",
    channel: "telemarketing", channels: ["telemarketing", "outbound_dial"],
    worked_by: SYNERGY_TEAM, partner: SYNERGY_PARTNER, servicing_mode: "broker",
    utm: { source: null, medium: "phone" },
    tracking: ["tracking_phone", "dial_tag"],
    costs: [
      { key: "labor", kind: "hourly_labor", description: "Telemarketer hours", unit: "hour", qtyHint: "agents × hours", unit_cost: R.outsourcedHourly, on: true },
      listLine(false),
    ],
  },
  vendor_live_transfer: {
    label: "Vendor telemarketers → live transfers",
    hint: "The vendor's callers (e.g. Synergy) qualify and transfer the merchant live to us.",
    short: "VEND·LT", chip: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
    channel: "live_transfer", channels: ["live_transfer", "aged_transfer"],
    worked_by: SYNERGY_TEAM, servicing_mode: "broker",
    utm: { source: null, medium: "live-transfer" },
    tracking: ["tracking_phone"],
    costs: [
      { key: "per_lead", kind: "per_lead", description: "Live transfers", unit: "lead", qtyHint: "transfers bought", unit_cost: R.vendorPerLead, defaultQty: "leads_purchased", on: true },
    ],
  },
  vendor_realtime: {
    label: "Vendor real-time leads (we call)",
    hint: "The vendor emails a fresh lead the moment it comes in; our closers call it.",
    short: "VEND·RT", chip: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
    channel: "realtime_transfer", channels: ["realtime_transfer", "real_time"],
    worked_by: "Closers", servicing_mode: "broker",
    utm: { source: null, medium: "realtime" },
    tracking: ["tracking_email"],
    costs: [
      { key: "per_lead", kind: "per_lead", description: "Real-time leads", unit: "lead", qtyHint: "leads bought", unit_cost: R.vendorPerLead, defaultQty: "leads_purchased", on: true },
    ],
  },
  cold_email: {
    label: "Cold email (Instantly)",
    hint: "Instantly sequences to a bought list; replies become deals automatically.",
    short: "EMAIL", chip: "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200",
    channel: "email", channels: ["email"],
    worked_by: "Automation", servicing_mode: "broker",
    utm: { source: "instantly", medium: "email" },
    tracking: ["instantly_id", "utm"],
    costs: [
      listLine(true),
      { key: "tooling", kind: "tooling", description: "Instantly + inboxes", unit: "month", qtyHint: "months", unit_cost: null, on: true },
    ],
  },
  paid_ads: {
    label: "Paid ads (Google/Meta/…)",
    hint: "Ad clicks to a landing page; UTMs carry the attribution.",
    short: "ADS", chip: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200",
    channel: "google_ads", channels: ["google_ads", "social"],
    worked_by: "Closers", servicing_mode: "broker",
    utm: { source: "google", medium: "cpc" },
    tracking: ["utm"],
    costs: [
      { key: "ads", kind: "ad_spend", description: "Ad spend", unit: "month", qtyHint: "months (or 1 for a total)", unit_cost: null, on: true },
    ],
  },
  organic: {
    label: "Website / SEO / social organic",
    hint: "Unpaid traffic to the site or social posts.",
    short: "ORG", chip: "bg-lime-100 text-lime-800 dark:bg-lime-900/40 dark:text-lime-200",
    channel: "seo", channels: ["seo", "social"],
    worked_by: "Closers", servicing_mode: "broker",
    utm: { source: "google", medium: "organic" },
    tracking: ["utm"],
    costs: [],
  },
  referral_partner: {
    label: "Referral & co-broker partners",
    hint: "CPAs, bookkeepers, other brokers sending us merchants.",
    short: "REF", chip: "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200",
    channel: "referral", channels: ["referral"],
    worked_by: "Closers", servicing_mode: "broker",
    utm: { source: null, medium: "referral" },
    tracking: ["utm"],
    costs: [],
  },
  aged_or_web_leads: {
    label: "Aged / purchased web leads (nurture)",
    hint: "Bought web-form or aged leads worked by automation + closers, not a dial floor.",
    short: "AGED", chip: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
    channel: "aged", channels: ["aged", "web_purchased", "aged_leads"],
    worked_by: "Closers", servicing_mode: "broker",
    utm: { source: null, medium: "aged" },
    tracking: [],
    costs: [
      { key: "per_lead", kind: "per_lead", description: "Leads bought", unit: "lead", qtyHint: "leads bought", unit_cost: null, defaultQty: "leads_purchased", on: true },
    ],
  },
  direct_mail: {
    label: "Direct mail",
    hint: "Postcards / letters to a list; a QR link or tracking number carries attribution.",
    short: "MAIL", chip: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
    channel: "other", channels: ["other"],
    worked_by: "Closers", servicing_mode: "broker",
    utm: { source: "direct-mail", medium: "print" },
    tracking: ["tracking_phone", "utm"],
    costs: [
      listLine(true),
      { key: "print", kind: "other", description: "Print + postage", unit: "piece", qtyHint: "pieces mailed", unit_cost: null, on: true },
    ],
  },
  other: {
    label: "Other",
    hint: "Anything else — describe it in the name and notes.",
    short: "OTHER", chip: "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200",
    channel: "other", channels: ["other"],
    worked_by: null, servicing_mode: "broker",
    utm: { source: null, medium: "other" },
    tracking: ["utm"],
    costs: [],
  },
};

export const CAMPAIGN_TYPES = Object.keys(CAMPAIGN_TYPE_META) as CampaignType[];

export const campaignTypeLabel = (t: string | null | undefined): string =>
  t && t in CAMPAIGN_TYPE_META ? CAMPAIGN_TYPE_META[t as CampaignType].label : t || "Not set";

/** Types Synergy sells — the form offers the Synergy product picker for these. */
export const SYNERGY_TYPES = new Set<CampaignType>(["list_dial_outsourced", "vendor_live_transfer", "vendor_realtime", "aged_or_web_leads"]);

/** The campaign type each Synergy product belongs under (data lists → whoever dials them). */
export const SYNERGY_PRODUCT_TYPE: Record<string, CampaignType> = {
  telemarketing: "list_dial_outsourced",
  live_transfers: "vendor_live_transfer",
  realtime_leads: "vendor_realtime",
  web_leads: "aged_or_web_leads",
  aged_live_transfers: "aged_or_web_leads",
  aged_leads: "list_dial_inhouse",
  ucc_leads: "list_dial_inhouse",
  trigger_leads: "list_dial_inhouse",
};

export const isSynergyPartner = (p: string | null | undefined) => /synergy|kyle/i.test(p ?? "");
