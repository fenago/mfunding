// ArticleBody — renders blog_posts.body (Markdown) as real HTML elements for /resources/:slug.
//
// The body is admin-written but treated as untrusted:
//   · no raw HTML — react-markdown never uses dangerouslySetInnerHTML; an HTML tag typed
//     into a body comes out as visible text, never as an element
//   · links are limited to http(s), mailto, tel and relative addresses; anything else
//     (javascript:, data:, …) is printed as plain text with no link
//   · external links open in a new tab with rel="noopener noreferrer"
//   · the page keeps ONE <h1> (the title): a "# heading" in a body renders as <h2>
//   · pictures: ![alt](/guides/name-480x640.svg "optional caption") on a line of its own
//     becomes a <figure>. The alt text is required, the address must be a same-site
//     path or https, and anything else prints nothing at all. The size is read from the
//     end of the file name (-<width>x<height>) so the page keeps the space free before
//     the picture loads; a name without a size gets a fixed 3:2 box.
//
// Old plain-text bodies still read correctly: blank lines make paragraphs, a single
// newline is kept as a line break, and indented lines are NOT turned into code blocks.
//
// Class names are all prefixed `osart-` on purpose: the page injects an unlayered
// <style>, which would outrank any Tailwind utility sharing a class name.
import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router-dom";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// ─── links ────────────────────────────────────────────────────────────────────

const SITE_ORIGIN = /^https?:\/\/(www\.)?mfunding\.net(?=\/|$)/i;

/** The address if it is one we allow, else "". Browsers ignore tabs/newlines inside a URL, so we strip them before judging. */
export function safeUrl(raw: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  const url = (raw ?? "").replace(/[\u0000-\u0020\u007f]+/g, "");
  if (!url) return "";
  if (/^(https?:|mailto:|tel:)/i.test(url)) return url;
  // Anything else with a scheme (javascript:, data:, vbscript:, file:…) is refused.
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return "";
  return url; // relative: /path, #anchor, ?query, page
}

/** A same-site address as a router path ("/resources/x"), else null. */
function internalPath(url: string): string | null {
  const local = url.replace(SITE_ORIGIN, "") || (SITE_ORIGIN.test(url) ? "/" : url);
  return local.startsWith("/") && !local.startsWith("//") ? local : null;
}

function ArticleLink({ href, children }: { href?: string; children?: ReactNode }) {
  const url = safeUrl(href);
  if (!url) return <span>{children}</span>;
  const path = internalPath(url);
  if (path) return <Link to={path}>{children}</Link>;
  if (/^(https?:)?\/\//i.test(url)) {
    return <a href={url} target="_blank" rel="noopener noreferrer">{children}</a>;
  }
  return <a href={url}>{children}</a>; // mailto:, tel:, #anchor, relative
}

// ─── pictures ─────────────────────────────────────────────────────────────────

/** A picture address we allow: a same-site path ("/guides/x.svg") or https. Else "". */
export function safeImageUrl(raw: string | null | undefined): string {
  const url = safeUrl(raw);
  if (/^https:\/\//i.test(url)) return url;
  if (url.startsWith("/") && !url.startsWith("//") && !url.includes("\\")) return url;
  return "";
}

/** The size written at the end of a file name: "/guides/chart-480x640.svg" → 480 × 640. */
export function imageSize(url: string): { width: number; height: number } | null {
  const m = url.split(/[?#]/)[0].match(/-(\d{2,4})x(\d{2,4})\.(?:svg|png|jpe?g|webp|avif|gif)$/i);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

function ArticleImage({ src, alt, title, block }: { src?: string; alt?: string; title?: string; block: boolean }) {
  const url = safeImageUrl(src);
  const text = (alt ?? "").trim();
  // No address we allow, or no description of the picture: print nothing.
  if (!url || !text) return null;
  const size = imageSize(url);
  const img = size ? (
    <img className="osart-img" src={url} alt={text} loading="lazy" decoding="async" width={size.width} height={size.height} />
  ) : (
    <img className="osart-img osart-img-box" src={url} alt={text} loading="lazy" decoding="async" />
  );
  // A picture in the middle of a sentence stays inline (a <figure> may not sit inside a <p>).
  if (!block) {
    return <img className="osart-img-inline" src={url} alt={text} loading="lazy" decoding="async" width={size?.width} height={size?.height} />;
  }
  const caption = (title ?? "").trim();
  return (
    <figure className="osart-figure" style={size ? { maxWidth: Math.round(size.width * 1.25) } : undefined}>
      {img}
      {caption && <figcaption className="osart-caption">{caption}</figcaption>}
    </figure>
  );
}

// ─── remark plugins (tiny, local) ─────────────────────────────────────────────

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, unknown> };
}

/** A picture on a line of its own leaves its paragraph and is marked as a figure. */
function remarkFigures() {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.map((child) => {
      if (child.type === "paragraph" && child.children) {
        const real = child.children.filter((c) => !(c.type === "text" && !(c.value ?? "").trim()) && c.type !== "break");
        if (real.length === 1 && real[0].type === "image") {
          const image = real[0];
          image.data = { ...image.data, hProperties: { ...image.data?.hProperties, "data-figure": "1" } };
          return image;
        }
      }
      walk(child);
      return child;
    });
  };
  return (tree: MdNode) => walk(tree);
}

/** Keep a single newline inside a paragraph as a line break, so plain-text bodies keep their lines. */
function remarkKeepLineBreaks() {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    const next: MdNode[] = [];
    for (const child of node.children) {
      if (child.type === "text" && child.value && child.value.includes("\n")) {
        child.value.split(/\n/).forEach((part, i) => {
          if (i > 0) next.push({ type: "break" });
          if (part) next.push({ type: "text", value: part });
        });
      } else {
        walk(child);
        next.push(child);
      }
    }
    node.children = next;
  };
  return (tree: MdNode) => walk(tree);
}

/** Indented text is text, not a code block (plain-text bodies indent lines for layout). Fenced ``` blocks still work. */
function remarkNoIndentedCode(this: { data: () => Record<string, unknown> }) {
  const data = this.data();
  const list = (data.micromarkExtensions ?? (data.micromarkExtensions = [])) as unknown[];
  list.push({ disable: { null: ["codeIndented"] } });
}

const REMARK_PLUGINS = [remarkGfm, remarkNoIndentedCode, remarkFigures, remarkKeepLineBreaks] as ComponentProps<typeof Markdown>["remarkPlugins"];

// ─── elements ─────────────────────────────────────────────────────────────────

const COMPONENTS: Components = {
  // One <h1> per page (the title) — body headings start at h2.
  h1: ({ children }) => <h2 className="osart-h2">{children}</h2>,
  h2: ({ children }) => <h2 className="osart-h2">{children}</h2>,
  h3: ({ children }) => <h3 className="osart-h3">{children}</h3>,
  h4: ({ children }) => <h4 className="osart-h4">{children}</h4>,
  h5: ({ children }) => <h4 className="osart-h4">{children}</h4>,
  h6: ({ children }) => <h4 className="osart-h4">{children}</h4>,
  a: ({ href, children }) => <ArticleLink href={href}>{children}</ArticleLink>,
  img: (props) => {
    const p = props as { src?: unknown; alt?: string; title?: string; "data-figure"?: string };
    return <ArticleImage src={typeof p.src === "string" ? p.src : ""} alt={p.alt} title={p.title} block={p["data-figure"] === "1"} />;
  },
  // Wide tables scroll sideways inside their own box instead of stretching the page on a phone.
  table: ({ children }) => (
    <div className="osart-tablewrap"><table className="osart-table">{children}</table></div>
  ),
  // "- [ ] item" checklist: a drawn box, not a disabled form control.
  input: ({ type, checked }) =>
    type === "checkbox" ? <span className={`osart-box${checked ? " osart-box-on" : ""}`} aria-hidden="true" /> : null,
};

export default function ArticleBody({ body }: { body: string }) {
  return (
    <div className="osart-body">
      <Markdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS} urlTransform={safeUrl}>
        {body}
      </Markdown>
    </div>
  );
}

// ─── reading the body (FAQ data, links) ───────────────────────────────────────

/** Markdown marks removed, so the string is the words a reader sees. */
function plainText(md: string): string {
  return md
    // A picture's description is not text printed on the page: leave it out.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(“"])[*_]([^*_\n]+)[*_](?=[\s).,;:!?”"]|$)/gm, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    // Never let a tag-shaped string into structured data.
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const FAQ_HEADING = /\bfaqs?\b|frequently asked|\bquestions\b/i;

/**
 * Question/answer pairs from the article's FAQ section, for FAQPage structured data.
 * A section counts when its "## heading" says FAQ / Frequently asked questions / "Questions …"
 * and its "### headings" end in a question mark. Only words printed on the page are returned.
 * Fewer than two questions → [] (not an FAQ).
 */
export function extractFaqs(body: string): { question: string; answer: string }[] {
  const out: { question: string; answer: string }[] = [];
  let inFaq = false;
  let inFence = false;
  let question: string | null = null;
  let answer: string[] = [];
  const flush = () => {
    if (question) {
      const text = plainText(answer.join("\n"));
      if (text) out.push({ question, answer: text });
    }
    question = null;
    answer = [];
  };
  for (const line of body.split(/\r?\n/)) {
    if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence;
    const h = inFence ? null : line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (!h) {
      if (question) answer.push(line);
      continue;
    }
    const level = h[1].length;
    const text = plainText(h[2]);
    flush();
    if (level <= 2) inFaq = FAQ_HEADING.test(text);
    else if (level === 3 && inFaq && text.endsWith("?")) question = text;
  }
  flush();
  return out.length >= 2 ? out : [];
}

/** Every link address written in the body, as router paths where same-site ("/apply", "tel:…", "https://…"). */
export function bodyLinks(body: string): string[] {
  const out: string[] = [];
  // Links only: a picture's address ("![…](…)") is not somewhere the reader can go.
  const links = body.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  for (const m of links.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
    const url = safeUrl(m[1]);
    if (url) out.push(internalPath(url) ?? url);
  }
  return out;
}
