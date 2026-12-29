import { Link } from "react-router-dom";

/**
 * Express-written TCPA consent checkbox + disclosure. Required on any public form
 * that collects a phone number for marketing contact (audit #11/#12/#13).
 * The visible wording must match TCPA_CONSENT_TEXT in src/lib/consent.ts.
 */
export default function TcpaConsent({
  checked,
  onChange,
  newTab = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  /** Open the two policy links in a new tab — for a form that must not lose what was typed, or that sits in an iframe. Same words either way. */
  newTab?: boolean;
}) {
  // Always underlined (not colour alone) and dark enough for 4.5:1 at 12px on the card.
  const cls = "underline text-sky-800 hover:text-sky-900 dark:text-sky-300 dark:hover:text-sky-200";
  const policy = (to: string, label: string) =>
    newTab ? <a href={to} target="_blank" rel="noopener noreferrer" className={cls}>{label}</a> : <Link to={to} className={cls}>{label}</Link>;
  return (
    <label className="flex items-start gap-3 cursor-pointer rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 p-4">
      <input
        type="checkbox"
        required
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 w-5 h-5 flex-shrink-0 rounded border-gray-300 text-ocean-blue focus:ring-ocean-blue cursor-pointer"
      />
      <span className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
        By checking this box, I give my <strong>express written consent</strong> for Agentic Voice Inc.
        d/b/a Momentum Funding (mfunding.net) to contact me at the phone number and email I provided —
        including by <strong>automatic telephone dialing system, prerecorded or artificial voice, and
        SMS/text messages</strong> — about my funding request and related offers.{" "}
        <strong>Consent to receive texts is not a condition of applying for or receiving funding.</strong>{" "}
        Message frequency varies; message and data rates may apply. Reply STOP to opt out, HELP for help.
        We do not share your mobile number or opt-in with third parties for their marketing. See our{" "}
        {policy("/privacy", "Privacy Policy")} and{" "}
        {policy("/terms", "Terms")}.
      </span>
    </label>
  );
}
