// REAL temp dirs + REAL git: the resolver reads the recorded install base first, an --apply-safe
// tolerates the dirt the update itself made, and the CLI finds the upstream cache on its own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashContent } from "./install-into.mjs";
import { BASE_MANIFEST_REL, writeBaseRecord } from "./lib/install-base.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { runResolveSidecars } from "./resolve-sidecars.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = ".playdreams/scripts";
const K = `${S}/k.mjs`; // local edit, upstream unchanged
const M = `${S}/m.mjs`; // disjoint edits
const A = `${S}/a.mjs`; // untouched locally, upstream moved
const W = `${S}/w.mjs`; // rewritten by the install itself
const LOG = ".playdreams/var/tracking/milestones.jsonl";

const L = (tag) =>
  `${Array.from({ length: 10 }, (_, i) => `// ${tag} line ${i + 1}`).join("\n")}\n`;
const edit = (text, idx, line) => {
  const l = text.split("\n");
  l[idx] = line;
  return l.join("\n");
};
const git = (cwd, ...args) =>
  execFileSync("git", args, {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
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
const readRecord = (root) => JSON.parse(readFileSync(join(root, BASE_MANIFEST_REL), "utf8"));
const blobExists = (root, h) => existsSync(join(root, ".playdreams/install-base/blobs", h));

const K1 = L("k");
const KO = edit(K1, 2, "// k mine");
const M1 = L("m");
const MO = edit(M1, 1, "// m mine");
const MT = edit(M1, 8, "// m upstream");
const A1 = L("a");
const AT = edit(A1, 4, "// a upstream");

// A project whose install-base record holds every base; no previousCommit, no upstream clone.
function recordedProject() {
  const root = makeTempDir("rs-base-");
  gitInit(root);
  put(root, ".gitignore", ".playdreams/var/state/\n");
  put(root, ".playdreams/template-manifest.json", JSON.stringify({ templateVersion: "2" }));
  put(root, ".playdreams/harness-version.json", JSON.stringify({ version: "2" }));
  put(root, LOG, "{}\n");
  put(root, K, KO);
  put(root, M, MO);
  put(root, A, A1);
  put(root, W, "// w old\n");
  writeBaseRecord(root, {
    version: "2",
    commit: null,
    files: { [K]: hashContent(K1), [M]: hashContent(M1), [A]: hashContent(A1) },
    blobs: new Map([
      [hashContent(K1), K1],
      [hashContent(M1), M1],
    ]),
  });
  commitAll(root, "project at v2");
  put(root, `${K}.harness-new`, K1);
  put(root, `${M}.harness-new`, MT);
  put(root, `${A}.harness-new`, AT);
  return root;
}

// The dirt an update leaves: a file install() rewrote (recorded in last-install.json) + a log line.
function dirtyLikeAnUpdate(root) {
  put(root, W, "// w new\n");
  put(
    root,
    ".playdreams/var/state/last-install.json",
    JSON.stringify({ at: "t", written: { [W]: hashContent("// w new\n") } }),
  );
  put(root, LOG, "{}\n{}\n");
}

test("recorded base beats a missing previousCommit: KEEP_LOCAL / MERGED / ADOPT via 'recorded'", () => {
  const root = recordedProject();
  const { out } = sink();
  const res = runResolveSidecars({ root, out, homeDir: makeTempDir("rs-home-") });
  const by = Object.fromEntries(res.plan.entries.map((e) => [e.file, e]));
  assert.equal(by[K].verdict, "KEEP_LOCAL");
  assert.equal(by[K].base, "recorded");
  assert.equal(by[M].verdict, "MERGED");
  assert.equal(by[M].base, "recorded");
  assert.equal(by[A].verdict, "ADOPT");
  assert.equal(by[A].base, "recorded");
});

test("--apply-safe without --force proceeds past install-written files and telemetry logs", () => {
  const root = recordedProject();
  dirtyLikeAnUpdate(root);
  const { out, text } = sink();
  const res = runResolveSidecars({
    root,
    out,
    argv: ["--apply-safe"],
    homeDir: makeTempDir("rs-home-"),
  });
  assert.equal(res.ok, true, text());
  assert.equal(res.applied, true);
  assert.equal(readFileSync(join(root, M), "utf8"), edit(MO, 8, "// m upstream"));
  assert.equal(readFileSync(join(root, A), "utf8"), AT);
  assert.equal(readFileSync(join(root, K), "utf8"), KO);
});

test("--apply-safe moves the recorded base to what upstream now ships", () => {
  const root = recordedProject();
  const res = runResolveSidecars({
    root,
    out: sink().out,
    argv: ["--apply-safe"],
    homeDir: makeTempDir("rs-home-"),
  });
  assert.equal(res.applied, true);
  const rec = readRecord(root);
  assert.equal(rec.files[K], hashContent(K1));
  assert.equal(rec.files[M], hashContent(MT));
  assert.equal(rec.files[A], hashContent(AT));
  assert.ok(blobExists(root, hashContent(MT)), "merged file differs from its base: blob kept");
  assert.ok(blobExists(root, hashContent(K1)), "kept-local file differs from its base: blob kept");
  assert.ok(!blobExists(root, hashContent(AT)), "adopted file IS its base: no blob");
  assert.ok(!blobExists(root, hashContent(M1)), "the superseded base is pruned");
});

test("--apply-safe moves a NOOP row's base too (file already equals the sidecar)", () => {
  const root = recordedProject();
  const N = `${S}/n.mjs`;
  const N2 = L("n2");
  put(root, N, N2);
  put(root, `${N}.harness-new`, N2);
  const res = runResolveSidecars({
    root,
    out: sink().out,
    argv: ["--apply-safe", "--force"],
    homeDir: makeTempDir("rs-home-"),
  });
  assert.equal(res.plan.entries.find((e) => e.file === N).verdict, "NOOP");
  assert.equal(readRecord(root).files[N], hashContent(N2));
  assert.ok(!blobExists(root, hashContent(N2)), "the file IS its base: no blob");
  assert.ok(!existsSync(join(root, `${N}.harness-new`)));
});

test("a pending file whose sidecar is gone is recorded hand-resolved on --apply-safe only", () => {
  const root = recordedProject();
  const P = `${S}/p.mjs`;
  const PT = L("p upstream");
  put(root, P, L("p mine"));
  writeBaseRecord(root, {
    ...readRecord(root),
    files: { ...readRecord(root).files, [P]: hashContent(L("p")) },
    blobs: new Map([[hashContent(PT), PT]]),
    pending: { [P]: hashContent(PT) },
  });
  const dry = sink();
  runResolveSidecars({ root, out: dry.out, homeDir: makeTempDir("rs-home-") });
  assert.match(dry.text(), /1 hand-resolved file\(s\) \(sidecar gone\) will be recorded/);
  assert.equal(readRecord(root).files[P], hashContent(L("p")), "a dry run writes nothing");
  const { out, text } = sink();
  const res = runResolveSidecars({
    root,
    out,
    argv: ["--apply-safe", "--force"],
    homeDir: makeTempDir("rs-home-"),
  });
  assert.match(
    text(),
    /recorded 1 hand-resolved file\(s\) \(sidecar gone\):\n {2}\.playdreams\/scripts\/p\.mjs/,
  );
  assert.ok(res.appliedFiles.some((a) => a.file === P && a.verdict === "HAND_RESOLVED"));
  assert.equal(readRecord(root).files[P], hashContent(PT));
  assert.equal(readRecord(root).pending, undefined);
});

test("--mark-resolved: the sidecar is the source; conflict markers refuse", () => {
  const root = recordedProject();
  put(root, M, `${MO}<<<<<<< ours\n`);
  const { out, text } = sink();
  const res = runResolveSidecars({
    root,
    out,
    argv: ["--mark-resolved", K, M],
    homeDir: makeTempDir("rs-home-"),
  });
  assert.equal(res.ok, false, "one path was refused");
  assert.deepEqual(res.marked, [K]);
  assert.match(text(), /marked resolved: \.playdreams\/scripts\/k\.mjs \(base from the sidecar\)/);
  assert.match(text(), /REFUSED \.playdreams\/scripts\/m\.mjs: .*conflict markers/);
  assert.ok(!existsSync(join(root, `${K}.harness-new`)));
  assert.ok(existsSync(join(root, `${M}.harness-new`)));
});

test("--apply-safe without a record creates one only once something applied", () => {
  const root = makeTempDir("rs-base-");
  gitInit(root);
  put(root, ".gitignore", ".playdreams/var/state/\n");
  put(root, ".playdreams/template-manifest.json", JSON.stringify({ templateVersion: "2" }));
  put(root, A, "x\n\n\ny\n");
  commitAll(root, "init");
  assert.ok(!existsSync(join(root, BASE_MANIFEST_REL)));
  put(root, `${A}.harness-new`, "x\ny\n"); // formatting-only: ADOPT with no base at all
  runResolveSidecars({ root, out: sink().out, argv: ["--apply-safe"], homeDir: makeTempDir("h-") });
  assert.equal(readRecord(root).files[A], hashContent("x\ny\n"));
});

test("--apply-safe still BLOCKS on a dirty file the update did not write", () => {
  const root = recordedProject();
  dirtyLikeAnUpdate(root);
  put(root, "Game/main.gd", "extends Node\n");
  const { out, text } = sink();
  const res = runResolveSidecars({
    root,
    out,
    argv: ["--apply-safe"],
    homeDir: makeTempDir("rs-home-"),
  });
  assert.equal(res.ok, false);
  assert.match(text(), /BLOCKED/);
  assert.match(text(), /Game\/main\.gd/);
  assert.ok(!/\.playdreams\/scripts\/w\.mjs/.test(text().split("BLOCKED")[1]), "owned not listed");
  assert.ok(existsSync(join(root, `${M}.harness-new`)), "nothing applied");
});

test("CLI: upstream defaults to the recorded local source, so the upstream route runs", () => {
  const up = makeTempDir("rs-up-");
  gitInit(up);
  put(up, A, A1);
  const c1 = commitAll(up, "harness v1");
  const root = makeTempDir("rs-proj-");
  gitInit(root);
  put(root, ".playdreams/template-manifest.json", JSON.stringify({ templateVersion: "2" }));
  put(
    root,
    ".playdreams/harness-version.json",
    JSON.stringify({ version: "2", source: up, previousCommit: c1 }),
  );
  put(root, A, A1);
  put(root, `${A}.harness-new`, AT);
  const home = makeTempDir("rs-home-");
  const stdout = execFileSync(
    process.execPath,
    [join(HERE, "resolve-sidecars.mjs"), "--root", root],
    {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests({ ...process.env, HOME: home, USERPROFILE: home }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  assert.match(stdout, /ADOPT\s+\.playdreams\/scripts\/a\.mjs .*base: upstream-cache/);
});

// .claude/ is generated from the canonical layer: a merge run by hand has to refresh it, or the
// turn-end drift gate blocks the next turn. One project, one hand merge after another.
test("CLI: every merge run by hand on a skill refreshes .claude/, so the drift check passes", () => {
  const SKILL = ".playdreams/skills/plan/SKILL.md";
  const root = makeTempDir("rs-live-");
  for (const dir of ["scripts", "hooks"])
    cpSync(join(HERE, "..", dir), join(root, ".playdreams", dir), {
      recursive: true,
      filter: (p) => !p.endsWith(".test.mjs"),
    });
  put(root, ".playdreams/template-manifest.json", JSON.stringify({ templateVersion: "2" }));
  put(root, ".playdreams/harness-version.json", JSON.stringify({ version: "2" }));
  put(root, SKILL, "one\n");
  const files = { [SKILL]: hashContent("one\n") };
  writeBaseRecord(root, { version: "2", commit: null, files, blobs: new Map() });
  const script = (name, ...args) =>
    execFileSync(process.execPath, [join(root, S, name), ...args], {
      windowsHide: true,
      cwd: root,
      encoding: "utf8",
      env: spawnEnvForTests(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  const live = (re) => {
    assert.match(readFileSync(join(root, ".claude/skills/plan/SKILL.md"), "utf8"), re);
    script("projection-build.mjs", "--check"); // throws on drift
  };
  script("projection-build.mjs", "--prune");
  live(/one/);
  put(root, `${SKILL}.harness-new`, "two\n");
  script("resolve-sidecars.mjs", "--apply-safe", "--force");
  live(/two/);
  put(root, `${SKILL}.harness-new`, "three\n");
  put(root, SKILL, "three and mine\n");
  script("resolve-sidecars.mjs", "--mark-resolved", SKILL);
  live(/three and mine/);
  put(root, `${SKILL}.harness-new`, "four\n");
  script("update-harness.mjs", "--adopt", SKILL);
  live(/four/);
});
