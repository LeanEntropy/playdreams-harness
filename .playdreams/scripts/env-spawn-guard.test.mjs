// @policy-test
// lib/env-child.mjs is the ONLY module under .playdreams/{scripts,hooks,engines} that may import
// node:child_process. Everything else imports spawn/spawnSync/… from it, so a child — including one
// started through an injected `spawnFn` — can only get an environment with the secret registry
// scrubbed out (v2 Decision 10, correction C3). Decidable, so it is a test (doctrine #8).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const ROOTS = [".playdreams/scripts", ".playdreams/hooks", ".playdreams/engines"];
const SKIP_DIRS = new Set(["node_modules", "dist", "var", "templates", "code-templates"]);
const ONLY = ".playdreams/scripts/lib/env-child.mjs";
export const IMPORTS_CP =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'](?:node:)?child_process["']/;
const IMPORTS_WRAPPER = /["'][./]*(?:scripts\/)?lib\/env-child\.mjs["']|["']\.\/env-child\.mjs["']/;

function modules() {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (/\.(mjs|cjs|js)$/.test(e.name) && !e.name.endsWith(".test.mjs"))
        out.push({ path: r, src: readFileSync(join(dir, e.name), "utf8") });
    }
  };
  for (const r of ROOTS) walk(join(ROOT, r), r);
  return out;
}
const all = modules();

test("the rule fires on every import spelling", () => {
  for (const s of [
    'import { spawn } from "node:child_process";',
    "import { spawnSync as x } from 'child_process';",
    'const cp = await import("node:child_process");',
    'const cp = require("child_process");',
  ])
    assert.ok(IMPORTS_CP.test(s), s);
  assert.ok(!IMPORTS_CP.test('import { spawn } from "./lib/env-child.mjs";'));
});

test("discovery is non-vacuous: the wrapper exists and most spawning modules use it", () => {
  assert.ok(all.some((m) => m.path === ONLY && IMPORTS_CP.test(m.src)));
  const users = all.filter((m) => IMPORTS_WRAPPER.test(m.src)).length;
  assert.ok(users >= 80, `only ${users} modules import lib/env-child.mjs`);
});

test("GUARD: no module except lib/env-child.mjs imports node:child_process", () => {
  const bad = all.filter((m) => m.path !== ONLY && IMPORTS_CP.test(m.src)).map((m) => m.path);
  assert.deepEqual(
    bad,
    [],
    "import spawn/spawnSync/execFile/execFileSync/execSync/fork from lib/env-child.mjs",
  );
});
