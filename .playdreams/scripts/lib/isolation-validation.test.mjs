import assert from "node:assert/strict";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "./env-child.mjs";
import { ISOLATION_VALIDATION, recordIsolationValidation } from "./isolation-validation.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const read = (root) => JSON.parse(readFileSync(path.join(root, ISOLATION_VALIDATION), "utf8"));
const NOW = () => "2026-10-15T00:00:00.000Z";

test("the record lives under .playdreams/var/state", () => {
  assert.equal(ISOLATION_VALIDATION, ".playdreams/var/state/isolation-validation.json");
});

test("a smoke run then a capture run merge into ONE entry per os+project", () => {
  const root = makeTempDir("iso-val-");
  const iso = { os: "win32", savePersistedWithinRun: true, userFilesWritten: true };
  const w1 = recordIsolationValidation(root, {
    isolation: iso,
    project: "proj",
    smokeOk: true,
    now: NOW,
  });
  assert.equal(w1.ok, true);
  recordIsolationValidation(root, { isolation: iso, project: "proj", captureOk: false, now: NOW });
  const s = read(root);
  assert.equal(s.runs.length, 1);
  assert.deepEqual(s.runs[0], {
    os: "win32",
    project: "proj",
    smokeOk: true,
    captureOk: false,
    savePersistedWithinRun: true,
    userFilesWritten: true,
    updatedAt: "2026-10-15T00:00:00.000Z",
  });
});

test("a field the run did not measure stays null (unverifiable), never a pass", () => {
  const root = makeTempDir("iso-val-");
  recordIsolationValidation(root, {
    isolation: { os: "linux", savePersistedWithinRun: false },
    project: "p",
    smokeOk: false,
    now: NOW,
  });
  const [e] = read(root).runs;
  assert.equal(e.captureOk, null);
  assert.equal(e.smokeOk, false);
});

test("persistence is null until measured; observed files never count as a save+readback", () => {
  const root = makeTempDir("iso-val-");
  const rec = (isolation) =>
    recordIsolationValidation(root, { isolation: { os: "linux", ...isolation }, project: "p" });
  rec({ savePersistedWithinRun: null, userFilesWritten: true });
  let [e] = read(root).runs;
  assert.equal(e.savePersistedWithinRun, null, "unmeasured stays null");
  assert.equal(e.userFilesWritten, true);
  rec({ savePersistedWithinRun: false, userFilesWritten: false });
  [e] = read(root).runs;
  assert.equal(e.savePersistedWithinRun, false, "a measured false replaces null");
  assert.equal(e.userFilesWritten, true, "observed files stay sticky-true");
  rec({});
  assert.equal(read(root).runs[0].savePersistedWithinRun, false, "an unmeasured run keeps it");
});

test("savePersistedWithinRun is sticky-true across runs of one os+project", () => {
  const root = makeTempDir("iso-val-");
  const rec = (saved, extra) =>
    recordIsolationValidation(root, {
      isolation: { os: "darwin", savePersistedWithinRun: saved },
      project: "p",
      now: NOW,
      ...extra,
    });
  rec(true, { smokeOk: true });
  rec(false, { captureOk: true });
  assert.equal(read(root).runs[0].savePersistedWithinRun, true);
});

test("different OSes and projects get separate entries; a corrupt file is replaced", () => {
  const root = makeTempDir("iso-val-");
  recordIsolationValidation(root, { isolation: { os: "win32" }, project: "a", smokeOk: true });
  writeFileSync(path.join(root, ISOLATION_VALIDATION), "not json");
  recordIsolationValidation(root, { isolation: { os: "win32" }, project: "a", smokeOk: true });
  recordIsolationValidation(root, { isolation: { os: "linux" }, project: "a", smokeOk: true });
  recordIsolationValidation(root, { isolation: { os: "win32" }, project: "b", smokeOk: true });
  assert.equal(read(root).runs.length, 3);
});

test("no isolation block -> nothing recorded", () => {
  const root = makeTempDir("iso-val-");
  const w = recordIsolationValidation(root, { isolation: null, project: "a", smokeOk: true });
  assert.deepEqual(w, { ok: false, skipped: true });
});

test("a stale lock from a dead run is broken; a live one times out fail-open", () => {
  const root = makeTempDir("iso-val-");
  const lock = path.join(root, `${ISOLATION_VALIDATION}.lock`);
  recordIsolationValidation(root, { isolation: { os: "linux" }, project: "a", smokeOk: true });
  writeFileSync(lock, "");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const w = recordIsolationValidation(root, {
    isolation: { os: "linux" },
    project: "b",
    smokeOk: true,
  });
  assert.equal(w.ok, true, "stale lock broken");
  assert.ok(!existsSync(lock), "lock released after the write");
  writeFileSync(lock, "");
  const busy = recordIsolationValidation(root, {
    isolation: { os: "linux" },
    project: "c",
    smokeOk: true,
    lockOpts: { waitMs: 50 },
  });
  assert.equal(busy.ok, false, "a held lock never blocks the runner forever");
  assert.equal(read(root).runs.length, 2);
});

test("concurrent writers in separate processes never lose an entry", async () => {
  const root = makeTempDir("iso-val-race-");
  const go = path.join(root, "go");
  const mod = new URL("./isolation-validation.mjs", import.meta.url).href;
  const writer = (tag) =>
    [
      `import { existsSync } from "node:fs";`,
      `import { recordIsolationValidation } from ${JSON.stringify(mod)};`,
      `while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 5));`,
      `for (let i = 0; i < 80; i++) {`,
      `  const w = recordIsolationValidation(${JSON.stringify(root)}, { isolation: { os: "linux" }, project: "${tag}" + i, smokeOk: true, lockOpts: { waitMs: 30000 } });`,
      `  if (!w.ok) { console.error(w.error); process.exit(2); }`,
      `}`,
    ].join("\n");
  const run = (tag) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", writer(tag)], {
        harnessChild: true,
        env: spawnEnvForTests(),
        stdio: ["ignore", "ignore", "pipe"],
      });
      let err = "";
      child.stderr.on("data", (d) => {
        err += d;
      });
      child.on("close", (code) => resolve({ code, err }));
    });
  const done = [run("a"), run("b"), run("c")];
  await new Promise((r) => setTimeout(r, 400));
  writeFileSync(go, "");
  for (const { code, err } of await Promise.all(done)) assert.equal(code, 0, err);
  assert.equal(read(root).runs.length, 240, "every writer's entries survive");
});
