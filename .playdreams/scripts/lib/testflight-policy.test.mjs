import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EXTERNAL_CONFIG_KEY,
  EXTERNAL_CONFIRM_PHRASE,
  externalTestflightDecision,
  installEvidenceFor,
} from "./testflight-policy.mjs";

const KEY = { bundleId: "com.studio.game", shortVersion: "1.2.0", buildNumber: "7" };
const RECORD = { ...KEY, device: "iPhone 15", witness: "Dana", recordedAt: "2026-11-12T00:00:00Z" };
const READY = { ready: true, blockers: 0 };

const external = (over = {}) => ({
  optedIn: true,
  external: true,
  confirm: EXTERNAL_CONFIRM_PHRASE,
  groups: ["G"],
  installEvidence: RECORD,
  preflight: READY,
  ...over,
});

test("default refuses external", () => {
  const d = externalTestflightDecision(external({ optedIn: false }));
  assert.equal(d.allowed, false);
  assert.match(d.reason, new RegExp(EXTERNAL_CONFIG_KEY.replaceAll(".", "\\.")));
  assert.ok(d.reason.includes("release.ios.testflightExternal"));
});

test("opted in without confirm refuses", () => {
  const d = externalTestflightDecision(external({ confirm: undefined }));
  assert.equal(d.allowed, false);
  assert.ok(d.reason.includes(EXTERNAL_CONFIRM_PHRASE));
});

test("opted in with a near-miss phrase refuses", () => {
  const d = externalTestflightDecision(external({ confirm: "send to external testers" }));
  assert.equal(d.allowed, false);
  assert.ok(d.reason.includes(EXTERNAL_CONFIRM_PHRASE));
});

test("opted in with confirm and groups proceeds", () => {
  const d = externalTestflightDecision(external());
  assert.equal(d.allowed, true, d.reason);
  assert.equal(d.mode, "external");
});

test("missing or expired ATT evidence blocks the send", () => {
  const d = externalTestflightDecision(external({ preflight: { ready: false, blockers: 1 } }));
  assert.equal(d.allowed, false);
  assert.match(d.reason, /preflight/);
  assert.equal(externalTestflightDecision(external({ preflight: null })).allowed, false);
});

test("install evidence for build 7 cannot authorise build 8", () => {
  assert.deepEqual(installEvidenceFor([RECORD], KEY), RECORD);
  const ev = installEvidenceFor([RECORD], { ...KEY, buildNumber: "8" });
  assert.equal(ev, null);
  assert.equal(installEvidenceFor([RECORD], { ...KEY, shortVersion: "1.2.1" }), null);
  assert.equal(installEvidenceFor([RECORD], { ...KEY, bundleId: "com.other.game" }), null);
  const d = externalTestflightDecision(external({ installEvidence: ev }));
  assert.equal(d.allowed, false);
  assert.match(d.reason, /installed/);
});

test("installEvidenceFor tolerates a non-array and numeric build numbers", () => {
  assert.equal(installEvidenceFor(null, KEY), null);
  assert.deepEqual(installEvidenceFor([{ ...RECORD, buildNumber: 7 }], KEY)?.buildNumber, 7);
});

test("opted in with confirm and no groups refuses", () => {
  for (const groups of [[], ["  "], undefined]) {
    const d = externalTestflightDecision(external({ groups }));
    assert.equal(d.allowed, false);
    assert.match(d.reason, /group/);
  }
});

test("internal is always allowed", () => {
  const d = externalTestflightDecision({ optedIn: false, external: false, groups: [] });
  assert.equal(d.allowed, true);
  assert.equal(d.mode, "internal");
});
