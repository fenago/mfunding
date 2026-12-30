// THE ONE SWITCH for offering company texting anywhere in the app.
//
// OFF since 2026-09-03. The company SMS line (JMP.chat, +1 786 504-1159) has been
// policy-blocked by the carrier since that day: every outbound text is refused with
// <policy-violation/> (191 refused between 2026-09-03 and 2026-09-16, none sent
// since; inbound stopped the same hour). JMP's terms forbid automated / campaign
// use, so being unblocked would not hold — the fix is an A2P-registered carrier.
//
// WHY THE BUTTONS MUST NOT SHOW WHILE THIS IS FALSE: `sms-send` only QUEUES a row
// and answers ok, so the screen says "Sent to (xxx) …" — the carrier's refusal
// lands on the row afterwards, where the person who pressed Send never sees it.
// A send button that cannot deliver but reports success is a false "sent".
//
// TO RESTORE TEXTING: set this to true. Nothing was deleted — `sms-send`, the
// bridge, the sms_* tables, TextMerchantPanel, PlaybookTextSend and every
// `smsSend: true` flag in src/data/playbooks.ts are all still in place.
export const SMS_AVAILABLE: boolean = false;

/** Shown where a "send as a text" control used to be. Names the email route that does work. */
export const SMS_OFF_NOTE =
  "Texting is switched off — the company line has been blocked by the carrier since Sep 3, 2026. Send this by email instead (“Email merchant” in the merchant bar at the top).";
