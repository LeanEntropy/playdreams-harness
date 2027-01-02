// The one screenshot-retention setting (owner request 2026-12-16): how many captures a runner keeps.
// PLAYDREAMS_SCREENSHOT_RETENTION in the env (any env layer) wins over `screenshots.retention` in
// .playdreams/config.json (the Art Studio Settings page), which wins over the default 200. 0 / "off"
// keeps everything; a bad value warns and falls back to 200, never throws.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_RETENTION,
  describeScreenshotRetention,
  LEGACY_RETENTION_ENV,
  MIN_RETENTION,
  parseRetention,
  RETENTION_ENV,
  resolveRetention,
  screenshotRetention,
  setScreenshotRetention,
} from "./screenshot-retention.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function home({ env = null, config = {} } = {}) {
  const root = makeTempDir("shot-retention-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  if (env !== null) writeFileSync(join(root, ".env"), env);
  return root;
}

test("parseRetention: whole numbers from the minimum up, 0 or off keep everything, junk is refused", () => {
  assert.equal(DEFAULT_RETENTION, 200);
  assert.deepEqual(parseRetention("150"), { ok: true, keep: 150 });
  assert.deepEqual(parseRetention(150), { ok: true, keep: 150 });
  assert.deepEqual(parseRetention(" 30 "), { ok: true, keep: 30 });
  for (const off of ["0", 0, "off", "OFF", "all"])
    assert.deepEqual(parseRetention(off), { ok: true, keep: 0 }, String(off));
  assert.deepEqual(parseRetention(String(MIN_RETENTION)), { ok: true, keep: MIN_RETENTION });
  for (const bad of ["lots", "-5", "12.5", "", null, String(MIN_RETENTION - 1), "1e9"]) {
    const r = parseRetention(bad);
    assert.equal(r.ok, false, String(bad));
    assert.equal(typeof r.reason, "string");
  }
});

test("resolveRetention: env beats config beats the default; the legacy web-capture key still counts", () => {
  assert.deepEqual(
    { keep: resolveRetention({}).keep, source: resolveRetention({}).source },
    { keep: 200, source: "default" },
  );
  const cfg = { screenshots: { retention: 80 } };
  assert.equal(resolveRetention({ config: cfg }).keep, 80);
  assert.equal(resolveRetention({ config: cfg }).source, "config");
  const env = { [RETENTION_ENV]: "40" };
  assert.equal(resolveRetention({ env, config: cfg }).keep, 40);
  assert.equal(resolveRetention({ env, config: cfg }).source, "env");
  assert.equal(resolveRetention({ env: { [LEGACY_RETENTION_ENV]: "30" } }).keep, 30);
  assert.equal(
    resolveRetention({ env: { [LEGACY_RETENTION_ENV]: "30" } }).envVar,
    LEGACY_RETENTION_ENV,
  );
  assert.equal(
    resolveRetention({ env: { [RETENTION_ENV]: "50", [LEGACY_RETENTION_ENV]: "30" } }).keep,
    50,
    "the new key wins over the old one",
  );
  assert.equal(
    resolveRetention({ env: { [RETENTION_ENV]: "  " }, config: cfg }).keep,
    80,
    "blank is unset",
  );
  assert.equal(resolveRetention({ env: { [RETENTION_ENV]: "off" } }).keep, 0);
});

test("a bad value warns and falls back to 200, never throws", () => {
  const r = resolveRetention({
    env: { [RETENTION_ENV]: "lots" },
    config: { screenshots: { retention: 80 } },
  });
  assert.equal(r.keep, 200);
  assert.match(r.warning, /PLAYDREAMS_SCREENSHOT_RETENTION/);
  assert.match(r.warning, /200/);
  const c = resolveRetention({ config: { screenshots: { retention: "three" } } });
  assert.equal(c.keep, 200);
  assert.match(c.warning, /screenshots\.retention/);
  assert.equal(resolveRetention({ config: { screenshots: "x" } }).keep, 200);
  assert.equal(resolveRetention({ config: null }).warning, null);
});

test("screenshotRetention reads the project's .env and config.json; a bad file never throws", () => {
  const warned = [];
  const warn = (m) => warned.push(m);
  assert.equal(screenshotRetention(home(), { osEnv: {}, warn }), 200);
  assert.equal(
    screenshotRetention(home({ config: { screenshots: { retention: 60 } } }), { osEnv: {}, warn }),
    60,
  );
  const both = home({ env: `${RETENTION_ENV}=25\n`, config: { screenshots: { retention: 60 } } });
  assert.equal(screenshotRetention(both, { osEnv: {}, warn }), 25);
  assert.equal(screenshotRetention(home(), { osEnv: { [RETENTION_ENV]: "35" }, warn }), 35);
  assert.equal(warned.length, 0);
  assert.equal(
    screenshotRetention(home({ env: `${RETENTION_ENV}=nope\n` }), { osEnv: {}, warn }),
    200,
  );
  assert.equal(warned.length, 1);
  const broken = home();
  writeFileSync(join(broken, ".playdreams", "config.json"), "{ not json");
  assert.equal(screenshotRetention(broken, { osEnv: {}, warn }), 200);
  assert.equal(screenshotRetention(join(broken, "missing"), { osEnv: {}, warn }), 200);
});

test("describeScreenshotRetention names the source, the env key and whether the env overrides the page", () => {
  const d = describeScreenshotRetention(home({ config: { screenshots: { retention: 60 } } }), {
    osEnv: {},
  });
  assert.equal(d.effective, 60);
  assert.equal(d.configured, 60);
  assert.equal(d.source, "config");
  assert.equal(d.envVar, RETENTION_ENV);
  assert.equal(d.default, 200);
  assert.equal(d.min, MIN_RETENTION);
  assert.equal(d.envOverride, false);
  const o = describeScreenshotRetention(
    home({ env: `${RETENTION_ENV}=off\n`, config: { screenshots: { retention: 60 } } }),
    {
      osEnv: {},
    },
  );
  assert.deepEqual([o.effective, o.configured, o.source, o.envOverride], [0, 60, "env", true]);
});

test("setScreenshotRetention writes screenshots.retention, keeps other config, refuses a bad value", () => {
  const root = home({ config: { artStudio: { ignoredFolders: ["x"] } } });
  assert.equal(setScreenshotRetention(root, "120").configured, 120);
  const cfg = JSON.parse(readFileSync(join(root, ".playdreams", "config.json"), "utf8"));
  assert.deepEqual(cfg.artStudio, { ignoredFolders: ["x"] });
  assert.equal(cfg.screenshots.retention, 120);
  assert.equal(setScreenshotRetention(root, "off").configured, 0);
  assert.equal(screenshotRetention(root, { osEnv: {}, warn: () => {} }), 0);
  assert.equal(
    setScreenshotRetention(root, null).configured,
    null,
    "null clears back to the default",
  );
  assert.equal(screenshotRetention(root, { osEnv: {}, warn: () => {} }), 200);
  for (const bad of ["3", "lots", -1])
    assert.throws(
      () => setScreenshotRetention(root, bad),
      (e) => e.code === "BAD_VALUE" && e.status === 400,
      String(bad),
    );
});
