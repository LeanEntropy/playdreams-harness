import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import {
  cleanTreeLines,
  dirtyPaths,
  isVolatile,
  plannedWrites,
  updateOwnedDirty,
  VOLATILE_RE,
} from "./update-clean-tree.mjs";

const hash = (t) => createHash("sha256").update(String(t)).digest("hex");
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("dirtyPaths: plain, untracked, rename (both sides) and quoted paths", () => {
  const porcelain = [
    " M .playdreams/var/tracking/milestones.jsonl",
    "?? new.txt",
    "R  old/a.mjs -> new/b.mjs",
    ' M "dir with space/f.md"',
    'R  "x y.md" -> "z w.md"',
    "",
  ].join("\n");
  assert.deepEqual(dirtyPaths(porcelain), [
    ".playdreams/var/tracking/milestones.jsonl",
    "new.txt",
    "new/b.mjs",
    "old/a.mjs",
    "dir with space/f.md",
    "z w.md",
    "x y.md",
  ]);
});

test("dirtyPaths: a trimmed first line (gitRunner trims stdout) still parses", () => {
  assert.deepEqual(dirtyPaths("M a.txt\n M b.txt"), ["a.txt", "b.txt"]);
  assert.deepEqual(dirtyPaths(""), []);
  assert.deepEqual(dirtyPaths("\r\n"), []);
});

test("isVolatile: telemetry logs and tool-currency state; nothing else", () => {
  assert.equal(isVolatile(".playdreams/var/tracking/milestones.jsonl"), true);
  assert.equal(isVolatile(".playdreams/var/tracking/"), true);
  assert.equal(isVolatile(".playdreams/var/tool-currency/update.lock"), true);
  assert.equal(isVolatile(".playdreams\\var\\tracking\\x.jsonl"), true);
  assert.equal(isVolatile(".playdreams/var/state/scope-state.json"), false);
  assert.equal(isVolatile("src/var/tracking/x"), false);
  assert.ok(VOLATILE_RE.test(".playdreams/var/tracking/model-runs.jsonl"));
});

test("isVolatile: agent worktree directories (untracked dir and files beneath)", () => {
  assert.equal(isVolatile(".claude/worktrees/"), true);
  assert.equal(isVolatile(".claude/worktrees/x/"), true);
  assert.equal(isVolatile(".claude/worktrees/x/src/a.mjs"), true);
  assert.equal(isVolatile(".worktrees/"), true);
  assert.equal(isVolatile(".worktrees/y/a.txt"), true);
  assert.equal(isVolatile(".claude\\worktrees\\x\\a.txt"), true);
  assert.equal(isVolatile(".claude/worktree-notes.md"), false);
  assert.equal(isVolatile("src/.worktrees/a.txt"), false);
  assert.equal(isVolatile(".claude/settings.json"), false);
});

test("updateOwnedDirty: the generated engine manual is the update's own, a neighbour is not", () => {
  const paths = [".claude/engine-manual.md", ".claude/engine-manual.md.txt"];
  const r = updateOwnedDirty({ root: ".", hash, paths });
  assert.deepEqual(r, { owned: [paths[0]], foreign: [paths[1]] });
});

test("updateOwnedDirty: an install-written file is owned only while its bytes are unchanged", () => {
  const root = makeTempDir("clean-tree-");
  try {
    put(root, ".playdreams/scripts/a.mjs", "as installed\n");
    put(root, ".playdreams/scripts/b.mjs", "edited after install\n");
    put(
      root,
      ".playdreams/var/state/last-install.json",
      JSON.stringify({
        at: "x",
        written: {
          ".playdreams/scripts/a.mjs": hash("as installed\n"),
          ".playdreams/scripts/b.mjs": hash("as installed b\n"),
          ".playdreams/scripts/gone.mjs": hash("deleted\n"),
        },
      }),
    );
    const r = updateOwnedDirty({
      root,
      hash,
      paths: [
        ".playdreams/scripts/a.mjs",
        ".playdreams/scripts/b.mjs",
        ".playdreams/scripts/gone.mjs",
      ],
    });
    assert.deepEqual(r.owned, [".playdreams/scripts/a.mjs"]);
    assert.deepEqual(r.foreign, [".playdreams/scripts/b.mjs", ".playdreams/scripts/gone.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateOwnedDirty: post-steps stamp counts like last-install", () => {
  const root = makeTempDir("clean-tree-");
  try {
    put(root, "CLAUDE.md", "migrated\n");
    put(
      root,
      ".playdreams/var/state/post-steps.json",
      JSON.stringify({ touched: { "CLAUDE.md": hash("migrated\n") } }),
    );
    const r = updateOwnedDirty({ root, hash, paths: ["CLAUDE.md"] });
    assert.deepEqual(r, { owned: ["CLAUDE.md"], foreign: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateOwnedDirty: volatile, sidecar, install-base and generated layer are owned; the rest foreign", () => {
  const root = makeTempDir("clean-tree-");
  try {
    const owned = [
      ".playdreams/var/tracking/milestones.jsonl",
      ".mcp.json.harness-new",
      ".playdreams/install-base/manifest.json",
      ".playdreams/install-base/blobs/abc",
      ".claude/skills/x/SKILL.md",
      ".claude/contexts/c.md",
      ".claude/agents/jen.md",
    ];
    const foreign = ["Game/main.gd", ".claude/settings.json", ".claude/commands/x.md"];
    const r = updateOwnedDirty({ root, hash, paths: [...owned, ...foreign] });
    assert.deepEqual(r.owned, owned);
    assert.deepEqual(r.foreign, foreign);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateOwnedDirty: no stamps and a malformed stamp both fail closed (foreign)", () => {
  const root = makeTempDir("clean-tree-");
  try {
    put(root, "a.txt", "x");
    assert.deepEqual(updateOwnedDirty({ root, hash, paths: ["a.txt"] }).foreign, ["a.txt"]);
    put(root, ".playdreams/var/state/last-install.json", "{not json");
    assert.deepEqual(updateOwnedDirty({ root, hash, paths: ["a.txt"] }).foreign, ["a.txt"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isVolatile: var/memory and var/lessons are volatile; var/state, var/dani, var/companion are not", () => {
  assert.equal(isVolatile(".playdreams/var/memory/handoff.md"), true);
  assert.equal(isVolatile(".playdreams/var/memory/transcript-index/a.bin"), true);
  assert.equal(isVolatile(".playdreams/var/lessons/x.jsonl"), true);
  assert.equal(isVolatile(".playdreams/var/state/scope-state.json"), false);
  assert.equal(isVolatile(".playdreams/var/dani/growth-model.json"), false);
  assert.equal(isVolatile(".playdreams/var/companion/pages/a.page.json"), false);
});

test("plannedWrites: copied/refreshed/removed/engine-foreign, both shipped and game-dir spellings", () => {
  const w = plannedWrites(
    {
      copied: ["a.md"],
      refreshed: ["autoloads/s.gd"],
      removed: ["r.md"],
      engineForeignRemoved: ["e.md"],
    },
    (r) => (r.startsWith("autoloads/") ? `Game/${r}` : r),
  );
  assert.deepEqual(w.sort(), ["Game/autoloads/s.gd", "a.md", "autoloads/s.gd", "e.md", "r.md"]);
});

test("cleanTreeLines: one line per blocking path, by mode", () => {
  const v = { blocking: [{ path: "a", reason: "tracked change (M)" }] };
  assert.match(cleanTreeLines(v, "block")[0], /^\[update\] BLOCKED by 1 path/);
  assert.match(cleanTreeLines(v, "force")[0], /--force: proceeding past 1/);
  assert.match(cleanTreeLines(v, "dry-run")[0], /would be BLOCKED by 1/);
  assert.equal(cleanTreeLines(v, "block")[1], "    a — tracked change (M)");
  assert.deepEqual(cleanTreeLines({ blocking: [] }, "dry-run"), ["[update] clean-tree gate: PASS"]);
  assert.deepEqual(cleanTreeLines({ blocking: [] }, "block"), []);
});
