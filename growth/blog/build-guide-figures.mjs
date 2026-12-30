#!/usr/bin/env node
// Draws the figures for the first two guides and writes them to public/guides/.
//
//   node growth/blog/build-guide-figures.mjs          → the SVG figures + the two cover PNGs
//   node growth/blog/build-guide-figures.mjs --no-png → SVG figures only (no browser needed)
//
// The figures are plain static SVG: no chart library, no external font, no request.
// Every word and number drawn here is taken from the guide it belongs to
// (growth/blog/<slug>.md). COMPLIANCE HAS REVIEWED THAT TEXT, NOT NEW CLAIMS:
// if a guide's wording changes, change the figure to match, and never add a number,
// a funder name, or anything about approval, speed, cost or rates here.
//
// File names end in -<width>x<height>.svg. The article renderer
// (src/components/resources/ArticleBody.tsx) reads the size from the name so the
// page reserves the space before the image loads. If a figure's height changes its
// name changes: update the ![…](…) line in the .md, then run build-sql.mjs.
//
// Each figure is a dark card on purpose: it reads the same on the site's light and
// dark themes. Drawn 440 units wide so the text is still legible on a phone.
//
// Covers (1200×630, for cover_image_url and social sharing) are rasterised to PNG
// with headless Chrome, because link previews do not show SVG. Set CHROME=/path/to/chrome
// if it is not in the usual place.
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync, mkdtempSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(DIR, "../..");
const OUT = resolve(ROOT, "public/guides");
const W = 440;
const PAD = 24;
const C = {
  bg: "#0E1524", panel: "#172238", panel2: "#1E2B46", line: "#2E3E5C",
  tx: "#EEF2F6", mut: "#AFBBCB", go: "#16D992", amber: "#F6B24B", red: "#FF8A7A", slate: "#8698B4",
};
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Break a sentence into lines that fit maxW at this size. Widths are estimated generously, so other system fonts still fit. */
function wrap(str, size, maxW, bold = false) {
  const cw = size * (bold ? 0.6 : 0.56);
  const max = Math.max(4, Math.floor(maxW / cw));
  const lines = [];
  let cur = "";
  for (const word of String(str).split(/\s+/)) {
    if (!cur) cur = word;
    else if ((cur + " " + word).length <= max) cur += " " + word;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Text block. y is the first baseline. Returns the svg and the y of the next free baseline. */
function text(x, y, str, o = {}) {
  const { size = 15, weight = 400, fill = C.tx, anchor = "start", lh = 1.32, maxW = null, ls = 0, upper = false } = o;
  const raw = upper ? String(str).toUpperCase() : String(str);
  const lines = Array.isArray(str) ? str : maxW ? wrap(raw, size + ls, maxW, weight >= 600) : [raw];
  const step = Math.round(size * lh * 10) / 10;
  const spans = lines.map((l, i) => `<tspan x="${x}" y="${y + i * step}">${esc(l)}</tspan>`).join("");
  const svg = `<text font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor !== "start" ? ` text-anchor="${anchor}"` : ""}${ls ? ` letter-spacing="${ls}"` : ""}>${spans}</text>`;
  return { svg, next: y + lines.length * step, lines: lines.length, step };
}

const box = (x, y, w, h, o = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.rx ?? 12}" fill="${o.fill ?? C.panel}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.sw ?? 1.5}"` : ""}${o.dash ? ` stroke-dasharray="${o.dash}"` : ""}/>`;
const line = (x1, y1, x2, y2, o = {}) =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${o.stroke ?? C.slate}" stroke-width="${o.sw ?? 2}"${o.dash ? ` stroke-dasharray="${o.dash}"` : ""} stroke-linecap="round"/>`;
const arrowDown = (x, y1, y2, color = C.slate) =>
  `${line(x, y1, x, y2 - 2, { stroke: color })}<path d="M${x - 6} ${y2 - 8}L${x} ${y2}l6 -8" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;

// 24×24 line icons, drawn here so nothing is fetched.
const ICONS = {
  deposits: "M12 3v11M7 10l5 5 5-5M4 20h16",
  count: "M9 4L7 20M17 4l-2 16M4 9h17M3 15h17",
  consistency: "M5 20V9M12 20V7M19 20V10M3 20h18",
  balance: "M3 19h18M3 12c3-5 6 3 9-1s6-3 9 0",
  returned: "M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  negative: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM8 12h8",
  recurring: "M17 2l4 4-4 4M3 11V10a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3",
  transfer: "M7 4L3 8l4 4M3 8h18M17 12l4 4-4 4M21 16H3",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4",
  pencil: "M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4",
  smaller: "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7",
  swap: "M4 7h13M13 3l4 4-4 4M20 17H7M11 13l-4 4 4 4",
  no: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  bank: "M3 10l9-6 9 6M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  mail: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 7l9 7 9-7",
  check: "M5 12l5 5 9-10",
  arrowIn: "M4 12h12M11 7l5 5-5 5M20 4v16",
};
const icon = (name, x, y, size = 24, color = C.go, sw = 2) =>
  `<path transform="translate(${x} ${y}) scale(${size / 24})" d="${ICONS[name]}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
const iconBadge = (name, x, y, color = C.go) =>
  `<rect x="${x}" y="${y}" width="40" height="40" rx="10" fill="${C.panel2}"/>${icon(name, x + 9, y + 9, 22, color)}`;

/** Card header: small green eyebrow + title. Returns svg and the y where the body starts. */
function header(eyebrow, title) {
  let s = "";
  const e = text(PAD, 40, eyebrow, { size: 12, weight: 700, fill: C.go, ls: 1.3, upper: true, maxW: W - 2 * PAD });
  s += e.svg;
  const t = text(PAD, e.next + 12, title, { size: 21, weight: 700, maxW: W - 2 * PAD, lh: 1.22 });
  s += t.svg;
  return { svg: s, y: t.next + 4 };
}

function card(h, title, desc, inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${h}" width="${W}" height="${h}" role="img" aria-labelledby="t d" font-family="${FONT}">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<rect width="${W}" height="${h}" rx="16" fill="${C.bg}"/>
<rect x="0.75" y="0.75" width="${W - 1.5}" height="${h - 1.5}" rx="15.25" fill="none" stroke="${C.line}" stroke-width="1.5"/>
${inner}
</svg>
`;
}

const figures = [];
const add = (name, build) => figures.push({ name, ...build() });

// ═══ NSF guide ═══════════════════════════════════════════════════════════════

// 1 — returned item vs overdraft vs negative day
add("nsf-returned-overdraft-negative-day", () => {
  const hd = header("What an NSF is on your bank statement", "Returned item, overdraft, negative day");
  let s = hd.svg;
  let y = hd.y + 6;
  const colW = (W - 2 * PAD - 16) / 2, lx = PAD, rx = W - PAD - colW, lc = lx + colW / 2, rc = rx + colW / 2;

  s += box(PAD, y, W - 2 * PAD, 74, { fill: C.panel, stroke: C.line });
  s += text(W / 2, y + 31, "A payment tried to leave your account", { size: 16, weight: 700, anchor: "middle" }).svg;
  s += text(W / 2, y + 54, "The money was not there", { size: 14.5, fill: C.mut, anchor: "middle" }).svg;
  y += 74;
  // fork
  s += line(W / 2, y, W / 2, y + 16) + line(lc, y + 16, rc, y + 16) + arrowDown(lc, y + 16, y + 38) + arrowDown(rc, y + 16, y + 38);
  y += 44;
  const stepH = 66;
  s += box(lx, y, colW, stepH, { fill: C.panel });
  s += text(lc, y + 28, ["The bank sent it", "back unpaid"], { size: 15, anchor: "middle" }).svg;
  s += box(rx, y, colW, stepH, { fill: C.panel });
  s += text(rc, y + 28, ["The bank paid", "the item anyway"], { size: 15, anchor: "middle" }).svg;
  y += stepH;
  s += arrowDown(lc, y + 4, y + 28) + arrowDown(rc, y + 4, y + 28);
  y += 34;
  const resH = 112;
  s += box(lx, y, colW, resH, { fill: "#2A1F2A", stroke: C.red });
  s += text(lc, y + 30, "RETURNED ITEM", { size: 14, weight: 700, fill: C.red, anchor: "middle", ls: 0.8 }).svg;
  s += text(lc, y + 50, "(NSF)", { size: 14, weight: 700, fill: C.red, anchor: "middle", ls: 0.8 }).svg;
  s += text(lc, y + 78, ["Counted", "one by one"], { size: 14.5, fill: C.tx, anchor: "middle" }).svg;
  s += box(rx, y, colW, resH, { fill: "#2B2618", stroke: C.amber });
  s += text(rc, y + 30, "OVERDRAFT", { size: 14, weight: 700, fill: C.amber, anchor: "middle", ls: 0.8 }).svg;
  s += text(rc, y + 58, ["Your balance drops", "below zero"], { size: 14.5, anchor: "middle" }).svg;
  y += resH;
  s += arrowDown(rc, y + 4, y + 28);
  // left: the reminder from the guide
  y += 34;
  s += box(lx, y, colW, 118, { fill: "none", stroke: C.line, dash: "5 5" });
  s += text(lc, y + 54, ["Count the returned", "items, not the fees."], { size: 14.5, weight: 600, fill: C.mut, anchor: "middle" }).svg;
  s += box(rx, y, colW, 118, { fill: "#2B2618", stroke: C.amber });
  s += text(rc, y + 30, "NEGATIVE DAY", { size: 14, weight: 700, fill: C.amber, anchor: "middle", ls: 0.8 }).svg;
  s += text(rc, y + 56, ["The account ended", "the day below zero"], { size: 14.5, anchor: "middle" }).svg;
  s += text(rc, y + 100, "Counted per month", { size: 14.5, fill: C.mut, anchor: "middle" }).svg;
  y += 118;
  return {
    h: y + PAD,
    title: "Returned item, overdraft and negative day",
    desc: "A payment tried to leave your account and the money was not there. If the bank sent it back unpaid, it is a returned item (NSF), counted one by one. If the bank paid the item anyway, it is an overdraft: your balance drops below zero, and each day the account ends below zero is a negative day, counted per month.",
    svg: s,
  };
});

// 2 — timing
add("nsf-timing", () => {
  const hd = header("Illustration", "Why a recent cluster can matter more than one old item");
  let s = hd.svg;
  let y = hd.y + 10;
  const x0 = PAD + 6, x1 = W - PAD - 6, seg = (x1 - x0) / 4;
  const strip = (label, marks, verdict, color) => {
    const l = text(PAD, y + 4, label, { size: 15.5, weight: 600, maxW: W - 2 * PAD });
    s += l.svg;
    y = l.next + 10;
    s += box(x0 - 6, y, x1 - x0 + 12, 46, { fill: C.panel, rx: 10 });
    for (let i = 1; i < 4; i++) s += line(x0 + seg * i, y + 8, x0 + seg * i, y + 38, { stroke: C.line, sw: 1.5 });
    for (const m of marks) {
      const cx = x0 + (x1 - x0) * m;
      s += `<circle cx="${cx}" cy="${y + 23}" r="11" fill="${C.red}"/><path d="M${cx - 4.5} ${y + 18.5}l9 9M${cx + 4.5} ${y + 18.5}l-9 9" stroke="${C.bg}" stroke-width="2.4" stroke-linecap="round"/>`;
    }
    y += 46;
    s += text(x0 - 6, y + 20, "four months ago", { size: 13, fill: C.mut }).svg;
    s += text(x1 + 6, y + 20, "today", { size: 13, fill: C.mut, anchor: "end" }).svg;
    y += 34;
    const v = wrap(verdict, 14.5, W - 2 * PAD - 44, true);
    const vh = 18 + v.length * 19;
    s += box(PAD, y, W - 2 * PAD, vh, { fill: "none", stroke: color, rx: 10 });
    s += `<circle cx="${PAD + 18}" cy="${y + vh / 2}" r="5" fill="${color}"/>`;
    s += text(PAD + 34, y + 9 + 15, v, { size: 14.5, weight: 600, lh: 1.31 }).svg;
    y += vh;
  };
  strip("One returned item four months ago, followed by clean months", [0.07], "History", C.go);
  y += 30;
  strip("Three returned items in the last three weeks", [0.83, 0.895, 0.96], "A question about the account today", C.red);
  y += 22;
  const f = text(PAD, y + 4, "The timing can change how a reviewer reads it.", { size: 14, fill: C.mut, maxW: W - 2 * PAD });
  s += f.svg;
  return {
    h: f.next - 6 + PAD - 8,
    title: "One old returned item compared with a recent cluster",
    desc: "Illustration with two timelines running from four months ago to today. On the first, one returned item sits four months ago and is followed by clean months: history. On the second, three returned items sit in the last three weeks: a question about the account today. The timing can change how a reviewer reads it.",
    svg: s,
  };
});

// 3 — the printed limits
add("nsf-printed-limits", () => {
  const hd = header("The numbers we hold", "Printed limits in the written guidelines we hold");
  let s = hd.svg;
  let y = hd.y + 2;
  const sub = text(PAD, y + 6, "Funders are not named. They differ from one another, and they change.", { size: 14, fill: C.mut, maxW: W - 2 * PAD });
  s += sub.svg;
  y = sub.next + 12;

  const pips = (x, yy, n, color, hollowLast = false) => {
    let o = "";
    for (let i = 0; i < n; i++) {
      const hollow = hollowLast && i === n - 1;
      o += `<rect x="${x + i * 26}" y="${yy}" width="20" height="20" rx="5" fill="${hollow ? "none" : color}"${hollow ? ` stroke="${color}" stroke-width="2"` : ""}/>`;
    }
    return o;
  };
  const section = (label, color) => {
    s += line(PAD, y, W - PAD, y, { stroke: C.line, sw: 1.5 });
    s += text(PAD, y + 28, label, { size: 12.5, weight: 700, fill: color, ls: 1.1, upper: true }).svg;
    y += 54;
  };

  section("Returned items (NSFs)", C.red);
  s += text(PAD, y - 4, "Where a number is printed", { size: 13.5, fill: C.mut }).svg;
  y += 26;
  s += text(PAD, y + 4, "No more than four in a month", { size: 15, weight: 600 }).svg;
  s += pips(PAD, y + 14, 4, C.red);
  y += 56;
  s += text(PAD, y + 4, "A maximum of five", { size: 15, weight: 600 }).svg;
  s += pips(PAD, y + 14, 5, C.red);
  const n1 = text(PAD, y + 54, "One sheet ties that limit to a strong average daily balance.", { size: 13.5, fill: C.mut, maxW: W - 2 * PAD });
  s += n1.svg;
  y = n1.next + 10;
  s += text(PAD, y + 4, "One tiered sheet", { size: 15, weight: 600 }).svg;
  y += 16;
  const tiers = [["zero or one", "best tier"], ["up to two", ""], ["up to four", ""], ["up to five", ""]];
  const tw = (W - 2 * PAD - 3 * 8) / 4;
  tiers.forEach(([a, b], i) => {
    const tx = PAD + i * (tw + 8);
    s += box(tx, y, tw, 50, { fill: C.panel, stroke: C.line, rx: 9 });
    s += text(tx + tw / 2, y + (b ? 22 : 30), a, { size: 13, weight: 600, anchor: "middle" }).svg;
    if (b) s += text(tx + tw / 2, y + 39, b, { size: 12.5, fill: C.mut, anchor: "middle" }).svg;
  });
  y += 50 + 26;

  section("Negative days", C.amber);
  s += text(PAD, y + 4, "A limit of four or five", { size: 15, weight: 600 }).svg;
  s += pips(PAD, y + 14, 5, C.amber, true);
  const n2 = text(PAD, y + 54, "Some sheets do not say whether it is per month.", { size: 13.5, fill: C.mut, maxW: W - 2 * PAD });
  s += n2.svg;
  y = n2.next + 10;
  s += text(PAD, y + 4, "Others measure three months together", { size: 15, weight: 600 }).svg;
  y += 18;
  const unit = (W - 2 * PAD) / 20;
  const bar = (len, label, dashedEnd) => {
    s += box(PAD, y, W - 2 * PAD, 26, { fill: C.panel, rx: 6 });
    s += box(PAD, y, unit * len, 26, { fill: C.amber, rx: 6 });
    if (dashedEnd) s += line(PAD + unit * len, y - 3, PAD + unit * len, y + 29, { stroke: C.tx, sw: 1.5, dash: "3 3" });
    s += text(PAD + 10, y + 18, label, { size: 13.5, weight: 700, fill: "#231703" }).svg;
    y += 26;
  };
  bar(19, "fewer than 19", true);
  y += 10;
  bar(20, "up to 20", false);
  y += 6;
  s += box(PAD, y, unit * 6, 22, { fill: "none", stroke: C.amber, rx: 6 });
  s += text(PAD + unit * 6 + 10, y + 16, "no more than six in the latest month", { size: 13, fill: C.tx }).svg;
  y += 22 + 22;

  const foot = ["Most of those sheets print no NSF number at all.", "Being inside a limit is not an approval."];
  const fh = 26 + foot.length * 22;
  s += box(PAD, y, W - 2 * PAD, fh, { fill: C.panel2, rx: 10 });
  foot.forEach((t, i) => { s += text(PAD + 14, y + 28 + i * 22, t, { size: 14, weight: 600 }).svg; });
  y += fh;
  return {
    h: y + PAD,
    title: "Printed limits for returned items and negative days",
    desc: "Returned items (NSFs), where a number is printed: no more than four in a month; a maximum of five, with one sheet tying that limit to a strong average daily balance; and one tiered sheet that allows zero or one for its best tier, then up to two, up to four and up to five. Negative days: a limit of four or five, and some sheets do not say whether it is per month; others measure three months together and allow fewer than 19, or up to 20 with no more than six in the latest month. Most of those sheets print no NSF number at all. Being inside a limit is not an approval. Funders are not named, they differ from one another, and they change.",
    svg: s,
  };
});

/** A vertical list of icon + sentence rows. */
function rows(items, y, o = {}) {
  let s = "";
  const tx = PAD + 54;
  for (const it of items) {
    const color = it.color ?? C.go;
    const t = text(tx, 0, it.text, { size: 15, weight: it.bold ? 600 : 400, maxW: W - PAD - tx });
    const blockH = Math.max(40, t.lines * t.step + 4);
    s += iconBadge(it.icon, PAD, y + (blockH - 40) / 2, color);
    const first = y + (blockH - t.lines * t.step) / 2 + 15;
    s += text(tx, first, it.text, { size: 15, weight: it.bold ? 600 : 400, maxW: W - PAD - tx, fill: it.fill ?? C.tx }).svg;
    y += blockH + (o.gap ?? 16);
  }
  return { svg: s, y: y - (o.gap ?? 16) };
}

// 4 — before you apply
add("nsf-before-you-apply", () => {
  const hd = header("Returned items and negative days", "What to do before you apply");
  const r = rows([
    { icon: "count", text: "Count your own returned items and negative days for each of the last 4 months" },
    { icon: "calendar", text: "If the newest month is the bad one and the need can wait, consider waiting for one clean month" },
    { icon: "pencil", text: "Explain a one-off in writing" },
    { icon: "arrowIn", text: "Show the deposit that covered it" },
    { icon: "smaller", text: "Ask about a smaller amount" },
    { icon: "swap", text: "Ask about a different product" },
    { icon: "no", color: C.red, text: "Do not move money between your own accounts to lift the balance" },
  ], hd.y + 14);
  return {
    h: r.y + PAD,
    title: "What to do before you apply",
    desc: "Seven steps: count your own returned items and negative days for each of the last 4 months; if the newest month is the bad one and the need can wait, consider waiting for one clean month; explain a one-off in writing; show the deposit that covered it; ask about a smaller amount; ask about a different product; do not move money between your own accounts to lift the balance.",
    svg: hd.svg + r.svg,
  };
});

// ═══ Bank-statement guide ════════════════════════════════════════════════════

// 1 — the eight things
add("statements-eight-things", () => {
  const hd = header("Your bank statements", "The eight things a reviewer reads");
  let s = hd.svg;
  const items = [
    ["deposits", "Monthly deposits", "How much comes in from sales"],
    ["count", "Number of deposits", "Does revenue ride on one or two payments"],
    ["consistency", "Deposit consistency", "Is this month like the last one"],
    ["balance", "Average daily balance", "Is there a cushion"],
    ["returned", "Returned items (NSFs)", "Do payments clear"],
    ["negative", "Negative days", "How often is the cushion gone"],
    ["recurring", "Advance payments already coming out", "How much of each day's deposits is already spoken for"],
    ["transfer", "Large one-off transfers", "Is the revenue real"],
  ];
  const gap = 12, cw = (W - 2 * PAD - gap) / 2, inner = cw - 28;
  let y = hd.y + 12;
  for (let r = 0; r < 4; r++) {
    const pair = [items[r * 2], items[r * 2 + 1]].map(([ic, name, q]) => {
      const n = wrap(name, 15, inner, true), qq = wrap(q, 13.5, inner);
      return { ic, n, qq, h: 62 + n.length * 19.5 + 4 + qq.length * 18 + 10 };
    });
    const ch = Math.max(pair[0].h, pair[1].h);
    pair.forEach((p, i) => {
      const x = PAD + i * (cw + gap);
      s += box(x, y, cw, ch, { fill: C.panel, stroke: C.line, sw: 1 });
      s += icon(p.ic, x + 14, y + 14, 26, C.go);
      const n = text(x + 14, y + 66, p.n, { size: 15, weight: 700, lh: 1.3 });
      s += n.svg;
      s += text(x + 14, n.next + 3, p.qq, { size: 13.5, fill: C.mut, lh: 1.33 }).svg;
    });
    y += ch + gap;
  }
  y -= gap;
  return {
    h: y + PAD,
    title: "The eight things a reviewer reads on a bank statement",
    desc: "Eight items, each with the question it answers. Monthly deposits: how much comes in from sales. Number of deposits: does revenue ride on one or two payments. Deposit consistency: is this month like the last one. Average daily balance: is there a cushion. Returned items (NSFs): do payments clear. Negative days: how often is the cushion gone. Advance payments already coming out: how much of each day's deposits is already spoken for. Large one-off transfers: is the revenue real.",
    svg: s,
  };
});

// 2 — deposits are not revenue (the article's own illustration)
add("statements-deposits-vs-revenue", () => {
  const hd = header("Illustration, not a real business", "Deposits are not the same as revenue");
  let s = hd.svg;
  const top = hd.y + 44, px = 3.7; // px per $1,000
  const base = top + 60 * px;
  const bw = 80, cg = (W - 2 * PAD - 4 * bw) / 3, cols = [0, 1, 2, 3].map((i) => PAD + i * (bw + cg));
  const yAt = (k) => base - k * px;
  // 60 → 50 → 45
  s += box(cols[0], yAt(60), bw, 60 * px, { fill: C.slate, rx: 6 });
  s += box(cols[1], yAt(60), bw, 10 * px, { fill: C.amber, rx: 6 });
  s += box(cols[2], yAt(50), bw, 5 * px, { fill: C.red, rx: 5 });
  s += box(cols[3], yAt(45), bw, 45 * px, { fill: C.go, rx: 6 });
  s += line(cols[0] + bw, yAt(60), cols[1], yAt(60), { stroke: C.mut, sw: 1.5, dash: "4 4" });
  s += line(cols[1] + bw, yAt(50), cols[2], yAt(50), { stroke: C.mut, sw: 1.5, dash: "4 4" });
  s += line(cols[2] + bw, yAt(45), cols[3], yAt(45), { stroke: C.mut, sw: 1.5, dash: "4 4" });
  s += line(PAD, base, W - PAD, base, { stroke: C.line, sw: 1.5 });
  const val = (i, y, t, fill) => { s += text(cols[i] + bw / 2, y, t, { size: 16, weight: 700, anchor: "middle", fill }).svg; };
  val(0, yAt(60) - 10, "$60,000", C.tx);
  val(1, yAt(60) - 10, "−$10,000", C.amber);
  val(2, yAt(50) - 10, "−$5,000", C.red);
  val(3, yAt(45) - 10, "$45,000", C.go);
  const labels = [["Deposits on", "the statement"], ["Transfer from", "the owner's", "savings"], ["Customer", "check that", "bounced"], ["Customer", "revenue"]];
  labels.forEach((l, i) => { s += text(cols[i] + bw / 2, base + 24, l, { size: 13.5, anchor: "middle", fill: i === 3 ? C.tx : C.mut, weight: i === 3 ? 700 : 400, lh: 1.3 }).svg; });
  let y = base + 24 + 3 * 17.6 + 8;
  const f = text(PAD, y + 4, "This is an illustration, not a sizing estimate.", { size: 14, fill: C.mut, maxW: W - 2 * PAD });
  s += line(PAD, y - 14, W - PAD, y - 14, { stroke: C.line, sw: 1 });
  s += f.svg;
  return {
    h: f.next - 6 + PAD - 8,
    title: "Illustration: deposits are not the same as revenue",
    desc: "Illustration with round numbers, not a real business. A statement shows $60,000 in deposits. $10,000 of it is a transfer from the owner's savings and $5,000 is a customer check that bounced. On these numbers, customer revenue would be $45,000. This is an illustration, not a sizing estimate.",
    svg: s,
  };
});

// 3 — same deposits, different balance
add("statements-same-deposits-different-balance", () => {
  const hd = header("Illustration", "The balance matters as much as the deposits");
  let s = hd.svg;
  let y = hd.y + 4;
  const sub = text(PAD, y + 6, "Two businesses can each deposit the same amount in a month.", { size: 14.5, fill: C.mut, maxW: W - 2 * PAD });
  s += sub.svg;
  y = sub.next + 8;
  const panel = (label, lift, color, n) => {
    const ph = 196, x0 = PAD + 16, x1 = W - PAD - 16, zero = y + ph - 30;
    s += box(PAD, y, W - 2 * PAD, ph, { fill: C.panel });
    s += text(PAD + 16, y + 28, label, { size: 14.5, weight: 700, maxW: W - 2 * PAD - 32 }).svg;
    s += line(x0, zero, x1, zero, { stroke: C.mut, sw: 1.5, dash: "5 5" });
    s += text(x1, zero + 18, "zero", { size: 13, fill: C.mut, anchor: "end" }).svg;
    // the same deposits each day (same jump), a different level the balance sits at
    const days = 7, dw = (x1 - x0) / days, jump = 34;
    let d = "";
    for (let i = 0; i < days; i++) {
      const xs = x0 + i * dw;
      const lo = zero - lift - (n ? [3, 6, 2, 5, 3, 6, 2][i] : [8, 2, 10, 4, 9, 3, 7][i]);
      d += `${i === 0 ? "M" : "L"}${xs.toFixed(1)} ${lo.toFixed(1)}L${(xs + dw * 0.14).toFixed(1)} ${(lo - jump).toFixed(1)}`;
      const nextLo = zero - lift - (n ? [6, 2, 5, 3, 6, 2, 4][i] : [2, 10, 4, 9, 3, 7, 5][i]);
      d += `L${(xs + dw).toFixed(1)} ${nextLo.toFixed(1)}`;
    }
    s += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    y += ph;
  };
  panel("One keeps a few thousand dollars in the account most days", 52, C.go, false);
  y += 14;
  panel("The other is near zero by the afternoon", 0, C.amber, true);
  y += 22;
  const f = text(PAD, y + 4, "The first is more likely to carry a daily payment comfortably.", { size: 14, fill: C.mut, maxW: W - 2 * PAD });
  s += f.svg;
  return {
    h: f.next - 6 + PAD - 8,
    title: "Illustration: the same deposits with two different daily balances",
    desc: "Illustration, a sketch with no dollar scale. Two businesses can each deposit the same amount in a month. One keeps a few thousand dollars in the account most days: its balance line stays well above zero. The other is near zero by the afternoon: its balance line falls back to zero after each deposit. The first is more likely to carry a daily payment comfortably.",
    svg: s,
  };
});

// 4 — what to send
add("statements-what-to-send", () => {
  const hd = header("Your bank statements", "Before you send your statements");
  let s = hd.svg;
  let y = hd.y + 12;
  // the four statements
  s += box(PAD, y, W - 2 * PAD, 138, { fill: C.panel });
  for (let i = 0; i < 4; i++) s += icon("doc", PAD + 18 + i * 40, y + 16, 34, C.go, 1.7);
  s += text(PAD + 18, y + 78, "The last 4 months of business bank statements", { size: 15, weight: 700, maxW: W - 2 * PAD - 36 }).svg;
  s += text(PAD + 18, y + 122, "Every page. Use the business account.", { size: 14, fill: C.mut }).svg;
  y += 138 + 18;
  s += text(PAD, y + 10, "DECIDE HOW TO SEND THEM", { size: 12.5, weight: 700, fill: C.go, ls: 1.1 }).svg;
  y += 24;
  const ways = [["bank", ["Connect your", "bank read-only"]], ["upload", ["Upload"]], ["mail", ["Email"]]];
  const gap = 10, tw = (W - 2 * PAD - 2 * gap) / 3;
  ways.forEach(([ic, lab], i) => {
    const x = PAD + i * (tw + gap);
    s += box(x, y, tw, 104, { fill: C.panel, stroke: C.line, sw: 1 });
    s += icon(ic, x + tw / 2 - 14, y + 16, 28, C.go);
    s += text(x + tw / 2, y + (lab.length > 1 ? 68 : 76), lab, { size: 14, weight: 600, anchor: "middle", lh: 1.3 }).svg;
  });
  y += 104;
  s += text(PAD + tw + gap + (2 * tw + gap) / 2, y + 22, "PDFs or clear phone photos", { size: 13.5, fill: C.mut, anchor: "middle" }).svg;
  y += 40;
  s += line(PAD, y, W - PAD, y, { stroke: C.line, sw: 1.5 });
  const r = rows([
    { icon: "transfer", text: "Mark any transfers from your own accounts" },
    { icon: "count", text: "Count your own returned items and negative days, month by month" },
    { icon: "pencil", text: "Write two or three sentences on anything unusual" },
    { icon: "recurring", text: "List every open advance with its payment and balance" },
  ], y + 20, { gap: 14 });
  s += r.svg;
  return {
    h: r.y + PAD,
    title: "Before you send your statements",
    desc: "Gather the last 4 months of business bank statements, every page, and use the business account. Decide how to send them: connect your bank read-only, or upload or email PDFs or clear phone photos. Mark any transfers from your own accounts. Count your own returned items and negative days, month by month. Write two or three sentences on anything unusual. List every open advance with its payment and balance.",
    svg: s,
  };
});

// ═══ Covers (1200 × 630) ═════════════════════════════════════════════════════

function cover(lines, motif) {
  const titleFont = "Anton, Impact, 'Arial Narrow', sans-serif";
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" font-family="Inter, ${FONT}">
<rect width="1200" height="630" fill="#070B14"/>
<g stroke="rgba(255,255,255,.05)" stroke-width="1">`;
  for (let x = 60; x < 1200; x += 60) s += `<line x1="${x}" y1="0" x2="${x}" y2="630"/>`;
  for (let y = 45; y < 630; y += 60) s += `<line x1="0" y1="${y}" x2="1200" y2="${y}"/>`;
  s += `</g>
<rect x="0" y="0" width="10" height="630" fill="${C.go}"/>
<rect x="80" y="84" width="118" height="40" rx="20" fill="none" stroke="${C.go}" stroke-width="2"/>
<text x="139" y="111" font-size="19" font-weight="700" fill="${C.go}" text-anchor="middle" letter-spacing="3">GUIDE</text>`;
  lines.forEach((l, i) => {
    s += `<text x="78" y="${238 + i * 100}" font-family="${titleFont}" font-size="88" fill="${C.tx}" letter-spacing="0.5">${esc(l)}</text>`;
  });
  s += `<circle cx="88" cy="548" r="7" fill="${C.go}"/>
<text x="108" y="556" font-size="25" fill="${C.mut}"><tspan font-weight="600" fill="${C.tx}">Momentum Funding</tspan><tspan dx="18">mfunding.net</tspan></text>
${motif}
</svg>
`;
  return s;
}

/** A statement sheet drawn with plain bars: no words that could be read as a claim. */
function sheet(extra) {
  const x = 800, y = 92, w = 320, h = 446;
  let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="18" fill="${C.bg}" stroke="${C.line}" stroke-width="2"/>`;
  s += `<rect x="${x + 28}" y="${y + 30}" width="120" height="14" rx="7" fill="${C.slate}"/><rect x="${x + 28}" y="${y + 54}" width="76" height="10" rx="5" fill="${C.line}"/>`;
  s += `<line x1="${x + 28}" y1="${y + 88}" x2="${x + w - 28}" y2="${y + 88}" stroke="${C.line}" stroke-width="2"/>`;
  return s + extra(x, y, w, h);
}

const covers = [
  {
    name: "how-many-nsfs-is-too-many-cover",
    svg: cover(["HOW MANY NSFS IS", "TOO MANY FOR", "BUSINESS FUNDING?"], sheet((x, y, w) => {
      let s = "";
      const widths = [150, 118, 170, 96, 140, 128, 160];
      widths.forEach((bw, i) => {
        const ry = y + 112 + i * 44, hot = i === 2 || i === 5;
        if (hot) s += `<rect x="${x + 14}" y="${ry - 12}" width="${w - 28}" height="36" rx="9" fill="#2A1F2A" stroke="${C.red}" stroke-width="2"/>`;
        s += `<rect x="${x + 28}" y="${ry}" width="${bw}" height="12" rx="6" fill="${hot ? C.red : C.line}"/>`;
        s += `<rect x="${x + w - 28 - 54}" y="${ry}" width="54" height="12" rx="6" fill="${hot ? C.red : C.slate}"/>`;
      });
      return s;
    })),
  },
  {
    name: "what-funders-look-for-in-bank-statements-cover",
    svg: cover(["WHAT DO FUNDERS", "LOOK FOR IN YOUR", "BANK STATEMENTS?"], sheet((x, y, w) => {
      let s = "";
      [150, 118, 170, 96].forEach((bw, i) => {
        const ry = y + 112 + i * 40;
        s += `<rect x="${x + 28}" y="${ry}" width="${bw}" height="12" rx="6" fill="${C.line}"/>`;
        s += `<rect x="${x + w - 28 - 54}" y="${ry}" width="54" height="12" rx="6" fill="${i % 2 ? C.slate : C.go}"/>`;
      });
      const gy = y + 410, gx = x + 28, gw = w - 56;
      s += `<line x1="${gx}" y1="${gy}" x2="${gx + gw}" y2="${gy}" stroke="${C.line}" stroke-width="2"/>`;
      // Uneven on purpose: months differ, and the drawing must not suggest growth.
      const hs = [88, 112, 62, 98, 74, 104];
      hs.forEach((bh, i) => { s += `<rect x="${gx + i * 45}" y="${gy - bh}" width="30" height="${bh}" rx="5" fill="${C.go}" opacity="${i % 2 ? 0.9 : 0.6}"/>`; });
      return s;
    })),
  },
];

// ═══ Write ═══════════════════════════════════════════════════════════════════

mkdirSync(OUT, { recursive: true });
// Remove earlier copies of the figures made here (their height is in the name).
const mine = [...figures.map((f) => f.name), ...covers.map((c) => c.name)];
for (const f of readdirSync(OUT)) {
  if (mine.some((n) => f === `${n}.png` || new RegExp(`^${n}-\\d+x\\d+\\.svg$`).test(f))) rmSync(resolve(OUT, f));
}
for (const f of figures) {
  const h = Math.ceil(f.h);
  const file = `${f.name}-${W}x${h}.svg`;
  writeFileSync(resolve(OUT, file), card(h, f.title, f.desc, f.svg));
  console.log(`/guides/${file}`);
}

if (!process.argv.includes("--no-png")) {
  const chrome = process.env.CHROME || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
  if (!chrome) {
    console.error("No Chrome found: the cover PNGs were NOT written. Set CHROME=/path/to/chrome and run again.");
    process.exit(1);
  }
  const tmp = mkdtempSync(resolve(tmpdir(), "mf-covers-"));
  const font = (f) => pathToFileURL(resolve(ROOT, "public/fonts", f)).href;
  for (const c of covers) {
    const html = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Anton;src:url(${font("anton-latin-400.woff2")}) format("woff2")}
@font-face{font-family:Inter;font-weight:100 900;src:url(${font("inter-latin-variable.woff2")}) format("woff2")}
html,body{margin:0;background:#070B14}svg{display:block}</style>${c.svg}`;
    const page = resolve(tmp, `${c.name}.html`);
    writeFileSync(page, html);
    const png = resolve(OUT, `${c.name}.png`);
    execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "--window-size=1200,630", "--virtual-time-budget=3000", `--screenshot=${png}`, pathToFileURL(page).href], { stdio: "ignore" });
    console.log(`/guides/${c.name}.png`);
  }
  rmSync(tmp, { recursive: true, force: true });
}
