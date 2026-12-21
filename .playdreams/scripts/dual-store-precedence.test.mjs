// Dual-store precedence guard: committed project memory is authoritative and is the ONLY memory the
// harness injects/replays; Claude Code's user-level auto-memory (~/.claude/.../memory/) is per-machine
// and never reaches a dispatch. Enforces the rule documented in _memory-budget.md ("Two memory stores").
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { composeBanner, gather } from "../hooks/session-banner.mjs";
import { personaIds } from "./lib/roles.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { writeDaily } from "./memory-daily.mjs";
import * as replay from "./memory-replay.mjs";
import { memoryWarnings } from "./memory-status.mjs";
import { datedMemory, GAME_MEMORY, SESSION_NOTES, TELEMETRY_LOG } from "./paths.mjs";

// A path is a user-level-store path if it is absolute, sits under the home dir, or names a `.claude`
// segment — the shape of ~/.claude/projects/<x>/memory/. Project memory is none of these.
function isUserLevelPath(p) {
  if (isAbsolute(p)) return true;
  if (p.startsWith("~")) return true;
  const home = homedir();
  if (home && p.startsWith(home)) return true;
  return p.split(/[\\/]/).includes(".claude");
}

test("project memory source constants are repo-relative, never the user-level store", () => {
  const sources = [GAME_MEMORY, SESSION_NOTES, datedMemory("2026-09-19")];
  for (const p of sources) {
    assert.ok(!isUserLevelPath(p), `source is a project path, not the user store: ${p}`);
  }
});

test("the banner injects only project sources — a user-level MEMORY.md is never read", () => {
  const root = makeTempDir("pd-dualstore-");
  const now = new Date("2026-09-19T12:00:00Z");
  // Project memory the banner SHOULD inject.
  writeDaily(root, "2026-09-19", "TODAY-AUTO-SNAPSHOT\n"); // creates .playdreams/var/memory/
  writeFileSync(join(root, GAME_MEMORY), "PROJECT-FACTS-KEEP\n- authoritative game fact\n");
  writeFileSync(join(root, SESSION_NOTES), "## Status\n\nNOTES-KEEP current status line\n");
  // A colliding user-level store INSIDE the temp root: same MEMORY.md filename, under a .claude path.
  // gather() must never reach it — it reads only the project constants relative to `root`.
  const userDir = join(root, ".claude", "projects", "x", "memory");
  mkdirSync(userDir, { recursive: true });
  writeFileSync(join(userDir, "MEMORY.md"), "USER-LEVEL-LEAK must never be injected\n");

  const banner = composeBanner(gather(root, now));

  assert.match(banner, /PROJECT-FACTS-KEEP/, "root MEMORY.md is injected");
  assert.match(banner, /NOTES-KEEP/, "session-notes is injected");
  assert.ok(!banner.includes("USER-LEVEL-LEAK"), "the user-level store is NEVER injected");
});

// The per-agent replay allowlist is part of the contract: if the accessor disappears, this FAILS
// loudly rather than skipping, so the exclusion can never go silently unchecked.
test("per-agent replay allowlist excludes the user-level store", () => {
  assert.equal(
    typeof replay.replaySourcesFor,
    "function",
    "memory-replay.mjs must export replaySourcesFor(agent) — the dual-store guard depends on it",
  );
  for (const agent of personaIds()) {
    const { sources } = replay.replaySourcesFor(agent);
    assert.ok(Array.isArray(sources) && sources.length > 0, `${agent} has replay sources`);
    for (const p of sources) {
      assert.ok(!isUserLevelPath(String(p)), `replay source for ${agent} is a project path: ${p}`);
    }
  }
});
test("the banner reports the user store by label and numbers only — no content, no home path", () => {
  const root = makeTempDir("pd-dualstore-am-");
  const home = makeTempDir("pd-dualstore-home-");
  const dir = join(home, ".claude", "projects", "x", "memory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "MEMORY.md"), `USER-STORE-CONTENT ${"x".repeat(26000)}\n`);
  const env = { PLAYDREAMS_AUTO_MEMORY_DIR: dir };
  const banner = composeBanner(
    gather(root, new Date("2026-09-19T12:00:00Z"), { env, homedir: home }),
  );
  assert.match(banner, /\[auto-memory\] confirmed/);
  assert.ok(!banner.includes("USER-STORE-CONTENT"), "no user-store content in the banner");
  assert.ok(!banner.includes(home), "no home-directory path in the banner");
  assert.ok(!banner.includes(homedir()), "no real home-directory path in the banner");
});

test("memory-status telemetry carries no home-directory path component", () => {
  const root = makeTempDir("pd-dualstore-tel-");
  const home = makeTempDir("pd-dualstore-telhome-");
  const dir = join(home, "mem");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "MEMORY.md"), "x".repeat(26000));
  memoryWarnings(root, { env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir }, homedir: home, record: true });
  const log = readFileSync(join(root, TELEMETRY_LOG), "utf8");
  assert.match(log, /"memory-status"/);
  assert.ok(!log.includes(home) && !log.includes(homedir()));
});
