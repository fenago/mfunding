// Which prefill application a send uses — MCA V2 (advance) or Loan V1 (loan).
//
// Owner ruling 2026-12-06: push-application-to-ghl picks the document from the
// PRODUCT. When the deal carries both an advance and a loan product and the
// application doesn't say which, the server sends NOTHING and answers
// { lane_required: true, lane_reason } — the send UI must make the user pick
// (no silent guess), then re-send with { doc_lane }.
export type DocLane = "advance" | "loan";

export const DOC_LANE_LABEL: Record<DocLane, string> = {
  advance: "Advance application (MCA V2)",
  loan: "Loan application (Loan V1)",
};

/** Thrown by a send when the server needs the user to pick the application. */
export class LaneRequiredError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = "LaneRequiredError";
    this.reason = reason;
  }
}

/** Throw LaneRequiredError if a push-application-to-ghl response asks for a lane. */
export function throwIfLaneRequired(data: unknown): void {
  const d = (data ?? {}) as { lane_required?: boolean; lane_reason?: string; error?: string };
  if (d.lane_required) {
    throw new LaneRequiredError(d.lane_reason ?? "", d.error ?? "Pick which application to send.");
  }
}
