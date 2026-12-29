// OSComingSoonPersonal — a muted, NON-interactive "coming soon" notice for personal
// financing (personal loans + home equity lines of credit), shown under the business
// product grids on the landing page and /business-loans.
//
// COMPLIANCE (owner request 2026-12-06): these are consumer-credit products MFunding is
// NOT licensed/cleared to offer yet — a HELOC is mortgage credit. This block must stay a
// bare notice: no rates/APRs/amounts/terms/timing, no apply link, no interest-capture
// form, no link into /apply or GHL, no partner names, no "pre-qualify". It is a <div>,
// not a link, on purpose. It sits outside the MCA cards so the advance copy (never a
// "loan") stays separate from these actual loan products.
//
// Classes are prefixed `oscs-` so the injected <style> cannot collide with Tailwind
// utility names (see memory: unlayered CSS beats Tailwind).

export default function OSComingSoonPersonal() {
  return (
    <div className="oscs-card" aria-disabled="true">
      <style>{CSS}</style>
      <span className="oscs-badge">COMING SOON</span>
      <h3 className="oscs-name">Personal financing for business owners</h3>
      <p className="oscs-blurb">
        Personal loans and home equity lines of credit. Not available yet.
      </p>
      <p className="oscs-fine">
        These products are not currently offered by Momentum Funding. Nothing on this page is an offer of credit.
      </p>
    </div>
  );
}

const CSS = `
.oscs-card{
  position:relative;margin-top:36px;padding:26px;border-radius:14px;
  border:1px dashed var(--hair);background:transparent;opacity:.72;cursor:default;
}
.oscs-badge{
  position:absolute;top:-9px;left:22px;
  font-family:'Space Mono','Space Mono Fallback',monospace;font-size:10px;font-weight:700;letter-spacing:.14em;
  color:var(--muted);background:var(--ink2);border:1px solid var(--hair);padding:3px 9px;border-radius:6px;
}
.oscs-name{
  font-family:'Anton','Anton Fallback',sans-serif;font-weight:400;text-transform:uppercase;letter-spacing:.01em;
  font-size:20px;line-height:1.05;color:var(--muted);margin:4px 0 10px;
}
.oscs-blurb{font-size:14.5px;line-height:1.55;color:var(--muted);margin:0 0 14px}
.oscs-fine{
  font-family:'Space Mono','Space Mono Fallback',monospace;font-size:11.5px;color:var(--faint);margin:0;
  padding-top:12px;border-top:1px solid var(--hair);
}
`;
