// @policy-test
// The GDS production half is RETIRED (plan 8.3): no live surface may route to it. Every prose and
// code surface an agent or a hook reads is scanned for the retired workflow names; only this test
// that migrates a legacy story (and history files) may name them.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const rel = (abs) => path.relative(ROOT, abs).replaceAll("\\", "/");

const RETIRED_GDS_WORKFLOWS = [
  "_bmad/gds/workflows/3-technical/gds-create-epics-and-stories",
  "_bmad/gds/workflows/4-production/gds-create-story",
  "_bmad/gds/workflows/4-production/gds-dev-story",
  "_bmad/gds/workflows/4-production/gds-code-review",
  "_bmad/gds/workflows/4-production/gds-sprint-planning",
  "_bmad/gds/workflows/4-production/gds-sprint-status",
  "_bmad/gds/workflows/4-production/gds-correct-course",
  "_bmad/gds/workflows/4-production/gds-retrospective",
];
const RETIRED_GDS_SKILLS = RETIRED_GDS_WORKFLOWS.map((p) => p.split("/").pop());

// Allowed to name a retired workflow: this test, and append-only history.
const ALLOWED = new Set([
  ".playdreams/scripts/gds-retired-routing.test.mjs",
  ".playdreams/template-manifest.json",
  ".playdreams/stock-hashes.json",
  ".playdreams/seed-hashes.json",
]);
const SKIP_DIRS = new Set(["node_modules", ".git", "_bmad", "var", "code-templates"]);
const EXT = /\.(md|mjs|json|toml)$/;

function walk(dir, out = []) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (EXT.test(name)) out.push(abs);
  }
  return out;
}

function liveSurfaces() {
  const files = walk(path.join(ROOT, ".playdreams"));
  for (const d of ["commands", "skills", "agents", "contexts"])
    walk(path.join(ROOT, ".claude", d), files);
  for (const f of ["CLAUDE.md", "AGENTS.md", "README.md", "GETTING-STARTED.md"]) {
    const abs = path.join(ROOT, f);
    if (existsSync(abs)) files.push(abs);
  }
  return files.filter((f) => !ALLOWED.has(rel(f)));
}

test("every retired workflow is pruned from the vendored tree", () => {
  const pruned = new Set(
    JSON.parse(readFileSync(path.join(ROOT, "_bmad/gds/PRUNE.json"), "utf8")).paths,
  );
  assert.ok(RETIRED_GDS_WORKFLOWS.length > 0);
  for (const d of RETIRED_GDS_WORKFLOWS) {
    assert.ok(pruned.has(d), `${d} is retired but not in _bmad/gds/PRUNE.json`);
    assert.ok(
      !existsSync(path.join(ROOT, d)),
      `${d} is back — run harness-dev/scripts/bmad-prune.mjs`,
    );
  }
});

test("no live surface routes to a retired GDS production workflow", () => {
  const files = liveSurfaces();
  assert.ok(files.length > 100, `discovery found the live surfaces (${files.length})`);
  const names = new RegExp(`\\b(${RETIRED_GDS_SKILLS.join("|")})\\b`);
  const hits = [];
  for (const f of files) {
    const lines = readFileSync(f, "utf8").split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = names.exec(l);
      if (m) hits.push(`${rel(f)}:${i + 1} names ${m[1]}`);
    });
  }
  assert.deepEqual(hits, [], `retired GDS workflows still named:\n${hits.join("\n")}`);
});

test("no projected skill is a retired GDS workflow", () => {
  for (const dir of [
    path.join(ROOT, ".playdreams", "skills"),
    path.join(ROOT, ".claude", "skills"),
  ]) {
    if (!existsSync(dir)) continue;
    const present = readdirSync(dir).filter((n) => RETIRED_GDS_SKILLS.includes(n));
    assert.deepEqual(present, [], `${rel(dir)} holds retired skills`);
  }
});
