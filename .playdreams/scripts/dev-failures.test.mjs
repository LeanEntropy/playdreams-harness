import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  bump,
  count,
  DEV_FAILURES,
  failureFingerprint,
  HALT_AT,
  isLedgerTarget,
  loadStore,
  normalizeSignature,
  reset,
} from "./dev-failures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "dev-failures.mjs");

function scratch() {
  const dir = makeTempDir("dev-failures-");
  return {
    dir,
    file: join(dir, "dev-failures.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("the store path lives under the gitignored var/state dir", () => {
  assert.equal(DEV_FAILURES, ".playdreams/var/state/dev-failures.json");
});

test("an absent file reads as 0 (and no HALT)", () => {
  const s = scratch();
  try {
    const r = count("1-1-grid", { file: s.file });
    assert.deepEqual(r, { storyKey: "1-1-grid", count: 0, halt: false, haltAt: HALT_AT });
  } finally {
    s.cleanup();
  }
});

test("a corrupt file reads as 0 rather than throwing", () => {
  const s = scratch();
  try {
    writeFileSync(s.file, "{ not json");
    assert.equal(count("1-1-grid", { file: s.file }).count, 0);
    assert.deepEqual(loadStore(s.file), { version: 1, stories: {} });
    // ...and a bump on top of the corrupt file still works, starting the count clean.
    assert.equal(bump("1-1-grid", { file: s.file }).count, 1);
  } finally {
    s.cleanup();
  }
});

test("a structurally-wrong file (right JSON, wrong shape) reads as 0", () => {
  const s = scratch();
  try {
    writeFileSync(s.file, JSON.stringify({ version: 1, stories: "nope" }));
    assert.equal(count("1-1-grid", { file: s.file }).count, 0);
  } finally {
    s.cleanup();
  }
});

test("bump x3 -> count 3 and halt flips exactly at the threshold", () => {
  const s = scratch();
  try {
    assert.deepEqual(
      [bump("1-1-grid", { file: s.file }), bump("1-1-grid", { file: s.file })].map((r) => [
        r.count,
        r.halt,
      ]),
      [
        [1, false],
        [2, false],
      ],
    );
    const third = bump("1-1-grid", { file: s.file });
    assert.equal(third.count, 3);
    assert.equal(third.halt, true);
    // Durable: a FRESH read (i.e. after a restart/compaction) still sees 3.
    assert.equal(count("1-1-grid", { file: s.file }).count, 3);
  } finally {
    s.cleanup();
  }
});

test("reset zeroes one story and leaves the others alone", () => {
  const s = scratch();
  try {
    bump("1-1-grid", { file: s.file });
    bump("1-1-grid", { file: s.file });
    bump("1-2-input", { file: s.file });

    const r = reset("1-1-grid", { file: s.file });
    assert.deepEqual([r.count, r.halt], [0, false]);
    assert.equal(count("1-1-grid", { file: s.file }).count, 0);
    assert.equal(count("1-2-input", { file: s.file }).count, 1);
    // The streak restarts from 1, not from the old count.
    assert.equal(bump("1-1-grid", { file: s.file }).count, 1);
  } finally {
    s.cleanup();
  }
});

test("reset of an unknown story is a harmless no-op", () => {
  const s = scratch();
  try {
    assert.equal(reset("never-seen", { file: s.file }).count, 0);
  } finally {
    s.cleanup();
  }
});

test("bump records a reason + timestamp when given one", () => {
  const s = scratch();
  try {
    bump("1-1-grid", {
      file: s.file,
      reason: "GUT suite red",
      now: () => new Date("2026-07-13T10:00:00Z"),
    });
    const store = JSON.parse(readFileSync(s.file, "utf8"));
    assert.equal(store.stories["1-1-grid"].lastReason, "GUT suite red");
    assert.equal(store.stories["1-1-grid"].updatedAt, "2026-07-13T10:00:00.000Z");
  } finally {
    s.cleanup();
  }
});

// Two parallel dev-story dispatches failing at the same moment on DIFFERENT stories: the lock must
// keep both counts (an unlocked read-modify-write would drop one).
test("concurrent bumps on different stories both survive", async () => {
  const s = scratch();
  try {
    await Promise.all(
      ["1-1-grid", "1-2-input", "2-1-hud", "1-1-grid"].map((k) =>
        execFileP(process.execPath, [CLI, "bump", k, "--file", s.file]),
      ),
    );
    assert.equal(count("1-1-grid", { file: s.file }).count, 2);
    assert.equal(count("1-2-input", { file: s.file }).count, 1);
    assert.equal(count("2-1-hud", { file: s.file }).count, 1);
  } finally {
    s.cleanup();
  }
});

// idx26: --file must never overwrite a source/story file. bump/reset REFUSE a non-ledger target.
test("bump refuses to write a --file that is an existing source file", () => {
  const s = scratch();
  try {
    const victim = join(s.dir, "grid.test.mjs");
    const original = "// a test file under repair — must never be clobbered\n";
    writeFileSync(victim, original);
    assert.throws(() => bump("1-1-grid", { file: victim }), /not a dev-failures ledger/);
    // ...and the file is byte-for-byte untouched.
    assert.equal(readFileSync(victim, "utf8"), original);
  } finally {
    s.cleanup();
  }
});

test("reset also refuses a non-ledger target", () => {
  const s = scratch();
  try {
    const victim = join(s.dir, "Player.gd");
    writeFileSync(victim, "extends Node\n");
    assert.throws(() => reset("1-1-grid", { file: victim }), /refusing to write/);
    assert.equal(readFileSync(victim, "utf8"), "extends Node\n");
  } finally {
    s.cleanup();
  }
});

test("isLedgerTarget accepts a ledger, a fresh path, and a state-dir path; rejects source", () => {
  const s = scratch();
  try {
    assert.equal(isLedgerTarget(join(s.dir, "dev-failures.json")), true); // canonical basename
    assert.equal(isLedgerTarget(join(s.dir, "never-created.json")), true); // fresh target
    assert.equal(isLedgerTarget(".playdreams/var/state/dev-failures.json"), true);
    // an existing file that already IS a ledger shape, under a novel name, is accepted
    const shaped = join(s.dir, "counters.json");
    writeFileSync(shaped, JSON.stringify({ version: 1, stories: {} }));
    assert.equal(isLedgerTarget(shaped), true);
    // an existing non-ledger file is rejected
    const src = join(s.dir, "thing.mjs");
    writeFileSync(src, "export const x = 1;\n");
    assert.equal(isLedgerTarget(src), false);
  } finally {
    s.cleanup();
  }
});

test("the CLI exits non-zero and writes nothing when --file is a source file", async () => {
  const s = scratch();
  try {
    const victim = join(s.dir, "under-repair.gd");
    writeFileSync(victim, "extends Node\n");
    await assert.rejects(
      execFileP(process.execPath, [CLI, "bump", "1-1-grid", "--file", victim]),
      (err) => {
        assert.equal(err.code, 1);
        assert.match(err.stderr, /not a dev-failures ledger/);
        return true;
      },
    );
    assert.equal(readFileSync(victim, "utf8"), "extends Node\n");
  } finally {
    s.cleanup();
  }
});

test("the CLI always exits 0 — even at HALT (the signal is in the payload)", async () => {
  const s = scratch();
  try {
    for (let i = 0; i < 2; i++)
      await execFileP(process.execPath, [CLI, "bump", "1-1-grid", "--file", s.file]);
    const third = await execFileP(process.execPath, [CLI, "bump", "1-1-grid", "--file", s.file]);
    const payload = JSON.parse(third.stdout);
    assert.equal(payload.count, 3);
    assert.equal(payload.halt, true);
    assert.match(third.stderr, /HALT/);

    const zeroed = await execFileP(process.execPath, [CLI, "reset", "1-1-grid", "--file", s.file]);
    assert.equal(JSON.parse(zeroed.stdout).count, 0);
  } finally {
    s.cleanup();
  }
});

// ---- repeat halt: the same normalized --signature twice in a row halts early ----

test("the same signature on two consecutive bumps halts with reason 'repeat' and the hint", () => {
  const s = scratch();
  try {
    const sig = "test_jump_lands: expected 3 got 2";
    const a = bump("f1", { file: s.file, signature: sig });
    assert.equal(a.halt, false);
    assert.equal(a.reason, undefined);
    const b = bump("f1", { file: s.file, signature: sig });
    assert.equal(b.count, 2);
    assert.equal(b.halt, true);
    assert.equal(b.reason, "repeat");
    assert.match(b.hint, /smallest failing case/);
    assert.match(b.hint, /last good build/);
    assert.match(b.hint, /change the hypothesis/);
    // Durable: a fresh context's `count` reads the same HALT until reset.
    assert.equal(count("f1", { file: s.file }).reason, "repeat");
    reset("f1", { file: s.file });
    assert.deepEqual(count("f1", { file: s.file }), {
      storyKey: "f1",
      count: 0,
      halt: false,
      haltAt: HALT_AT,
    });
  } finally {
    s.cleanup();
  }
});

test("different signatures do not halt early; the 3-failure halt still applies", () => {
  const s = scratch();
  try {
    assert.equal(bump("f1", { file: s.file, signature: "test_a: boom" }).halt, false);
    assert.equal(bump("f1", { file: s.file, signature: "test_b: boom" }).halt, false);
    const c = bump("f1", { file: s.file, signature: "test_c: boom" });
    assert.equal(c.halt, true);
    assert.equal(c.reason, undefined);
  } finally {
    s.cleanup();
  }
});

test("a bump without a signature breaks the repeat chain", () => {
  const s = scratch();
  try {
    bump("f1", { file: s.file, signature: "test_a: boom" });
    bump("f1", { file: s.file });
    assert.equal(bump("f1", { file: s.file, signature: "test_a: boom" }).reason, undefined);
  } finally {
    s.cleanup();
  }
});

test("normalization makes path, line/col, timestamp, hex and duration variants equal", () => {
  const a = normalizeSignature(
    "test_x FAILED at C:\\work\\game\\tests\\test_x.gd:12:5 (0x7ffd1a) 2026-12-17T10:00:00Z in 35ms",
  );
  const b = normalizeSignature(
    "test_x  FAILED at /home/ci/game/tests/test_x.gd:98:1 (0x00ab) 2026-12-18T11:22:33.123Z in 4.2s",
  );
  assert.equal(a, b);
  assert.notEqual(a, normalizeSignature("test_y FAILED at /home/ci/game/tests/test_y.gd:98:1"));
  assert.equal(normalizeSignature("   "), null);
  assert.equal(normalizeSignature(undefined), null);
  const s = scratch();
  try {
    bump("f1", { file: s.file, signature: "assert at /a/b/x.gd line 10 commit deadbeef1" });
    const r = bump("f1", {
      file: s.file,
      signature: "assert at D:/c/x.gd line 77 commit cafe12345",
    });
    assert.equal(r.reason, "repeat");
  } finally {
    s.cleanup();
  }
});

test("old callers without --signature behave exactly as before (shape and store)", () => {
  const s = scratch();
  try {
    const r = bump("f1", { file: s.file, reason: "x", now: () => new Date(0) });
    assert.deepEqual(r, { storyKey: "f1", count: 1, halt: false, haltAt: HALT_AT });
    assert.deepEqual(loadStore(s.file).stories.f1, {
      count: 1,
      updatedAt: new Date(0).toISOString(),
      lastReason: "x",
    });
    bump("f1", { file: s.file });
    assert.deepEqual(bump("f1", { file: s.file }), {
      storyKey: "f1",
      count: 3,
      halt: true,
      haltAt: HALT_AT,
    });
  } finally {
    s.cleanup();
  }
});

test("the CLI passes --signature through and reports the repeat HALT", async () => {
  const s = scratch();
  try {
    const args = [CLI, "bump", "f1", "--file", s.file, "--signature", "t: e at /x/y.gd:3"];
    await execFileP(process.execPath, args);
    const { stdout, stderr } = await execFileP(process.execPath, args);
    assert.equal(JSON.parse(stdout).reason, "repeat");
    assert.match(stderr, /same failure twice/);
  } finally {
    s.cleanup();
  }
});

test("the fingerprint includes check and runner: the same error line on another test is no repeat", () => {
  const s = scratch();
  try {
    const line = "Assertion failed: expected 3 got 2";
    bump("f1", { file: s.file, signature: line, check: "test_a", runner: "gut" });
    const b = bump("f1", { file: s.file, signature: line, check: "test_b", runner: "gut" });
    assert.equal(b.reason, undefined);
    const c = bump("f1", { file: s.file, signature: line, check: "test_b", runner: "gut" });
    assert.equal(c.reason, "repeat");
    assert.equal(
      failureFingerprint({ signature: `${line}\nstack...`, check: "test_b", runner: "gut" }),
      "gut | test_b | assertion | Assertion failed: expected 3 got 2",
    );
  } finally {
    s.cleanup();
  }
});

test("a duplicate report of the SAME attempt is neither a new failure nor a repeat", () => {
  const s = scratch();
  try {
    const opts = { file: s.file, signature: "boom", check: "t", attempt: "1" };
    bump("f1", opts);
    const dup = bump("f1", opts);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.count, 1);
    assert.equal(dup.halt, false);
    assert.equal(bump("f1", { ...opts, attempt: "2" }).reason, "repeat");
  } finally {
    s.cleanup();
  }
});
