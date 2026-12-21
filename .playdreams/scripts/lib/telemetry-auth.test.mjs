import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePdKey } from "./pd-key-resolve.mjs";
import { PD_TELEMETRY_ORIGIN } from "./pd-origins.mjs";
import { ingestCredential, isLegacyOff, noteLegacyOff } from "./telemetry-auth.mjs";
import { postBatch, readLastSync } from "./telemetry-upload.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PD = `pdk_${"B".repeat(43)}`;
const INGEST = `${PD_TELEMETRY_ORIGIN}/ingest`;

test("a keyed upload goes only to a canonical origin, redirects refused; no request otherwise", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  };
  await postBatch(INGEST, PD, {}, fetchFn, {});
  assert.equal(calls[0].url, INGEST);
  assert.equal(calls[0].init.redirect, "error");
  for (const bad of ["https://x/ingest", "http://127.0.0.1:9/ingest", "https://evil.example/i"]) {
    const err = await postBatch(bad, PD, {}, fetchFn, {}).catch((e) => e);
    assert.equal(err.code, "PD_ORIGIN", bad);
    assert.ok(!String(err.message).includes(PD));
  }
  assert.equal(calls.length, 1, "nothing was sent to a non-canonical endpoint");
  // No credential (the anonymous capability path): any endpoint, still no redirects.
  await postBatch("https://x/capability", null, {}, fetchFn, {});
  assert.equal(calls[1].init.headers.authorization, undefined);
  assert.equal(calls[1].init.redirect, "error");
});

test("a resolved PD key is the Bearer; none, or a resolver failure, falls back to the legacy key", () => {
  const seen = [];
  const withKey = ingestCredential("legacy", {
    root: "/r",
    osEnv: {},
    resolve: (o) => {
      seen.push(o.root);
      return { key: PD };
    },
  });
  assert.deepEqual(withKey, { bearer: PD, kind: "pd" });
  assert.deepEqual(seen, ["/r"]);
  assert.deepEqual(ingestCredential("legacy", { resolve: () => ({ key: null }) }), {
    bearer: "legacy",
    kind: "legacy",
  });
  const boom = () => {
    throw new Error("bad .env");
  };
  assert.deepEqual(ingestCredential("legacy", { resolve: boom }), {
    bearer: "legacy",
    kind: "legacy",
  });
});

test("the real resolver finds PLAYDREAMS_MCP_TOKEN in the OS env and ignores a non-PD value", () => {
  const root = makeTempDir("pd-telauth-");
  const resolve = (o) => resolvePdKey({ ...o, keyFile: `${root}/no-key-file.json` });
  const real = (osEnv) => ingestCredential("legacy", { root, osEnv, resolve });
  assert.equal(real({ PLAYDREAMS_MCP_TOKEN: PD }).bearer, PD);
  assert.equal(real({ PLAYDREAMS_MCP_TOKEN: "old-token" }).kind, "legacy");
});

test("postBatch sends the Bearer it is given and a refusal carries its status", async () => {
  const sent = [];
  const fetchFn = async (_u, init) => {
    sent.push(init.headers.authorization);
    return new Response("{}", { status: 410 });
  };
  const err = await postBatch(INGEST, PD, {}, fetchFn, {}).catch((e) => e);
  assert.deepEqual(sent, [`Bearer ${PD}`]);
  assert.equal(err.status, 410);
  assert.equal(isLegacyOff(err), true);
  assert.equal(isLegacyOff(Object.assign(new Error("HTTP 500"), { status: 500 })), false);
});

test("legacy-off is logged once, recorded, and never counted as an upload failure", () => {
  const root = makeTempDir("pd-telauth-");
  const lines = [];
  assert.equal(
    noteLegacyOff(root, readLastSync(root), (m) => lines.push(m)),
    true,
  );
  const last = readLastSync(root);
  assert.ok(last.legacyOffTs);
  assert.equal(last.consecutiveFailures, undefined);
  assert.equal(
    noteLegacyOff(root, last, (m) => lines.push(m)),
    false,
  );
  assert.equal(lines.length, 1);
});
