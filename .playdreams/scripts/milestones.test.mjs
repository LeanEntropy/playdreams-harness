import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import {
  appendMilestone,
  KNOWN_PHASES,
  makeMilestone,
  parseMilestones,
  renderMilestones,
} from "./milestones.mjs";
import { MILESTONES, repoRoot } from "./paths.mjs";

const CLI = nodePath.join(repoRoot(import.meta.url), ".playdreams", "scripts", "milestones.mjs");
const run = (args, cwd) =>
  spawnSync(process.execPath, [CLI, ...args], {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });

test("KNOWN_PHASES are the phases the pipeline itself names — nothing invented", () => {
  assert.deepEqual(KNOWN_PHASES, ["first-playable", "promoted"]);
});

test("makeMilestone: a kebab-case phase, optional note/prototypeId, stamped ts + version", () => {
  const m = makeMilestone({
    phase: "first-playable",
    note: "orbit runner boots",
    prototypeId: "orbit-runner",
    harnessVersion: "1.125.1",
    now: () => "T",
  });
  assert.deepEqual(m, {
    ts: "T",
    phase: "first-playable",
    note: "orbit runner boots",
    prototypeId: "orbit-runner",
    harnessVersion: "1.125.1",
  });
  // a free-text phase is accepted when it has the shape; only the shape is enforced
  assert.equal(makeMilestone({ phase: "release-1", now: () => "T" }).phase, "release-1");
  assert.equal("note" in makeMilestone({ phase: "promoted", now: () => "T" }), false);
  assert.throws(() => makeMilestone({ phase: "" }), /phase is required/);
  assert.throws(() => makeMilestone({ phase: "First Playable" }), /kebab-case/);
});

test("parseMilestones keeps valid rows in file order and skips junk", () => {
  const text = `${JSON.stringify({ ts: "1", phase: "a" })}\nnot json\n{"ts":"2"}\n${JSON.stringify({ ts: "3", phase: "b" })}\n`;
  assert.deepEqual(
    parseMilestones(text).map((r) => r.phase),
    ["a", "b"],
  );
  assert.deepEqual(parseMilestones(""), []);
});

test("appendMilestone writes one line; the same phase twice is a no-op unless again", () => {
  const files = {};
  const norm = (p) => p.replaceAll("\\", "/");
  const fsLike = {
    mkdirSync: () => {},
    existsSync: (p) => norm(p) in files,
    readFileSync: (p) => files[norm(p)] ?? "",
    appendFileSync: (p, d) => {
      files[norm(p)] = (files[norm(p)] || "") + d;
    },
  };
  const first = appendMilestone(makeMilestone({ phase: "first-playable", now: () => "T" }), {
    root: ".",
    fsLike,
  });
  assert.equal(first.skipped, undefined);
  const key = Object.keys(files).find((k) => k.endsWith("tracking/milestones.jsonl"));
  assert.ok(key, "wrote under tracking/");
  assert.equal(files[key].trim().split("\n").length, 1);

  const dup = appendMilestone(makeMilestone({ phase: "first-playable", now: () => "T2" }), {
    root: ".",
    fsLike,
  });
  assert.equal(dup.skipped, true);
  assert.match(dup.reason, /already logged/);
  assert.equal(files[key].trim().split("\n").length, 1, "nothing appended");

  // a different prototype crossing the same boundary is a different milestone
  const other = appendMilestone(
    makeMilestone({ phase: "first-playable", prototypeId: "p2", now: () => "T3" }),
    { root: ".", fsLike },
  );
  assert.equal(other.skipped, undefined);
  // and --again crosses it deliberately
  const again = appendMilestone(makeMilestone({ phase: "first-playable", now: () => "T4" }), {
    root: ".",
    fsLike,
    again: true,
  });
  assert.equal(again.skipped, undefined);
  assert.equal(files[key].trim().split("\n").length, 3);
});

test("renderMilestones: one line per row, newest last, note and prototype when present", () => {
  const text =
    JSON.stringify({ ts: "2026-09-05T10:00:00.000Z", phase: "first-playable", prototypeId: "x" }) +
    "\n" +
    JSON.stringify({ ts: "2026-09-06T10:00:00.000Z", phase: "promoted", note: "to production" }) +
    "\n";
  assert.deepEqual(renderMilestones(text), [
    "2026-09-05 first-playable [x]",
    "2026-09-06 promoted — to production",
  ]);
  assert.deepEqual(renderMilestones(""), ["(no milestones logged)"]);
});

test("REAL FS: the CLI logs under --root, refuses a bad phase, no-ops a repeat, lists", () => {
  const root = makeTempDir("milestones-");
  mkdirSync(nodePath.join(root, ".playdreams"), { recursive: true });
  const logged = run(["log", "--phase", "first-playable", "--note", "boots", "--root", root], root);
  assert.equal(logged.status, 0, logged.stderr);
  const file = nodePath.join(root, MILESTONES);
  assert.ok(existsSync(file));
  const row = JSON.parse(readFileSync(file, "utf8").trim());
  assert.equal(row.phase, "first-playable");
  assert.equal(row.note, "boots");
  assert.equal(typeof row.harnessVersion, "string");

  const repeat = run(["log", "--phase", "first-playable", "--root", root], root);
  assert.equal(repeat.status, 0);
  assert.match(repeat.stdout, /already logged/);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);

  const bad = run(["log", "--phase", "Not A Phase", "--root", root], root);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /kebab-case/);
  assert.match(bad.stderr, /first-playable, promoted/);

  const missing = run(["log", "--root", root], root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--phase/);

  const list = run(["--list", "--root", root], root);
  assert.equal(list.status, 0);
  assert.match(list.stdout, /first-playable — boots/);
});
