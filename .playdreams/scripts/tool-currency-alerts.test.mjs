// The [tools] block: Unsupported every startup until fixed / snoozed (max 7 days) / dismissed;
// Newer at most once per 7 days per (tool, target); a dismissal holds until its fingerprint changes;
// startup only; Git/file: refs never alert. Plus the banner-path proof: no network, no spawn beyond
// the one shared scheduler launch, and Godot read from the engine-version cache only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import {
  dismiss,
  LATEST_FILE,
  NEWER_EVERY_MS,
  PREFS_FILE,
  readPrefs,
  snooze,
  toolsBanner,
  toolsSessionParts,
} from "./tool-currency-alerts.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (d) => new Date(NOW - d * DAY).toISOString();
const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const setVersion = (root, v) =>
  put(root, ".playdreams/mcp-servers/node_modules/@upstash/context7-mcp/package.json", {
    name: "@upstash/context7-mcp",
    version: v,
  });
function project({ min = null, cfg = {} } = {}) {
  const root = makeTempDir("tool-alerts-");
  put(root, ".playdreams/config.json", { engine: "godot", ...cfg });
  setVersion(root, "3.2.3");
  put(root, ".playdreams/var/state/engine-version-cache.json", {
    bin: "nowhere",
    mtime: 1,
    version: { full: "4.6.2.stable" },
  });
  put(root, LATEST_FILE, {
    tools: {
      context7: {
        versions: [
          { version: "4.5.0", publishedAt: daysAgo(30) },
          { version: "3.2.3", publishedAt: daysAgo(300) },
        ],
      },
      godot: {
        versions: [
          { version: "4.7.2-stable", publishedAt: daysAgo(80) },
          { version: "4.6.2-stable", publishedAt: daysAgo(200) },
        ],
      },
    },
  });
  if (min) put(root, ".playdreams/tool-compat.json", { serial: 1, tools: { context7: { min } } });
  return root;
}
const banner = (root, now = NOW, record = true) =>
  toolsBanner(root, { now, record, os: "windows", env: {} });

test("startup only: resume, clear and compact print nothing", () => {
  const root = project();
  for (const source of ["resume", "clear", "compact", null])
    assert.deepEqual(
      toolsSessionParts(root, { source, now: NOW, launch: () => {} }),
      {},
      String(source),
    );
  const p = toolsSessionParts(root, { source: "startup", now: NOW, launch: () => {} });
  assert.match(
    p.toolsUpdates,
    /^\[tools\] updates: context7 3\.2\.3 → 4\.5\.0 \(major, unverified\)\. Ask me to plan an update\.$/m,
  );
});

test("Newer: at most once per 7 days per (tool, target); a new target shows at once", () => {
  const root = project();
  assert.match(banner(root).offer, /context7 3\.2\.3 → 4\.5\.0/);
  assert.doesNotMatch(banner(root, NOW + DAY).offer ?? "", /context7/);
  assert.equal(banner(root, NOW + DAY, false).offer?.includes("context7") ?? false, false);
  assert.match(banner(root, NOW + NEWER_EVERY_MS + 1).offer, /context7/);
  const later = NOW + NEWER_EVERY_MS + 2 * DAY;
  assert.doesNotMatch(banner(root, later).offer ?? "", /context7/);
  const c = JSON.parse(readFileSync(join(root, LATEST_FILE), "utf8"));
  c.tools.context7.versions.unshift({ version: "4.6.0", publishedAt: daysAgo(20) });
  writeFileSync(join(root, LATEST_FILE), JSON.stringify(c));
  assert.match(banner(root, later).offer, /context7 3\.2\.3 → 4\.6\.0/);
});

test("record:false (/game-status) never stamps the throttle", () => {
  const root = project();
  banner(root, NOW, false);
  assert.deepEqual(readPrefs(root).shown, {});
});

test("Below the floor: an INFO line every startup until snoozed (max 7 days) or fixed", () => {
  const root = project({ min: "4.0.0" });
  for (let i = 0; i < 3; i++)
    assert.match(
      banner(root, NOW + i * 60_000).critical,
      /^\[tools\] context7 3\.2\.3 is below the harness minimum 4\.0\.0\. It still runs; update it if you like\.$/,
    );
  const s = snooze(root, "context7", 30, { now: NOW });
  assert.equal(s.days, 7, "a snooze never exceeds 7 days");
  assert.equal(banner(root, NOW + 6 * DAY).critical, null);
  assert.match(banner(root, NOW + 7 * DAY + 1).critical, /below the harness minimum/);
  setVersion(root, "4.5.0");
  assert.equal(banner(root, NOW + 8 * DAY).critical, null, "fixed");
});

test("dismissal holds until the fingerprint (version, reason, target) changes", () => {
  const root = project({ min: "4.0.0" });
  assert.equal(dismiss(root, "context7", { now: NOW }).ok, true);
  const d = readPrefs(root).dismissed.context7;
  assert.deepEqual([d.tool, d.installed, d.recommended], ["context7", "3.2.3", "4.5.0"]);
  assert.match(d.reason, /below the harness minimum/);
  for (let i = 1; i < 20; i++) assert.equal(banner(root, NOW + i * DAY).critical, null);
  setVersion(root, "3.3.0");
  assert.match(
    banner(root, NOW + 21 * DAY).critical,
    /context7 3\.3\.0 is below the harness minimum/,
    "installed changed",
  );
  dismiss(root, "context7", { now: NOW });
  put(root, ".playdreams/tool-compat.json", { serial: 2, tools: { context7: { min: "4.1.0" } } });
  assert.match(
    banner(root, NOW + 22 * DAY).critical,
    /below the harness minimum 4\.1\.0/,
    "reason changed",
  );
  assert.equal(dismiss(root, "no-such-tool", { now: NOW }).ok, false);
});

test("Godot: in-minor patch is an update; a new minor is one dismissible info line", () => {
  const root = project();
  const c = JSON.parse(readFileSync(join(root, LATEST_FILE), "utf8"));
  c.tools.godot.versions.unshift({ version: "4.6.3-stable", publishedAt: daysAgo(40) });
  writeFileSync(join(root, LATEST_FILE), JSON.stringify(c));
  const out = banner(root, NOW, false).offer;
  assert.match(out, /Godot 4\.6\.2\.stable → 4\.6\.3-stable/);
  assert.match(out, /^\[tools\] Godot 4\.7\.2-stable is out .*\/upgrade-engine/m);
  dismiss(root, "godot-minor", { now: NOW });
  assert.doesNotMatch(banner(root, NOW, false).offer, /4\.7\.2/);
});

test("Godot: the new-version line names the game's own version, not the computer's", () => {
  const root = project();
  const line = () => /^\[tools\] Godot 4\.7.*$/m.exec(banner(root, NOW, false).offer ?? "")?.[0];
  const game = (v) => put(root, "project.godot", `config/features=PackedStringArray("${v}")\n`);
  assert.match(line(), /is out \(this computer has 4\.6\.2\.stable\)/);
  game("4.5");
  assert.match(line(), /\(this game is on 4\.5, this computer has 4\.6\.2\.stable\)/);
  assert.match(line(), /stays on its version until you choose/);
  game("4.7");
  assert.equal(line(), undefined);
});

test("a Git / file: UPM reference never alerts; toolCurrency.enabled=false silences everything", () => {
  const root = makeTempDir("tool-alerts-unity-");
  put(root, ".playdreams/config.json", { engine: "unity", gameDir: "." });
  put(root, "Packages/manifest.json", {
    dependencies: { "com.ivanmurzak.unity.mcp": "file:../plugin" },
  });
  put(root, ".playdreams/tool-compat.json", {
    serial: 1,
    tools: { "unity-plugin": { min: "9.0.0" } },
  });
  assert.deepEqual(banner(root), { critical: null, offer: null });
  const off = project({ min: "4.0.0", cfg: { toolCurrency: { enabled: false } } });
  assert.deepEqual(banner(off), { critical: null, offer: null });
});

// The banner path in a child process with child_process, fetch and fs spied BEFORE any harness
// module loads (syncBuiltinESMExports makes the spies reach named ESM imports too).
const ALERTS = pathToFileURL(
  fileURLToPath(new URL("./tool-currency-alerts.mjs", import.meta.url)),
).href;
const SPY = `
import cp from "node:child_process"; import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const log = { spawn: [], fetch: [], reads: [] };
for (const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"])
  cp[k] = (...a) => { log.spawn.push([k, String(a[0]), (a[1] || []).map(String)]); return { unref() {}, on() {}, pid: 1, status: 0, stdout: "", stderr: "" }; };
globalThis.fetch = async (u) => { log.fetch.push(String(u)); throw new Error("no network"); };
const rf = fs.readFileSync; fs.readFileSync = (p, ...a) => { log.reads.push(String(p)); return rf(p, ...a); };
syncBuiltinESMExports();
const { toolsSessionParts } = await import(process.env.ALERTS);
const parts = toolsSessionParts(process.env.ROOT, { source: "startup" });
process.stdout.write(JSON.stringify({ log, parts }));
`;

test("banner path: no network, one detached scheduler spawn at most, Godot from the cache only", () => {
  const root = project();
  put(root, ".playdreams/template-manifest.json", { templateVersion: "1.0.0" });
  const godotBin = put(root, "bin/godot.exe", "fake");
  put(root, ".env", `GODOT_BIN=${godotBin}\n`);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", SPY], {
    windowsHide: true,
    env: {
      ...spawnEnvForTests(),
      PLAYDREAMS_TEST_CHILD: "", // spawn is a spy here, so the launch must really be asked for
      ALERTS,
      ROOT: root,
      GODOT_BIN: godotBin,
      HARNESS_TELEMETRY_AUTOSEND: "false",
    },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const { log, parts } = JSON.parse(r.stdout);
  assert.deepEqual(log.fetch, [], "no network on the banner path");
  assert.equal(log.spawn.length, 1, JSON.stringify(log.spawn));
  assert.equal(log.spawn[0][0], "spawn");
  assert.match(log.spawn[0][2].join(" "), /refresh-scheduler\.mjs --run --root/);
  assert.ok(!log.reads.some((p) => p === godotBin), "the Godot binary is never read or run");
  const state = log.reads
    .filter((p) => /[\\/]var[\\/]state[\\/]/.test(p))
    .map((p) => p.split(/[\\/]/).pop());
  for (const f of state)
    assert.ok(
      [
        "engine-version-cache.json",
        "tool-latest.json",
        "tool-cli-versions.json",
        "tool-currency-prefs.json",
        "codex-catalog.json",
        "codex-models.json",
        "refresh-scheduler.json",
        "update-check.json",
        "scope-state.json",
      ].includes(f),
      `unexpected state read: ${f}`,
    );
  assert.ok(state.includes("engine-version-cache.json"));
  assert.match(parts.toolsUpdates, /context7/);
  assert.match(readFileSync(join(root, PREFS_FILE), "utf8"), /context7@4\.5\.0/);
});
