// "Is this GHL document the application?" — for the screens that only ever
// asked /application/i of the name.
//
// That test misses every versioned template ("MCA V2", "Loan V1", "MCA V3",
// "Loan V2"), which carry no such word, so a merchant who had signed read as
// not having. isApplicationDoc (utils/signing) is the one definition that knows
// them. The old word test is kept alongside it so nothing that was detected
// before stops being detected — except a disclosure, which is never the
// application whatever else its name contains.
import { isApplicationDoc } from "../utils/signing";

export function looksLikeApplication(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  if (!n || /disclosure/i.test(n)) return false;
  return isApplicationDoc(n) || /application/i.test(n);
}
