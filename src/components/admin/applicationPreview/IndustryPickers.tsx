// Two type-to-search boxes about the merchant's industry:
//   · BittyIndustryPicker — the value to click in Bitty's application. Type a word,
//     pick from the list; each choice says how Bitty treats it.
//   · NaicsPicker — the NAICS code, found from the industry words. Nobody types or
//     asks for a code; the rep taps the line that matches.
import { useEffect, useMemo, useRef, useState } from "react";
import { BITTY_PREFERRED, BITTY_PROHIBITED } from "../funder/bittyIndustries";
import { ALL_BITTY, closestBitty, searchBitty } from "./bittySearch";
import { searchNaics, type NaicsHit } from "@/lib/naics";
import { BTN, INPUT, MUTED } from "./ui";

type Tier = "preferred" | "standard" | "prohibited";
const TIER: Record<Tier, { label: string; cls: string }> = {
  preferred: { label: "Preferred", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
  standard: { label: "Standard", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  prohibited: { label: "Bitty won't fund", cls: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200" },
};
const tierOf = (v: string): Tier => (BITTY_PREFERRED.includes(v) ? "preferred" : BITTY_PROHIBITED.includes(v) ? "prohibited" : "standard");

export function BittyIndustryPicker({ id, value, options, hint, onChange }: { id: string; value: string; options: readonly string[]; hint?: string; onChange: (v: string | undefined) => void }) {
  const [typed, setTyped] = useState<string | null>(null); // null = not searching; show what is saved
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const open = typed !== null;
  // Opened with nothing typed: start from what the merchant said they do, when that finds something.
  const lookup = (s: string) => { const own = searchBitty(s, options); return own.length ? { list: own, near: false } : { list: closestBitty(s, options), near: true }; };
  const fromHint = open && typed === "" && !!hint && lookup(hint).list.length > 0;
  const asked = typed || (fromHint ? hint! : "");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- lookup only reads `options`
  const { list: found, near } = useMemo(() => (open ? lookup(asked) : { list: [] as string[], near: false }), [open, asked, options]);
  useEffect(() => setAt(0), [typed]);
  useEffect(() => { listRef.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  const pick = (v: string) => { onChange(v); setTyped(null); };

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open && found[at] ? `${id}-${at}` : undefined}
        autoComplete="off"
        className={INPUT}
        placeholder="Type to search, e.g. roofing"
        value={typed ?? value}
        onFocus={(e) => { setTyped(""); e.target.select(); }}
        onBlur={() => setTyped(null)}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); if (!open) setTyped(""); else setAt((n) => Math.min(n + 1, found.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setAt((n) => Math.max(n - 1, 0)); }
          else if (e.key === "Enter" && open && found[at]) { e.preventDefault(); pick(found[at]); }
          else if (e.key === "Escape" && open) { e.stopPropagation(); setTyped(null); }
        }}
      />
      {value !== "" && (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-800 dark:text-gray-200">
          {options.includes(value) && ALL_BITTY.includes(value) && <span className={`rounded-full px-1.5 py-px text-[10px] font-bold ${TIER[tierOf(value)].cls}`}>{TIER[tierOf(value)].label}</span>}
          Picked: <strong>{value}</strong>
          <button type="button" className="font-semibold text-ocean-blue underline" onClick={() => onChange(undefined)}>Clear</button>
        </p>
      )}
      {open && (
        <div className="absolute z-30 mt-1 w-full rounded-lg border border-gray-300 bg-white shadow-xl dark:border-gray-600 dark:bg-gray-800" onMouseDown={(e) => e.preventDefault()}>
          {near && found.length > 0 && <p className="px-3 pt-2 text-[11px] font-semibold text-amber-800 dark:text-amber-200">Bitty has no “{asked}”. Closest on their list — make sure it is what they do; a wrong one gets declined.</p>}
          {fromHint && !near && <p className="px-3 pt-2 text-[11px] font-semibold text-gray-600 dark:text-gray-300">Matches for “{hint}”. Type to search the rest.</p>}
          {found.length === 0 ? (
            <p className="px-3 py-2 text-sm text-gray-700 dark:text-gray-200">Nothing on Bitty&apos;s list matches “{typed}”. Try another word for what they do.</p>
          ) : (
            <ul id={`${id}-list`} ref={listRef} role="listbox" className="max-h-64 overflow-y-auto py-1">
              {found.map((o, i) => (
                <li
                  key={o}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === at}
                  onMouseEnter={() => setAt(i)}
                  onClick={() => pick(o)}
                  className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-sm text-gray-900 dark:text-gray-100 ${i === at ? "bg-gray-100 dark:bg-gray-700" : ""}`}
                >
                  {o}
                  {ALL_BITTY.includes(o) && <span className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-bold ${TIER[tierOf(o)].cls}`}>{TIER[tierOf(o)].label}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Finds the NAICS code from `text` (what the merchant does). `code` null/blank = nothing picked yet. */
export function NaicsPicker({ text, code, title, onPick }: { text: string; code: string; title: string; onPick: (hit: { code: string; title: string } | null) => void }) {
  const [other, setOther] = useState("");
  const [state, setState] = useState<{ q: string; hits: NaicsHit[] } | "failed" | null>(null);
  const query = (other || text).trim();
  useEffect(() => {
    if (code || query.length < 3) { setState(null); return; }
    let live = true;
    const t = setTimeout(() => {
      searchNaics(query).then((hits) => { if (live) setState({ q: query, hits }); }, () => { if (live) setState("failed"); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [code, query]);

  if (code) {
    return (
      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-800 dark:text-gray-200">
        <span>NAICS <strong>{code}</strong>{title ? ` · ${title}` : ""} ✓</span>
        <button type="button" className="font-semibold text-ocean-blue underline" onClick={() => { setOther(""); onPick(null); }}>Change</button>
      </p>
    );
  }
  if (query.length < 3 && !other) return null;
  return (
    <div className="mt-1.5 rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-600 dark:bg-gray-900/40">
      <p className="text-xs font-semibold text-gray-800 dark:text-gray-200">
        {state === "failed" ? "The NAICS list could not be loaded. Change a letter to try again."
          : state === null ? "Finding the NAICS code…"
          : state.hits.length === 0 ? `No NAICS match for “${state.q}”. Try other words below.`
          : "Tap the line that matches what they do. The NAICS code is filled in for you:"}
      </p>
      {state !== null && state !== "failed" && state.hits.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-1">
          {state.hits.map((h) => (
            <button key={h.code} type="button" className={`${BTN} justify-start text-left`} onClick={() => onPick({ code: h.code, title: h.title })}>
              <span>
                {h.title} <span className="font-normal opacity-75">· {h.code}</span>
                {h.via && h.via.toLowerCase() !== h.title.toLowerCase() && <span className="block text-[11px] font-normal opacity-75">includes: {h.via}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
      <input
        type="text"
        aria-label="Search the NAICS list with other words"
        className={`${INPUT} mt-1.5`}
        placeholder="Not there? Describe what they do in other words"
        value={other}
        onChange={(e) => setOther(e.target.value)}
      />
      <p className={`mt-1 ${MUTED}`}>From the Census Bureau&apos;s 2022 NAICS list.</p>
    </div>
  );
}
