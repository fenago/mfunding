import { useParams } from "react-router-dom";
import MerchantApplicationView from "@/components/application/MerchantApplicationView";
import StatementsStep from "@/components/application/StatementsStep";
import { applicationPageApi } from "@/lib/applicationLinkClient";

/**
 * ApplicationPage — the public, logged-OUT page at /application/:token.
 * A merchant lands here from the one link staff send ("Send application").
 * Standalone like /connect-bank/:token: no portal or admin chrome, no auth.
 * Everything on screen is in MerchantApplicationView; this only hands it the
 * token and the server calls.
 * Once signed, the bank-statements step is drawn under the thank-you.
 */
export default function ApplicationPage() {
  const { token = "" } = useParams();
  return <MerchantApplicationView token={token} api={applicationPageApi} statements={(p) => <StatementsStep token={p.token} view={p.view} />} />;
}
