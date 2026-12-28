// Shared furniture for the 1 West partner-link tools.
//
// STYLING RULE — read before adding a class. These components mount in two
// places: the deal page (plain Tailwind) and the 1 West playbook tab, which
// sits inside `.fcs` — a page-injected, UNLAYERED stylesheet that silently
// outranks any Tailwind utility sharing a class name with one of its rules
// (`grid`, `tab`, `tag`, `box`, `card`, `copy`, `size`, `warn`, `more`, …) and
// restyles bare `a`, `section`, `header`, `table` and `h1`–`h3`. So: flex, not
// `grid`; divs and buttons, not those elements; and no bare one-word classes.
import { useMemo, useState, type ReactNode } from "react";
import { downloadBlob, qrPngBlob, qrSvg } from "@/lib/qrCode";
import { OW } from "./owStyles";
import type { OneWestPartnerConfigRead } from "@/services/oneWestPartnerService";

/** Where the two base links came from — shown, never assumed. */
export function ConfigSourceChip({ read }: { read: OneWestPartnerConfigRead }) {
  if (read.source === "settings") return <span className={`${OW.chip} ${OW.chipGreen}`}>links from settings ✓</span>;
  if (read.source === "default") {
    return (
      <span className={`${OW.chip} ${OW.chipGray}`} title="No one_west_partner row in platform settings; the documented default is in use.">
        built-in default links
      </span>
    );
  }
  if (read.source === "unreadable") return <span className={`${OW.chip} ${OW.chipAmber}`}>⚠ settings unreadable</span>;
  return <span className={`${OW.chip} ${OW.chipRed}`}>✗ settings invalid</span>;
}

/** The inline explanation for a config that is not simply "fine". */
export function ConfigProblem({ read }: { read: OneWestPartnerConfigRead }) {
  if (read.source === "unreadable") {
    return (
      <div className={OW.noteAmber}>
        <b>Could not read the 1 West link settings.</b>{" "}
        {read.config
          ? "The built-in default links are shown below; they may not be the current ones."
          : "No links are shown."}{" "}
        {read.readError ? <span className="font-mono text-[12px]">Error: {read.readError}</span> : null}
      </div>
    );
  }
  if (read.source === "invalid") {
    return (
      <div className={OW.noteRed}>
        <b>The stored 1 West links cannot be used, so no link is built.</b> Fix the <span className="font-mono">one_west_partner</span>{" "}
        row in platform settings:
        <ul className="mt-1 list-disc pl-5">
          {(read.problems ?? []).map((p) => (
            <li key={`${p.field}:${p.reason}`}>
              <span className="font-mono">{p.field}</span>: {p.reason}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return null;
}

/** Closed by default. The button says what it holds. */
export function OwFold({
  title,
  meta,
  children,
  defaultOpen = false,
}: {
  title: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`rounded-lg border ${OW.line}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`flex w-full flex-wrap items-center gap-2 bg-transparent px-3 py-2 text-left cursor-pointer ${OW.ink}`}
      >
        <span className="text-[13px] font-bold">{title}</span>
        {meta}
        <span className={`ml-auto text-[10.5px] font-bold uppercase tracking-wide ${OW.faint}`}>{open ? "Hide" : "Show +"}</span>
      </button>
      {open ? <div className={`border-t px-3 py-3 ${OW.line}`}>{children}</div> : null}
    </div>
  );
}

/** A verbatim 1 West sentence. Always in quotation marks, always attributed. */
export function OneWestSays({ text }: { text: string }) {
  return (
    <span className={`italic ${OW.soft}`}>
      <span className={`not-italic ${OW.label} mr-1`}>1 West says</span>“{text}”
    </span>
  );
}

type Flash = { kind: "ok" | "bad"; text: string } | null;

/**
 * One link: the exact text, a copy button, and a QR code for THAT text,
 * downloadable as PNG and SVG. Feedback is inline — no browser popups.
 */
export function OneWestLinkCard({
  heading,
  badge,
  url,
  fileStem,
  children,
}: {
  heading: string;
  badge?: ReactNode;
  url: string;
  /** Download name without extension, e.g. "1west-application-MF-2026-0541". */
  fileStem: string;
  /** Notes and warnings shown under the link. */
  children?: ReactNode;
}) {
  const [flash, setFlash] = useState<Flash>(null);
  const svg = useMemo(() => {
    try {
      return qrSvg(url, 512);
    } catch {
      return null;
    }
  }, [url]);

  const say = (f: Flash) => {
    setFlash(f);
    window.setTimeout(() => setFlash((cur) => (cur === f ? null : cur)), 4000);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      say({ kind: "ok", text: "Copied ✓" });
    } catch {
      say({ kind: "bad", text: "Could not copy. Select the link text and copy it by hand." });
    }
  };

  const savePng = async () => {
    try {
      downloadBlob(await qrPngBlob(url, 1024), `${fileStem}-qr.png`);
      say({ kind: "ok", text: "PNG downloaded ✓" });
    } catch (e) {
      say({ kind: "bad", text: e instanceof Error ? e.message : "Could not make the PNG." });
    }
  };

  const saveSvg = () => {
    if (!svg) return;
    downloadBlob(new Blob([svg], { type: "image/svg+xml" }), `${fileStem}-qr.svg`);
    say({ kind: "ok", text: "SVG downloaded ✓" });
  };

  return (
    <div className={`rounded-lg border p-3 ${OW.line}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`text-[13px] font-bold ${OW.ink}`}>{heading}</span>
        {badge}
      </div>

      <div className="mt-2 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <div
            data-testid="onewest-link-text"
            className={`select-all break-all rounded-md border bg-gray-50 dark:bg-gray-900 px-2.5 py-2 font-mono text-[12.5px] leading-snug ${OW.line} ${OW.ink}`}
          >
            {url}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className={OW.btn} onClick={copy}>
              Copy link
            </button>
            <button type="button" className={OW.btn} onClick={savePng} disabled={!svg}>
              Download QR (PNG)
            </button>
            <button type="button" className={OW.btn} onClick={saveSvg} disabled={!svg}>
              Download QR (SVG)
            </button>
            <span aria-live="polite" className="text-xs font-semibold">
              {flash ? (
                <span className={flash.kind === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}>
                  {flash.text}
                </span>
              ) : null}
            </span>
          </div>
          {children ? <div className="mt-2 flex flex-col gap-2">{children}</div> : null}
        </div>

        <div className="shrink-0">
          {svg ? (
            <img
              src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
              alt={`QR code for ${heading}`}
              width={112}
              height={112}
              className="h-28 w-28 rounded-md border border-gray-200 bg-white dark:border-gray-600"
            />
          ) : (
            <div className={`${OW.noteRed} w-28`}>This link is too long for a QR code.</div>
          )}
          <div className={`mt-1 w-28 text-center text-[10.5px] ${OW.faint}`}>QR for this exact link</div>
        </div>
      </div>
    </div>
  );
}
