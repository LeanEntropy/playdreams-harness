import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { exportSmokeVerdict } from "../export-smoke.mjs";
import { SCOPE_STATE } from "../paths.mjs";
import { evaluateReleasePolicy } from "../release-policy.mjs";
import { EXPORT_SMOKE } from "./build-verify-store.mjs";
import { smokeRows } from "./smoke-target.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const RESULTS = [
  { target: "android", ok: true },
  { target: "ios", ok: false, errors: ["No export template"] },
  { target: "web", build: false, reason: "not-buildable-here" },
];

/** The policy's answer for an app of `platform`, in a project whose smoke run gave `results`. */
function answer(
  platform,
  { results = RESULTS, declared = results.map((r) => r.target), old, now } = {},
) {
  const root = makeTempDir("smoke-target-");
  const put = (rel, value) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(value));
  };
  put(SCOPE_STATE, { targets: now ?? declared });
  const verdict = exportSmokeVerdict({ declared, results });
  put(EXPORT_SMOKE, {
    declared,
    verdict,
    ...(old ? {} : { targets: smokeRows(declared, results) }),
  });
  const record = { artifactHash: `sha256:${"a".repeat(64)}`, platform };
  const v = evaluateReleasePolicy({ root, record, stage: "export", track: "internal" });
  return v.missing.find((m) => m.id === "exportSmoke")?.reason ?? "ok";
}

for (const old of [false, true]) {
  const what = old ? "a result file from before the update" : "a new result file";
  test(`${what}: Android passes while iOS failed and web can't be built here`, () => {
    assert.equal(answer("android", { old }), "ok");
    assert.match(answer("ios", { old }), /ios/);
    assert.equal(answer("web", { old }), "ok", "not buildable here is only a warning");
  });
  test(`${what}: iOS passes while Android failed`, () => {
    const results = [
      { target: "android", ok: false },
      { target: "ios", ok: true },
    ];
    assert.equal(answer("ios", { old, results }), "ok");
    assert.match(answer("android", { old, results }), /android/);
  });
}

test("a run that cannot build a platform keeps the result another computer made", () => {
  const mac = smokeRows(["android", "ios"], [{ target: "ios", ok: false, reason: "no icon" }]);
  const pc = [
    { target: "android", ok: true },
    { target: "ios", build: false, reason: "not-buildable-here" },
  ];
  const both = smokeRows(["android", "ios"], pc, { before: mac });
  assert.equal(both.android.status, "pass");
  assert.equal(both.ios.status, "fail");
  assert.equal(both.ios.reason, "no icon");
});

test("a platform the project does not declare owes no smoke build", () => {
  assert.equal(answer("android", { results: [{ target: "web", ok: true }] }), "ok");
});

test("a platform declared after the last smoke run still owes one", () => {
  const o = { results: [{ target: "web", ok: true }], now: ["web", "android"] };
  assert.match(answer("android", o), /unverifiable/);
});
