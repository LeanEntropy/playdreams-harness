// Pick-up after a Keys save: re-resolve against the OS snapshot, apply the diff over all keys. A
// publisher switch drops the old file's keys, a cleared key leaves, a Windows mixed-case inherited
// name is replaced, and an overwritten file value never comes back as "OS".
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadEnvInto } from "./env-layers.mjs";
import { applyEnvDiff, createEnvRefresher } from "./env-refresh.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PATH_CTX = { platform: process.platform, home: "/no-such-home-dir", osEnv: {} };

function project(text) {
  const root = makeTempDir("env-refresh-");
  writeFileSync(join(root, ".env"), text);
  return root;
}

// resolveEnv under this test's path policy (the temp dir may sit under the real home).
async function syncResolve() {
  const m = await import("./env-layers.mjs");
  return (opts) => m.resolveEnv({ ...opts, pathCtx: PATH_CTX });
}

test("a cleared key is gone and no stale file value is resurrected as OS", async () => {
  const resolve = await syncResolve();
  const root = project("FIGMA_PAT=fromfile\nGODOT_BIN=C:/g.exe\n");
  const snapshot = { PATH: "/bin" };
  const target = { ...snapshot };
  loadEnvInto(root, target, { pathCtx: PATH_CTX, warn: () => {} });
  assert.equal(target.FIGMA_PAT, "fromfile");
  const r = createEnvRefresher({ root, snapshot, target, resolve });
  writeFileSync(join(root, ".env"), "FIGMA_PAT=\nGODOT_BIN=C:/g.exe\n");
  assert.deepEqual(r.refresh(), ["FIGMA_PAT"]);
  assert.equal("FIGMA_PAT" in target, false, "not read back from the overwritten env");
  assert.equal(target.GODOT_BIN, "C:/g.exe");
  assert.equal(target.PATH, "/bin");
});

test("a publisher switch drops the old file's keys and adds the new one's", async () => {
  const resolve = await syncResolve();
  const a = makeTempDir("env-pub-a-");
  const b = makeTempDir("env-pub-b-");
  writeFileSync(join(a, ".env.publisher"), "OPENAI_API_KEY=a1\nFIGMA_PAT=a2\n", { mode: 0o600 });
  writeFileSync(join(b, ".env.publisher"), "OPENAI_API_KEY=b1\nGEMINI_API_KEY=b3\n", {
    mode: 0o600,
  });
  const root = project(`PUBLISHER_ENV_FILE=${join(a, ".env.publisher")}\n`);
  const target = {};
  const r = createEnvRefresher({ root, snapshot: {}, target, resolve });
  r.refresh();
  writeFileSync(join(root, ".env"), `PUBLISHER_ENV_FILE=${join(b, ".env.publisher")}\n`);
  const changed = r.refresh();
  for (const k of ["OPENAI_API_KEY", "FIGMA_PAT", "GEMINI_API_KEY"])
    assert.ok(changed.includes(k), k);
  assert.equal(target.OPENAI_API_KEY, "b1");
  assert.equal(target.GEMINI_API_KEY, "b3");
  assert.equal("FIGMA_PAT" in target, false);
});

test("win32: every case variant goes before a set or clear", () => {
  const target = { godot_bin: "old", Other: "x" };
  applyEnvDiff(target, { GODOT_BIN: "old" }, { GODOT_BIN: "new" }, "win32");
  assert.deepEqual(target, { Other: "x", GODOT_BIN: "new" });
  const t2 = { Figma_Pat: "v" };
  applyEnvDiff(t2, { FIGMA_PAT: "v" }, {}, "win32");
  assert.deepEqual(t2, {});
  const posix = { godot_bin: "keep" };
  applyEnvDiff(posix, {}, { GODOT_BIN: "new" }, "linux");
  assert.deepEqual(posix, { godot_bin: "keep", GODOT_BIN: "new" });
});

test("the diff names keys only", async () => {
  const resolve = await syncResolve();
  const root = project("FIGMA_PAT=pdcanary_refresh_1\n");
  const r = createEnvRefresher({ root, snapshot: {}, target: {}, resolve });
  writeFileSync(join(root, ".env"), "FIGMA_PAT=pdcanary_refresh_2\n");
  const changed = r.refresh();
  assert.deepEqual(changed, ["FIGMA_PAT"]);
  assert.ok(!JSON.stringify(changed).includes("pdcanary"));
});
