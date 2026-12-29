import { useLocation, useParams } from "react-router-dom";
import MerchantApplicationView from "@/components/application/MerchantApplicationView";
import StatementsStep from "@/components/application/StatementsStep";
import { applicationPageApi } from "@/lib/applicationLinkClient";
import ApplicationSignedPage, { FROM_SIGNED } from "./ApplicationSignedPage";

/**
 * ApplicationPage — the public, logged-OUT page at /application/:token.
 * A merchant lands here from the one link staff send ("Send application").
 * Standalone like /connect-bank/:token: no portal or admin chrome, no auth.
 * Everything on screen is in MerchantApplicationView; this only hands it the
 * token and the server calls.
 * Once signed, the bank-statements step is drawn under the thank-you.
 *
 * /application/signed is its own route (the document's fixed "after signing"
 * address) and is registered first; the check here is the second lock, so the
 * word "signed" is never sent to the server as somebody's link.
 */
export default function ApplicationPage() {
  const { token = "" } = useParams();
  const { state } = useLocation();
  if (token === "signed") return <ApplicationSignedPage />;
  const fromSigned = !!state && typeof state === "object" && (state as Record<string, unknown>)[FROM_SIGNED] === true;
  return (
    <MerchantApplicationView
      token={token}
      api={applicationPageApi}
      confirmSignature={fromSigned}
      statements={(p) => <StatementsStep token={p.token} view={p.view} />}
    />
  );
}
