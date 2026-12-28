// Code-level guard on what a tool result may carry to the model.
//
// The prompt tells the model never to repeat an SSN, EIN, bank number, password
// or key. A prompt is a request; this is the control. Anything recognisable as
// one of those is replaced BEFORE the tool result is sent, so the model cannot
// repeat what it never saw. Bank account numbers have no reliable shape, so they
// are caught by FIELD NAME only — a number pasted into free text is not caught,
// which is why the prompt rule stays.
import { scrubText } from "../_shared/lenderSecrets.ts";

export const WITHHELD = "[withheld]";

// Field names whose VALUE is withheld regardless of its shape.
const SENSITIVE_KEY_RE =
  /(^|_)(ssn|ein|fein|tin|itin|dob)($|_)|social_security|tax_id|date_of_birth|birth_?date|account_num|acct_num|bank_account|routing|password|passwd|api_?key|secret|access_token|refresh_token|private_key/i;

const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const EIN_RE = /\b\d{2}-\d{7}\b/g;

export function redactString(s: string): string {
  // Credential-bearing LINES first (shared helper; see _shared/lenderSecrets.ts),
  // then identifiers by shape.
  const scrubbed = scrubText(s) as string;
  return scrubbed.replace(SSN_RE, WITHHELD).replace(EIN_RE, WITHHELD);
}

/** Deep copy of `v` with sensitive values withheld. Never mutates the input. */
export function redactDeep(v: unknown, depth = 0): unknown {
  if (depth > 40) return WITHHELD; // pathological nesting: withhold, never recurse forever
  if (typeof v === "string") return redactString(v);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const primitive = val != null && typeof val !== "object";
      out[k] = SENSITIVE_KEY_RE.test(k) && primitive ? WITHHELD : redactDeep(val, depth + 1);
    }
    return out;
  }
  return v;
}
