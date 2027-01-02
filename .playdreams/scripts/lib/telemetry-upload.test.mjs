import assert from "node:assert/strict";
import { test } from "node:test";
import { CAPABILITY_ENDPOINT, TELEMETRY_ENDPOINT } from "../telemetry-sync.mjs";
import {
  ackedReporting,
  postBatch,
  postCapability,
  reportingAck,
  reportingSaved,
} from "./telemetry-upload.mjs";

const recorder = (body = {}) => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { calls, fetchFn };
};

test("a capability report goes to its own path with no Authorization header at all", async () => {
  const { calls, fetchFn } = recorder();
  await postCapability(CAPABILITY_ENDPOINT, { project: "", insights: [] }, fetchFn, {});
  assert.equal(calls[0].url, CAPABILITY_ENDPOINT);
  assert.notEqual(CAPABILITY_ENDPOINT, TELEMETRY_ENDPOINT);
  const headers = Object.keys(calls[0].init.headers).map((h) => h.toLowerCase());
  assert.ok(!headers.includes("authorization"), "never the PD key");
  const { calls: ingest, fetchFn: f2 } = recorder();
  await postBatch(TELEMETRY_ENDPOINT, "pdk_x", {}, f2, {});
  assert.equal(
    ingest[0].init.headers.authorization,
    "Bearer pdk_x",
    "identified uploads still carry it",
  );
});

test("reporting is acknowledged only when the collector says it saved the status", async () => {
  const res = (body) => new Response(typeof body === "string" ? body : JSON.stringify(body));
  assert.equal(await reportingSaved(res({ ok: true, reportingStatus: { status: "saved" } })), true);
  assert.equal(
    await reportingSaved(
      res({ ok: true, reportingStatus: { status: "skipped", reason: "mint-limit" } }),
    ),
    false,
  );
  assert.equal(await reportingSaved(res({ ok: true })), false, "an older collector acks nothing");
  assert.equal(await reportingSaved(res("not json")), false);
  const ts = "2026-12-06T00:00:00.000Z";
  assert.deepEqual(reportingAck(true, "off", ts), { reporting: "off", reportingAckTs: ts });
  assert.deepEqual(reportingAck(false, "off", ts), {});
  // A skipped write leaves the previous acknowledgement as it was.
  const prev = { reporting: "on", reportingAckTs: "2026-12-01T00:00:00.000Z" };
  assert.equal(ackedReporting({ ...prev, ...reportingAck(false, "off", ts) }), "on");
  assert.equal(ackedReporting({ ...prev, ...reportingAck(true, "off", ts) }), "off");
});
