// What 1 West's partner portal says, word for word, as read on 2026-12-28
// (partners.1west.com → Resources and Glossary; partner account "mfunding.net").
//
// Every `says` string below is 1 West's own wording and is rendered inside
// quotation marks under a "1 West says" label. Nothing here is our paraphrase;
// our own notes live in the components, labelled as ours. If the portal's
// wording changes, change it HERE, with the new date.

export const ONE_WEST_PORTAL_READ_ON = "2026-12-28";

export const ONE_WEST_LINK_DESCRIPTIONS = {
  application:
    "If you'd rather your clients skip the landing page, share this link to send them straight to 1West's business financing application. It carries your partner ID.",
  cobranded: "Your own version of 1West's page, on a domain that carries your brand.",
} as const;

/** The tracking rules, as a checklist. `rule` is our short label; `says` is 1 West. */
export const ONE_WEST_TRACKING_RULES: { rule: string; says: string }[] = [
  { rule: "Never touch iso=", says: "Never change or remove iso=. It is what credits the client to you." },
  {
    rule: "Application link: every parameter starts with &",
    says: "Your application link already has a ? in it (?iso=…), so start each parameter with &.",
  },
  {
    rule: "Co-branded link: first parameter ?, the rest &",
    says: "On your co-branded page link, start the first parameter with ? and each one after it with &.",
  },
  { rule: "Lower-case parameter names", says: "Write parameter names in lower case, as shown below." },
  {
    rule: "tracking_id = one customer",
    says: "Use this one. Your own ID for this one customer, such as your client number: one customer per ID, never a campaign or a group of deals (use the utm_ parameters for those). It shows as the Tracking ID on your Deals list, and you can search by it.",
  },
  {
    rule: "One tracking name per link",
    says: "Use one tracking name per link. If a link carries both, tracking_id is kept.",
  },
  {
    rule: "Values: under 255 characters, plain characters only",
    says: "Keep each value under 255 characters, and use letters, numbers, hyphens and underscores. A longer value can stop the application from saving.",
  },
  {
    rule: "No personal details in a link",
    says: "Never put a client's personal details in a link: no names, email addresses, phone numbers or account numbers. Use your own reference instead.",
  },
  {
    rule: "utm_ values are not visible to us",
    says: "These are recorded with the application for 1West's reporting. They are not shown in this portal; use the tracking ID for anything you want to look up here.",
  },
  {
    rule: "The browser remembers for about 30 days",
    says: "A client's browser remembers these values for about 30 days, so a client who comes back later through the plain link is still tracked. A new value for the same parameter replaces the old one.",
  },
  {
    rule: "A tracked link needs its own QR code",
    says: "The QR codes above are for the plain links. A link with tracking added needs its own QR code.",
  },
];

export const ONE_WEST_UTM_MEANINGS: { name: string; says: string }[] = [
  { name: "utm_source", says: "Where the click came from, such as newsletter or facebook." },
  { name: "utm_medium", says: "The kind of channel, such as email, social or qr." },
  { name: "utm_campaign", says: "The campaign or promotion, such as spring-2026." },
  { name: "utm_content", says: "Which ad, button or version, when a campaign has several." },
  { name: "utm_term", says: "The search keyword, for paid search." },
];

export const ONE_WEST_LEAD_STATUSES: { name: string; says: string }[] = [
  {
    name: "Attempting Contact",
    says: "1West is reaching out to the customer by phone, email and text but hasn't connected yet. If there's no response, it moves to Follow Up Later.",
  },
  {
    name: "Waiting on Docs",
    says: "The customer is interested, and 1West is waiting on their application or documents, such as bank statements. 1West sends reminders, and if nothing arrives, it moves to Follow Up Later.",
  },
  {
    name: "Follow Up Later",
    says: "The customer couldn't be reached, or isn't ready yet. 1West will keep checking in by email and text.",
  },
  {
    name: "Qualified",
    says: "The customer is ready to apply. It becomes a deal, and you'll follow it under its deal stage from here.",
  },
  {
    name: "Not Interested",
    says: "The customer told 1West they don't want financing right now. 1West may check back in later.",
  },
  { name: "Unqualified", says: "The customer doesn't meet funders' minimum requirements at this time." },
  {
    name: "Do Not Contact",
    says: "The customer asked 1West not to contact them, and 1West won't reach out again.",
  },
];

export const ONE_WEST_DEAL_STAGES: { name: string; says: string }[] = [
  {
    name: "Submission Pending",
    says: "The customer has started an application. 1West is collecting what's still needed, such as the signed application and bank statements, before sending it to funders.",
  },
  {
    name: "Submitted",
    says: "1West has sent the application to one or more funders and is waiting for their decisions.",
  },
  { name: "Approved", says: "A funder has approved the customer. 1West is preparing to present the offer." },
  {
    name: "Pitched",
    says: "1West has presented the offer to the customer and is waiting for their decision.",
  },
  { name: "Offer Accepted", says: "The customer has accepted an offer. 1West is preparing the contracts." },
  { name: "Contracts Out", says: "Contracts have been sent to the customer to review and sign." },
  {
    name: "Contracts In",
    says: "The customer has signed. 1West and the funder are completing the final steps before funding.",
  },
  { name: "Funded", says: "The funder has paid out the financing to the customer." },
  {
    name: "Declined Across The Board",
    says: "Every funder 1West sent the application to declined it, or didn't respond in time. 1West closed the deal automatically.",
  },
  { name: "Customer Declined Offer", says: "The customer turned down the offer, and the deal is closed." },
  { name: "Client Cancelled Application", says: "The customer withdrew their application." },
  {
    name: "Unqualified",
    says: "The customer doesn't meet funders' minimum requirements, so the application wasn't sent to funders.",
  },
  {
    name: "Timed Out",
    says: "The deal stayed in one stage too long without moving forward, so 1West closed it automatically. The stage name shows where it stopped, for example 'Approved - Timed Out'. If the customer is still interested, contact your 1West rep.",
  },
];

// ── Ours, not 1 West's ───────────────────────────────────────────────────────

/** Our own finding, tested in a browser by us on 2026-12-28. Our words. */
export const COBRANDED_MENU_WARNING =
  "If the merchant clicks the menu on this page they land on 1 West's own site, and the application they reach there does not carry our partner ID. Verified 2026-12-28.";

/** Things the portal does not say. Nobody has an answer in writing yet. */
export const ONE_WEST_OPEN_QUESTIONS: string[] = [
  "Which commission tier does a merchant who applies on their own through either link fall under: Lead or Package? Not stated anywhere in the portal.",
  "If a tracking_id is on a link and the same value is typed into a portal form, does 1 West match them as one customer?",
  "Does 1 West credit us when a visitor leaves the co-branded page through its menu and applies on 1west.com?",
];

/** Does this funder record's name mean 1 West? ("1 West", "1West", "1WEST Finance"…) */
export function isOneWestName(name: string | null | undefined): boolean {
  return /^\s*1\s*west\b/i.test(name ?? "");
}
