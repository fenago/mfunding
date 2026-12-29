// Capture the buildFields golden from the function AS IT STOOD at a given commit.
//
// buildFields was private to supabase/functions/push-application-to-ghl/index.ts
// (a module that calls Deno.serve on import, so it cannot be imported by a test).
// It was moved verbatim into _shared/application-fields.ts. This script is the
// provenance of the golden file that move is checked against: it lifts the
// function's TEXT out of the named commit, evaluates it next to the shared field
// map, and records its output for every invented row in the fixtures file.
//
//   deno run --allow-read --allow-write --allow-run --allow-net \
//     scripts/capture-buildfields-golden.ts <git-rev>
//
// Run it only against a commit where buildFields still lives in the edge
// function (3705022 and earlier). The committed golden came from 3705022.
const rev = Deno.args[0];
if (!rev) {
  console.error("usage: capture-buildfields-golden.ts <git-rev>");
  Deno.exit(2);
}
const root = new URL("..", import.meta.url).pathname;
const SHARED = `${root}supabase/functions/_shared`;
const SRC = "supabase/functions/push-application-to-ghl/index.ts";

const show = await new Deno.Command("git", { args: ["show", `${rev}:${SRC}`], cwd: root, stdout: "piped", stderr: "piped" }).output();
if (!show.success) {
  console.error(new TextDecoder().decode(show.stderr));
  Deno.exit(1);
}
const source = new TextDecoder().decode(show.stdout);
const start = source.indexOf("function buildFields(");
const end = source.indexOf("\n}\n", start);
if (start < 0 || end < 0) {
  console.error(`✗ ${rev}:${SRC} has no private buildFields — it has already been moved. Use an earlier commit.`);
  Deno.exit(1);
}
const fnText = source.slice(start, end + 3);

const tmp = `${SHARED}/.buildFields-at-${rev.replace(/[^A-Za-z0-9]/g, "")}.ts`;
await Deno.writeTextFile(
  tmp,
  `import { F, s, joinCsz, buildCreditDocFields, type DocLane } from "./application-fields.ts";\n` +
    `type App = Record<string, unknown>;\nexport ${fnText}`,
);
try {
  const mod = await import(`file://${tmp}`);
  const fixtures = JSON.parse(await Deno.readTextFile(`${SHARED}/applicationFields.fixtures.json`));
  const cases: Record<string, unknown> = {};
  for (const c of fixtures.cases) cases[c.name] = mod.buildFields(c.app, c.lane ?? undefined);
  const resolved = new TextDecoder().decode(
    (await new Deno.Command("git", { args: ["rev-parse", "--short", rev], cwd: root, stdout: "piped" }).output()).stdout,
  ).trim();
  await Deno.writeTextFile(
    `${SHARED}/applicationFields.golden.json`,
    JSON.stringify({ _note: `buildFields output captured from ${SRC} at ${resolved} by scripts/capture-buildfields-golden.ts — DO NOT hand-edit.`, cases }, null, 2) + "\n",
  );
  console.log(`wrote applicationFields.golden.json (${Object.keys(cases).length} cases) from ${resolved}`);
} finally {
  await Deno.remove(tmp);
}
