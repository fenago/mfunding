#!/usr/bin/env node
/**
 * Build-time prerender for mfunding.net — runs after `vite build`.
 *
 * WHY: every address used to answer with the same empty index.html, so a crawler
 * that does not run JavaScript (most AI crawlers, link-preview bots, Bing's
 * first pass) saw no text, no heading and one shared title on all pages.
 *
 * WHAT IT DOES
 *   1. Compiles src/entry-prerender.tsx with Vite in SSR mode (no browser is
 *      involved anywhere — it is React's own `prerender` from react-dom/static).
 *   2. Works out the list of public pages from the router and the product data
 *      files, so a product added to src/data/products.ts is picked up with no
 *      edit here.
 *   3. Renders each page into dist/<path>.html with its own title, description,
 *      canonical, og/twitter tags, <h1> and body text.
 *   4. Writes dist/sitemap.xml (and public/sitemap.xml) from the same list.
 *
 * dist/index.html is left as the plain app shell: netlify.toml rewrites
 * /admin, /portal, /auth … to it, and those must never receive marketing HTML.
 * The home page is therefore written to dist/prerendered-home.html and
 * netlify.toml serves it for "/" (except on the portal host).
 *
 * IT FAILS THE BUILD, LOUDLY, rather than ship a page that is empty, shares
 * another page's title, has no <h1>, points its canonical somewhere else, or
 * carries an analytics tag. A check that only warns is a check nobody reads.
 *
 * Flags:  --keep-ssr   keep the compiled SSR bundle (debugging)
 */
import { build } from 'vite';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');
const SSR_OUT = resolve(ROOT, 'node_modules/.cache/mf-prerender');
const SITE = 'https://mfunding.net';
const HOME_FILE = 'prerendered-home.html';
const started = Date.now();

// ── Which pages ──────────────────────────────────────────────────────────────
// Public information pages only. A route is prerendered when the router
// declares it AND it is named here (exactly, or under one of the prefixes).
const ALLOW_EXACT = [
  '/', '/about', '/contact', '/privacy', '/terms',
  '/business-loans', '/real-estate',
  '/resources', '/resources/glossary',
  '/tools', '/partners', '/apply', '/start',
];
const ALLOW_PREFIX = ['/calculators/', '/assessments/'];
// Routes with a :slug. The slugs come from the data files (via the SSR entry) or,
// for articles, from the public list of published posts.
const DYNAMIC = ['/business-loans/:slug', '/real-estate/:slug', '/resources/:slug'];

// NEVER prerendered, whatever else changes: anything behind a login, anything
// reached by a private token, and design previews. Checked against the final
// list as a hard stop, so a mistake above cannot leak one of these into HTML.
const NEVER = [
  '/admin', '/portal', '/auth', '/application', '/connect-bank', '/send-app',
  '/protected', '/landing-os', '/hero-preview',
];

// /debt-relief and /calculators/mca-debt-relief are deliberately unrouted (debt
// relief is a prohibited content category for A2P 10DLC — see src/router). They
// cannot reappear here: this list is built from the router, not typed by hand.

// Pages that get their own <head> (title, description, canonical, og/twitter) but
// keep the empty app shell as their body. /start is the embeddable form: what it
// shows depends on ?product= and ?next=, so static body HTML built for the default
// would flash the wrong form inside a partner's landing page before the app starts.
const HEAD_ONLY = ['/start'];

// Fewest words of visible text a page may have. The two form pages are short on purpose.
const MIN_WORDS = { '/apply': 40 };
const MIN_WORDS_DEFAULT = 80;

const SITEMAP_HINTS = {
  '/': { changefreq: 'weekly', priority: '1.0' },
  '/business-loans': { changefreq: 'weekly', priority: '0.9' },
  '/real-estate': { changefreq: 'weekly', priority: '0.9' },
  '/business-loans/merchant-cash-advance': { priority: '0.9' },
  '/apply': { changefreq: 'monthly', priority: '0.8' },
  '/resources': { changefreq: 'weekly', priority: '0.7' },
  '/tools': { changefreq: 'monthly', priority: '0.7' },
  '/about': { changefreq: 'monthly', priority: '0.6' },
  '/contact': { changefreq: 'monthly', priority: '0.6' },
  '/partners': { changefreq: 'monthly', priority: '0.6' },
  '/resources/glossary': { changefreq: 'monthly', priority: '0.6' },
  '/privacy': { changefreq: 'yearly', priority: '0.3' },
  '/terms': { changefreq: 'yearly', priority: '0.3' },
};
function sitemapHint(route) {
  if (SITEMAP_HINTS[route]) return SITEMAP_HINTS[route];
  if (route.startsWith('/business-loans/') || route.startsWith('/real-estate/')) return { priority: '0.8' };
  if (route.startsWith('/calculators/') || route.startsWith('/assessments/')) return { changefreq: 'monthly', priority: '0.7' };
  if (route.startsWith('/resources/')) return { priority: '0.6' };
  return { priority: '0.5' };
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const problems = [];
const fail = (route, msg) => problems.push(`${route}: ${msg}`);

function die(msg) {
  console.error(`\n[prerender] FAILED — ${msg}\n`);
  process.exit(1);
}

/** Minimal .env loader (local builds). On Netlify the values are real env vars. */
function loadEnv() {
  const envPath = resolve(ROOT, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

/**
 * Published articles, read with the PUBLIC anon key — the same request a
 * signed-out browser makes on /resources. No other key is ever used here.
 * Returns { ok: false } when the list could not be READ; that is not the same
 * as "there are no articles" and is never treated as such.
 */
async function fetchPublishedPosts() {
  loadEnv();
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) return { ok: false, why: 'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY not set' };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(
      `${url}/rest/v1/blog_posts?select=*&published=eq.true&order=published_at.desc`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: ctrl.signal },
    );
    clearTimeout(t);
    if (!res.ok) return { ok: false, why: `HTTP ${res.status}` };
    const rows = await res.json();
    if (!Array.isArray(rows)) return { ok: false, why: 'unexpected response shape' };
    return { ok: true, posts: rows.filter((r) => r && r.published === true && typeof r.slug === 'string') };
  } catch (e) {
    return { ok: false, why: e?.message ?? String(e) };
  }
}

const decode = (s) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'");

function visibleWords(html) {
  const text = html
    .replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ');
  return text.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

function attr(tagHtml, name) {
  const m = tagHtml.match(new RegExp(`${name}="([^"]*)"`));
  return m ? decode(m[1]) : null;
}
function metaContent(head, key, value) {
  const re = new RegExp(`<meta[^>]*${key}="${value}"[^>]*>`, 'i');
  const m = head.match(re);
  return m ? attr(m[0], 'content') : null;
}

function region(template, name) {
  const a = `<!-- prerender:${name}:start -->`;
  const b = `<!-- prerender:${name}:end -->`;
  const i = template.indexOf(a);
  const j = template.indexOf(b);
  if (i === -1 || j === -1 || j < i) die(`index.html is missing the "${name}" markers (${a} … ${b}). The prerender needs them to swap the page's own tags in.`);
  return { before: template.slice(0, i), inside: template.slice(i + a.length, j), after: template.slice(j + b.length) };
}

function outFile(route) {
  return route === '/' ? HOME_FILE : `${route.replace(/^\//, '')}.html`;
}

// ── 1. Compile the SSR entry ────────────────────────────────────────────────
if (!existsSync(resolve(DIST, 'index.html'))) die('dist/index.html not found — run `vite build` first.');

rmSync(SSR_OUT, { recursive: true, force: true });
await build({
  root: ROOT,
  logLevel: 'warn',
  // react-helmet-async ships CommonJS that Node cannot name-import; bundle it.
  ssr: { noExternal: ['react-helmet-async'] },
  build: { ssr: 'src/entry-prerender.tsx', outDir: SSR_OUT, emptyOutDir: true, copyPublicDir: false },
});
const entry = await import(pathToFileURL(resolve(SSR_OUT, 'entry-prerender.js')).href);

// ── 2. The route list ────────────────────────────────────────────────────────
const declared = entry.routerPaths();
const declaredSet = new Set(declared);

const postsRead = await fetchPublishedPosts();
if (!postsRead.ok) {
  console.warn(`[prerender] WARNING: could not READ published articles (${postsRead.why}). /resources is built without the article list and no /resources/<article> page is built. This is "unreadable", not "none".`);
}
const posts = postsRead.ok ? postsRead.posts : null;

const slugSources = { ...entry.dynamicRoutes, '/resources/:slug': (posts ?? []).map((p) => p.slug) };

const routes = [];
for (const p of ALLOW_EXACT) {
  if (!declaredSet.has(p)) die(`"${p}" is on the prerender list but src/router no longer declares it. Remove it from ALLOW_EXACT in scripts/prerender.mjs or restore the route.`);
  routes.push(p);
}
for (const p of declared) {
  if (p.includes(':') || p.includes('*')) continue;
  if (ALLOW_PREFIX.some((pre) => p.startsWith(pre)) && !routes.includes(p)) routes.push(p);
}
for (const pattern of DYNAMIC) {
  if (!declaredSet.has(pattern)) die(`src/router no longer declares "${pattern}".`);
  const slugs = slugSources[pattern];
  if (!Array.isArray(slugs)) die(`no slug source for "${pattern}".`);
  for (const slug of slugs) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) die(`slug "${slug}" for ${pattern} is not a plain lowercase slug.`);
    const r = pattern.replace(':slug', slug);
    if (declaredSet.has(r)) continue; // a static route of the same address (e.g. /resources/glossary) wins
    routes.push(r);
  }
}
for (const r of routes) {
  if (NEVER.some((n) => r === n || r.startsWith(`${n}/`))) die(`"${r}" is a private/preview route and must never be prerendered.`);
}
if (new Set(routes).size !== routes.length) die('duplicate routes in the prerender list.');

const skipped = declared.filter(
  (p) => !routes.includes(p) && !DYNAMIC.includes(p) && p !== '/*' && !NEVER.some((n) => p === n || p.startsWith(`${n}/`)),
);

// ── 3. Render ────────────────────────────────────────────────────────────────
const template = readFileSync(resolve(DIST, 'index.html'), 'utf8');
if (!template.includes('<div id="root"></div>')) die('dist/index.html has no empty <div id="root"></div>.');
if (/93\s*%/.test(template)) die('index.html still carries the "93%" approval claim.');
const headRegion = region(template, 'page-head');
region(template, 'home-only'); // presence check

const seenTitle = new Map();
const seenDesc = new Map();
const rows = [];
const sitemap = [];

for (const route of routes) {
  const needsPosts = route === '/resources' || (route.startsWith('/resources/') && route !== '/resources/glossary');
  const data = needsPosts && posts ? { posts } : {};
  let r;
  try {
    r = await entry.render(route, data);
  } catch (e) {
    fail(route, `render threw: ${e?.stack ?? e}`);
    continue;
  }
  if (r.redirect) { fail(route, `the route redirects to ${r.redirect} instead of rendering`); continue; }
  if (r.errors.length) { fail(route, `React reported ${r.errors.length} error(s): ${r.errors[0].split('\n')[0]}`); continue; }

  const head = [r.head.title, r.head.meta, r.head.link, r.head.script].filter(Boolean).join('\n    ');
  const title = decode((r.head.title.match(/<title[^>]*>([\s\S]*?)<\/title>/) ?? [, ''])[1]).trim();
  const description = (metaContent(r.head.meta, 'name', 'description') ?? '').trim();
  const canonical = attr((r.head.link.match(/<link[^>]*rel="canonical"[^>]*>/) ?? [''])[0], 'href');
  const wantCanonical = `${SITE}${route}`;
  const h1 = (r.html.match(/<h1[\s>]/g) ?? []).length;
  const words = visibleWords(r.html);
  const noindex = /<meta[^>]*name="robots"[^>]*noindex/i.test(r.head.meta);

  if (!title) fail(route, 'no <title> (the page renders no <SEO>)');
  if (!description) fail(route, 'no meta description');
  if (title && seenTitle.has(title)) fail(route, `same <title> as ${seenTitle.get(title)}: "${title}"`);
  if (description && seenDesc.has(description)) fail(route, `same meta description as ${seenDesc.get(description)}`);
  seenTitle.set(title, route);
  seenDesc.set(description, route);
  if (canonical !== wantCanonical) fail(route, `canonical is ${canonical ?? '(missing)'}, expected ${wantCanonical}`);
  if (metaContent(r.head.meta, 'property', 'og:url') !== wantCanonical) fail(route, 'og:url does not match the canonical');
  for (const [k, v] of [['property', 'og:title'], ['property', 'og:description'], ['name', 'twitter:title'], ['name', 'twitter:description']]) {
    if (!metaContent(r.head.meta, k, v)) fail(route, `missing ${v}`);
  }
  const headOnly = HEAD_ONLY.includes(route);
  if (!headOnly && h1 !== 1) fail(route, `${h1} <h1> elements (need exactly one)`);
  const min = MIN_WORDS[route] ?? MIN_WORDS_DEFAULT;
  if (!headOnly && words < min) fail(route, `only ${words} words of text (minimum ${min}) — the page probably rendered a loading or empty state`);

  // Nothing that measures, records or chats may be baked into static HTML.
  if (/data-consent-banner/.test(r.html)) fail(route, 'the consent banner was rendered into the static HTML');
  if (/<script\b/i.test(r.html)) fail(route, 'a <script> tag was rendered inside the page body');
  if (/<iframe\b/i.test(r.html)) fail(route, 'an <iframe> was rendered into the static HTML (it would load before the app starts)');
  const nonLd = (r.head.script.match(/<script\b[^>]*>/gi) ?? []).filter((t) => !/type="application\/ld\+json"/.test(t));
  if (nonLd.length) fail(route, 'a non-JSON-LD <script> was added to <head>');
  if (/93\s*%\s*approval|approval rate/i.test(`${r.html} ${head}`)) fail(route, 'an approval-rate claim is in the page');
  // A merchant cash advance is a purchase of future receivables, never a "loan".
  if (/merchant-cash-advance/.test(route) && /\bloans?\b/i.test(`${title} ${description}`)) {
    fail(route, 'title/description call a merchant cash advance a "loan"');
  }

  const isHome = route === '/';
  let page = `${headRegion.before}<!-- prerendered: ${route} -->\n    ${head}${headRegion.after}`;
  if (!isHome) {
    const ho = region(page, 'home-only');
    page = `${ho.before}${ho.after}`;
  }
  const dataTag = Object.keys(data).length
    ? `\n    <script id="mf-prerender-data" type="application/json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`
    : '';
  if (!headOnly) {
    page = page.replace('<div id="root"></div>', () => `<div id="root" data-prerendered="${route}">${r.html}</div>${dataTag}`);
  }
  if ((page.match(/<title[\s>]/g) ?? []).length !== 1) fail(route, 'the finished file does not have exactly one <title>');
  if ((page.match(/<meta[^>]*name="description"/g) ?? []).length !== 1) fail(route, 'the finished file does not have exactly one meta description');

  const file = resolve(DIST, outFile(route));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page);
  rows.push({ route, file: outFile(route), bytes: Buffer.byteLength(page), h1, words: headOnly ? 0 : words, title, headOnly });

  // The sitemap lists pages meant for search. /start is the embeddable form.
  if (!noindex && route !== '/start') {
    const post = route.startsWith('/resources/') ? (posts ?? []).find((p) => `/resources/${p.slug}` === route) : null;
    sitemap.push({ loc: route, lastmod: post?.published_at ? String(post.published_at).slice(0, 10) : undefined, ...sitemapHint(route) });
  }
}

if (problems.length) {
  console.error('\n[prerender] FAILED — the build is stopped so that no broken page is published:\n');
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error('');
  process.exit(1);
}

// ── 4. Sitemap ───────────────────────────────────────────────────────────────
const xml =
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  sitemap
    .map((e) => {
      const parts = [`<loc>${SITE}${e.loc}</loc>`];
      if (e.lastmod) parts.push(`<lastmod>${e.lastmod}</lastmod>`);
      if (e.changefreq) parts.push(`<changefreq>${e.changefreq}</changefreq>`);
      if (e.priority) parts.push(`<priority>${e.priority}</priority>`);
      return `  <url>${parts.join('')}</url>`;
    })
    .join('\n') +
  `\n</urlset>\n`;
writeFileSync(resolve(DIST, 'sitemap.xml'), xml);
// Keep the committed copy in step, so `vite dev` and a diff both show the real list.
writeFileSync(resolve(ROOT, 'public/sitemap.xml'), xml);

if (!process.argv.includes('--keep-ssr')) rmSync(SSR_OUT, { recursive: true, force: true });

// ── Report ───────────────────────────────────────────────────────────────────
console.log(`\n[prerender] ${rows.length} pages written to dist/ in ${((Date.now() - started) / 1000).toFixed(1)}s`);
for (const r of rows) {
  console.log(`  ${r.route.padEnd(46)} ${(r.headOnly ? 'head' : String(r.words)).padStart(5)} words  ${String(Math.round(r.bytes / 1024)).padStart(4)} KB  ${r.title}`);
}
console.log(`[prerender] sitemap.xml: ${sitemap.length} URLs`);
if (postsRead.ok) console.log(`[prerender] published articles read: ${posts.length}`);
if (skipped.length) console.log(`[prerender] public routes NOT prerendered (not on the list): ${skipped.join(', ')}`);
