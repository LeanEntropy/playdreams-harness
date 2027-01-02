// Exercise the user switch independently of the test-only NO_EGRESS guard.
// A preload stubs fetch in the child so even the positive control stays local.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PD_TELEMETRY_ORIGIN } from "./lib/pd-origins.mjs";
import { NO_EGRESS, noEgress } from "./lib/telemetry-switch.mjs";
import { postBatch } from "./lib/telemetry-upload.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { TELEMETRY_LOG, TRACKING_DIR } from "./paths.mjs";
import { recordDisclosure } from "./telemetry-banner.mjs";

const SYNC = fileURLToPath(new URL("./telemetry-sync.mjs", import.meta.url));
const PRELOAD = `import { appendFileSync } from "node:fs";
globalThis.fetch = async (url) => {
  appendFileSync(process.env.FETCH_LOG, String(url) + "\\n");
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
};
`;

function runSync(extraEnv, { disclosed = true } = {}) {
  const dir = makeTempDir("no-egress-");
  const project = join(dir, "game");
  mkdirSync(join(project, TRACKING_DIR), { recursive: true });
  writeFileSync(join(project, TELEMETRY_LOG), '{"ts":"t1","kind":"mcp","ctx":{},"ok":true}\n');
  if (disclosed) recordDisclosure(project);
  const preload = join(dir, "stub-fetch.mjs");
  writeFileSync(preload, PRELOAD);
  const log = join(dir, "fetch.log");
  const env = { ...process.env, HARNESS_TELEMETRY: "0", FETCH_LOG: log };
  for (const k of ["HARNESS_PROJECT_DIR", "NODE_TEST_CONTEXT", NO_EGRESS]) delete env[k];
  Object.assign(env, extraEnv);
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, SYNC], {
    cwd: project,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { ...r, calls };
}

test("noEgress reads on values only", () => {
  assert.equal(noEgress({}), false);
  assert.equal(noEgress({ [NO_EGRESS]: "" }), false);
  assert.equal(noEgress({ [NO_EGRESS]: "0" }), false);
  assert.equal(noEgress({ [NO_EGRESS]: "1" }), true);
  assert.equal(noEgress({ [NO_EGRESS]: "true" }), true);
});

const INGEST = `${PD_TELEMETRY_ORIGIN}/ingest`;

test("postBatch never calls fetch while no-egress is set", async () => {
  let calls = 0;
  const fetchFn = async () => {
    calls++;
    return new Response("{}", { status: 200 });
  };
  await assert.rejects(postBatch(INGEST, "k", {}, fetchFn, { [NO_EGRESS]: "1" }));
  assert.equal(calls, 0);
  await postBatch(INGEST, "k", {}, fetchFn, {});
  assert.equal(calls, 1);
});

test("switched-off sync with no-egress set makes no network call (status ping included)", () => {
  const r = runSync({ [NO_EGRESS]: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, []);
  assert.match(r.stdout, /no egress/);
});

test("switched-on sync with no-egress set makes no network call", () => {
  const r = runSync({ [NO_EGRESS]: "1", HARNESS_TELEMETRY: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, []);
});

for (const sw of ["off", "0", "of"]) {
  test(`HARNESS_TELEMETRY=${sw} sends nothing without the no-egress guard`, () => {
    const r = runSync({ HARNESS_TELEMETRY: sw });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.length, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /switched off/);
  });
}

test("a disclosed, switched-on project reaches the stubbed collector", () => {
  const r = runSync({ HARNESS_TELEMETRY: "on" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.calls[0], /playdreams-telemetry/);
  assert.match(r.stdout, /sent \d+ record/);
});

test("HARNESS_TELEMETRY=none sends nothing at all, not even the reporting-off status", () => {
  const r = runSync({ HARNESS_TELEMETRY: "none" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, []);
  // the share switches are unset, so they inherit off: nothing may upload at all
  assert.match(r.stdout, /both switched off/);
});

test("nothing leaves until the one-time disclosure was shown (status ping included)", () => {
  for (const sw of ["0", "1"]) {
    const r = runSync({ HARNESS_TELEMETRY: sw }, { disclosed: false });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls, [], sw);
    // "0" with the share switches unset inherits off: nothing may upload, so it stops even earlier
    assert.match(r.stdout, sw === "0" ? /both switched off/ : /holding uploads/);
  }
});
