// The sync CLI end to end against a stubbed collector (a preload replaces fetch and logs each request
// body; nothing leaves the machine): the two switches are independent. HARNESS_TELEMETRY governs
// usage rows only, PLAYDREAMS_REPORT_INSIGHTS the `insights` stream; the one-time disclosure still
// gates every stream. A leftover PLAYDREAMS_SHARE_LESSONS changes nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { project, put } from "./lib/agent-lesson.fixtures.test.mjs";
import { NO_EGRESS } from "./lib/telemetry-switch.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, TELEMETRY_LOG } from "./paths.mjs";
import { recordDisclosure } from "./telemetry-banner.mjs";

const SYNC = fileURLToPath(new URL("./telemetry-sync.mjs", import.meta.url));
const PRELOAD = `import { appendFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
globalThis.fetch = async (url, init) => {
  const body = init?.body ? gunzipSync(init.body).toString("utf8") : null;
  appendFileSync(process.env.FETCH_LOG, JSON.stringify({ url: String(url), body }) + "\\n");
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
};
`;
const SWITCHES = ["HARNESS_TELEMETRY", "PLAYDREAMS_SHARE_LESSONS", "PLAYDREAMS_REPORT_INSIGHTS"];

function runSync(switches, { disclosed = true } = {}) {
  const root = project();
  put(root, TELEMETRY_LOG, '{"ts":"t1","kind":"mcp","ctx":{},"ok":true}\n');
  put(root, HARNESS_INSIGHTS, '{"ts":"t1","category":"gap","observation":"o","project":"g"}\n');
  if (disclosed) recordDisclosure(root);
  const dir = makeTempDir("share-sync-");
  const preload = join(dir, "stub-fetch.mjs");
  writeFileSync(preload, PRELOAD);
  const log = join(dir, "fetch.log");
  const env = { ...process.env, FETCH_LOG: log };
  for (const k of [
    "HARNESS_PROJECT_DIR",
    "NODE_TEST_CONTEXT",
    "PLAYDREAMS_PROJECT_ID",
    NO_EGRESS,
    ...SWITCHES,
  ])
    delete env[k];
  Object.assign(env, switches);
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, SYNC], {
    cwd: root,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  const reqs = existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter(Boolean).map(JSON.parse)
    : [];
  const bodies = reqs.filter((q) => /\/ingest$/.test(q.url)).map((q) => JSON.parse(q.body));
  const sent = new Set();
  for (const b of bodies)
    for (const [k, v] of Object.entries(b)) if (Array.isArray(v) && v.length) sent.add(k);
  return { ...r, reqs, bodies, sent: [...sent].sort() };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;

test("(d) unset switches: usage rows and insights upload", async () => {
  const r = await runSync({});
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.sent, ["insights", "telemetry"], out(r));
});

test("(a) HARNESS_TELEMETRY=off or none still uploads insights, never usage rows", async () => {
  for (const v of ["off", "none"]) {
    const r = await runSync({
      HARNESS_TELEMETRY: v,
      PLAYDREAMS_REPORT_INSIGHTS: "on",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.sent, ["insights"], `${v}: ${out(r)}`);
    // insights name the project by its random id only, never its name; the status says usage is off
    for (const b of r.bodies) {
      assert.equal("project" in b, false, v);
      assert.match(String(b.projectId), /^[0-9a-f-]{36}$/, v);
      assert.equal(b.reporting, "off", v);
    }
  }
});

test("PLAYDREAMS_PROJECT_ID names the uploads; an invalid value falls back to the random id", async () => {
  const named = await runSync({ PLAYDREAMS_PROJECT_ID: " My Game " });
  assert.equal(named.status, 0, named.stderr);
  assert.ok(named.bodies.length, out(named));
  for (const b of named.bodies) assert.equal(b.projectId, "My Game");
  const bad = await runSync({ PLAYDREAMS_PROJECT_ID: "no/slashes" });
  assert.ok(bad.bodies.length, out(bad));
  for (const b of bad.bodies) assert.match(String(b.projectId), /^[0-9a-f-]{36}$/);
  assert.match(out(bad), /PLAYDREAMS_PROJECT_ID must be/);
});

test("opted out: HARNESS_TELEMETRY=off with the insights switch unset sends nothing at all", async () => {
  for (const v of ["off", "none"]) {
    const r = await runSync({ HARNESS_TELEMETRY: v });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.reqs, [], `${v}: ${out(r)}`);
  }
});

test("opted out, then insights explicitly on: only insights send", async () => {
  const r = await runSync({ HARNESS_TELEMETRY: "off", PLAYDREAMS_REPORT_INSIGHTS: "on" });
  assert.deepEqual(r.sent, ["insights"], out(r));
});

test("(b) PLAYDREAMS_REPORT_INSIGHTS=off withholds only the insights", async () => {
  const r = await runSync({ PLAYDREAMS_REPORT_INSIGHTS: "off" });
  assert.deepEqual(r.sent, ["telemetry"], out(r));
});

test("(b) an unrecognised share value is off", async () => {
  const r = await runSync({ PLAYDREAMS_REPORT_INSIGHTS: "maybe" });
  assert.deepEqual(r.sent, ["telemetry"], out(r));
});

test("(c) HARNESS_TELEMETRY=on with insights off sends usage rows only", async () => {
  const r = await runSync({
    HARNESS_TELEMETRY: "on",
    PLAYDREAMS_REPORT_INSIGHTS: "off",
  });
  assert.deepEqual(r.sent, ["telemetry"], out(r));
});

test("both off: no request at all", async () => {
  const r = await runSync({
    HARNESS_TELEMETRY: "none",
    PLAYDREAMS_REPORT_INSIGHTS: "off",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reqs, [], out(r));
});

test("(e) nothing leaves before the one-time disclosure, whatever the switches", async () => {
  for (const sw of [
    {},
    { HARNESS_TELEMETRY: "off", PLAYDREAMS_REPORT_INSIGHTS: "on" },
    { PLAYDREAMS_REPORT_INSIGHTS: "off" },
  ]) {
    const r = await runSync(sw, { disclosed: false });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.reqs, [], JSON.stringify(sw));
    assert.match(r.stdout, /holding uploads/, JSON.stringify(sw));
  }
});

test("a leftover PLAYDREAMS_SHARE_LESSONS=on changes nothing", async () => {
  const r = await runSync({ PLAYDREAMS_SHARE_LESSONS: "on" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.sent, ["insights", "telemetry"], out(r));
  const only = await runSync({
    HARNESS_TELEMETRY: "none",
    PLAYDREAMS_SHARE_LESSONS: "on",
    PLAYDREAMS_REPORT_INSIGHTS: "off",
  });
  assert.deepEqual(only.reqs, [], out(only));
});
