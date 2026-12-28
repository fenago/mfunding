// The read-only lookup tools the `ask` chat can call. One file per group.
//
// Every tool: SELECT only · unreadable is never zero · a plain-English `basis` ·
// capped lists · no secrets (see _lib.ts for the rules each one obeys).
// There is deliberately NO generic "run SQL" tool.
import type { AskTool } from "../types.ts";
import { callTools } from "./calls.ts";
import { commissionTools } from "./commissions.ts";
import { dealTools } from "./deals.ts";
import { documentTools } from "./documents.ts";
import { funderTools } from "./funders.ts";
import { leadTools } from "./leads.ts";
import { productFitTools } from "./productFit.ts";
import { staffTools } from "./staff.ts";
import { submissionTools } from "./submissions.ts";

export const TOOLS: AskTool[] = [
  ...dealTools,
  ...submissionTools,
  ...productFitTools,
  ...callTools,
  ...funderTools,
  ...leadTools,
  ...commissionTools,
  ...documentTools,
  ...staffTools,
];
