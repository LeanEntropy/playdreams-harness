// Two field defects in the sidecar resolver. (1) Upstream ADDED a file at a path the project
// already owns: no merge base can exist, and the user must hear "name clash", not git's raw
// `fatal: path … exists on disk, but not in <sha>`. (2) Dependent sidecars land together: a new
// importer is not adopted while the dependency it imports from stays at the project's version.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent } from "./install-into.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { writeBaseRecord } from "./lib/install-base.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { runResolveSidecars } from "./resolve-sidecars.mjs";
import { gitOut } from "./resolve-sidecars-git.mjs";

const D = ".playdreams/scripts/sprite-studio-assets";
const GALLERY = `${D}/gallery.js`;
const ASSETS = `${D}/project-assets.js`;
const G1 = "export function gallery() {}\n";
const G2 = 'import { mountProjectAssets } from "./project-assets.js";\nexport const g = 2;\n';
const A2 = "export async function mountProjectAssets() {}\n";
const MINE = "export function provider() {}\n";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const gitInit = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "config", "commit.gpgsign", "false");
};
const commitAll = (dir, msg) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
  return git(dir, "rev-parse", "HEAD");
};
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const sink = () => {
  const chunks = [];
  return { out: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
};

// Upstream v1 ships gallery.js only; v2 rewrites it and ADDS project-assets.js. The project already
// had its own project-assets.js, so the update left both as sidecars (the held group).
function fixture({ assetsResolves = false } = {}) {
  const up = makeTempDir("rs-groups-up-");
  gitInit(up);
  put(up, GALLERY, G1);
  const c1 = commitAll(up, "v1");
  put(up, GALLERY, G2);
  put(up, ASSETS, A2);
  commitAll(up, "v2");
  const root = makeTempDir("rs-groups-proj-");
  gitInit(root);
  put(root, ".gitignore", ".playdreams/var/state/\n");
  put(root, ".playdreams/template-manifest.json", JSON.stringify({ templateVersion: "2" }));
  put(root, GALLERY, G1);
  put(root, ASSETS, assetsResolves ? A2.replace("{}", "{ }") : MINE);
  writeBaseRecord(root, {
    version: "1",
    commit: c1,
    files: { [GALLERY]: hashContent(G1) },
    blobs: new Map(),
  });
  put(
    root,
    ".playdreams/harness-version.json",
    JSON.stringify({ version: "2", previousVersion: "1", previousCommit: c1 }),
  );
  commitAll(root, "project");
  put(root, `${GALLERY}.harness-new`, G2);
  put(root, `${ASSETS}.harness-new`, A2);
  return { root, up };
}

test("gitOut never lets a failing probe's `fatal:` reach stderr", () => {
  const dir = makeTempDir("rs-groups-quiet-");
  gitInit(dir);
  put(dir, "a.txt", "a\n");
  commitAll(dir, "a");
  put(dir, "b.txt", "b\n");
  // stdio is piped: the error carries git's stderr, nothing is inherited by this process.
  assert.throws(
    () => gitOut(["show", "HEAD:b.txt"], dir),
    (e) => /exists on disk, but not in/.test(String(e.stderr)),
  );
});

test("a file upstream newly added at a path the project owns is a name clash, fail closed", () => {
  const { root, up } = fixture();
  const { out, text } = sink();
  const res = runResolveSidecars({ root, out, upstreamDir: up, homeDir: makeTempDir("rs-h-") });
  const by = Object.fromEntries(res.plan.entries.map((e) => [e.file, e]));
  assert.equal(by[ASSETS].verdict, "MERGE");
  assert.equal(by[ASSETS].auto, false, "still fails closed");
  assert.match(by[ASSETS].evidence, /upstream added a file at a path you already own/);
  assert.match(by[ASSETS].evidence, /name clash, not a merge/);
  assert.match(
    by[ASSETS].evidence,
    /--adopt \.playdreams\/scripts\/sprite-studio-assets\/project-assets\.js/,
  );
  assert.doesNotMatch(text(), /no merge base could be established.*project-assets/);
  assert.doesNotMatch(text(), /fatal:/);
});

test("the importer of a clashing dependency stays held, even though it alone would ADOPT", () => {
  const { root, up } = fixture();
  const { out } = sink();
  const res = runResolveSidecars({
    root,
    out,
    argv: ["--apply-safe"],
    upstreamDir: up,
    homeDir: makeTempDir("rs-h-"),
  });
  const by = Object.fromEntries(res.plan.entries.map((e) => [e.file, e]));
  assert.equal(by[GALLERY].auto, false);
  assert.match(by[GALLERY].evidence, /held with its dependency.*mountProjectAssets/);
  assert.equal(readFileSync(join(root, GALLERY), "utf8"), G1, "the old importer is untouched");
  assert.ok(res.plan.residue.includes(GALLERY) && res.plan.residue.includes(ASSETS));
});

test("when the dependency provides the import, the importer lands", () => {
  const { root, up } = fixture({ assetsResolves: true });
  const { out } = sink();
  runResolveSidecars({
    root,
    out,
    argv: ["--apply-safe"],
    upstreamDir: up,
    homeDir: makeTempDir("rs-h-"),
  });
  assert.equal(readFileSync(join(root, GALLERY), "utf8"), G2);
});

// The Godot bundle leads a lead-needs-members group and sits under dist/, which no walk enters.
function heldBundle(hookMine) {
  const BUNDLE = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";
  const HOOK = ".playdreams/hooks/validate-gdscript.mjs";
  const [b1, b2] = ["export const b = 1;\n", "export const b = 2;\n"];
  const [h1, h2] = ["export const h = 1;\n", "export const h = 2;\n"];
  const up = makeTempDir("rs-bundle-up-");
  gitInit(up);
  put(up, BUNDLE, b1);
  put(up, HOOK, h1);
  const c1 = commitAll(up, "v1");
  const root = makeTempDir("rs-bundle-proj-");
  put(root, ".playdreams/template-manifest.json", JSON.stringify({ templateVersion: "2" }));
  put(root, ".playdreams/harness-version.json", JSON.stringify({ version: "2" }));
  put(root, BUNDLE, b1);
  put(root, HOOK, hookMine ?? h1);
  put(root, `${BUNDLE}.harness-new`, b2);
  put(root, `${HOOK}.harness-new`, h2);
  const held = { file: BUNDLE, dependsOn: [HOOK], missing: ["why"], group: "gdscript-bundle" };
  put(
    root,
    ".playdreams/var/state/update-report.json",
    JSON.stringify({ heldWithDependency: [{ ...held, rule: "lead-needs-members" }] }),
  );
  const { out, text } = sink();
  const argv = ["--apply-safe", "--force"];
  runResolveSidecars({ root, argv, out, upstreamDir: up, previousCommit: c1 });
  return { bundle: readFileSync(join(root, BUNDLE), "utf8"), b1, b2, text: text() };
}

test("a held file under dist/ lands together with the partner it waited for", () => {
  const r = heldBundle();
  assert.equal(r.bundle, r.b2, r.text);
});

test("a held file under dist/ stays while its partner stays", () => {
  const r = heldBundle("export const h = 'mine';\n");
  assert.equal(r.bundle, r.b1, r.text);
  assert.match(r.text, /held with its group gdscript-bundle/);
});
