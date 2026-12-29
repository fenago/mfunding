// The words of the statements step, apart from the component so they can be
// checked without drawing anything.
export const STATEMENT_MONTHS = 4;
export const SUPPORT_PHONE_DISPLAY = "(754) 233-3461";
export const SUPPORT_TEL_HREF = "tel:+17542333461";

/**
 * With a link: the page takes a bank connection or an upload. Without one, the
 * only way we can honestly offer is the one that needs no link — a reply to an
 * email they already have from us (their signing email at the least).
 */
export function statementsAsk(hasLink: boolean): string {
  return hasLink
    ? `Connect your bank or upload your ${STATEMENT_MONTHS} most recent months of business bank statements — or reply to any email from us with the PDFs attached.`
    : `Reply to any email from us with your ${STATEMENT_MONTHS} most recent months of business bank statements attached as PDFs.`;
}

export const STATEMENTS_BUTTON = "Send my bank statements";
export const STATEMENTS_HEADING = "One last step: your bank statements";
export const STATEMENTS_RECEIVED = "We have your statements — thank you.";
export const STATEMENTS_ADD_MORE = "Add another statement";

/** Only a link to our own bank-statements page is ever put behind the button. */
export function safeStatementsUrl(url: string | null | undefined): string | null {
  return typeof url === "string" && /^https:\/\/my\.mfunding\.net\/connect-bank\/[A-Za-z0-9_-]{16,}$/.test(url) ? url : null;
}
