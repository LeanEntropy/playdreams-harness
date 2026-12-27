// @policy-test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isEntrypoint } from "./entrypoint.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const HOOKS_DIR = join(HERE, "..", "hooks");

function scratch() {
  const base = join(REPO_ROOT, ".tmp");
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, "entrypoint-"));
}

test("same path is the entrypoint", () => {
  const self = fileURLToPath(import.meta.url);
  assert.equal(isEntrypoint(import.meta.url, self), true);
});

test("a different path is not the entrypoint", () => {
  assert.equal(isEntrypoint(import.meta.url, join(HERE, "entrypoint.mjs")), false);
});

test("a missing entry is never the entrypoint", () => {
  assert.equal(isEntrypoint(import.meta.url, null), false);
  assert.equal(isEntrypoint(import.meta.url, ""), false);
});

test("a nonexistent file falls back to comparing resolved literal paths, never throws", () => {
  const ghost = join(HERE, "no-such-file.mjs");
  assert.equal(isEntrypoint(pathToFileURL(ghost).href, ghost), true);
  assert.equal(isEntrypoint(pathToFileURL(ghost).href, join(HERE, "other.mjs")), false);
  assert.equal(isEntrypoint("not a url", ghost), false);
});

test("on win32 the compare ignores case", () => {
  const ghost = join(HERE, "No-Such-File.mjs");
  assert.equal(isEntrypoint(pathToFileURL(ghost).href, ghost.toLowerCase(), "win32"), true);
});

test("a launch through a symlinked path is still the entrypoint", (t) => {
  const dir = scratch();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const realDir = join(dir, "real");
  mkdirSync(realDir);
  const file = join(realDir, "hook.mjs");
  writeFileSync(file, "export {};\n");
  const linkDir = join(dir, "link");
  try {
    symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");
  } catch (err) {
    return t.skip(`symlink creation not permitted here: ${err.code}`);
  }
  // Node reports the main module at its realpath; argv[1] keeps the symlinked literal path.
  assert.equal(isEntrypoint(pathToFileURL(file).href, join(linkDir, "hook.mjs")), true);
});

// Hook modules that are imported, never launched: they must not run anything at top level.
// Add to this list consciously, never by omission.
const LIBRARY_ONLY = new Set([
  "art-actor-gate.mjs",
  "art-bypass-gate.mjs",
  "art-record-guard.mjs",
  "art-registry-gate.mjs",
  "art-verdict-gate.mjs",
  "attempt-verdict-guard.mjs",
  "banner-fit.mjs",
  "budget-guard.mjs",
  "changed-scripts-check.mjs",
  "codex-exec-analyze.mjs",
  "codex-exec-node.mjs",
  "codex-exec-quote.mjs",
  "codex-exec-scan.mjs",
  "codex-exec-words.mjs",
  "contract-guard.mjs",
  "commit-advisory.mjs",
  "concise-directive-gate.mjs",
  "dispatch-tool-checks.mjs",
  "studio-listener-gate.mjs",
  "domain-routing-advisory.mjs",
  "export-presets-check.mjs",
  "feature-contract-gate.mjs",
  "feature-dispatch-gate.mjs",
  "footage-remedy.mjs",
  "handback-gate.mjs",
  "hook-coherence.mjs",
  "hook-io.mjs",
  "implementer-brief.mjs",
  "main-session-skill-gate.mjs",
  "memory-replay-gate.mjs",
  "model-directive.mjs",
  "model-routing-gate.mjs",
  "ownership-grant-message.mjs",
  "pretool-mcp-checks.mjs",
  "pretool-shell-checks.mjs",
  "pretool-write-checks.mjs",
  "ps-encoding-advisory.mjs",
  "reference-completion-gate.mjs",
  "release-guard.mjs",
  "self-unlock-guard.mjs",
  "session-banner.mjs",
  "session-repo-checks.mjs",
  "skill-draft-gate.mjs",
  "studio-rewake-lock.mjs",
  "studio-rewake-wait.mjs",
  "studio-secret-gate.mjs",
  "summary-extractive.mjs",
  "summary-provenance.mjs",
  "transcript-anchors.mjs",
  "transcript-extract.mjs",
  "transcript-locate.mjs",
  "web-rule-detectors.mjs",
]);

const hookFiles = () =>
  readdirSync(HOOKS_DIR).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"));
const readHook = (f) => readFileSync(join(HOOKS_DIR, f), "utf8");

/** Lines that compare `import.meta.url` to anything — every hand-rolled entry guard does. */
export function naiveGuards(src) {
  const url = /import\.meta\.url/;
  const cmp = /[!=]==?/;
  return src.split(/\r?\n/).filter((line) => url.test(line) && cmp.test(line));
}

/** A top-level statement that executes (not a declaration, import or export). */
const TOP_LEVEL_RUN = /^(?:await |if \(|main\(|run\(|process\.|void |\(async)/m;

test("naiveGuards catches every compare form", () => {
  for (const src of [
    "if (import.meta.url === pathToFileURL(entry).href) {}",
    "if (pathToFileURL(process.argv[1]).href == import.meta.url) {}",
    "if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();",
    "if (new URL(import.meta.url).href !== u) {}",
  ]) {
    assert.equal(naiveGuards(src).length, 1, src);
  }
  assert.equal(naiveGuards("if (isEntrypoint(import.meta.url)) {}").length, 0);
});

test("REGRESSION: no hook decides its entrypoint with a naive import.meta.url compare", () => {
  const offenders = hookFiles().filter((f) => naiveGuards(readHook(f)).length);
  assert.deepEqual(
    offenders,
    [],
    "use isEntrypoint(import.meta.url) from ../scripts/entrypoint.mjs",
  );
});

// Puts a project back after a cut-off update, when any other harness file may be the wrong version. So it
// imports Node built-ins only and compares real paths itself.
const OWN_GUARD = "update-recover.mjs";

test("the hook with its own guard imports built-ins only and runs through a linked folder", () => {
  const imports = [...readHook(OWN_GUARD).matchAll(/^import .* from "([^"]+)";/gm)].map(
    (m) => m[1],
  );
  assert.ok(imports.length > 0 && imports.every((i) => i.startsWith("node:")), String(imports));
  const root = makeTempDir("own-guard-");
  mkdirSync(join(root, "real/.playdreams/hooks"), { recursive: true });
  copyFileSync(join(HOOKS_DIR, OWN_GUARD), join(root, "real/.playdreams/hooks", OWN_GUARD));
  symlinkSync(join(root, "real"), join(root, "link"), "junction");
  const script = join(root, "link/.playdreams/hooks", OWN_GUARD);
  const r = spawnSync(process.execPath, [script, "--undo"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.match(r.stdout, /no harness update to undo/);
});

test("every executable hook guards its entry with isEntrypoint", () => {
  const executable = hookFiles().filter((f) => !LIBRARY_ONLY.has(f) && f !== OWN_GUARD);
  assert.ok(executable.length > 10, "the hooks dir is enumerable (guard against a vacuous pass)");
  const unguarded = executable.filter((f) => {
    const src = readHook(f);
    return (
      !/import \{[^}]*\bisEntrypoint\b[^}]*\} from "\.\.\/scripts\/entrypoint\.mjs";/.test(src) ||
      !/\bif \(isEntrypoint\(import\.meta\.url[,)]/.test(src)
    );
  });
  assert.deepEqual(unguarded, [], "guard with: if (isEntrypoint(import.meta.url)) { ... }");
});

test("every hook settings.json launches directly is an executable (guarded) hook", () => {
  const settings = readFileSync(join(REPO_ROOT, ".claude", "settings.json"), "utf8");
  const wired = [...settings.matchAll(/\.playdreams\/hooks\/([\w-]+\.mjs)/g)].map((m) => m[1]);
  assert.ok(wired.length > 0, "settings.json wires hooks");
  assert.deepEqual(
    wired.filter((f) => LIBRARY_ONLY.has(f)),
    [],
  );
});

test("LIBRARY_ONLY hooks exist and run nothing at top level", () => {
  const present = new Set(hookFiles());
  assert.deepEqual(
    [...LIBRARY_ONLY].filter((f) => !present.has(f)),
    [],
    "stale allowlist entry",
  );
  const running = [...LIBRARY_ONLY].filter((f) => TOP_LEVEL_RUN.test(readHook(f)));
  assert.deepEqual(running, [], "a module that runs at top level is executable: guard it");
});
