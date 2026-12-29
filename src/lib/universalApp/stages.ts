// Universal application (PREVIEW) — documents per step and the five step gates.
//
//   qualify — the rep has the qualifying numbers; nothing is sent before this.
//   send    — the one application link can go to the merchant.
//   sign    — every line of the application is filled and the merchant has signed.
//   submit  — the file can go to a funder.
//   fund    — the funder can pay out.
//
// Two submit gates are HARD and ignore any override:
//   "No statements, no submission"  and  "No Product Fit result, no submission".
// A Product Fit "not a fit" result is the only thing a named person can override,
// and only with a reason.
import { ONE_WEST_GUIDE, ONE_WEST_STATEMENT_RULE } from "../../components/admin/products/oneWestCatalog";
import { BITTY_SUBMIT_FIELD_KEYS, DISCLOSURE_ACK_KEY, fieldsFor, FIELDS, isAnswered, monthsInBusiness, PRODUCT_LABELS } from "./definition";
import { FUNDER_LABELS, fundersFor, oneWestSheet, STATEMENT_MONTHS_REQUIRED } from "./sheets";
import type { Answers, DocDef, DocsOnFile, FieldDef, FunderId, Override, Stage, StageStatus, UProduct } from "./types";

const OURS = "Our rule — universal application stage ruling (owner, 2026-12-29)";
const GUIDE = `1 West ${ONE_WEST_GUIDE.sheet} (${ONE_WEST_GUIDE.updated}): “${ONE_WEST_STATEMENT_RULE}”`;
const BITTY_SRC = "our Bitty playbook and Micro line checklist";
const SCREENSHOT = "A bank-portal screenshot showing the account holder, account number and routing number does the same job.";

export function signableDocumentFor(product: UProduct): "advance" | "loan" {
  return product === "advance" ? "advance" : "loan";
}

/** 1 West's own docs-list line for this product, read from the catalog. */
function sheetLine(product: UProduct, re: RegExp): string | null {
  return oneWestSheet(product)?.docs.find((d) => re.test(d)) ?? null;
}
const sheetSource = (product: UProduct, line: string | null) => {
  const s = oneWestSheet(product);
  return s && line ? `1 West ${s.source.sheet} sheet (${s.source.updated}), docs to submit: “${line}”` : OURS;
};

export function docsFor(product: UProduct, funder: FunderId): DocDef[] {
  if (!fundersFor(product).includes(funder)) return [];
  const bitty = funder === "bitty";
  const sheet = oneWestSheet(product);
  const docs: DocDef[] = [];

  // ── Sign: every product, every funder. Submit needs it on file. ──
  docs.push({
    key: "signed_application",
    label: signableDocumentFor(product) === "advance" ? "Signed advance application" : "Signed loan application",
    requiredAt: "sign",
    source: OURS,
    ...(bitty
      ? { note: "Bitty's own application is keyed into its broker portal; have ours signed so every field is to hand. Whether Bitty also wants the signed copy uploaded is not on file." }
      : product === "sba"
        ? { note: "1 West's SBA docs list does not name an application; we still collect ours signed before anything is sent." }
        : !sheet ? { note: "1 West has no term-loan sheet; this is our rule." } : {}),
  });

  const six = sheet?.contested.find((c) => c.field === "Statement months");
  docs.push({
    key: "statements",
    label: `${STATEMENT_MONTHS_REQUIRED} months of business bank statements`,
    requiredAt: "submit",
    source: bitty ? `${OURS}. Bitty states no count in any document on file (${BITTY_SRC}).` : GUIDE,
    ...(bitty
      ? { note: `Bitty names no statement count; its negative-day rule looks back 3 months. We require ${STATEMENT_MONTHS_REQUIRED}.` }
      : six
        ? { note: `${six.note} ${product === "line_of_credit" && sheetLine(product, /online banking/i) ? "1 West also lists an online banking connection as preferred." : ""}`.trim() }
        : {}),
  });

  // ── Submit: product add-ons (1 West's own docs lists) ──
  if (product === "equipment") {
    const inv = sheetLine(product, /invoice/i);
    const tax = sheetLine(product, /tax return/i);
    docs.push({ key: "equipment_invoice", label: "Equipment invoice", requiredAt: "submit", source: sheetSource(product, inv) });
    docs.push({ key: "business_tax_return_latest", label: "Most recent business tax return", requiredAt: "submit", source: sheetSource(product, tax) });
  }
  if (product === "sba") {
    const tax = sheetLine(product, /tax returns/i);
    const pnl = sheetLine(product, /P&L/i);
    const debt = sheetLine(product, /debt schedule/i);
    docs.push({ key: "business_tax_returns_2yr", label: "2 years of business tax returns", requiredAt: "submit", source: sheetSource(product, tax) });
    docs.push({ key: "ytd_pnl", label: "Year-to-date profit and loss statement", requiredAt: "submit", source: sheetSource(product, pnl) });
    docs.push({ key: "balance_sheet", label: "Balance sheet", requiredAt: "submit", source: sheetSource(product, pnl) });
    docs.push({ key: "debt_schedule", label: "Business debt schedule", requiredAt: "submit", source: sheetSource(product, debt) });
  }

  // ── Fund ──
  const upFront = (line: string | null) =>
    line ? `1 West's sheet lists this up front, under docs to submit (“${line}”). We ask for it at funding so it never holds a submission.` : undefined;
  const voided = sheetLine(product, /voided/i);
  const photo = sheetLine(product, /photo ID/i);
  docs.push({
    key: "voided_check",
    label: "Voided business check",
    requiredAt: "fund",
    source: bitty ? `${OURS}. Bitty asks for it for priority processing (${BITTY_SRC}).` : sheetSource(product, voided),
    note: [bitty ? null : upFront(voided), SCREENSHOT].filter(Boolean).join(" "),
  });
  if (!bitty) {
    docs.push({
      key: "photo_id",
      label: "Government-issued photo ID",
      requiredAt: "fund",
      source: sheetSource(product, photo),
      ...(upFront(photo) ? { note: upFront(photo) } : {}),
    });
  }
  docs.push({
    key: "proof_of_ownership",
    label: "Proof of ownership",
    requiredAt: "fund",
    source: OURS,
    ...(bitty ? { note: "No photo ID for Bitty: it texts the owner an ID-verification link after signing, so confirm the owner's mobile number instead." } : {}),
  });
  return docs;
}

// ── Step gates ───────────────────────────────────────────────────────────────
const ORDER: Stage[] = ["qualify", "send", "sign", "submit", "fund"];
const upTo = (stage: Stage) => ORDER.slice(0, ORDER.indexOf(stage) + 1);
const docOnFile = (docs: DocsOnFile, key: string) => docs[key] === true;
const statementMonths = (docs: DocsOnFile) => (typeof docs.statements === "number" && Number.isFinite(docs.statements) ? docs.statements : 0);
const validOverride = (o: Override | undefined) => !!o && o.by.trim() !== "" && o.reason.trim() !== "";
const needed = (list: FieldDef[]) => `${list.length} answer${list.length === 1 ? "" : "s"} still needed`;
const names = (list: { label: string }[]) => list.map((x) => x.label).join(", ");

function fieldAnswered(field: FieldDef, answers: Answers, docs: DocsOnFile, now: Date): boolean {
  // The product is the one being evaluated.
  if (field.key === "product_requested") return true;
  // Time in business: the months the merchant said, OR a real start date.
  if (field.key === "time_in_business_months") return monthsInBusiness(answers, now) !== null;
  // The disclosure is a section of the signed application: initialled, or carried by the signature.
  if (field.key === DISCLOSURE_ACK_KEY) return answers[field.key] === true || docOnFile(docs, "signed_application");
  return isAnswered(field.key, answers[field.key]);
}

export function stageStatus(
  answers: Answers, docs: DocsOnFile, product: UProduct, funder: FunderId,
  opts: { productFitRun: boolean; productFitSaysNoFit?: boolean; override?: Override; now?: Date },
): StageStatus[] {
  const now = opts.now ?? new Date();
  const fields = fieldsFor(product);
  const allDocs = docsFor(product, funder);
  const F = FUNDER_LABELS[funder];
  const offered = fundersFor(product).includes(funder);
  const missing = (list: FieldDef[]) => list.filter((f) => !fieldAnswered(f, answers, docs, now));
  const own = (stage: Stage) => fields.filter((f) => f.requiredAt === stage);
  const notOffered = offered ? [] : [`${F} does not offer ${PRODUCT_LABELS[product].toLowerCase()}.`];

  // ── qualify ──
  const qualifyMissing = missing(own("qualify"));
  const qualify: StageStatus = {
    stage: "qualify", missingFields: qualifyMissing, missingDocs: [], overridden: false,
    blockers: qualifyMissing.length ? [`${needed(qualifyMissing)} on the call before anything is sent: ${names(qualifyMissing)}.`] : [],
    ready: qualifyMissing.length === 0,
  };

  // ── send ──
  const sendMissing = missing(own("send"));
  const sendBlockers: string[] = [];
  if (!qualify.ready) sendBlockers.push("Not qualified yet — ask the qualifying questions before sending anything.");
  if (sendMissing.length) sendBlockers.push(`${needed(sendMissing)} before the application can be sent: ${names(sendMissing)}.`);
  const send: StageStatus = {
    stage: "send", missingFields: sendMissing, missingDocs: [], overridden: false,
    blockers: sendBlockers, ready: sendBlockers.length === 0,
  };

  // ── sign ──
  const signMissing = missing(own("sign"));
  const signMissingDocs = allDocs.filter((d) => d.requiredAt === "sign" && !docOnFile(docs, d.key));
  const signBlockers: string[] = [];
  if (!send.ready) signBlockers.push("The application cannot be sent yet, so there is nothing to sign.");
  const toComplete = signMissing.filter((f) => f.key !== DISCLOSURE_ACK_KEY);
  if (toComplete.length) {
    signBlockers.push(`${toComplete.length} line${toComplete.length === 1 ? "" : "s"} of the application still to be completed — fill in what you already know; the merchant is asked the rest: ${names(toComplete)}.`);
  }
  if (signMissingDocs.length) signBlockers.push("The merchant has not signed yet.");
  else if (signMissing.length > toComplete.length) signBlockers.push("The broker disclosure has not been initialled.");
  const sign: StageStatus = {
    stage: "sign", missingFields: signMissing, missingDocs: signMissingDocs, overridden: false,
    blockers: signBlockers, ready: signBlockers.length === 0,
  };

  // ── submit ── every answer from steps 1–3, the product's add-ons, and the funder's own.
  const submitFields = fields.filter((f) => f.requiredAt !== null && upTo("submit").includes(f.requiredAt));
  if (funder === "bitty") {
    for (const key of BITTY_SUBMIT_FIELD_KEYS) {
      const extra = FIELDS.find((f) => f.key === key);
      if (extra && !submitFields.includes(extra)) submitFields.push(extra);
    }
  }
  const submitMissing = missing(submitFields);
  const months = statementMonths(docs);
  const statementsOk = months >= STATEMENT_MONTHS_REQUIRED;
  const submitDocs = allDocs.filter((d) => d.requiredAt === "sign" || d.requiredAt === "submit");
  const submitMissingDocs = submitDocs.filter((d) => (d.key === "statements" ? !statementsOk : !docOnFile(docs, d.key)));
  const noFit = opts.productFitRun && opts.productFitSaysNoFit === true;
  const overridden = noFit && validOverride(opts.override);
  const submitBlockers: string[] = [...notOffered];
  if (submitMissing.length) submitBlockers.push(`${needed(submitMissing)} before this can go to ${F}: ${names(submitMissing)}.`);
  if (!docOnFile(docs, "signed_application")) submitBlockers.push("The signed application is not on file.");
  if (!statementsOk) submitBlockers.push(`No statements, no submission: ${months} of ${STATEMENT_MONTHS_REQUIRED} months of business bank statements on file. This cannot be overridden.`);
  const addOns = submitMissingDocs.filter((d) => d.key !== "signed_application" && d.key !== "statements");
  if (addOns.length) submitBlockers.push(`Still needed for ${PRODUCT_LABELS[product].toLowerCase()}: ${names(addOns)}.`);
  if (!opts.productFitRun) submitBlockers.push("No Product Fit result, no submission: run Product Fit first. This cannot be overridden.");
  if (noFit && !overridden) {
    submitBlockers.push(
      opts.override
        ? "Product Fit says this is not a fit. The override needs both a name and a reason."
        : "Product Fit says this is not a fit. It can go only if a named person overrides it with a reason.",
    );
  }
  const submit: StageStatus = {
    stage: "submit", missingFields: submitMissing, missingDocs: submitMissingDocs,
    blockers: submitBlockers, overridden, ready: submitBlockers.length === 0,
  };

  // ── fund ──
  const fundMissing = missing(own("fund"));
  const fundMissingDocs = allDocs.filter((d) => d.requiredAt === "fund" && !docOnFile(docs, d.key));
  const fundBlockers: string[] = [];
  if (!submit.ready) fundBlockers.push("The file is not ready to submit yet.");
  if (fundMissing.length) fundBlockers.push(`Bank details still needed: ${names(fundMissing)}.`);
  if (fundMissingDocs.length) fundBlockers.push(`Still needed before funding: ${names(fundMissingDocs)}.`);
  const fund: StageStatus = {
    stage: "fund", missingFields: fundMissing, missingDocs: fundMissingDocs,
    blockers: fundBlockers, overridden: false, ready: fundBlockers.length === 0,
  };

  return [qualify, send, sign, submit, fund];
}
