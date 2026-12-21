// @policy-test
// THE ROLE-LITERAL RATCHET (agent base/role-layer plan section 8, Task 2.6): role lists derive from
// the registry (lib/roles.mjs), so a non-test module under .playdreams/{scripts,hooks} may not name
// two or more persona ids in one string-literal list or map, or in a regex alternation, and may not
// parse an identity by splitting on the role-name separators — outside the frozen ALLOWLIST below.
// The allowlist only shrinks: an entry that no longer hits must be removed. Comment lines are not
// scanned (prose may name the personas).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { personaIds } from "./lib/roles.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
// HARNESS-REPO-ONLY (harness-dev/ marker), like export-surface.test.mjs: a game project may customize
// these modules, and the allowlist describes this repo.
const isHarnessRepo = existsSync(join(ROOT, "harness-dev"));
const SCAN = [".playdreams/scripts", ".playdreams/hooks"];
const SKIP = new Set(["node_modules", "dist"]);

// file -> why it may keep its literals. Only shrinks.
export const ALLOWLIST = {
  ".playdreams/scripts/lib/roles.mjs": "the one identity parser (matchRoleId) splits on separators",
  ".playdreams/scripts/lib/roles-fallback.mjs": "the shipped registry as a literal (plan U5)",
  ".playdreams/scripts/lesson-routes.mjs":
    "GAP_ROLE_BY_SERVER is an explicit content heuristic (plan section 8); the contract checks its values",
  ".playdreams/scripts/telemetry-report.mjs":
    "the first-pass report is scoped to the two gate-owning personas and their model roles",
  ".playdreams/scripts/web-playtest-publish.mjs":
    "usage names the web track's agents, an explicit selection (engines/web/track.json)",
};

const stripComments = (src) =>
  src.replace(/^\s*(?:\/\/|\/\*|\*).*$/gm, "").replace(/\s\/\/.*$/gm, "");

/** The kinds of role literal `src` contains, for persona ids `ids`. */
export function roleLiteralHits(src, ids = personaIds()) {
  const s = stripComments(src);
  const alt = ids.join("|");
  const hits = [];
  const quoted = new RegExp(`["'\`](${alt})["'\`]|\\b(${alt})\\s*:`, "g");
  for (const span of s.match(/\[[^[\]]*\]|\{[^{}]*\}/g) ?? []) {
    const named = new Set([...span.matchAll(quoted)].map((m) => m[1] ?? m[2]));
    if (named.size >= 2) {
      hits.push("literal-list");
      break;
    }
  }
  if (new RegExp(`\\b(?:${alt})\\|(?:${alt})\\b`).test(s)) hits.push("alternation");
  // A character class of separators only (`/[-_@.]/`): the shape of a name split into parts.
  if (/\/\[[-_@.\\]{3,}\]\//.test(s)) hits.push("separator-split");
  return hits;
}

function modules() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(p);
      } else if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs"))
        out.push(relative(ROOT, p).replaceAll("\\", "/"));
    }
  };
  for (const d of SCAN) walk(join(ROOT, d));
  return out.sort();
}

test("a two-persona literal list, a regex alternation or a separator split is a hit", () => {
  assert.deepEqual(roleLiteralHits('const A = ["civi", "jen"];'), ["literal-list"]);
  assert.deepEqual(roleLiteralHits('const N = { civi: "Civi", dani: "Dani" };'), ["literal-list"]);
  assert.deepEqual(roleLiteralHits("const R = /^dispatch:(civi|jen|dani)$/;"), ["alternation"]);
  assert.deepEqual(roleLiteralHits("const p = a.split(/[-_@.]/);"), ["separator-split"]);
  assert.deepEqual(roleLiteralHits('const one = "jen";\n// civi|jen in prose\n'), []);
  assert.deepEqual(roleLiteralHits("const ids = personaIds();"), []);
});

test("RATCHET: no module outside the frozen allowlist names two personas literally", (t) => {
  if (!isHarnessRepo) return t.skip("installed project: the allowlist is harness-repo only");
  const found = {};
  for (const rel of modules()) {
    const hits = roleLiteralHits(readFileSync(join(ROOT, rel), "utf8"));
    if (hits.length) found[rel] = hits;
  }
  const fresh = Object.keys(found).filter((f) => !Object.hasOwn(ALLOWLIST, f));
  assert.deepEqual(
    fresh.map((f) => `${f}: ${found[f].join(", ")} — derive it from lib/roles.mjs`),
    [],
  );
  const stale = Object.keys(ALLOWLIST).filter((f) => !Object.hasOwn(found, f));
  assert.deepEqual(
    stale,
    [],
    "allowlist entries that no longer hit: remove them (it only shrinks)",
  );
});
