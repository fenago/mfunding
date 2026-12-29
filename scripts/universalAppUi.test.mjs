// Draws the universal application's screens to HTML and checks what is on them:
//   · the advance merchant page never says a lending word
//   · legacy mode shows none of the new UI
//   · the SSN is never put back on screen
// Run: node scripts/universalAppUi.test.mjs
//
// There is no browser test runner in this repo, so this bundles the real
// components with esbuild (already installed for Vite) and renders them with
// react-dom/server. The database client is swapped for a stub that fails every
// read — nothing here touches the network. The checks are in universalAppUi.entry.tsx.
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outdir = resolve(root, "node_modules/.cache/universal-app-ui-test");
mkdirSync(outdir, { recursive: true });
const outfile = resolve(outdir, "bundle.mjs");

const stubSupabase = {
  name: "stub-supabase",
  setup(b) {
    b.onLoad({ filter: /src[\\/]supabase[\\/]index\.ts$/ }, () => ({
      loader: "js",
      contents: `
        const fail = { data: null, error: { message: "no database in this test" } };
        const chain = () => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? (ok) => Promise.resolve(fail).then(ok) : chain()), apply: () => chain() });
        const supabase = chain();
        export default supabase;
        export { supabase };
      `,
    }));
  },
};

await build({
  entryPoints: [resolve(root, "scripts/universalAppUi.entry.tsx")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  jsx: "automatic",
  alias: { "@": resolve(root, "src") },
  external: ["react", "react-dom", "react-dom/*", "react/*", "react-router-dom", "@supabase/*"],
  // Some packages the public pages use (react-helmet-async) are CommonJS and `require` React.
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  // Made-up values: src/config.ts stops without them, and the client that would use them is stubbed.
  // The made-up GA4 id makes the consent card drawable; no script is ever loaded (there is no window).
  define: { "import.meta.env": '{"MODE":"test","VITE_SUPABASE_URL":"https://example.invalid","VITE_SUPABASE_ANON_KEY":"test-key","VITE_GA4_ID":"G-TEST000000"}' },
  loader: { ".css": "empty", ".svg": "empty", ".png": "empty", ".jpg": "empty", ".webp": "empty" },
  plugins: [stubSupabase],
  logLevel: "error",
});

const { checks } = await import(pathToFileURL(outfile).href);
let failed = 0;
for (const c of checks) {
  try {
    await c.run();
    console.log(`ok      ${c.name}`);
  } catch (e) {
    failed++;
    console.log(`FAILED  ${c.name}\n        ${e instanceof Error ? e.message : e}`);
  }
}
console.log(`\n${failed === 0 ? "ok" : "FAILED"} | ${checks.length - failed} passed | ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
