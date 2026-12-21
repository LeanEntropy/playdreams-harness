// @policy-test skip: ^install delivers
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { install, SEED_IF_ABSENT } from "./install-into.mjs";
import { withManifestOverlay } from "./lib/manifest-overlay.mjs";
import { LOCAL_PREFIX, listCanonicalSkills } from "./lib/skills.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// SHIP-BOUNDARY GUARD. The harness installs into game projects via install-into
// (allowlist = template-manifest.json). An allowlist names WHICH paths ship but
// can't police what's INSIDE an allowlisted directory — so harness-development
// docs must live OUTSIDE the ship surface (in harness-dev/), and this test
// proves they never leak. Failure mode it prevents: dev docs inside .playdreams/
// riding a wholesale copy into a real project. (cookiecutter "generate + assert".)

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
// + the optional private overlay: add-on files ship from a checkout that carries them.
const manifest = withManifestOverlay(
  JSON.parse(readFileSync(join(REPO_ROOT, ".playdreams", "template-manifest.json"), "utf8")),
  REPO_ROOT,
);

// Paths that must NEVER ship into a game project (dev-surface only).
const DEV_PATTERNS = [
  /^harness-dev\//,
  /(^|\/)design\//,
  /(^|\/)_harness-dev\.md$/,
  /(^|\/)GETTING-STARTED\.md$/,
  /(^|\/)MEMORY\.md$/,
];
const isDev = (p) => DEV_PATTERNS.some((re) => re.test(p.replaceAll("\\", "/")));

test("the manifest allowlist names no dev-surface path", () => {
  const all = [...(manifest.managed.directories || []), ...(manifest.managed.files || [])];
  for (const p of all) {
    assert.ok(!isDev(p), `manifest must not ship a dev-only path: ${p}`);
  }
});

test("SHIP-COMPLETENESS: every runtime script + hook is in the manifest allowlist", () => {
  // The updater ships managed.directories wholesale + managed.files explicitly;
  // .playdreams/{scripts,hooks} are NOT wholesale-copied, so a runtime module
  // absent from managed.files silently fails to ship and a shipped file importing
  // it throws ERR_MODULE_NOT_FOUND in the project (the companion-archive / -registry
  // bug). This guard makes that omission a test failure: every non-test .mjs under
  // those two dirs must be shipped. A genuinely dev-only script belongs in
  // harness-dev/, never here.
  const shippedFiles = new Set((manifest.managed.files || []).map((p) => p.replaceAll("\\", "/")));
  const shippedDirs = (manifest.managed.directories || []).map(
    (d) => d.replaceAll("\\", "/").replace(/\/+$/, "") + "/",
  );
  const isShipped = (rel) => shippedFiles.has(rel) || shippedDirs.some((d) => rel.startsWith(d));
  const missing = [];
  // Recurse: a runtime module in a subdir (e.g. companion-assets/) is just as
  // load-bearing as a top-level one — a non-recursive readdir let one slip past
  // this very guard. Mirror the walk the engines/ test below uses.
  const walk = (dir, relBase) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist") continue; // never runtime source
      const rel = `${relBase}/${e.name}`;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
      if (!isShipped(rel)) missing.push(rel);
    }
  };
  for (const sub of [".playdreams/scripts", ".playdreams/hooks"]) {
    const abs = join(REPO_ROOT, sub);
    if (existsSync(abs)) walk(abs, sub);
  }
  assert.deepEqual(
    missing,
    [],
    `runtime modules missing from the manifest ship list (would ERR_MODULE_NOT_FOUND in a project): ${missing.join(", ")}`,
  );
});

test("MIXED-VERSION: no shipped module NAMED-imports from a project-owned (seed) module", () => {
  // A SEED_IF_ABSENT module is PROJECT-OWNED: seeded once, then never clobbered. An update can
  // therefore land a refreshed STOCK module beside a project's OLD/customized copy. A named
  // import of an export that copy lacks is a SyntaxError at LOAD time — not a soft failure — and
  // it takes down every importer transitively (the real case: claude-md-blocks.mjs named-importing
  // DEFAULT_REVIEW_TIER killed projection-build.mjs, and the projection-drift-gate Stop hook fails
  // OPEN on a crash → a gate silently stops gating). Namespace-import project-owned modules and
  // feature-detect (`router.X ?? fallback`), so a missing export degrades instead of detonating.
  const seedModules = [...SEED_IF_ABSENT].filter((p) => p.endsWith(".mjs"));
  const offenders = [];
  const walk = (dir, relBase) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      const rel = `${relBase}/${e.name}`;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      // *.test.mjs never ship (asserted by the guards above), so they cannot hit a stale router.
      if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
      const src = readFileSync(abs, "utf8");
      for (const seed of seedModules) {
        const base = seed.slice(seed.lastIndexOf("/") + 1);
        if (rel.endsWith(`/${base}`)) continue; // the seed itself
        // `import { a, b } from "…/<seed>"` — a namespace or default import is fine.
        const named = new RegExp(`import\\s*\\{[^}]*\\}\\s*from\\s*["'][^"']*${base}["']`);
        if (named.test(src)) offenders.push(`${rel} -> ${base}`);
      }
    }
  };
  for (const sub of [".playdreams/scripts", ".playdreams/hooks"]) {
    const abs = join(REPO_ROOT, sub);
    if (existsSync(abs)) walk(abs, sub);
  }
  assert.deepEqual(
    offenders,
    [],
    `shipped modules named-importing a project-owned seed (SyntaxError on a mixed-version project): ${offenders.join(", ")}`,
  );
});

test("SHIP-COMPLETENESS: every engines/ file ships (wholesale managed directory, not per-file drift)", () => {
  // engines/ used to be per-file enumerated in managed.files (~39 entries for godot+unity)
  // with NO completeness guard — a new engine file (this is exactly how the web lane's
  // files would have silently under-shipped) could land on disk and never reach a project.
  // It is now a wholesale managed directory (managed.directories); this guard proves every
  // real file under .playdreams/engines/ resolves via isShipped, and goes red again if
  // engines/ ever regresses to bare file-enumeration with a gap. Unit tests (*.test.mjs)
  // are structurally excluded by isExcludedPath (see install-into.mjs) and skipped here too.
  const shippedFiles = new Set((manifest.managed.files || []).map((p) => p.replaceAll("\\", "/")));
  const shippedDirs = (manifest.managed.directories || []).map(
    (d) => d.replaceAll("\\", "/").replace(/\/+$/, "") + "/",
  );
  const isShipped = (rel) => shippedFiles.has(rel) || shippedDirs.some((d) => rel.startsWith(d));
  const root = join(REPO_ROOT, ".playdreams", "engines");
  const missing = [];
  const walk = (dir, relBase) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${relBase}/${e.name}`;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (e.name.endsWith(".test.mjs")) continue; // never shipped, by design
      if (!isShipped(rel)) missing.push(rel);
    }
  };
  if (existsSync(root)) walk(root, ".playdreams/engines");
  assert.deepEqual(
    missing,
    [],
    `engine files missing from the manifest ship list (silent under-ship risk): ${missing.join(", ")}`,
  );
});

// FILE-LISTED SHIP SURFACES. A directory whose contents reach a project only because each file is
// named individually in managed.files — as opposed to a wholesale managed.directories entry, where
// membership is automatic. Nothing forces an author who adds a file here to also register it, so an
// omission is SILENT: the doc/schema/preset exists in the harness repo, every pointer at it in the
// doctrine and skills resolves fine here, and the file is simply absent in a real game project.
// That is not hypothetical — six agent-extensions deep-dives (_easing-functions, _telemetry,
// _web-art-sourcing, the three _prompting-* recipes) were NEVER registered, and the whole
// economy-kb/ (the composer's source-of-truth data, loaded at runtime by economy-compose /
// economy-preset / economy-review) never shipped at all. This table makes membership decidable in
// code: a new file under any of these directories is a red test, not a broken consumer project.
//
// A surface is only listed here when EVERY matching file on disk is meant to ship. Genuinely
// dev-only material belongs in harness-dev/, never inside a ship surface.
const FILE_LISTED_SURFACES = [
  { dir: ".playdreams/agent-extensions", ext: [".md"] },
  { dir: ".playdreams/ui-schemas", ext: [".json"] },
  { dir: ".playdreams/engine-maps", ext: [".json"] },
  { dir: ".playdreams/store-specs", ext: [".json"] },
  { dir: ".playdreams/economy-presets", ext: [".json"] },
  { dir: ".playdreams/economy-kb", ext: [".json"] },
  { dir: ".playdreams/procedures", ext: [".md"] },
  // field knowledge, selected at dispatch time, + index.json (the hashes selection checks them against)
  { dir: ".playdreams/knowledge", ext: [".jsonl", ".json"] },
];

test("SHIP-COMPLETENESS: every file in a FILE-LISTED ship surface reaches a project", () => {
  const shippedFiles = new Set((manifest.managed.files || []).map((p) => p.replaceAll("\\", "/")));
  const shippedDirs = (manifest.managed.directories || []).map(
    (d) => d.replaceAll("\\", "/").replace(/\/+$/, "") + "/",
  );
  const isShipped = (rel) => shippedFiles.has(rel) || shippedDirs.some((d) => rel.startsWith(d));
  const missing = [];
  // Recursive: economy-kb/ nests genres/ + features/, and a flat readdir would miss every one.
  const walk = (abs, rel, exts) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const childRel = `${rel}/${e.name}`;
      const childAbs = join(abs, e.name);
      if (e.isDirectory()) {
        walk(childAbs, childRel, exts);
        continue;
      }
      if (!exts.some((x) => e.name.endsWith(x))) continue;
      if (!isShipped(childRel)) missing.push(childRel);
    }
  };
  for (const { dir, ext } of FILE_LISTED_SURFACES) {
    const abs = join(REPO_ROOT, dir);
    if (!existsSync(abs)) continue;
    walk(abs, dir, ext);
  }
  assert.deepEqual(
    missing,
    [],
    `files in a FILE-LISTED ship surface missing from the manifest allowlist (they exist here but NOT in a game project, so every doctrine/skill pointer at them dangles): ${missing.join(", ")}`,
  );
});

test("a dry-run install copies nothing dev-only (generate-and-assert)", () => {
  const tmp = makeTempDir("ship-boundary-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    assert.ok(report.copied.length > 0, "sanity: install copies the framework");
    for (const rel of report.copied) {
      assert.ok(!isDev(rel), `install would LEAK a dev-only path into a project: ${rel}`);
    }
    assert.ok(
      !report.copied.some((r) => r.replaceAll("\\", "/").startsWith("harness-dev/")),
      "harness-dev/ must never ship",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("no shipped file's CONTENT references a dev-only harness-dev/ path (leak-class guard)", () => {
  // An allowlist proves no dev PATH ships; this proves no shipped file mentions
  // harness-dev/ either — a dangling pointer in a game project where it doesn't
  // exist (the leak the user flagged). inHarnessRepo() uses the literal
  // "harness-dev" WITHOUT a slash, so it is not matched here.
  const tmp = makeTempDir("ship-content-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: true,
      dryRun: true,
    });
    const TEXT = /\.(mjs|md|json|gd|tscn|tres|cfg|css|js|txt|ya?ml|example|svg|gitignore)$/i;
    // Test files reference harness-dev/ as the guarded pattern (fixtures), and the
    // manifest changelog is a historical record — neither is a navigable pointer.
    const SKIP = (rel) =>
      /\.test\.mjs$/.test(rel) ||
      rel.replaceAll("\\", "/") === ".playdreams/template-manifest.json";
    const offenders = [];
    for (const rel of report.copied) {
      if (!TEXT.test(rel) || SKIP(rel)) continue;
      let content;
      try {
        content = readFileSync(join(REPO_ROOT, rel), "utf8");
      } catch {
        continue;
      }
      if (content.includes("harness-dev/")) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `shipped files must not reference harness-dev/ (it doesn't exist in a game project): ${offenders.join(", ")}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install delivers the UI-template feature files (resolver, schemas, engine map)", () => {
  const tmp = makeTempDir("ui-ship-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    const copied = new Set(report.copied.map((r) => r.replaceAll("\\", "/")));
    for (const f of [
      ".playdreams/scripts/ui-resolve.mjs",
      ".playdreams/ui-schemas/ui-tokens-schema.json",
      ".playdreams/ui-schemas/ui-template-schema.json",
      ".playdreams/ui-schemas/ui-instance-schema.json",
      ".playdreams/engine-maps/godot.json",
    ])
      assert.ok(copied.has(f), `install must deliver ${f} to a project`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install delivers the store-deploy feature (script, specs, doc, skill)", () => {
  const tmp = makeTempDir("store-deploy-ship-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    const copied = new Set(report.copied.map((r) => r.replaceAll("\\", "/")));
    for (const f of [
      ".playdreams/scripts/store-deploy.mjs",
      ".playdreams/scripts/store-spec.mjs",
      ".playdreams/scripts/store-bundle.mjs",
      ".playdreams/store-specs/play.json",
      ".playdreams/store-specs/apple.json",
      ".playdreams/agent-extensions/_store-deployment.md",
      ".playdreams/skills/publish-to-mobile-store/SKILL.md",
    ])
      assert.ok(copied.has(f), `install must deliver ${f} to a project`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install delivers the growth measurement layer (engine, schemas, skill, knowledge pack)", () => {
  // agent-extensions/ is file-listed, not a managed directory, so the scripts/hooks and ui-schema
  // completeness guards above cannot see _growth-design.md — an unregistered knowledge pack would
  // silently not ship and every "see _growth-design.md" pointer in Dani's persona/skills would
  // dangle in a game project. Assert the whole feature reaches a project.
  const tmp = makeTempDir("growth-ship-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    const copied = new Set(report.copied.map((r) => r.replaceAll("\\", "/")));
    for (const f of [
      ".playdreams/scripts/growth-validate.mjs",
      ".playdreams/scripts/growth-join.mjs",
      ".playdreams/scripts/growth-review.mjs",
      ".playdreams/scripts/growth-readiness.mjs",
      ".playdreams/ui-schemas/growth-model-schema.json",
      ".playdreams/ui-schemas/growth-observations-schema.json",
      ".playdreams/agent-extensions/_growth-design.md",
      ".playdreams/agent-extensions/_growth-research.md",
      ".playdreams/agent-extensions/_growth-measurement.md",
      ".playdreams/agent-extensions/_metrics-pull.md",
      ".playdreams/scripts/growth-observe.mjs",
      ".playdreams/ui-schemas/ua-spend-schema.json",
      ".playdreams/agent-extensions/_retention-benchmarks.md",
      ".playdreams/agent-extensions/_retention-benchmarks-data.md",
      ".playdreams/skills/growth-model-generation/SKILL.md",
    ])
      assert.ok(copied.has(f), `install must deliver ${f} to a project`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install delivers the VFX orchestration system (schema, skill, both engine router docs)", () => {
  const tmp = makeTempDir("vfx-ship-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    const copied = new Set(report.copied.map((r) => r.replaceAll("\\", "/")));
    for (const f of [
      ".playdreams/ui-schemas/vfx-plan-schema.json",
      ".playdreams/skills/vfx-plan-generation/SKILL.md",
      ".playdreams/engines/godot/agent-extensions/_godot-vfx-effects.md",
      ".playdreams/engines/unity/agent-extensions/_unity-vfx-effects.md",
    ])
      assert.ok(copied.has(f), `install must deliver ${f} to a project`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install delivers the Unity mcp-wrap accelerator (runtime + C# templates, minus unit tests)", () => {
  // engines/unity/mcp-wrap/ is file-listed (like the rest of engines/unity), NOT a managed
  // directory, so the scripts/hooks completeness guard above can't see it. Assert the runtime
  // modules + owned C# templates ship (a missing one ERR_MODULE_NOT_FOUNDs in a project or breaks
  // the reflection contract), and that the *.test.mjs unit tests do NOT ship (dev surface only).
  const tmp = makeTempDir("mcpwrap-ship-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    const copied = new Set(report.copied.map((r) => r.replaceAll("\\", "/")));
    const base = ".playdreams/engines/unity/mcp-wrap";
    for (const f of [
      `${base}/client.mjs`,
      `${base}/batch.mjs`,
      `${base}/gate.mjs`,
      `${base}/cli.mjs`,
      `${base}/install.mjs`,
      `${base}/setup.mjs`,
      `${base}/verify.mjs`,
      `${base}/templates/Editor/McpBatch.cs`,
      `${base}/templates/Editor/McpAssetBatch.cs`,
      `${base}/templates/Editor/PlayDreams.MCP.Editor.asmdef`,
    ])
      assert.ok(copied.has(f), `install must deliver ${f} to a project`);
    const leakedTests = [...copied].filter((r) => r.startsWith(base) && r.endsWith(".test.mjs"));
    assert.deepEqual(
      leakedTests,
      [],
      `mcp-wrap unit tests must not ship: ${leakedTests.join(", ")}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// FIXTURE-DEPENDENCE: a shipped test whose fixtures do not ship cannot run, and a test that cannot
// run reads as coverage while never executing — the vacuous-pass family, at the ship boundary.
//
// The manifest ships 212 `.test.mjs` files and ZERO fixture-tree entries. Nine more tests read
// a fixture off disk, so in an installed project they either throw or (worse) skip quietly. The
// invariant is symmetrical: EITHER the fixtures ship WITH the test, OR the test does not ship.
//
// WHICH SIDE THIS REPO TAKES, AND WHY: the fixture tree is currently held OUT of the ship surface
// pending a privacy scrub (`harness-dev/plans/privacy-scrub-ship-surface.md`) — those fixtures carry
// real identifying data. So the invariant is satisfied by keeping the fixture-dependent tests
// out of `managed.files`, not by shipping the fixtures. When the scrub lands, ship the fixtures and
// the tests together and this assertion keeps holding without being touched.
//
// THE TOKEN IS BUILT FROM PARTS, NEVER WRITTEN AS A LITERAL. A scanner that greps for a string it
// contains reports itself — this file failed exactly that way on its first run. Same convention as
// `vacuity-lint.test.mjs`, which builds its fixtures from string arrays for the same reason.
const FIXTURE_DIR = `__${"fixtures"}__`;
const FIXTURE_REF = new RegExp(`${FIXTURE_DIR}[^"'\`)\\s,]*`, "g");

test("SHIP-BOUNDARY: no shipped test depends on a fixture tree that does not ship", () => {
  const shippedFiles = new Set((manifest.managed.files || []).map((p) => p.replaceAll("\\", "/")));
  const shippedDirs = (manifest.managed.directories || []).map(
    (d) => d.replaceAll("\\", "/").replace(/\/+$/, "") + "/",
  );
  const isShipped = (rel) => shippedFiles.has(rel) || shippedDirs.some((d) => rel.startsWith(d));
  const offenders = [];
  for (const rel of [...shippedFiles].filter((p) => p.endsWith(".test.mjs"))) {
    const abs = join(REPO_ROOT, rel);
    if (!existsSync(abs)) continue; // covered by the allowlist guards above
    const src = readFileSync(abs, "utf8");
    FIXTURE_REF.lastIndex = 0;
    const refs = [...new Set(src.match(FIXTURE_REF) || [])];
    if (!refs.length) continue;
    // The reference may be interpolated (a fixture dir then an interpolated basename), so the unit is
    // the fixture DIRECTORY the reference names, not the exact file.
    const dirs = [...new Set(refs.map((r) => r.split("/").slice(0, 2).join("/")))];
    const unshipped = dirs.filter((d) => !isShipped(`${dirname(rel)}/${d}`) && !isShipped(d));
    if (unshipped.length) offenders.push(`${rel} -> ${unshipped.join(", ")}`);
  }
  assert.deepEqual(
    offenders,
    [],
    "these tests ship but their fixtures do not, so they cannot run in an installed project and their " +
      "coverage is imaginary. Either add the fixture tree to managed.directories (blocked on the privacy " +
      "scrub) or remove the test from managed.files:\n  " +
      offenders.join("\n  "),
  );
});

test("SHIP-BOUNDARY: the fixture-dependent tests are the ones held out, and they still exist", () => {
  // The invariant above is satisfied by ABSENCE, and an absence is easy to satisfy by accident (a
  // renamed file, a deleted test). This pins WHICH tests are excluded, so the exclusion stays a
  // decision rather than a coincidence. Remove a name here only when its fixtures start shipping.
  const HELD_OUT = [
    ".playdreams/scripts/emit-web.test.mjs",
    ".playdreams/scripts/playable-worktree.test.mjs",
    ".playdreams/scripts/reference-corpus.test.mjs",
    ".playdreams/scripts/reference-measurements.test.mjs",
    ".playdreams/scripts/reference-provenance.test.mjs",
    ".playdreams/scripts/reference-spans.test.mjs",
    ".playdreams/scripts/scope-state-clips.test.mjs",
    ".playdreams/scripts/verify-manifest.test.mjs",
    ".playdreams/scripts/work-priority.test.mjs",
  ];
  const shipped = new Set((manifest.managed.files || []).map((p) => p.replaceAll("\\", "/")));
  for (const t of HELD_OUT) {
    assert.ok(existsSync(join(REPO_ROOT, t)), `${t} is gone — drop it from HELD_OUT`);
    assert.ok(
      readFileSync(join(REPO_ROOT, t), "utf8").includes(FIXTURE_DIR),
      `${t} no longer reads a fixture — it may ship again`,
    );
    assert.ok(
      !shipped.has(t),
      `${t} reads a fixture that does not ship, so it must not be in managed.files`,
    );
  }
});

test("in the harness repo, dev docs are relocated to harness-dev/ (skipped once shipped)", () => {
  // Only meaningful in the harness source; a shipped project correctly has no harness-dev/.
  if (!existsSync(join(REPO_ROOT, "harness-dev"))) return;
  assert.ok(
    readFileSync(join(REPO_ROOT, "harness-dev", "README.md"), "utf8").length > 0,
    "harness-dev/README.md present",
  );
  assert.ok(
    readFileSync(join(REPO_ROOT, "harness-dev", "_harness-dev.md"), "utf8").length > 0,
    "_harness-dev.md relocated here",
  );
});

test("no shipped skill dir name starts with local- (that prefix is a project's own skill)", () => {
  const shipped = listCanonicalSkills(REPO_ROOT).filter((s) => !s.local);
  assert.ok(shipped.length > 0);
  const offenders = shipped.filter((s) => s.name.startsWith(LOCAL_PREFIX)).map((s) => s.dir);
  assert.deepEqual(offenders, []);
});
