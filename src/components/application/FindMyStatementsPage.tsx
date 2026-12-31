// The first thing after a signature: get the merchant to "connect your bank or
// upload" without asking them to find an email.
//   · this browser opened their application → they are taken there, nothing to type
//   · it did not (they signed from the email) → one box, the email they signed with
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { CheckCircleIcon } from "@heroicons/react/24/solid";
import { findStatementsLink, recallToken, statementsPathFor } from "@/lib/applicationLinkClient";

export const FIND_BUTTON = "Continue to connect my bank or upload";

export default function FindMyStatementsPage() {
  const navigate = useNavigate();
  const [known] = useState(() => recallToken());
  const [looking, setLooking] = useState(known !== null);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!known) return;
    let live = true;
    statementsPathFor(known).catch(() => null).then((path) => {
      if (!live) return;
      if (path) navigate(path, { replace: true });
      else setLooking(false);
    });
    return () => { live = false; };
  }, [known, navigate]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    setNote(null);
    const r = await findStatementsLink(email.trim());
    if (r.ok) navigate(r.path, { replace: true });
    else {
      setNote(r.message);
      setSending(false);
    }
  };

  return (
    <section className="rounded-2xl border-2 border-ocean-blue/40 bg-white p-6 shadow-xl dark:border-ocean-blue/50 dark:bg-gray-900 sm:p-7">
      <p className="flex items-center gap-2 text-lg font-bold text-gray-900 dark:text-white">
        <CheckCircleIcon className="h-6 w-6 flex-shrink-0 text-mint-green" /> Thanks for signing
      </p>
      {looking ? (
        <p role="status" className="mt-3 flex items-center gap-2 text-base text-gray-700 dark:text-gray-200">
          <ArrowPathIcon className="h-5 w-5 animate-spin" /> Opening your secure page…
        </p>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="mt-3">
          <label htmlFor="signed-email" className="block text-base text-gray-800 dark:text-gray-100">
            Enter the email you signed with. Next, connect your bank or upload your statements.
          </label>
          <input
            id="signed-email"
            type="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@business.com"
            className="mt-3 w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-900 dark:border-gray-600 dark:bg-gray-950 dark:text-white"
          />
          {note && <p role="alert" className="mt-2 text-sm font-semibold text-red-700 dark:text-red-300">{note}</p>}
          <button
            type="submit"
            disabled={sending}
            className="mt-3 w-full rounded-xl bg-ocean-blue px-5 py-3.5 text-base font-semibold text-white hover:bg-ocean-blue/90 disabled:opacity-60"
          >
            {sending ? "Opening your secure page…" : FIND_BUTTON}
          </button>
        </form>
      )}
    </section>
  );
}
