import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { fitSessionStart } from "./banner-fit.mjs";
import { dispatch as pretool } from "./pretool-dispatch.mjs";
import { composeBanner, gather } from "./session-banner.mjs";
import { dispatch as stop } from "./stop-dispatch.mjs";
import { decide, isGitCommit, runStopGate } from "./teardown-leak-gate.mjs";

const bash = (command, tool = "Bash") => ({ tool_name: tool, tool_input: { command } });
const LEAK = {
  kind: "hash-match",
  severity: "high",
  path: "Game/art/shadow.png",
  source: "com.ref@1:art/tile_shadow.png",
  tracked: true,
};
const scanOpen = () => ({ open: [LEAK], warnings: [] });
const noScan = () => {
  throw new Error("the scan must not run");
};

function tmp({ teardown }) {
  const root = makeTempDir("teardown-gate-");
  if (teardown) mkdirSync(join(root, ".playdreams", "var", "teardown", "ref"), { recursive: true });
  return root;
}

test("nothing is ever blocked — not even staging a teardown path (the dir is gitignored instead)", () => {
  const root = tmp({ teardown: true });
  try {
    for (const cmd of [
      "git add -f .playdreams/var/teardown/ref/ledger.jsonl",
      "git commit -m wip -- .playdreams/var/teardown/ref/decisions.md",
      "git commit -am wip",
    ])
      for (const tool of ["Bash", "PowerShell"])
        assert.equal(decide(bash(cmd, tool), { root, scan: scanOpen }).block, false, cmd);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a commit with research-derived assets WARNS: testing is fine, release will be blocked", () => {
  const root = tmp({ teardown: true });
  try {
    const d = decide(bash("git commit -m ok -- Game/main.gd"), { root, scan: scanOpen });
    assert.deepEqual([d.block, d.warn], [false, true]);
    assert.match(d.reason, /research-only asset Game\/art\/shadow\.png is in the game/);
    assert.match(d.reason, /allowed for testing, will block any production\/release build/);
    assert.match(d.reason, /git rm --cached -- "Game\/art\/shadow\.png"/);
    assert.equal(decide(bash("git add Game/main.gd"), { root, scan: noScan }).block, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no teardown: commits are not scanned; quoted mentions are not commands", () => {
  const root = tmp({ teardown: false });
  try {
    for (const cmd of ["git commit -m x", 'echo "git commit"', "git status"])
      assert.equal(decide(bash(cmd), { root, scan: noScan }).warn, undefined, cmd);
    assert.equal(isGitCommit(["git", "-C", "x", "commit", "-m", "y"]), true);
    assert.equal(isGitCommit(["echo", "git", "commit"]), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Stop scan gives a notice, never a block, and is inert without a teardown", () => {
  const none = tmp({ teardown: false });
  const some = tmp({ teardown: true });
  try {
    assert.deepEqual(runStopGate({ cwd: none, scan: noScan }), { block: false });
    const r = runStopGate({ cwd: some, scan: scanOpen });
    assert.equal(r.block, false);
    assert.match(r.notice, /allowed for testing/);
  } finally {
    rmSync(none, { recursive: true, force: true });
    rmSync(some, { recursive: true, force: true });
  }
});

test("routed: pretool-dispatch never denies here; stop-dispatch carries the notice without blocking", () => {
  assert.equal(pretool(bash("git add -f .playdreams/var/teardown/ref")).block, false);
  const noop = () => ({ block: false });
  const base = {
    reconcileFn() {},
    verifyFn: noop,
    balancingFn: noop,
    driftFn: () => [],
    artFn: () => ({}),
  };
  const s = stop({ ...base, teardownFn: () => ({ block: false, notice: "N" }) });
  assert.deepEqual([s.block, s.notice], [false, "N"]);
});

test("SessionStart repeats the warning while the last scan found research-only assets", () => {
  const root = tmp({ teardown: true });
  try {
    mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "state", "teardown-leaks.json"),
      JSON.stringify({ at: "2026-09-30T00:00:00Z", open: [LEAK], warnings: [] }),
    );
    const parts = gather(root);
    assert.match(parts.teardownLeak, /^\[teardown\] 1 research-only asset\(s\) in the game/);
    assert.match(composeBanner(parts), /will block any production\/release build/);
    assert.match(fitSessionStart(parts, 1200), /\[teardown\]/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
