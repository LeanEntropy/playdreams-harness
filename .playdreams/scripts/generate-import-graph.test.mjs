// @policy-test
// ONE ENGINE (plan "One engine", bypass 3): `generate()` in jen-generate.mjs spends money, and any
// module that imports it can spend outside the studio's reservation, caps and approval card. Only
// jen-generate-cli.mjs (the child the studio spawns) may import it. Tests are exempt: they drive it
// with fake providers. A namespace import or a dynamic import of jen-generate.mjs counts as taking
// `generate`, since what it reaches cannot be read from the import line.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const ALLOWED = new Set([".playdreams/scripts/jen-generate-cli.mjs"]);
const SKIP = new Set(["node_modules", "dist"]);
// Gitignored runtime state, never source: a Codex review snapshot under var/cache copies modules.
const VAR_DIR = join(ROOT, ".playdreams", "var");
const TARGET = String.raw`["'][^"']*jen-generate\.mjs["']`;
const STATIC_RE = new RegExp(String.raw`(?:import|export)\s*([^;]*?)\s*from\s*${TARGET}`, "g");
const DYNAMIC_RE = new RegExp(String.raw`import\(\s*${TARGET}\s*\)`);

/** True when `src` takes `generate` from jen-generate.mjs (named, namespace or dynamic). */
export function takesGenerate(src) {
  if (DYNAMIC_RE.test(src)) return true;
  for (const m of src.matchAll(STATIC_RE)) {
    const clause = m[1];
    if (/\*/.test(clause)) return true;
    const named = clause.match(/\{([^}]*)\}/)?.[1] ?? "";
    if (named.split(",").some((s) => s.trim().split(/\s+as\s+/)[0] === "generate")) return true;
  }
  return false;
}

function modules(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith("__")) continue; // vendored deps, test data
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (p !== VAR_DIR) modules(p, out);
    } else if (/\.(mjs|js)$/.test(e.name) && !/\.test\.(mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("the detector sees named, aliased, namespace, re-export and dynamic forms", () => {
  for (const src of [
    'import { generate } from "./jen-generate.mjs";',
    'import { shapeRequest, generate as gen } from "../jen-generate.mjs";',
    'import * as jg from "./jen-generate.mjs";',
    'export { generate } from "./jen-generate.mjs";',
    'const m = await import("./jen-generate.mjs");',
  ])
    assert.equal(takesGenerate(src), true, src);
  for (const src of [
    'import { REF_LIMIT_OPENAI } from "./jen-generate.mjs";',
    'import { generate } from "./jen-generate-cli.mjs";',
    'import { generateImage } from "./sprite-studio-images.mjs";',
  ])
    assert.equal(takesGenerate(src), false, src);
});

test("only jen-generate-cli.mjs imports generate() from jen-generate.mjs", () => {
  const offenders = modules(join(ROOT, ".playdreams"))
    .map((p) => relative(ROOT, p).replaceAll("\\", "/"))
    .filter((rel) => !ALLOWED.has(rel) && takesGenerate(readFileSync(join(ROOT, rel), "utf8")));
  assert.deepEqual(
    offenders,
    [],
    "spend through sprite-studio-images.generateImage (the studio) or art-gen.mjs instead",
  );
  for (const rel of ALLOWED)
    assert.ok(takesGenerate(readFileSync(join(ROOT, rel), "utf8")), `${rel} still imports it`);
});
