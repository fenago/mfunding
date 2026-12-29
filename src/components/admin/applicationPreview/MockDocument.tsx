// The document the merchant would sign, drawn as a page. PREVIEW ONLY: it is not a
// PDF, it captures no signature and it is sent nowhere. Every word and every value
// comes from buildSignableDocument() in the rules library — nothing is written
// here, and an SSN arrives already masked.
//
// The "paper" is deliberately white in both light and dark mode, and prints cleanly.
import type { DocLine, SignableDocument } from "@/lib/universalApp";

function Line({ line, signed }: { line: DocLine; signed: boolean }) {
  const isSignature = line.key.endsWith("_signature");
  const isSignDate = line.key.endsWith("_date") && line.pending === "dated at signing";
  const simulated = signed && (isSignature || isSignDate);
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 border-b border-dotted border-gray-300 py-1">
      <dt className="w-44 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-gray-600">{line.label}</dt>
      <dd className="min-w-0 flex-1 text-sm text-gray-900">
        {simulated ? (
          <span className="italic text-gray-700">{isSignature ? "signed (simulated in preview)" : "dated (simulated in preview)"}</span>
        ) : line.value !== null ? (
          <span className="font-medium">{line.value}</span>
        ) : (
          <>
            <span className="inline-block w-40 border-b border-gray-700 align-baseline">&nbsp;</span>{" "}
            <span className="text-[11px] italic text-amber-800">{line.pending}</span>
          </>
        )}
      </dd>
    </div>
  );
}

const Banner = ({ text }: { text: string }) => (
  <p className="bg-red-700 px-3 py-1.5 text-center text-xs font-black uppercase tracking-widest text-white print:border print:border-red-700 print:bg-white print:text-red-700">{text}</p>
);

export function MockDocument({
  doc,
  initialled,
  signed,
  onInitial,
}: {
  doc: SignableDocument;
  /** The disclosure's initial line has been ticked (simulated). */
  initialled: boolean;
  signed: boolean;
  /** Given → the initial line is a tick box the tester can use. Omitted → shown, not clickable. */
  onInitial?: (on: boolean) => void;
}) {
  return (
    <article className="relative overflow-hidden rounded-lg border border-gray-400 bg-white text-gray-900 shadow-md print:border-0 print:shadow-none" aria-label={`${doc.title} — ${doc.banner}`}>
      <Banner text={doc.banner} />

      {/* Watermark across the whole page. */}
      <div className="pointer-events-none absolute inset-0 flex select-none flex-col items-center justify-around overflow-hidden" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className="-rotate-12 whitespace-nowrap text-4xl font-black uppercase tracking-widest text-red-700 opacity-10 sm:text-5xl">
            {doc.banner}
          </span>
        ))}
      </div>

      <div className="relative space-y-6 px-5 py-6 font-serif sm:px-10">
        <header className="border-b-2 border-gray-900 pb-3 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-gray-600">Momentum Funding</p>
          <h3 className="mt-1 text-xl font-bold text-gray-900">{doc.title}</h3>
        </header>

        {doc.sections.map((s, i) => (
          <section key={s.id}>
            <h4 className="text-sm font-bold uppercase tracking-wide text-gray-900">
              {i + 1}. {s.title}
            </h4>
            {s.draftNote && (
              <p className="mt-1 inline-block rounded border border-amber-500 bg-amber-100 px-2 py-0.5 font-sans text-[11px] font-bold text-amber-900">{s.draftNote}</p>
            )}
            {s.id !== "signature" && s.lines.length > 0 && (
              <dl className="mt-2">
                {s.lines.map((l) => (
                  <Line key={l.key} line={l} signed={signed} />
                ))}
              </dl>
            )}
            {s.paragraphs.map((p, j) => {
              // "Who we are. …" — the lead-in words are set bold.
              const cut = p.indexOf(". ");
              const lead = cut > 0 && cut < 40 ? p.slice(0, cut + 1) : "";
              return (
                <p key={j} className="mt-2 text-sm leading-relaxed text-gray-900">
                  {lead && <strong>{lead}</strong>}
                  {lead ? p.slice(cut + 1) : p}
                </p>
              );
            })}
            {s.initialLine && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded border border-gray-900 px-3 py-2 font-sans">
                <span className="text-sm font-bold text-gray-900">Initial:</span>
                {onInitial ? (
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-900">
                    <input type="checkbox" className="h-4 w-4 rounded border-gray-500" checked={initialled} onChange={(e) => onInitial(e.target.checked)} />
                    {initialled ? "initialled (simulated in preview)" : `${s.initialLine} — tick to initial (simulated)`}
                  </label>
                ) : (
                  <span className="text-sm text-gray-900">
                    {initialled ? (
                      <em>initialled (simulated in preview)</em>
                    ) : (
                      <>
                        <span className="inline-block w-20 border-b border-gray-700">&nbsp;</span> <span className="text-[11px] italic text-amber-800">{s.initialLine}</span>
                      </>
                    )}
                  </span>
                )}
              </div>
            )}
            {s.id === "signature" && (
              <dl className="mt-3">
                {s.lines.map((l) => (
                  <Line key={l.key} line={l} signed={signed} />
                ))}
              </dl>
            )}
          </section>
        ))}
      </div>

      <Banner text={doc.banner} />
    </article>
  );
}
