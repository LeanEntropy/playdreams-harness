// @policy-exempt: behaviour test of the studio-rewake wait; reads the two stock settings files by name
// studio-rewake's long wait (D2): the cap from studio.wakeHours and its clamp, the poll interval
// stepping from 500 ms to 2 s after 10 min, a dead Claude Code ending the wait, and the registered
// hook timeout covering the longest cap. Every wait runs on an injected clock.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { INBOX_INDEX_REL } from "../scripts/lib/studio-inbox-context.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { WAKE_HOURS } from "../scripts/playdreams-mcp/config.mjs";
import { poll, shouldPoll } from "./studio-rewake.mjs";
import { capMsOf, HOOK_TIMEOUT_S, HOUR_MS, intervalAt } from "./studio-rewake-wait.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const S1 = "11111111-aaaa-4bbb-8ccc-000000000001";
const ENTRY = {
  type: "command",
  command: 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/studio-rewake.mjs"',
  asyncRewake: true,
  timeout: HOOK_TIMEOUT_S,
};
function put(root, rel, data) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data));
}
function project(config) {
  const root = makeTempDir("studio-rewake-wait-");
  put(root, ".claude/settings.json", { hooks: { Stop: [{ matcher: "", hooks: [ENTRY] }] } });
  put(root, ".playdreams/var/state/studio/host.json", {
    protocol: 2,
    nonce: "n1",
    pid: process.pid,
    port: 1,
  });
  put(root, INBOX_INDEX_REL, { claimable: [], boundSessions: [] });
  if (config) put(root, ".playdreams/config.json", config);
  return root;
}
function clock() {
  const c = { t: 0, steps: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => {
    c.steps.push(ms);
    c.t += ms;
  };
  return c;
}

test("the cap follows studio.wakeHours, default 8 h, clamped to 0.15-12 h", () => {
  assert.equal(capMsOf(undefined), 8 * HOUR_MS);
  assert.equal(capMsOf({ studio: { wakeHours: 2 } }), 2 * HOUR_MS);
  assert.equal(capMsOf({ studio: { wakeHours: 100 } }), 12 * HOUR_MS);
  assert.equal(capMsOf({ studio: { wakeHours: 0 } }), 0.15 * HOUR_MS);
  for (const bad of ["8", null, Number.NaN, Number.POSITIVE_INFINITY])
    assert.equal(capMsOf({ studio: { wakeHours: bad } }), 8 * HOUR_MS, String(bad));
});

test("a poll uses the configured cap and steps from 500 ms to 2 s after 10 min", async () => {
  const root = project({ studio: { wakeHours: 0.5 } });
  const c = clock();
  const r = await poll({ root, session: S1, now: c.now, sleep: c.sleep });
  assert.equal(r.outcome, "cap");
  assert.equal(c.t, 0.5 * HOUR_MS);
  const fast = c.steps.filter((ms) => ms === 500).length;
  assert.equal(fast, 1_200, "10 min at 500 ms");
  assert.ok(
    c.steps.slice(fast).every((ms) => ms === 2_000),
    "then every 2 s",
  );
  assert.equal(intervalAt(599_999), 500);
  assert.equal(intervalAt(600_000), 2_000);
});

test("a dead Claude Code ends the wait within the 10 s liveness check", async () => {
  const root = project();
  const c = clock();
  let claudeAlive = true;
  const isAlive = (pid) => (pid === 4242 ? claudeAlive : pid === process.pid);
  const sleep = async (ms) => {
    await c.sleep(ms);
    if (c.t === 30_000) claudeAlive = false;
  };
  const r = await poll({ root, session: S1, claudePid: 4242, now: c.now, sleep, isAlive });
  assert.equal(r.outcome, "claude-gone");
  assert.ok(c.t <= 40_000, `ended at ${c.t} ms`);
});

test("a synchronous registration never waits, whatever the cap", () => {
  const root = project({ studio: { wakeHours: 12 } });
  const { asyncRewake: _a, ...sync } = ENTRY;
  put(root, ".claude/settings.json", { hooks: { Stop: [{ matcher: "", hooks: [sync] }] } });
  const env = { CLAUDE_PROJECT_DIR: root };
  assert.equal(
    shouldPoll({ session_id: S1, hook_event_name: "Stop" }, { env, claudePid: null }),
    null,
  );
});

test("the stock hook timeout outlives the longest cap, asyncRewake on, in both settings files", () => {
  assert.equal(HOOK_TIMEOUT_S, WAKE_HOURS.max * 3600 + 60);
  for (const rel of [".claude/settings.json", ".playdreams/profiles/art/settings.json"]) {
    const hooks = JSON.parse(readFileSync(join(ROOT, rel), "utf8")).hooks;
    const entries = ["Stop", "SessionStart"].flatMap((ev) =>
      (hooks[ev] ?? []).flatMap((g) => g.hooks).filter((e) => /studio-rewake\.mjs/.test(e.command)),
    );
    assert.equal(entries.length, 2, rel);
    for (const e of entries) {
      assert.equal(e.asyncRewake, true, rel);
      assert.ok(e.timeout >= HOOK_TIMEOUT_S, `${rel}: timeout ${e.timeout}`);
    }
  }
});
