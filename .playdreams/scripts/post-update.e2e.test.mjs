// @policy-exempt: updater end-to-end test, slow; the full suite runs it
// END TO END, real processes, no network: an ALREADY-RELEASED updater (v1.185.0 / v1.174.0, read
// from this repo's history) updates a project to a source whose POST_STEPS gained a step. Those
// updaters run their OWN in-memory post-steps — v1.174 only `migrate-layout.mjs --apply`, v1.185 a
// POST_STEPS list without the new step — so the step runs only because the NEWLY INSTALLED
// migrate-layout.mjs chains the installed post-update.mjs. Skipped where the history is absent (a
// game project's installed copy of this test).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";

const REPO = repoRoot(import.meta.url);
const SCRIPTS = ".playdreams/scripts";
const OLD = { "v1.185.0": "96b51d07", "v1.174.0": "9391ffbd" };
const MARKER = ".playdreams/var/state/e2e-marker";
const STAMP = ".playdreams/var/state/post-steps.json";

const git = (cwd, args, opts = {}) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    ...opts,
  }).trim();

function fullSha(rev) {
  try {
    return git(REPO, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  } catch {
    return null;
  }
}

// `<commit>:.playdreams/{scripts,hooks}` written into `dir` through a throwaway index — the repo's
// own index and work tree are never touched, and no tar is needed.
function exportTree(commit, dir) {
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, ".e2e-index") };
  for (const sub of [SCRIPTS, ".playdreams/hooks"])
    git(REPO, ["read-tree", `--prefix=${sub}/`, `${commit}:${sub}`], { env });
  git(REPO, ["--work-tree", dir, "checkout-index", "-a"], { env });
}

// Every relative module reachable from `entries` (static, side-effect and dynamic imports).
function importClosure(base, entries) {
  const seen = new Set();
  const queue = entries.map((e) => `${SCRIPTS}/${e}`);
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel) || !existsSync(join(base, rel))) continue;
    seen.add(rel);
    if (!rel.endsWith(".mjs")) continue;
    for (const m of readFileSync(join(base, rel), "utf8").matchAll(re))
      queue.push(join(dirname(rel), m[1]).replaceAll("\\", "/"));
  }
  return [...seen].sort();
}

function copyAll(from, to, rels) {
  for (const rel of rels) {
    mkdirSync(dirname(join(to, rel)), { recursive: true });
    copyFileSync(join(from, rel), join(to, rel));
  }
}
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
function commitAll(root) {
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "fixture"]);
  return git(root, ["rev-parse", "HEAD"]);
}

// The NEW harness: this tree's post-update machinery, with one extra post-step writing MARKER and a
// network-free stand-in for the pd-gdk and playdreams-mcp migrations. Its manifest lists only what the run needs.
function makeSource() {
  const src = makeTempDir("e2e-source-");
  const rels = importClosure(REPO, [
    "post-update.mjs",
    "migrate-layout.mjs",
    "install-into.mjs",
    "mcp-build.mjs",
    "mcp-resolve.mjs", // a post-step (the .mcp.json auto-adopt)
    "projection-build.mjs", // the last step (REPROJECT)
    "lib/update-post-steps.mjs",
  ]);
  copyAll(REPO, src, rels);
  const libRel = `${SCRIPTS}/lib/update-post-steps.mjs`;
  const lib = readFileSync(join(src, libRel), "utf8");
  const gdk = '[".playdreams/scripts/migrations/pd-gdk.mjs"],';
  assert.ok(lib.includes(gdk), "POST_STEPS still lists the pd-gdk migration");
  put(src, libRel, lib.replace(gdk, `${gdk}\n  [".playdreams/scripts/e2e-step.mjs"],`));
  put(
    src,
    `${SCRIPTS}/e2e-step.mjs`,
    `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync(".playdreams/var/state", { recursive: true });\nwriteFileSync("${MARKER}", "ran\\n");\n`,
  );
  const stubs = [
    `${SCRIPTS}/migrations/pd-gdk.mjs`,
    `${SCRIPTS}/migrations/playdreams-mcp.mjs`,
    `${SCRIPTS}/migrations/release-ledger.mjs`,
    `${SCRIPTS}/migrations/gds-stories.mjs`,
    `${SCRIPTS}/migrations/ios-workflow-notice.mjs`,
  ];
  for (const s of stubs) put(src, s, "// e2e stand-in: no probe, no network\n");
  const files = [...rels, `${SCRIPTS}/e2e-step.mjs`, ...stubs];
  put(
    src,
    ".playdreams/template-manifest.json",
    JSON.stringify({ templateVersion: "9.9.9", managed: { files } }, null, 2),
  );
  return { src, head: commitAll(src) };
}

// A project still on the OLD release: that release's updater and everything it imports.
function makeProject(version, sha) {
  const stage = makeTempDir("e2e-old-");
  exportTree(sha, stage);
  const project = makeTempDir("e2e-project-");
  copyAll(stage, project, importClosure(stage, ["update-harness.mjs"]));
  put(project, ".gitignore", ".playdreams/var/\n");
  put(project, ".playdreams/template-manifest.json", JSON.stringify({ managed: { files: [] } }));
  put(
    project,
    ".playdreams/harness-version.json",
    JSON.stringify({ version: version.slice(1), commit: sha }),
  );
  commitAll(project);
  return project;
}

for (const [version, rev] of Object.entries(OLD)) {
  const sha = fullSha(rev);
  test(`the ${version} updater runs a post-step that only the NEW release added`, {
    skip: sha ? false : `${version} (${rev}) is not in this repo's history`,
    timeout: 180_000,
  }, () => {
    const { src, head } = makeSource();
    const project = makeProject(version, sha);
    const r = spawnSync(
      process.execPath,
      [`${SCRIPTS}/update-harness.mjs`, `--source=${src}`, "--force"],
      {
        windowsHide: true,
        cwd: project,
        encoding: "utf8",
        timeout: 170_000,
        env: { ...spawnEnvForTests(), HARNESS_TELEMETRY: "0", HARNESS_TELEMETRY_AUTOSEND: "false" },
      },
    );
    const log = `status ${r.status}\n${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, log);
    const installed = JSON.parse(
      readFileSync(join(project, ".playdreams/harness-version.json"), "utf8"),
    );
    assert.equal(installed.commit, head, log);
    assert.ok(existsSync(join(project, MARKER)), `the new post-step never ran\n${log}`);
    const stamp = JSON.parse(readFileSync(join(project, STAMP), "utf8"));
    assert.equal(stamp.commit, head, log);
    assert.equal(stamp.version, "9.9.9");
    assert.equal(stamp.ok, true, log);
  });
}
