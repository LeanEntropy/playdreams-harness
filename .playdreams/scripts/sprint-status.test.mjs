import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  applyUpdate,
  ladderFor,
  parseDevelopmentStatus,
  updateStory,
  withFileLock,
  writeFileAtomic,
} from "./sprint-status.mjs";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "sprint-status.mjs");

// A realistic sprint-status.yaml: the comment blocks the vendored steps require to survive.
const FIXTURE = `# Sprint Status

# generated: 05-06-2-2025 21:30
# project: Test Game

# STATUS DEFINITIONS:
# ==================
# Story Status:
#   - backlog: Story only exists in epic file
#   - done: Story completed

# WORKFLOW NOTES:
# ===============
# - Mark epic as 'in-progress' when starting work on its first story

generated: 05-06-2-2025 21:30
project: Test Game
project_key: NOKEY

development_status:
  epic-1: backlog
  1-1-grid: backlog
  1-2-input: ready-for-dev
  1-3-scoring: done
  epic-1-retrospective: optional

  epic-2: backlog
  2-1-hud: backlog
`;

function scratch() {
  const dir = makeTempDir("sprint-status-");
  const file = join(dir, "sprint-status.yaml");
  writeFileSync(file, FIXTURE);
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const statusOf = (text, key) =>
  parseDevelopmentStatus(text).entries.find((e) => e.key === key)?.status;

test("ladderFor picks the right ladder per key shape", () => {
  assert.equal(ladderFor("1-1-grid").includes("ready-for-dev"), true);
  assert.deepEqual(ladderFor("epic-1"), ["backlog", "in-progress", "done"]);
  assert.deepEqual(ladderFor("epic-1-retrospective"), ["optional", "done"]);
});

test("parseDevelopmentStatus indexes only the block's entries", () => {
  const { header, entries } = parseDevelopmentStatus(FIXTURE);
  assert.ok(header > 0);
  assert.deepEqual(
    entries.map((e) => e.key),
    ["epic-1", "1-1-grid", "1-2-input", "1-3-scoring", "epic-1-retrospective", "epic-2", "2-1-hud"],
  );
  // The top-level scalars (project_key etc.) are NOT entries.
  assert.equal(
    entries.some((e) => e.key === "project_key"),
    false,
  );
});

test("a forward move rewrites exactly one line and preserves comments + STATUS DEFINITIONS", () => {
  const r = applyUpdate(FIXTURE, { storyKey: "1-2-input", status: "review" });
  assert.equal(r.changed, true);
  assert.equal(r.from, "ready-for-dev");
  assert.equal(statusOf(r.text, "1-2-input"), "review");

  assert.ok(r.text.includes("# STATUS DEFINITIONS:"));
  assert.ok(r.text.includes("# WORKFLOW NOTES:"));
  assert.ok(r.text.includes("#   - backlog: Story only exists in epic file"));
  assert.ok(r.text.includes("project_key: NOKEY"));
  // Every other entry is byte-identical.
  for (const k of ["epic-1", "1-1-grid", "1-3-scoring", "epic-2", "2-1-hud"])
    assert.equal(statusOf(r.text, k), statusOf(FIXTURE, k), k);
});

test("done -> review is REFUSED (no regression), file untouched", () => {
  const r = applyUpdate(FIXTURE, { storyKey: "1-3-scoring", status: "review" });
  assert.equal(r.changed, false);
  assert.equal(r.reason, "regression-refused");
  assert.equal(r.text, FIXTURE);
});

test("re-setting the same status is an idempotent no-op", () => {
  const r = applyUpdate(FIXTURE, { storyKey: "1-3-scoring", status: "done" });
  assert.equal(r.changed, false);
  assert.equal(r.reason, "already-at-status");
});

test("in-progress lifts a backlog parent epic (and only that one)", () => {
  const r = applyUpdate(FIXTURE, { storyKey: "1-1-grid", status: "in-progress" });
  assert.equal(r.epicLifted, "epic-1");
  assert.equal(statusOf(r.text, "epic-1"), "in-progress");
  assert.equal(statusOf(r.text, "epic-2"), "backlog");
});

test("a non-in-progress move never lifts the epic", () => {
  const r = applyUpdate(FIXTURE, { storyKey: "1-2-input", status: "review" });
  assert.equal(r.epicLifted, null);
  assert.equal(statusOf(r.text, "epic-1"), "backlog");
});

test("last_updated is inserted under generated: and refreshed on the next write", () => {
  const one = applyUpdate(FIXTURE, {
    storyKey: "1-1-grid",
    status: "review",
    now: () => new Date("2026-07-13T10:00:00Z"),
  });
  assert.ok(one.text.includes("last_updated: 2026-07-13"));
  const two = applyUpdate(one.text, {
    storyKey: "1-2-input",
    status: "review",
    now: () => new Date("2026-07-14T10:00:00Z"),
  });
  assert.ok(two.text.includes("last_updated: 2026-07-14"));
  assert.equal(two.text.match(/^last_updated:/gm).length, 1);
});

test("unknown story / unknown status are refused, not written", () => {
  assert.equal(
    applyUpdate(FIXTURE, { storyKey: "9-9-nope", status: "done" }).reason,
    "story-not-found",
  );
  assert.equal(
    applyUpdate(FIXTURE, { storyKey: "1-1-grid", status: "shipped" }).reason,
    "invalid-status",
  );
  assert.equal(
    applyUpdate("just: yaml\n", { storyKey: "1-1-grid", status: "done" }).reason,
    "no-development-status-block",
  );
});

test("updateStory writes atomically and leaves no temp/lock litter", () => {
  const s = scratch();
  try {
    const r = updateStory({ file: s.file, storyKey: "1-1-grid", status: "in-progress" });
    assert.equal(r.changed, true);
    assert.equal(statusOf(readFileSync(s.file, "utf8"), "1-1-grid"), "in-progress");
    assert.deepEqual(readdirSync(s.dir), ["sprint-status.yaml"]);
  } finally {
    s.cleanup();
  }
});

test("updateStory on a missing file reports, never throws", () => {
  const r = updateStory({
    file: join(tmpdir(), "no-such-dir-x", "s.yaml"),
    storyKey: "1-1-grid",
    status: "done",
  });
  assert.equal(r.changed, false);
  assert.equal(r.reason, "sprint-status-not-found");
});

test("a held lock blocks the writer, and a stale lock is broken", () => {
  const s = scratch();
  try {
    mkdirSync(`${s.file}.lock`); // simulate a holder that is still alive
    const blocked = updateStory({
      file: s.file,
      storyKey: "1-1-grid",
      status: "done",
      lock: { retries: 2, backoffMs: 1, staleMs: 60_000 },
    });
    assert.equal(blocked.changed, false);
    assert.equal(blocked.reason, "lock-timeout");
    assert.equal(statusOf(readFileSync(s.file, "utf8"), "1-1-grid"), "backlog");

    // Same lock dir, now treated as stale (staleMs 0) -> broken and the write lands.
    const after = updateStory({
      file: s.file,
      storyKey: "1-1-grid",
      status: "done",
      lock: { retries: 5, backoffMs: 1, staleMs: 0 },
    });
    assert.equal(after.changed, true);
    assert.equal(statusOf(readFileSync(s.file, "utf8"), "1-1-grid"), "done");
  } finally {
    s.cleanup();
  }
});

test("withFileLock is mutually exclusive (the second caller cannot enter while held)", () => {
  const s = scratch();
  try {
    let inner = null;
    const outer = withFileLock(s.file, () => {
      inner = withFileLock(s.file, () => "entered", { retries: 2, backoffMs: 1, staleMs: 60_000 });
      return "held";
    });
    assert.equal(outer.value, "held");
    assert.equal(inner.ok, false);
    assert.equal(inner.reason, "lock-timeout");
  } finally {
    s.cleanup();
  }
});

test("writeFileAtomic replaces content and cleans its temp file", () => {
  const s = scratch();
  try {
    writeFileAtomic(s.file, "replaced\n");
    assert.equal(readFileSync(s.file, "utf8"), "replaced\n");
    assert.deepEqual(readdirSync(s.dir), ["sprint-status.yaml"]);
  } finally {
    s.cleanup();
  }
});

// The load-bearing one: real concurrent PROCESSES (what two parallel Stage-4 dispatches actually
// are). Without the lock, read-modify-write races drop updates; with it, all five survive.
test("concurrent updateStory processes never lose an update", async () => {
  const s = scratch();
  try {
    const jobs = [
      ["1-1-grid", "in-progress"],
      ["1-2-input", "review"],
      ["2-1-hud", "in-progress"],
      ["epic-2", "in-progress"],
      ["epic-1-retrospective", "done"],
    ];
    await Promise.all(
      jobs.map(([story, status]) =>
        execFileP(process.execPath, [
          CLI,
          "update",
          "--file",
          s.file,
          "--story",
          story,
          "--status",
          status,
        ]),
      ),
    );
    const text = readFileSync(s.file, "utf8");
    for (const [story, status] of jobs) assert.equal(statusOf(text, story), status, story);
    // Untouched story + the comment blocks all survived the five concurrent rewrites.
    assert.equal(statusOf(text, "1-3-scoring"), "done");
    assert.ok(text.includes("# STATUS DEFINITIONS:"));
    assert.ok(text.includes("# WORKFLOW NOTES:"));
    assert.deepEqual(readdirSync(s.dir), ["sprint-status.yaml"]);
  } finally {
    s.cleanup();
  }
});

test("CLI exits 0 on a refused regression and 1 on a missing file", async () => {
  const s = scratch();
  try {
    const ok = await execFileP(process.execPath, [
      CLI,
      "update",
      "--file",
      s.file,
      "--story",
      "1-3-scoring",
      "--status",
      "review",
    ]);
    assert.equal(JSON.parse(ok.stdout).reason, "regression-refused");
    await assert.rejects(
      execFileP(process.execPath, [
        CLI,
        "update",
        "--file",
        join(s.dir, "nope.yaml"),
        "--story",
        "1-1-grid",
        "--status",
        "done",
      ]),
      (e) => e.code === 1,
    );
  } finally {
    s.cleanup();
  }
});
