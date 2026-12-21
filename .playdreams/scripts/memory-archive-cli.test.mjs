// The owner-run archival CLI: a dry run writes nothing and pins the log's hash; --apply is the
// owner's (or the human's), refuses a log that moved since the dry run, writes archive-then-log
// under the memory lock, and leaves what a dispatch replays byte-identical.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import nodeFs, { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { approve } from "./lesson-apply.mjs";
import { readCandidate } from "./lesson-events.mjs";
import {
  base,
  NOW as LEARN_NOW,
  okRun,
  preview,
  project,
} from "./lesson-propose.fixtures.test.mjs";
import { addCandidate } from "./lesson-propose.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { runArchive } from "./memory-archive.mjs";
import { DESIGN_LOG, repoRoot } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "memory-archive.mjs");
const REPLAY = join(HERE, "memory-replay.mjs");
const NOW = "2026-09-23T00:00:00Z";
const LNOW = LEARN_NOW;
const ARCHIVE = ".playdreams/var/civi/archive/design-log.archive.md";
const LOG = [
  "# Design Log",
  "",
  "## 1. Lesson — 2026-08-01",
  "",
  "> Reward hard currency on level-3 clear.",
  "",
  "## 2. Lesson — 2026-08-02",
  "",
  "<!-- meta: status=approved supersedes=design-log#1 -->",
  "",
  "> Reward hard currency on level-5 clear.",
  "",
  "## 3. Lesson — 2026-08-03",
  "",
  "> Keep the core loop to three verbs.",
  "",
].join("\n");

function fixture() {
  const root = makeTempDir("pd-memory-archive-");
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), LOG);
  return root;
}
const run = (root, ...args) => {
  const r = spawnSync(
    process.execPath,
    [CLI, "--agent", "civi", "--root", root, "--now", NOW, ...args],
    { windowsHide: true, encoding: "utf8", env: spawnEnvForTests() },
  );
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const baseOf = (out) => /^base ([0-9a-f]{12})$/m.exec(out)?.[1];
const replay = (root) =>
  execFileSync(process.execPath, [REPLAY, "--agent", "civi", "--root", root, "--now", NOW], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });

test("dry run prints the base hash and the diff, writes nothing", () => {
  const root = fixture();
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^base [0-9a-f]{12}$/m);
  assert.match(r.out, /^-## 1\. Lesson/m);
  assert.match(r.out, /design-log#1\s+superseded/);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), LOG);
  assert.equal(existsSync(join(root, ARCHIVE)), false);
});

test("--apply is the owner's or the human's, and refuses a log that moved since the dry run", () => {
  const root = fixture();
  const base = baseOf(run(root).out);
  for (const by of [[], ["--by", "jen"]]) {
    const r = run(root, "--apply", "--base", base, ...by);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /may not archive/);
  }
  const moved = run(root, "--apply", "--base", "deadbeef0000", "--by", "civi");
  assert.equal(moved.status, 1, moved.out);
  assert.match(moved.out, /log moved since the dry run/);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), LOG);
  assert.equal(existsSync(join(root, ARCHIVE)), false);
});

test("--apply archives, keeps the replay byte-identical, and a second pass has nothing eligible", () => {
  const root = fixture();
  const before = replay(root);
  const r = run(root, "--apply", "--base", baseOf(run(root).out), "--by", "civi");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /PASS/);
  const archive = readFileSync(join(root, ARCHIVE), "utf8");
  assert.match(archive, /reason=superseded/);
  assert.doesNotMatch(readFileSync(join(root, DESIGN_LOG), "utf8"), /## 1\./);
  assert.equal(existsSync(`${join(root, DESIGN_LOG)}.lock`), false);
  assert.equal(replay(root), before);

  const again = run(root, "--apply", "--base", baseOf(run(root).out), "--by", "user");
  assert.equal(again.status, 2, again.out);
  assert.match(again.out, /UNVERIFIABLE.*nothing eligible/);
  assert.equal(readFileSync(join(root, ARCHIVE), "utf8"), archive);
});

test("the archive path is committed, not gitignored", (t) => {
  const repo = repoRoot(import.meta.url);
  const r = spawnSync("git", ["check-ignore", "-q", ARCHIVE], { windowsHide: true, cwd: repo });
  if (r.error || r.status === 128) return t.skip("git (or a git work tree) is not available");
  assert.equal(r.status, 1, `${ARCHIVE} must not be gitignored`);
});

// ── HIGH-2: archival and /learn never interleave on one log ─────────────────────────────────
const FAST = { waitMs: 30, sleep: () => {} };
function learnFixture() {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), LOG);
  addCandidate(root, base({ lesson: "Concurrent lesson." }), { now: LNOW, id: "L-C" });
  preview(root, "L-C");
  return root;
}
const dryBase = (root) =>
  /^base (\S+)$/m.exec(runArchive({ agent: "civi", root, now: NOW }).lines[0])[1];
// A reader hook that runs `during` once, right AFTER `path` was read while its lock is held.
function hookAfterRead(path, during) {
  let fired = false;
  return {
    ...nodeFs,
    readFileSync: (p, o) => {
      const content = nodeFs.readFileSync(p, o);
      if (p === path && !fired && nodeFs.existsSync(`${path}.lock`)) {
        fired = true;
        during();
      }
      return content;
    },
  };
}
const attempt = (fn) => {
  try {
    return fn();
  } catch (e) {
    return e;
  }
};

test("HIGH-2: archival cannot rewrite the log while a /learn approval holds it; the lesson survives", () => {
  const root = learnFixture();
  const dest = join(root, DESIGN_LOG);
  const b = dryBase(root);
  let inner;
  const fsLike = hookAfterRead(dest, () => {
    inner = attempt(() =>
      runArchive({
        agent: "civi",
        root,
        now: NOW,
        apply: true,
        base: b,
        by: "civi",
        lockOpts: FAST,
      }),
    );
  });
  assert.equal(approve(root, "L-C", { by: "civi", now: LNOW, run: okRun, fsLike }).ok, true);
  assert.ok(inner instanceof Error && inner.retriable === true, "archival refused, retriably");
  assert.equal(existsSync(join(root, ARCHIVE)), false, "archival wrote nothing");
  const r = runArchive({
    agent: "civi",
    root,
    now: NOW,
    apply: true,
    base: dryBase(root),
    by: "civi",
  });
  assert.equal(r.verdict.status, "pass");
  const log = readFileSync(dest, "utf8");
  assert.match(log, /> Concurrent lesson\./);
  assert.doesNotMatch(log, /## 1\. Lesson/);
});

test("HIGH-2: a /learn approval cannot append while archival holds the log; its retry lands", () => {
  const root = learnFixture();
  const dest = join(root, DESIGN_LOG);
  let inner;
  const fsLike = hookAfterRead(dest, () => {
    inner = attempt(() =>
      approve(root, "L-C", { by: "civi", now: LNOW, run: okRun, lockOpts: FAST }),
    );
  });
  const r = runArchive({
    agent: "civi",
    root,
    now: NOW,
    apply: true,
    base: dryBase(root),
    by: "civi",
    fsLike,
  });
  assert.equal(r.verdict.status, "pass");
  assert.ok(inner instanceof Error && inner.retriable === true, "approval refused, retriably");
  assert.equal(readCandidate(root, "L-C").status, "proposed");
  preview(root, "L-C");
  assert.equal(approve(root, "L-C", { by: "civi", now: LNOW, run: okRun }).ok, true);
  const log = readFileSync(dest, "utf8");
  assert.match(log, /> Concurrent lesson\./);
  assert.doesNotMatch(log, /## 1\. Lesson/);
});

test("HIGH-2: a held log lock makes --apply UNVERIFIABLE (retriable), nothing is written", () => {
  const root = fixture();
  const b = baseOf(run(root).out);
  writeFileSync(`${join(root, DESIGN_LOG)}.lock`, "999 held\n");
  const r = run(root, "--apply", "--base", b, "--by", "civi");
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /UNVERIFIABLE.*retry/);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), LOG);
  assert.equal(existsSync(join(root, ARCHIVE)), false);
});

test("C: a log changed under archival's read (a writer the lock did not stop) is a retriable conflict; nothing is written", () => {
  const root = fixture();
  const dest = join(root, DESIGN_LOG);
  const b = dryBase(root);
  const extra = "\n## 4. Lesson — 2026-08-04\n\n> Landed without the lock.\n";
  const fsLike = hookAfterRead(dest, () => nodeFs.appendFileSync(dest, extra));
  const e = attempt(() =>
    runArchive({ agent: "civi", root, now: NOW, apply: true, base: b, by: "civi", fsLike }),
  );
  assert.ok(e instanceof Error && e.retriable === true, `retriable conflict: ${e?.message}`);
  assert.equal(readFileSync(dest, "utf8"), LOG + extra, "the unlocked entry survives");
  assert.equal(existsSync(join(root, ARCHIVE)), false, "archival wrote nothing");
});

test("--break-lock: the operator override removes a stuck lock, names its owner, exits through verdict", () => {
  const root = fixture();
  const lock = `${join(root, DESIGN_LOG)}.lock`;
  writeFileSync(lock, "4242 some-host tok\n");
  const r = spawnSync(process.execPath, [CLI, "--break-lock", join(root, DESIGN_LOG)], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed .*design-log\.md\.lock \(pid 4242, host some-host, age \d+s\)/);
  assert.doesNotMatch(r.stdout, /tok/, "the token is not echoed");
  assert.equal(existsSync(lock), false);
  const again = spawnSync(process.execPath, [CLI, "--break-lock", join(root, DESIGN_LOG)], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(again.status, 2, again.stderr);
  assert.match(again.stderr, /UNVERIFIABLE.*no lock/);
});
