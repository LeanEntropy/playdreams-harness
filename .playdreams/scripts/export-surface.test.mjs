// @policy-test
// EXPORT-SURFACE PIN (plan U11 / D10): an old copy of one module must keep loading next to new modules,
// so no export of a module the agent-base role-layer plan edits may be removed or renamed, and a new
// export goes in a NEW file — never into a pinned one (a project that kept its old copy of the pinned
// module would then fail to link against the newer importer). The frozen names live in
// harness-dev/fixtures/export-surface.json; a file the plan ADDS is not in that list, so it is exempt.
// Static parse, no import: several pinned modules are hooks and CLIs with top-level side effects.
//
// HARNESS-REPO-ONLY (harness-dev/ marker): a game project may legitimately customize these modules.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PINS = join(REPO, "harness-dev", "fixtures", "export-surface.json");
const isHarnessRepo = existsSync(PINS);

// Comment LINES only (`//`, `/*`, ` *`): a span regex over `/* … */` would also eat globs such as
// "agents/*.md" inside strings, and every export statement starts a line anyway.
const stripComments = (src) => src.replace(/^\s*(?:\/\/|\/\*|\*).*$/gm, "");

/** The export names a module's source declares, sorted. `export *` -> "*:<specifier>". */
export function parseExports(src) {
  const names = new Set();
  const s = stripComments(src);
  const decl =
    /^export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of s.matchAll(decl)) names.add(m[1]);
  for (const m of s.matchAll(/^export\s+(?:const|let|var)\s+\{([^}]*)\}\s*=/gm))
    for (const part of m[1].split(",")) {
      const local = part.split(":").pop().split("=")[0].trim();
      if (local) names.add(local);
    }
  if (/^export\s+default\b/m.test(s)) names.add("default");
  for (const m of s.matchAll(/^export\s*\{([^}]*)\}/gm))
    for (const part of m[1].split(",")) {
      const p = part.trim();
      if (!p) continue;
      const as = p.split(/\s+as\s+/);
      names.add(as[as.length - 1].trim());
    }
  for (const m of s.matchAll(/^export\s*\*\s*(?:as\s+([\w$]+)\s+)?from\s*["']([^"']+)["']/gm))
    names.add(m[1] ?? `*:${m[2]}`);
  return [...names].sort();
}

/** Problems of one pinned file: removed/renamed pins and additions. */
export function compareSurface(file, pinned, actual) {
  const have = new Set(actual);
  const want = new Set(pinned);
  const problems = [];
  for (const n of pinned)
    if (!have.has(n))
      problems.push(`${file}: pinned export "${n}" was removed or renamed — keep it (U11)`);
  for (const n of actual)
    if (!want.has(n))
      problems.push(
        `${file}: new export "${n}" added to a pinned module — export it from a new file (U11)`,
      );
  return problems;
}

test("parseExports reads every export form the pinned modules use", () => {
  const src = [
    "// export const commented = 1;",
    "/* export function blocked() {} */",
    "export function a() {}",
    "export async function b() {}",
    "export function* g() {}",
    "export const C = 1;",
    "export let e;",
    "export class F {}",
    "export const { h, i: j } = obj;",
    "export { k, l as m };",
    "export {\n  n,\n  o as p,\n} from './x.mjs';",
    "export * from './star.mjs';",
    "export * as ns from './ns.mjs';",
    "export default 1;",
    "  const notExported = 1;",
  ].join("\n");
  assert.deepEqual(
    parseExports(src),
    [
      "*:./star.mjs",
      "C",
      "F",
      "a",
      "b",
      "default",
      "e",
      "g",
      "h",
      "j",
      "m",
      "k",
      "n",
      "ns",
      "p",
    ].sort(),
  );
});

test("removing or renaming a pinned export fails and names it", () => {
  const p = compareSurface(
    "lib/actor.mjs",
    ["resolveActor", "ACTORS"],
    ["resolveActorV2", "ACTORS"],
  );
  assert.equal(p.length, 2);
  assert.match(p[0], /lib\/actor\.mjs: pinned export "resolveActor" was removed or renamed/);
});

test('adding an export to a pinned module fails with "export it from a new file"', () => {
  const p = compareSurface("ownership.mjs", ["a"], ["a", "matchRoleId"]);
  assert.deepEqual(p.length, 1);
  assert.match(p[0], /"matchRoleId" added to a pinned module — export it from a new file/);
});

test("a file added by the plan is exempt: only pinned files are checked", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — the pin list is harness-repo only");
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  for (const added of [
    ".playdreams/scripts/lib/roles.mjs",
    ".playdreams/scripts/lib/roles-fallback.mjs",
  ])
    assert.equal(Object.hasOwn(pins.modules, added), false, `${added} is a plan-added file`);
});

test("the MCP token-efficiency plan's modules are pinned: adding an export to one fails", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — the pin list is harness-repo only");
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  for (const file of [
    ".playdreams/scripts/tool-currency-alerts.mjs",
    ".playdreams/scripts/tool-currency.mjs",
    ".playdreams/scripts/preflight.mjs",
    ".playdreams/scripts/mcp-env-launch.mjs",
    ".playdreams/scripts/web-dev-server.mjs",
    ".playdreams/scripts/lib/tool-install.mjs",
    ".playdreams/scripts/lib/tool-install-pick.mjs",
    ".playdreams/scripts/lib/studio-inbox-context.mjs",
    ".playdreams/hooks/session-dispatch.mjs",
    ".playdreams/hooks/banner-fit.mjs",
    ".playdreams/scripts/playdreams-mcp/action-registry.mjs",
    ".playdreams/scripts/playdreams-mcp/actions-art-test.mjs",
    ".playdreams/scripts/playdreams-mcp/studio-ui-actions.mjs",
  ]) {
    assert.ok(Object.hasOwn(pins.modules, file), `${file} is pinned`);
    const actual = [...parseExports(readFileSync(join(REPO, file), "utf8")), "addedByPlan"];
    assert.match(compareSurface(file, pins.modules[file], actual).join("\n"), /"addedByPlan"/);
  }
});

test("EXPORT SURFACE: every pinned module keeps exactly its frozen exports", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — the pin list is harness-repo only");
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  const files = Object.keys(pins.modules);
  assert.ok(files.length >= 30, `expected the plan's module set, got ${files.length}`);
  const problems = [];
  for (const file of files) {
    const abs = join(REPO, file);
    if (!existsSync(abs)) {
      problems.push(`${file}: pinned module was deleted — keep it (U11)`);
      continue;
    }
    problems.push(
      ...compareSurface(file, pins.modules[file], parseExports(readFileSync(abs, "utf8"))),
    );
  }
  assert.deepEqual(problems, []);
});
