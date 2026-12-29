// StatementsStep — after the signature, on the merchant's own application page:
// "send us your bank statements", in the browser, without waiting for an email.
//
// It builds nothing new. The button goes to the merchant's existing bank-statements
// page (my.mfunding.net/connect-bank/<token>), which already takes an upload with
// no login and a bank connection. The link comes from the server (`statementsUrl`
// on application-page `load`); this component never makes one up.
//
// It shows only what the server said:
//   signed_need_statements  the request, and the button when there is a link
//   statements_received     the thank-you
//   anything else           nothing at all
// Wording: no product is named, so nothing here can be the wrong word for an
// advance. Nothing is promised.
import {
  safeStatementsUrl, STATEMENTS_ADD_MORE, STATEMENTS_BUTTON, STATEMENTS_HEADING, STATEMENTS_RECEIVED, statementsAsk, SUPPORT_PHONE_DISPLAY, SUPPORT_TEL_HREF,
} from "./statementsStepWords";

export interface StatementsStepView {
  stage?: string | null;
  statementsUrl?: string | null;
}

interface Props {
  /** The application link's token. Not used to fetch anything here; kept so the page can mount every step the same way. */
  token: string;
  view: StatementsStepView;
}

export default function StatementsStep({ view }: Props) {
  const url = safeStatementsUrl(view.statementsUrl);

  if (view.stage === "statements_received") {
    return (
      <section data-statements-step="received" className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800">
        <p className="text-base font-bold text-gray-900 dark:text-white">{STATEMENTS_RECEIVED}</p>
        {url && (
          <a href={url} className="mt-2 inline-block text-sm font-semibold text-ocean-blue underline">
            {STATEMENTS_ADD_MORE}
          </a>
        )}
      </section>
    );
  }

  if (view.stage !== "signed_need_statements") return null;

  return (
    <section data-statements-step="needed" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800">
      <h2 className="text-lg font-bold text-gray-900 dark:text-white">{STATEMENTS_HEADING}</h2>
      <p className="text-base text-gray-800 dark:text-gray-200">{statementsAsk(!!url)}</p>
      {url && (
        <a
          href={url}
          className="block w-full rounded-xl bg-ocean-blue px-4 py-3.5 text-center text-base font-bold text-white hover:opacity-90"
        >
          {STATEMENTS_BUTTON}
        </a>
      )}
      <p className="text-sm text-gray-600 dark:text-gray-300">
        Questions? Call us at{" "}
        <a href={SUPPORT_TEL_HREF} className="font-semibold underline">
          {SUPPORT_PHONE_DISPLAY}
        </a>
        .
      </p>
    </section>
  );
}
