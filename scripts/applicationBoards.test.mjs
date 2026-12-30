// What the boards say about an application that went out as ONE LINK — the deal
// header badge, the processor's application chase, the setter's signing chips.
//   · a link that is emailed / opened / finished is never drawn as "not sent"
//   · a link read that failed is "could not read", never "not sent"
//   · a deal with only old-flow documents renders exactly as before
// Run: node scripts/applicationBoards.test.mjs
//
// Same approach as scripts/universalAppUi.test.mjs: the real components, bundled
// with esbuild and drawn with react-dom/server, the database client stubbed.
// The checks are in applicationBoards.entry.tsx.
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outdir = resolve(root, "node_modules/.cache/application-boards-test");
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
  entryPoints: [resolve(root, "scripts/applicationBoards.entry.tsx")],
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
