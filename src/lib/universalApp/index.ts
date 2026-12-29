// Universal application (PREVIEW) — the rules library. Additive and read-only:
// nothing in the live application imports this.
//
//   definition.ts — the one list of application fields, stages, placeholders
//   sheets.ts     — product sheets (1 West from its catalog; Bitty as differences) and the checked figures
//   flags.ts      — red flags over typed answers, and where the answers do pass
//   stages.ts     — documents per stage and the send / submit / fund gates
export type * from "./types";
export { fieldsFor, isAnswered, isPlaceholder, PRODUCT_LABELS, STORED_PRODUCT_VALUE, USE_OF_FUNDS, FUNDING_TIMELINE, PLACEHOLDER_DOB } from "./definition";
export { sheetFor, fundersFor, FUNDER_LABELS, STATEMENT_MONTHS_REQUIRED } from "./sheets";
export { evaluateFlags, alternativesFor } from "./flags";
export { docsFor, signableDocumentFor, stageStatus } from "./stages";
