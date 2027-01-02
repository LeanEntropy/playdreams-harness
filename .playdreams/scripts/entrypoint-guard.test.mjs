// @policy-test
// Repo lint: every managed CLI gates its main() behind an entrypoint guard.
//
// Why: the post-update smoke gate (smoke-import.mjs) IMPORTS every managed .mjs under `node -e`.
// Importing runs top-level code, so a module that calls main(), reads process.argv or exits at the
// top level runs its CLI (or ends the import batch) during the check.
//
// The rule, kept decidable: in every `.mjs` that `.playdreams/template-manifest.json` lists in
// `managed.files` under `.playdreams/scripts/` or `.playdreams/hooks/` (tests excluded), a
// COLUMN-0 line (so outside every block — Biome indents block bodies) must not
//   - call `main(` / `cli(` / `run…(` (optionally behind `await` or `void`),
//   - call `process.exit(`,
//   - bind a `const|let|var` from `process.argv` (except `process.argv[1]`, the entry path a
//     guard compares against — reading it runs nothing).
// Code inside `if (isEntrypoint(import.meta.url)) { … }` (or any guard block) is indented, so it
// never matches. A module that must keep such a line lists it in ALLOW with a precise reason.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const VIOLATIONS = [
  /^(void\s+)?(await\s+)?(main|cli|run\w*)\(/,
  /^process\.exit\(/,
  // `process.argv[1]` alone is the entry path the guard itself compares — no side effect.
  /^(const|let|var)\s+[^=]+=\s*process\.argv(?!\[1\])/,
  // A top-level argv parse passed through a helper or a loop (the postcards/realgpu-perf CLIs
  // shipped both shapes, ran on import and failed the smoke-import gate).
  /^(const|let|var)\s+[^=]+=\s*[\w.]+\(\s*process\.argv/,
  /^for\s*\(.*process\.argv/,
];

// path → reason. Only for modules that can never be imported for their exports.
export const ALLOW = new Map([]);

export function scanSource(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (VIOLATIONS.some((re) => re.test(line))) hits.push({ line: i + 1, text: line.trim() });
  });
  return hits;
}

function managedTargets() {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams", "template-manifest.json"), "utf8"),
  );
  return (manifest.managed?.files ?? []).filter(
    (p) =>
      (p.startsWith(".playdreams/scripts/") || p.startsWith(".playdreams/hooks/")) &&
      p.endsWith(".mjs") &&
      !p.endsWith(".test.mjs"),
  );
}

test("scanSource flags column-0 CLI tails and ignores guarded (indented) ones", () => {
  const bad = "main();\nawait runAll(x);\nprocess.exit(1);\nconst args = process.argv.slice(2);\n";
  assert.equal(scanSource(bad).length, 4);
  const good =
    "if (isEntrypoint(import.meta.url)) {\n  main();\n  process.exit(0);\n}\nexport function main() {}\n";
  assert.deepEqual(scanSource(good), []);
  assert.deepEqual(scanSource("const runner = 1;\ndoRun(x);\n"), [], "only calls named run…(");
  assert.deepEqual(scanSource("const entry = process.argv[1];\n"), [], "the guard's own read");
  const parsed =
    "const A = args(process.argv);\nfor (let i = 2; i < process.argv.length; i++) {}\n";
  assert.equal(scanSource(parsed).length, 2, "an argv parse via a helper or a loop");
});

test("every managed CLI gates main() behind an entrypoint guard", () => {
  const targets = managedTargets();
  assert.ok(targets.length > 0, "the manifest lists managed scripts/hooks");
  const found = [];
  for (const rel of targets) {
    if (ALLOW.has(rel)) continue;
    let text;
    try {
      text = readFileSync(join(REPO_ROOT, rel), "utf8");
    } catch {
      continue; // a listed-but-absent file is the manifest test's concern, not this one
    }
    for (const h of scanSource(text)) found.push(`${rel}:${h.line}  ${h.text}`);
  }
  assert.deepEqual(found, [], `unguarded top-level CLI code:\n${found.join("\n")}`);
});

test("every ALLOW entry is still a managed module with a reason", () => {
  const targets = new Set(managedTargets());
  for (const [rel, reason] of ALLOW) {
    assert.ok(targets.has(rel), `${rel} is allow-listed but not a managed script/hook`);
    assert.ok(String(reason).length > 10, `${rel} needs a precise reason`);
  }
});
