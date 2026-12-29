import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { recallToken } from "@/lib/applicationLinkClient";
import { SUPPORT_PHONE_DISPLAY, SUPPORT_TEL_HREF } from "@/components/application/statementsStepWords";

/**
 * /application/signed — where the document sends the merchant after signing.
 *
 * It is ONE fixed address for every merchant: the document's "redirect after
 * signing" cannot carry a link. So:
 *   - this browser opened an application link before  → back to that link, where
 *     the page asks the server whether the signature has arrived and shows the
 *     bank-statements step
 *   - it did not (signed from the email, on another device) → a plain thank-you
 *
 * Nothing here knows the product, so no word here can be the wrong one for an
 * advance; and nothing is promised. This page does not itself know that anything
 * was signed — it says thank you because the document sent the visitor here.
 */
export const FROM_SIGNED = "fromSigned";
export const SIGNED_ONE_MOMENT = "Thank you — one moment…";
export const SIGNED_PLAIN_HEADLINE = "Thank you — your signed application is in.";
export const SIGNED_PLAIN_NEXT = "Check your email for the next step: sending your business bank statements.";

export function SignedReturnView({ token }: { token: string | null }) {
  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-900 dark:text-gray-100">
      <header className="border-b border-gray-200 bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-800">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
          <span className="text-base font-extrabold text-ocean-blue">Momentum Funding</span>
          <a href={SUPPORT_TEL_HREF} className="text-sm font-semibold text-gray-700 dark:text-gray-200">
            {SUPPORT_PHONE_DISPLAY}
          </a>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 py-5">
        {token ? (
          <section data-signed-return="back" role="status" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">{SIGNED_ONE_MOMENT}</h1>
            {/* The way through if the move is blocked. */}
            <a href={`/application/${token}`} className="mt-3 inline-block text-sm font-semibold text-ocean-blue underline">
              Continue
            </a>
          </section>
        ) : (
          <section data-signed-return="plain" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">{SIGNED_PLAIN_HEADLINE}</h1>
            <p className="mt-2 text-base text-gray-800 dark:text-gray-200">{SIGNED_PLAIN_NEXT}</p>
            <a href={SUPPORT_TEL_HREF} className="mt-4 block w-full rounded-xl bg-ocean-blue px-4 py-3.5 text-center text-base font-bold text-white hover:opacity-90">
              Questions? Call {SUPPORT_PHONE_DISPLAY}
            </a>
          </section>
        )}
      </main>
    </div>
  );
}

export default function ApplicationSignedPage({ recall = recallToken }: { recall?: () => string | null }) {
  const navigate = useNavigate();
  const [token] = useState(() => recall());
  useEffect(() => {
    if (typeof document !== "undefined") document.title = "Thank you — Momentum Funding";
    if (token) navigate(`/application/${token}`, { replace: true, state: { [FROM_SIGNED]: true } });
  }, [token, navigate]);
  return <SignedReturnView token={token} />;
}
