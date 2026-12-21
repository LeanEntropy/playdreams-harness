import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { projectAgentMemory, REPLAY_CEILING } from "./memory-replay.mjs";
import {
  RETRIEVAL_DROP_SHARE,
  readLocalReplayRows,
  replayEventData,
  replayShare,
  retrievalRule,
} from "./memory-replay-telemetry.mjs";
import { DESIGN_LOG, TELEMETRY_LOG } from "./paths.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "memory-replay.mjs");
const entry = (n, body) => `## ${n}. Lesson — 2026-09-${String(n).padStart(2, "0")}\n\n${body}\n`;
const LOG = `# Design log\n\n${[1, 2, 3].map((n) => entry(n, `${n} ${"x".repeat(1200)}`)).join("\n")}`;
const MEM = "# Memory\n\n- pinned fact one\n- pinned fact two\n";

test("projectAgentMemory reports emitted records and pinned sizes", () => {
  const r = projectAgentMemory({ agent: "civi", logContent: LOG, memoryContent: MEM });
  assert.equal(r.count, 3);
  assert.equal(r.emitted, 2); // 3 x ~1.2k records cannot all fit the 3000-char log budget
  assert.ok(r.pinnedChars > 0);
  assert.equal(r.pinnedChars, r.pinnedFull); // the short pinned region fits whole
});

test("replayEventData: counts, chars and a truncation flag", () => {
  const r = projectAgentMemory({ agent: "civi", logContent: LOG, memoryContent: MEM });
  const d = replayEventData("civi", r);
  assert.deepEqual(d, {
    agent: "civi",
    ceiling: REPLAY_CEILING,
    considered: 3,
    emitted: 2,
    dropped: 1,
    injectedChars: r.block.length,
    pinnedChars: r.pinnedChars,
    truncated: true,
  });
});

test("replayEventData: nothing dropped and pinned whole -> not truncated", () => {
  const r = projectAgentMemory({
    agent: "civi",
    logContent: entry(1, "short"),
    memoryContent: MEM,
  });
  const d = replayEventData("civi", r, 4000);
  assert.equal(d.dropped, 0);
  assert.equal(d.truncated, false);
});

test("replayEventData: a cut pinned region alone counts as truncation", () => {
  const big = `# Memory\n\n${Array.from({ length: 80 }, (_, i) => `- fact ${i} ${"y".repeat(30)}`).join("\n")}`;
  const r = projectAgentMemory({ agent: "civi", logContent: "", memoryContent: big });
  assert.ok(r.pinnedChars < r.pinnedFull);
  assert.equal(replayEventData("civi", r).truncated, true);
});

function fixtureRoot(env = "") {
  const root = makeTempDir("replay-tel-");
  mkdirSync(join(root, dirname(DESIGN_LOG)), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), LOG);
  writeFileSync(join(root, "MEMORY.md"), MEM);
  if (env) writeFileSync(join(root, ".env"), env);
  return root;
}
const events = (root) =>
  existsSync(join(root, TELEMETRY_LOG))
    ? readFileSync(join(root, TELEMETRY_LOG), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

test("CLI: producing a block logs ONE memory-replay event and stdout stays the block", () => {
  const root = fixtureRoot();
  const out = execFileSync(process.execPath, [CLI, "--agent", "civi", "--root", root], {
    windowsHide: true,
    encoding: "utf8",
  });
  const expected = projectAgentMemory({ agent: "civi", logContent: LOG, memoryContent: MEM });
  assert.equal(out, `${expected.block}\n`);
  const ev = events(root);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, "memory-replay");
  assert.equal(ev[0].agent, "civi");
  assert.equal(ev[0].emitted, 2);
  assert.equal(ev[0].truncated, true);
});

test("CLI: HARNESS_TELEMETRY_COLLECTION=0 writes no event", () => {
  const root = fixtureRoot("HARNESS_TELEMETRY_COLLECTION=0\n");
  execFileSync(process.execPath, [CLI, "--agent", "civi", "--root", root], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(events(root).length, 0);
});

test("replayShare counts dropped>0 and truncated, share null on empty", () => {
  assert.deepEqual(replayShare([]), { n: 0, droppedN: 0, truncatedN: 0, droppedShare: null });
  const r = replayShare([
    { dropped: 0, truncated: false },
    { dropped: 3, truncated: true },
    { dropped: 1, truncated: 1 },
    { dropped: 0, truncated: true },
  ]);
  assert.deepEqual(r, { n: 4, droppedN: 2, truncatedN: 3, droppedShare: 0.5 });
});

test("retrievalRule: undecided under minSamples or with no share, else MET at >=25% dropped", () => {
  assert.equal(retrievalRule({ n: 0, droppedShare: null }, 50), "undecided");
  assert.equal(retrievalRule({ n: 49, droppedShare: 0.9 }, 50), "undecided");
  assert.equal(retrievalRule({ n: 50, droppedShare: 0.25 }, 50), "MET");
  assert.equal(retrievalRule({ n: 50, droppedShare: 0.24 }, 50), "NOT met");
  assert.equal(RETRIEVAL_DROP_SHARE, 0.25);
});

test("readLocalReplayRows: memory-replay rows since the start day; torn lines and absent log are safe", () => {
  const root = makeTempDir("replay-rows-");
  assert.deepEqual(readLocalReplayRows(root, "2026-09-23"), []);
  mkdirSync(join(root, dirname(TELEMETRY_LOG)), { recursive: true });
  const rows = [
    { ts: "2026-09-22T10:00:00Z", kind: "memory-replay", dropped: 5 },
    { ts: "2026-09-23T10:00:00Z", kind: "memory-replay", dropped: 2 },
    { ts: "2026-09-24T10:00:00Z", kind: "mcp", dropped: 9 },
  ];
  writeFileSync(
    join(root, TELEMETRY_LOG),
    `${rows.map((r) => JSON.stringify(r)).join("\n")}\n{"kind":"memory-replay",torn\n`,
  );
  assert.deepEqual(
    readLocalReplayRows(root, "2026-09-23").map((r) => r.dropped),
    [2],
  );
});
