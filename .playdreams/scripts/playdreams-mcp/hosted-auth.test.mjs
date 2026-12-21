// Auth metadata (sign-in plan §9) through the forwarder: only an `{error: "auth", reason}` body on
// the fixed list counts; pd-gdk's object `error` and unlisted reasons are an unknown reason. The
// key file's `refused` record for the session banner, and the mtime-driven key getter.
import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { keyIdOf, readKeyFile, writeKeyFile } from "../lib/pd-key-file.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { gdkFallbacks } from "./gdk-fallback.mjs";
import { createAccess } from "./hosted-access.mjs";
import { createHostedForwarder, pdKeyGetter } from "./hosted-forward.mjs";
import { authMetaOf, parseTrialHeader } from "./hosted-http.mjs";
import { FAKE_KEY, fakeUpstream, tool } from "./hosted-testkit.mjs";

const text = (r) => r.content.map((c) => c.text).join("\n");
const noRun = () => ({ status: 0 });
const OTHER_KEY = `pdk_${"Z9y8X7w6V5".repeat(4)}abc`;

async function setup({ keyFile = null } = {}) {
  const up = await fakeUpstream({ tools: [tool("get_taxonomy"), tool("a")] });
  const root = makeTempDir("pd-c4-auth-");
  const access = createAccess({ root, keyFile, sessionId: "s-a", run: noRun });
  const fwd = createHostedForwarder({
    root,
    upstreams: [{ group: "gdk", server: "pd-game-design-knowledge", url: up.pdUrl }],
    getKey: () => FAKE_KEY,
    fetchImpl: up.fetchImpl,
    fallbacks: gdkFallbacks(),
    access,
  });
  const refuse = (status, statusBody) => up.set({ status: { "tools/call": status }, statusBody });
  return { up, fwd, refuse };
}

test("authMetaOf keeps only an allowlisted reason from a string `error: auth` body", () => {
  assert.deepEqual(authMetaOf('{"error":"auth","reason":"rotated"}'), { reason: "rotated" });
  assert.deepEqual(
    authMetaOf('{"error":"auth","reason":"trial-daily-limit","trial":{"days":3,"calls":0}}'),
    { reason: "trial-daily-limit", trial: { days: 3, calls: 0 } },
  );
  assert.deepEqual(authMetaOf('{"error":"auth","reason":"trial-ended","trial":{"days":-1}}'), {
    reason: "trial-ended",
  });
  for (const body of [
    '{"error":{"code":-32001,"message":"Unauthorized","data":{"reason":"rotated"}}}',
    '{"error":"unauthorized","reason":"unknown"}',
    '{"error":"auth","reason":"origin"}',
    '{"error":"auth","reason":"made-up"}',
    "not json",
    "",
  ])
    assert.deepEqual(authMetaOf(body), {}, body);
});

test("parseTrialHeader reads `days=<n>; calls=<n>` and nothing else", () => {
  assert.deepEqual(parseTrialHeader("days=2; calls=40"), { days: 2, calls: 40 });
  assert.deepEqual(parseTrialHeader("days=0;calls=0"), { days: 0, calls: 0 });
  for (const v of [null, "", "days=2", "calls=1; days=2", "days=-1; calls=2", "days=x; calls=1"])
    assert.equal(parseTrialHeader(v), null, String(v));
});

test("a pd-gdk refusal with no contract body is a plain refusal: fallback, no sign-in sentence", async (t) => {
  const s = await setup();
  t.after(() => s.up.close());
  s.refuse(401, { jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Unauthorized" } });
  const r = await s.fwd.call("gdk_get_taxonomy", {});
  assert.equal(JSON.parse(r.content[0].text).fallback, true);
  assert.doesNotMatch(text(r), /Tell the user/);
  const r2 = await s.fwd.call("gdk_a", {});
  assert.match(text(r2), /refused the PlayDreams key \(HTTP 401\)/);
  assert.doesNotMatch(text(r2), /Tell the user/);
  s.refuse(403, { error: "auth", reason: "not-on-the-list" });
  assert.match(text(await s.fwd.call("gdk_a", {})), /refused the PlayDreams key \(HTTP 403\)/);
  assert.equal(s.fwd.status()[0].state, "auth-failed");
});

test("rotated / unknown-key / revoked record `refused` for the key in use; success clears it", async (t) => {
  const keyFile = join(makeTempDir("pd-c4-home-"), "auth", "pd-key.json");
  writeKeyFile(
    keyFile,
    { key: FAKE_KEY, install_id: "a".repeat(32), kind: "device" },
    { run: noRun },
  );
  const s = await setup({ keyFile });
  t.after(() => s.up.close());
  s.refuse(401, { error: "auth", reason: "rotated" });
  const r = await s.fwd.call("gdk_a", {});
  assert.match(text(r), /refused this call \(rotated\)/);
  const f = readKeyFile(keyFile);
  assert.deepEqual(f.refused, { reason: "rotated", key_id: keyIdOf(FAKE_KEY) });
  assert.equal(f.key, FAKE_KEY);
  assert.equal(f.install_id, "a".repeat(32));
  assert.equal(f.kind, "device");
  assert.ok(!JSON.stringify(f.refused).includes(FAKE_KEY));
  // quota is not a refused key: no record change.
  s.refuse(403, { error: "auth", reason: "quota" });
  await s.fwd.call("gdk_a", {});
  assert.equal(readKeyFile(keyFile).refused.reason, "rotated");
  s.up.set({ status: {} });
  assert.match(text(await s.fwd.call("gdk_a", {})), /called a/);
  const after = readKeyFile(keyFile);
  assert.equal(after.refused, undefined);
  assert.equal(after.key, FAKE_KEY);
  assert.equal(after.install_id, "a".repeat(32));
});

test("pdKeyGetter re-resolves when the key file's mtime changes, not on a timer", () => {
  const root = makeTempDir("pd-c4-get-");
  const keyFile = join(makeTempDir("pd-c4-home-"), "auth", "pd-key.json");
  const get = pdKeyGetter(root, { osEnv: {}, keyFile });
  assert.equal(get(), null);
  writeKeyFile(keyFile, { key: FAKE_KEY }, { run: noRun });
  assert.equal(get(), FAKE_KEY, "a new key file is picked up on the next call");
  writeKeyFile(keyFile, { key: OTHER_KEY }, { run: noRun });
  const later = new Date(Date.now() + 5000);
  utimesSync(keyFile, later, later);
  assert.equal(get(), OTHER_KEY, "a replaced key is picked up");
  assert.equal(
    pdKeyGetter(root, { osEnv: { PLAYDREAMS_MCP_TOKEN: FAKE_KEY }, keyFile })(),
    FAKE_KEY,
  );
});
