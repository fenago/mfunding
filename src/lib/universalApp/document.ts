// Universal application (PREVIEW) — the document the merchant would sign, built
// from the current answers. A page mock only: no PDF, no signature capture, nothing
// sent. Pure — the component in applicationPreview/MockDocument.tsx just draws it.
//
// TWO versions, chosen by signableDocumentFor(product):
//   advance — NEVER uses the word "loan" (or lender / borrow). It says advance,
//             working capital, purchase of future receivables, funder.
//   loan    — ordinary lending words, and never describes the product as an advance.
// scripts/universalApp.test.ts scans both rendered texts for exactly that.
//
// WORDING. The broker compensation disclosure follows
// research/legal/mca-broker-fee-disclosure.md and the authorizations follow
// research/legal/mca-bank-and-credit-authorization.md, each split into its advance
// and its loan wording. Both are DRAFTS awaiting attorney review and are labelled
// so on screen. No state-specific legal text is written here: the draft only says
// state disclosures, where they apply, are provided separately.
import { fieldsFor, isAnswered, num, PRODUCT_LABELS, text } from "./definition";
import { signableDocumentFor } from "./stages";
import type { Answers, DocLine, DocSection, SignableDocument, UProduct } from "./types";

export const TO_BE_COMPLETED = "to be completed by merchant";
export const PREVIEW_BANNER = "PREVIEW — not a real document";
const NOT_FILLED = "not filled in yet";
/** The SSN line. The owner types the number into the document at signing; we never print one. */
export const ENTERED_AT_SIGNING = "entered by the owner when signing";
const DRAFT = "Draft wording — awaiting attorney review.";

// The legal entity name is a setting, not code; the real document fills it in.
const COMPANY_FULL = "[company legal name], doing business as Momentum Funding";
const COMPANY = "Momentum Funding";

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

function date(v: string): string {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : v;
}
function phone(v: string): string {
  const d = v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : v;
}

/** One line per field, labelled and typed by the field definition itself. */
function lineMaker(answers: Answers, product: UProduct) {
  const defs = new Map(fieldsFor(product).map((f) => [f.key, f]));
  return (key: string, label?: string): DocLine => {
    const def = defs.get(key);
    const pending = def?.requiredAt === "sign" ? TO_BE_COMPLETED : NOT_FILLED;
    const out = (value: string | null): DocLine => ({ key, label: label ?? def?.label ?? key, value, pending });
    // Never a number, not even masked: whatever is on file, the owner enters it at signing.
    if (key.endsWith("_ssn")) return { key, label: label ?? def?.label ?? key, value: null, pending: ENTERED_AT_SIGNING };
    if (!isAnswered(key, answers[key])) return out(null);
    const raw = text(answers, key)!;
    switch (def?.input) {
      case "money": { const n = num(answers, key); return out(n === null ? raw : usd(n)); }
      case "percent": { const n = num(answers, key); return out(n === null ? raw : `${n}%`); }
      case "date": return out(date(raw));
      case "phone": return out(phone(raw));
      case "yesno": return out(answers[key] === true || raw.toLowerCase() === "yes" ? "Yes" : "No");
      default: return out(raw);
    }
  };
}

type Words = { funder: string; funders: string; cost: string; noGuarantee: string; productNote: string; owner: string };
const WORDS: Record<SignableDocument["kind"], Words> = {
  advance: {
    funder: "funder",
    funders: "funders",
    cost: "the purchase price, the purchased amount (payback), the factor rate and the retrieval rate",
    noGuarantee: "a specific amount, a specific factor rate",
    productNote: "A merchant cash advance is a purchase of your future receivables.",
    owner: "owner",
  },
  loan: {
    funder: "lender",
    funders: "lenders",
    cost: "the rate, the fees and the terms",
    noGuarantee: "a specific amount, a specific rate",
    productNote: "For a loan product (term loan, SBA loan, line of credit or equipment financing), standard loan terms and disclosures apply and will be provided by the lender.",
    owner: "owner or guarantor",
  },
};

function disclosure(kind: SignableDocument["kind"]): DocSection {
  const w = WORDS[kind];
  const helpFind = kind === "advance" ? "working capital" : "business financing";
  return {
    id: "disclosure",
    title: "Broker compensation disclosure",
    draftNote: `${DRAFT} The company's legal name is filled in on the real document.`,
    paragraphs: [
      `Who we are. ${COMPANY_FULL}, is an independent sales organization — a broker. We help business owners find ${helpFind} by packaging your request and submitting it to ${w.funders} in our network. We are not the ${w.funder}: we do not provide the capital ourselves.`,
      `How we are paid. You pay us no upfront fees. There is no application fee, no processing fee and no out-of-pocket cost to you for our brokerage services. We are compensated by the ${w.funder} that funds your transaction, typically as a commission (“points”) calculated as a percentage of the amount funded. This commission is paid to us by the ${w.funder}, separate from the amounts you agree to pay under your agreement with that ${w.funder}.`,
      `What this means for you. Our compensation does not add a separate charge billed to you by us. The full cost of your transaction — ${w.cost} — is set out in your agreement with the ${w.funder}. Read it carefully before signing. Because we receive a commission from the ${w.funder}, we have a financial interest in your transaction closing. We work to present suitable options and, where available, more than one offer so you can compare. We do not guarantee approval, ${w.noGuarantee}, or funding timing.`,
      `The product. ${w.productNote}`,
      `Credit. Reviewing your options generally does not affect your credit. Only a formal submission to a ${w.funder} that involves a credit inquiry may affect credit, and only with your authorization.`,
      "State disclosures. Depending on your state, you may be entitled to additional commercial-financing disclosures, provided separately at or before the time an offer is presented.",
      `Acknowledgment. I have read and understand how ${COMPANY} is compensated and that I owe no upfront fees for its brokerage services.`,
    ],
    lines: [],
    initialLine: "Merchant's initials",
  };
}

function authorizations(kind: SignableDocument["kind"]): DocSection {
  const w = WORDS[kind];
  return {
    id: "authorizations",
    title: "Authorizations",
    draftNote: DRAFT,
    paragraphs: [
      "True information. I certify that the information in this application is true, accurate and complete, and that I am authorized to sign it on behalf of the business.",
      `Bank statements. I authorize ${COMPANY} to obtain, review and share with prospective ${w.funders} my business bank account information, including bank statements and transaction history, to evaluate and submit my funding request.`,
      `Credit. I authorize ${COMPANY} and prospective ${w.funders} to obtain credit and background information about my business and, where applicable, about me personally as ${w.owner}, to evaluate my request. Reviewing options with ${COMPANY} generally does not affect my credit. A formal submission to a ${w.funder} may involve a hard credit inquiry that can affect credit, and happens only with this authorization.`,
      `Sharing. I authorize ${COMPANY} to share this application, my bank data, credit information and supporting documents with ${w.funders} in its network to obtain offers on my behalf.`,
      "How long this lasts. This authorization starts on the date signed and lasts for the duration of my funding request and any resulting transaction, unless I revoke it in writing. Revoking it does not undo actions already taken in reliance on it.",
      "Electronic signature. I agree that this application may be signed electronically and that a copy may be accepted as an original.",
    ],
    lines: [],
  };
}

function personName(answers: Answers, prefix: "owner" | "owner2"): string | null {
  const name = [text(answers, `${prefix}_first_name`), text(answers, `${prefix}_last_name`)].filter(Boolean).join(" ");
  return name === "" ? null : name;
}

export function buildSignableDocument(answers: Answers, product: UProduct): SignableDocument {
  const kind = signableDocumentFor(product);
  const line = lineMaker(answers, product);
  const ownerName = personName(answers, "owner");
  const owner2Name = personName(answers, "owner2");
  const optional = (...keys: string[]) => keys.filter((k) => isAnswered(k, answers[k])).map((k) => line(k));

  const request: DocSection = {
    id: "request", title: "Funding request", paragraphs: [],
    lines: [
      { key: "product_requested", label: "Funding requested", value: PRODUCT_LABELS[product], pending: NOT_FILLED },
      line("amount_requested"),
      line("use_of_funds"),
    ],
  };

  const business: DocSection = {
    id: "business", title: "Business", paragraphs: [],
    lines: [
      line("business_legal_name"),
      ...optional("business_dba"),
      line("business_type"),
      line("ein", "Tax ID (EIN)"),
      line("business_start_date"),
      line("industry"),
      line("business_phone"),
      line("business_email"),
      line("business_address"),
      line("business_city"),
      line("business_state"),
      line("business_zip"),
      line("monthly_revenue"),
    ],
  };

  const owner: DocSection = {
    id: "owner", title: "Owner", paragraphs: [],
    lines: [
      { key: "owner_name", label: "Owner name", value: ownerName, pending: NOT_FILLED },
      line("owner_title"),
      line("owner_ownership_pct"),
      line("owner_dob"),
      line("owner_ssn", "Social Security number"),
      line("owner_phone"),
      line("owner_email"),
      line("owner_home_address"),
      line("owner_home_city"),
      line("owner_home_state"),
      line("owner_home_zip"),
      ...(owner2Name
        ? [
            { key: "owner2_name", label: "Second owner name", value: owner2Name, pending: NOT_FILLED },
            ...optional("owner2_title", "owner2_ownership_pct", "owner2_dob"),
            line("owner2_ssn", "Second owner Social Security number"),
            ...optional("owner2_phone", "owner2_email", "owner2_home_address", "owner2_home_city", "owner2_home_state", "owner2_home_zip"),
          ]
        : []),
    ],
  };

  const title = text(answers, "owner_title");
  const signer = (key: string, name: string | null, who: string, titled: string | null): DocLine[] => [
    { key: `${key}_signature`, label: `Signature of ${who}`, value: null, pending: "signed by the merchant" },
    { key: `${key}_print`, label: "Print name and title", value: name ? [name, titled].filter(Boolean).join(", ") : null, pending: NOT_FILLED },
    { key: `${key}_date`, label: "Date", value: null, pending: "dated at signing" },
  ];
  const signature: DocSection = {
    id: "signature", title: "Signature",
    paragraphs: ["By signing, I confirm that I have read this application, including the broker compensation disclosure and the authorizations above, and that everything in it is correct."],
    lines: [
      ...signer("owner", ownerName, "the owner", title),
      ...(owner2Name ? signer("owner2", owner2Name, "the second owner", text(answers, "owner2_title")) : []),
    ],
  };

  return {
    kind,
    title: kind === "advance" ? "Working Capital Advance Application" : "Business Loan Application",
    banner: PREVIEW_BANNER,
    sections: [request, business, owner, disclosure(kind), authorizations(kind), signature],
  };
}

/** The whole document as plain text — what the wording tests scan. */
export function documentText(doc: SignableDocument): string {
  const out: string[] = [doc.banner, doc.title, COMPANY];
  for (const s of doc.sections) {
    out.push("", s.title.toUpperCase());
    if (s.draftNote) out.push(`[${s.draftNote}]`);
    for (const l of s.lines) out.push(`${l.label}: ${l.value ?? `__________ (${l.pending})`}`);
    out.push(...s.paragraphs);
    if (s.initialLine) out.push(`${s.initialLine}: ______`);
  }
  out.push("", doc.banner);
  return out.join("\n");
}
