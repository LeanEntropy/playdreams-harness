// The behaviour of the four functions is covered in jen-generate.test.mjs, deliberately still
// importing sniffImageFormat/correctImagePath THROUGH jen-generate.mjs — that is the compat
// re-export's regression test.
//
// What is tested here is the reason the module was split out at all, and it is the part prose
// cannot hold: image-bytes.mjs must import nothing, and jen-fetch-web.mjs's import closure must be
// exactly three modules. Both are decidable from the source, so they are a test rather than a
// comment asking the next editor to remember.
//
// The scanner below is the load-bearing part, and it is itself tested (see the fixture tests at
// the bottom). A scanner that only understood `… from "x"` would be blind to a bare
// `import "./jen-generate.mjs";` — the whole stack would load again while every assertion here
// stayed green. So all three specifier forms are matched, and a fixture proves each is seen.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// The three ways an ES module can name another one. `[^'";]*?` spans newlines, because most of
// these imports are multi-line specifier lists; a newline-excluding class silently saw only the
// single-line ones. Ordered comments, not cleverness — each form is proven by a fixture below.
const PATTERNS = [
  // import x from "s" / import { a, b } from "s" / export { a } from "s" / export * from "s"
  /(?:^|\n)\s*(?:import|export)\b[^'";]*?\bfrom\s*["']([^"']+)["']/g,
  // import "s"  — side-effect only, no bindings, no `from`
  /(?:^|\n)\s*import\s*["']([^"']+)["']/g,
  // import("s") — dynamic
  /\bimport\s*\(\s*["']([^"']+)["']/g,
];

/** Every module specifier `src` names, in any of the three forms. */
function importSpecifiers(src) {
  const out = [];
  for (const re of PATTERNS) for (const m of src.matchAll(re)) out.push(m[1]);
  return out;
}

/** Transitive closure over RELATIVE specifiers. Bare ones (node: builtins, packages) are not
 *  followed — the claim under test is about which HARNESS modules load, not the whole runtime. */
function importGraph(entryAbs) {
  const seen = new Set();
  const queue = [resolve(entryAbs)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const spec of importSpecifiers(readFileSync(file, "utf8")))
      if (spec.startsWith(".")) queue.push(resolve(dirname(file), spec));
  }
  seen.delete(resolve(entryAbs));
  return [...seen].map((p) => relative(HERE, p).replaceAll("\\", "/")).sort();
}

test("image-bytes.mjs imports nothing at all", () => {
  const src = readFileSync(resolve(HERE, "image-bytes.mjs"), "utf8");
  assert.deepEqual(
    importSpecifiers(src),
    [],
    "the module exists so consumers can load pure functions cheaply; any import defeats that",
  );
});

test("jen-fetch-web.mjs's import closure is exactly the pinned set", () => {
  // Set equality, not a denylist. A denylist naming the modules this change removed
  // (jen-generate, cost-ledger, prompt-recipes, run-log, transparency, jen-config, jen-remove-bg,
  // png-codec) would stay green while some NEW dependency crept in and regrew the graph — and the
  // whole point of the split was the size of this closure. A new entry here should be a deliberate
  // decision that fails loudly first.
  assert.deepEqual(importGraph(resolve(HERE, "jen-fetch-web.mjs")), [
    // The art-registry provenance chain (imports record source/license at fetch time); builtins
    // only past it — game-dir resolvers come from lib/game-dir-config.mjs, not game-dir.mjs's CLI.
    // Provenance carry-over (plan 2026-11-18 Task 14, deliberate): a record made in a linked
    // checkout is copied to the home's harvest (art-provenance-*), which reads the checkout's census
    // (art-checkout-scan) and rewrites under the index lock (art-checkout-git-io); the fold moved
    // to art-registry-fold.
    "art-checkout-git-io.mjs",
    "art-checkout-labels.mjs",
    "art-checkout-scan.mjs",
    // The memoised file sha (a06f4d46, deliberate): the checkout census hashes through it so a
    // Gallery route never re-reads a clip; node builtins only.
    "art-file-sha.mjs",
    "art-gen-paths.mjs",
    // Git path facts (plan 2026-12-13 gallery flood fix 1/4, deliberate): ONE git status per scan
    // answers ignored/untracked for the census and registry media; imports only modules in this
    // set (art-registry, art-scan-policy, lib/env-child).
    "art-git-paths.mjs",
    "art-provenance-adopt.mjs",
    "art-provenance-harvest.mjs",
    // Refs that travel with the project (plan 2026-11-20 §6.9 P1/P1b, deliberate): a record's
    // reference bytes are written to the committed refs/ store, or recorded as a pointer to a
    // committed project file (art-ref-pointer, git through lib/env-child.mjs), and harvested
    // copies fill the home's blobs/ cache. Both import only modules already in this set.
    "art-ref-pointer.mjs",
    "art-refs.mjs",
    "art-registry-fold.mjs",
    "art-registry-media.mjs",
    "art-registry-record-build.mjs",
    "art-registry-record.mjs",
    "art-registry-scan-cache.mjs",
    "art-registry.mjs",
    // The one scan/Gallery exclusion policy (spec 2026-11-21 §3-4, deliberate): the scan cache and
    // registry media classify locations through it; node:crypto only.
    "art-scan-policy.mjs",
    // The Screenshots chip rule (owner request 2026-12-16, 94353e88, deliberate): registry media
    // classify screenshot trees through it; pure, imports only art-scan-policy (already in this set).
    "art-screenshot-tree.mjs",
    // The served-dir In Game rule (plan 2026-12-13 gallery flood fix 2, deliberate): registry media
    // decide In Game for web/Unity by folder; imports nothing.
    "art-served-dirs.mjs",
    // The write-root resolver (plan 2026-11-18 Task 10, deliberate): every fetched file lands in the
    // cwd's checkout only. It needs checkout discovery (lib/art-project.mjs, which spawns
    // `git worktree list` through lib/env-child.mjs and its env/ceiling/cmd helpers), the art-gen
    // --out rule (art-gen-paths.mjs) and the checkout label for its refusals.
    "art-write-root.mjs",
    "image-bytes.mjs",
    "jen-import-presets.mjs",
    "lib/art-project.mjs",
    // The dev-repo probe the art scope reads (builtins only): the harness repo registers docs/ only.
    "lib/dev-repo.mjs",
    "lib/env-child.mjs",
    "lib/env-keys.mjs",
    "lib/env-worktree.mjs",
    "lib/game-dir-config.mjs",
    "lib/git-ceiling.mjs",
    // The sidecar repair behind `jen-import-presets --repair`: node builtins only.
    "lib/import-sidecar.mjs",
    "lib/memory-lock.mjs",
    // The script-run telemetry stamp: imports node builtins only, and loads the telemetry graph
    // solely when jen-fetch-web is itself the process entry.
    "lib/script-run.mjs",
    "lib/win-cmd.mjs",
    "paths.mjs",
    "sprite-studio-ids.mjs",
    "sprite-studio-lock.mjs",
  ]);
});

// --- the scanner's own tests: a blind scanner would make every assertion above vacuous ---

function fixture(files) {
  const dir = makeTempDir("image-bytes-graph-");
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body, "utf8");
  return dir;
}

test("the scanner sees all three import forms, not just `from` ones", () => {
  const src = [
    'import { a } from "./from-named.mjs";',
    'import "./side-effect.mjs";',
    'const x = await import("./dynamic.mjs");',
    'export * from "./reexport-star.mjs";',
    'export { b } from "./reexport-named.mjs";',
    "import {\n  c,\n  d,\n} from './multiline.mjs';",
  ].join("\n");
  assert.deepEqual(importSpecifiers(src).sort(), [
    "./dynamic.mjs",
    "./from-named.mjs",
    "./multiline.mjs",
    "./reexport-named.mjs",
    "./reexport-star.mjs",
    "./side-effect.mjs",
  ]);
});

test("importGraph follows a bare side-effect import", () => {
  // The exact undo this test suite exists to catch: someone drops the named import and reaches for
  // `import "./jen-generate.mjs";` instead. The closure must still grow.
  const dir = fixture({
    "entry.mjs": 'import "./heavy.mjs";\n',
    "heavy.mjs": 'import { x } from "./deep.mjs";\nexport const y = x;\n',
    "deep.mjs": "export const x = 1;\n",
  });
  try {
    const graph = importGraph(join(dir, "entry.mjs")).map((p) => p.split("/").pop());
    assert.deepEqual(graph.sort(), ["deep.mjs", "heavy.mjs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
