import { useParams } from "react-router-dom";
import MerchantApplicationView from "@/components/application/MerchantApplicationView";
import { applicationPageApi } from "@/lib/applicationLinkClient";

/**
 * ApplicationPage — the public, logged-OUT page at /application/:token.
 * A merchant lands here from the one link staff send ("Send application").
 * Standalone like /connect-bank/:token: no portal or admin chrome, no auth.
 * Everything on screen is in MerchantApplicationView; this only hands it the
 * token and the server calls.
 *
 * STATEMENTS MOUNT POINT — once src/components/application/StatementsStep.tsx
 * exists, import it and add this prop below; the view draws it under "Signed —
 * thank you" for the stages signed_need_statements / statements_received:
 *
 *   statements={(p) => <StatementsStep token={p.token} view={p.view} />}
 */
export default function ApplicationPage() {
  const { token = "" } = useParams();
  return <MerchantApplicationView token={token} api={applicationPageApi} />;
}
