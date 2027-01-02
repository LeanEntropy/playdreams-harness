import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildBlock } from "./lib/memory-block.mjs";
import { taskOf } from "./lib/memory-select.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { gatherSources, REPLAY_CEILING } from "./memory-replay.mjs";
import {
  RETRIEVAL_DROP_SHARE,
  readLocalReplayRows,
  replayEventData,
  replayShare,
  retrievalRule,
} from "./memory-replay-telemetry.mjs";
import { DESIGN_LOG, TELEMETRY_LOG } from "./paths.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "memory-replay.mjs");
const LOG = `# Design log\n\n${[1, 2, 3].map((n) => `## ${n}. Shop prices ${n}\n\n${n} ${"x".repeat(1200)}\n`).join("\n")}`;
const MEM = "# Memory\n\n- pinned fact one\n- pinned fact two\n";
const matched = [1, 2, 3].map((n) => ({ id: `LOG-${n}`, title: "x", text: "x".repeat(1300) }));

test("replayEventData: counts, chars and a truncation flag", () => {
  const r = buildBlock({ role: "civi", matched, memoryContent: MEM });
  assert.equal(r.pinnedChars, r.pinnedFull);
  assert.deepEqual(replayEventData("civi", r), {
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

test("replayEventData: nothing dropped and pinned whole -> not truncated; a cut pinned part is", () => {
  const whole = replayEventData("civi", buildBlock({ matched: [matched[0]], memoryContent: MEM }));
  assert.deepEqual([whole.dropped, whole.truncated], [0, false]);
  const big = `# Memory\n\n${Array.from({ length: 80 }, (_, i) => `- fact ${i} ${"y".repeat(30)}`).join("\n")}`;
  const cut = buildBlock({ memoryContent: big });
  assert.ok(cut.pinnedChars < cut.pinnedFull);
  assert.equal(replayEventData("civi", cut).truncated, true);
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
  const args = [CLI, "--agent", "civi", "--root", root, "--task", "shop prices"];
  const out = execFileSync(process.execPath, args, { windowsHide: true, encoding: "utf8" });
  const task = taskOf({ prompt: "shop prices" });
  assert.equal(out, `${gatherSources("civi", { root, task, showTask: true }).block}\n`);
  const ev = events(root);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, "memory-replay");
  assert.equal(ev[0].agent, "civi");
  assert.equal(ev[0].emitted, 3);
  assert.equal(ev[0].truncated, false);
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
