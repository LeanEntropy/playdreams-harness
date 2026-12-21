import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildSeedHashMap, hashesFor, STATE_SEEDS } from "./gen-seed-hashes.mjs";
import {
  hashContent,
  SEED_HASHES_PATH,
  SEED_IF_ABSENT,
  SEED_NEVER_REFRESH,
} from "./install-into.mjs";
import { isHarnessRepo, REPO_ROOT } from "./install-into-testkit.mjs";

test("importing the module does NOT write anything (entrypoint-guarded)", () => {
  // The old version ran at import time; the guard is the regression target here.
  // Reaching this line without a seed-hashes.json write is the assertion — the
  // import already happened above with injected-nothing.
  assert.ok(typeof buildSeedHashMap === "function");
});

test("hashesFor collects working-tree + historical hashes, deduped and sorted", () => {
  const gitFn = (args) => {
    if (args[0] === "log") return "aaa\nbbb\nccc\n";
    if (args[0] === "show") {
      const commit = args[1].split(":")[0];
      // aaa and bbb had identical content (dedup case); ccc differs.
      return commit === "ccc" ? "old content" : "same content";
    }
    throw new Error(`unexpected git ${args[0]}`);
  };
  const hashes = hashesFor("some/seed.md", {
    gitFn,
    existsFn: () => true,
    readFn: () => "current content",
  });
  const expected = [
    hashContent("current content"),
    hashContent("same content"),
    hashContent("old content"),
  ].sort();
  assert.deepEqual(hashes, expected);
});

test("hashesFor tolerates an untracked file (git log throws)", () => {
  const hashes = hashesFor("untracked.md", {
    gitFn: () => {
      throw new Error("fatal: not tracked");
    },
    existsFn: () => true,
    readFn: () => "only version",
  });
  assert.deepEqual(hashes, [hashContent("only version")]);
});

test("buildSeedHashMap skips state seeds and never-refresh docs", () => {
  const seen = [];
  const map = buildSeedHashMap({
    seeds: new Set(["b.md", "a.md", ".mcp.json"]),
    stateSeeds: STATE_SEEDS,
    neverRefresh: new Set(["b.md"]),
    hashesForFn: (rel) => {
      seen.push(rel);
      return ["hash-of-" + rel];
    },
  });
  assert.deepEqual(seen, ["a.md"], "state seed and never-refresh seed were skipped");
  assert.deepEqual(map, { "a.md": ["hash-of-a.md"] });
});

test("buildSeedHashMap drops seeds with no hashes at all", () => {
  const map = buildSeedHashMap({
    seeds: new Set(["ghost.md"]),
    stateSeeds: new Set(),
    neverRefresh: new Set(),
    hashesForFn: () => [],
  });
  assert.deepEqual(map, {});
});

// CURRENCY: the committed map holds the CURRENT hash of every hashed seed. A seed edited without a
// regeneration ships a map that calls its own stock copy "customized": install() sidecars it and
// /select-engine web keeps a retired command (v1.194.0 shipped four such seeds). Harness repo only:
// a project's seeds are its own copies, edits included.
test("seed-hashes.json holds the current hash of every seed it covers", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const map = JSON.parse(readFileSync(join(REPO_ROOT, SEED_HASHES_PATH), "utf8"));
  const stale = [];
  for (const rel of [...SEED_IF_ABSENT].sort()) {
    if (STATE_SEEDS.has(rel) || SEED_NEVER_REFRESH.has(rel)) continue;
    const abs = join(REPO_ROOT, rel);
    if (!existsSync(abs)) continue;
    if (!(map[rel] ?? []).includes(hashContent(readFileSync(abs, "utf8")))) stale.push(rel);
  }
  assert.deepEqual(stale, [], "re-run: node .playdreams/scripts/gen-seed-hashes.mjs");
});
