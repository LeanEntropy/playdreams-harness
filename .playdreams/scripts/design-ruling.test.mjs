// design-ruling: numbered design-log rulings — parse, duplicates, a locked allocator shared by every
// worktree, and the "a commit must not drop committed rulings" check (insights I172 I179 I195 I254
// I255 I258: parallel lanes collided on ruling numbers; a stale working copy deleted others' rulings).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  droppedRulings,
  duplicateRulings,
  main,
  newDuplicates,
  nextRuling,
  parseRulings,
  reservationFile,
} from "./design-ruling.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { DESIGN_LOG } from "./paths.mjs";

const LOG = [
  "# Design log",
  "## DL-085 Grapple",
  "1. an ordinary list item",
  "2. another one",
  "",
  "336. Grabs break on a hit.",
  "337. Throws cost stamina.",
  "## DL-086 Stamina",
  "- **338 — Stamina regenerates when idle.**",
  "- **339** — sprint drains it.",
  "Ruling 340: no regen while blocking.",
  "Mentions ruling 337 mid-sentence, which is a reference.",
].join("\n");

test("parseRulings reads numbered, bold-bullet and 'Ruling N' forms; ordinary 1..k lists are not rulings", () => {
  assert.deepEqual(
    parseRulings(LOG).map((r) => r.n),
    [336, 337, 338, 339, 340],
  );
});

test("duplicateRulings reports a number defined twice, with both lines", () => {
  const d = duplicateRulings(`${LOG}\n## DL-146 Other lane\n337. Parry window is 6 frames.`);
  assert.equal(d.length, 1);
  assert.equal(d[0].n, 337);
  assert.equal(d[0].lines.length, 2);
  assert.deepEqual(duplicateRulings(LOG), []);
});

test("droppedRulings: committed rulings missing from the new text (a stale working copy)", () => {
  const stale = LOG.replace("- **339** — sprint drains it.\n", "");
  assert.deepEqual(
    droppedRulings(LOG, stale).map((r) => r.n),
    [339],
  );
  assert.deepEqual(droppedRulings(LOG, `${LOG}\n341. new`), []);
  assert.deepEqual(
    newDuplicates(LOG, `${LOG}\n341. a\n341. b`).map((d) => d.n),
    [341],
  );
  assert.deepEqual(newDuplicates(`${LOG}\n341. a\n341. b`, `${LOG}\n341. a\n341. b`), []);
});

function repo() {
  const root = makeTempDir("ruling-");
  const git = (...a) => execFileSync("git", a, { windowsHide: true, cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, ".playdreams", "var", "civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), LOG);
  git("add", "-A");
  git("commit", "-qm", "init");
  return { root, git };
}

test("nextRuling: max of working copy, HEAD and the reservation, reserved atomically", () => {
  const { root, git } = repo();
  // The working copy is BEHIND HEAD: another lane committed 341, this copy never saw it.
  writeFileSync(join(root, DESIGN_LOG), `${LOG}\n341. other lane`);
  git("commit", "-qam", "other lane");
  writeFileSync(join(root, DESIGN_LOG), LOG);
  const a = nextRuling({ root });
  const b = nextRuling({ root });
  assert.equal(a.value, 342, "HEAD's 341 is seen through a stale working copy");
  assert.equal(b.value, 343, "a second caller never gets the reserved number");
  assert.equal(a.locked, true);
});

test("nextRuling: the reservation lives in the git common dir, shared by a linked worktree", () => {
  const { root, git } = repo();
  const wt = join(root, ".worktrees", "lane");
  git("worktree", "add", "-q", wt);
  const a = nextRuling({ root });
  const b = nextRuling({ root: wt });
  assert.equal(a.value, 341);
  assert.equal(b.value, 342, "the worktree sees the main checkout's reservation");
});

test("nextRuling: a lock it cannot take yields NO number, and the CLI exits nonzero", () => {
  const { root } = repo();
  const file = reservationFile(root);
  mkdirSync(`${file}.lock`, { recursive: true }); // another caller holds the lock
  const lock = { retries: 2, backoffMs: 1 };
  const r = nextRuling({ root, lock });
  assert.equal(r.value, null, "an unreserved number is never handed out");
  assert.equal(r.locked, false);
  assert.equal(r.lock, "lock-timeout");
  const out = [];
  const write = process.stdout.write;
  process.stdout.write = (s) => out.push(String(s));
  const errWrite = process.stderr.write;
  process.stderr.write = () => true;
  let code;
  try {
    code = main(["next", "--root", root], { lock });
  } finally {
    process.stdout.write = write;
    process.stderr.write = errWrite;
  }
  assert.notEqual(code, 0);
  assert.equal(out.join(""), "", "nothing printed to stdout without a reservation");
});
