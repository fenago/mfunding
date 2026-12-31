// Universal application (PREVIEW) — the rules library. Additive and read-only:
// nothing in the live application imports this.
//
//   definition.ts — the one list of application fields, stages, placeholders
//   sheets.ts     — product sheets (1 West from its catalog; Bitty as differences) and the checked figures
//   flags.ts      — red flags over typed answers, and where the answers do pass
//   stages.ts     — documents per step and the five gates: qualify / send / sign / submit / fund
//   document.ts   — the mock of the document the merchant signs (advance and loan wording)
export type * from "./types";
export { fieldsFor, isAnswered, isPlaceholder, PRODUCT_LABELS, STORED_PRODUCT_VALUE, USE_OF_FUNDS, FUNDING_TIMELINE, PLACEHOLDER_DOB, ssnStatus, maskSsn, merchantGapsFor, merchantGapLine, type SsnStatus } from "./definition";
export { sheetFor, fundersFor, FUNDER_LABELS, STATEMENT_MONTHS_REQUIRED } from "./sheets";
export { evaluateFlags, alternativesFor, passes } from "./flags";
export { docsFor, signableDocumentFor, stageStatus } from "./stages";
export { buildSignableDocument, documentText, TO_BE_COMPLETED, ENTERED_AT_SIGNING, PREVIEW_BANNER } from "./document";
