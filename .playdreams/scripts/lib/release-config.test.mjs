import assert from "node:assert/strict";
import { test } from "node:test";
import { readReleaseConfig } from "./release-config.mjs";

const reading = (text) => () => {
  if (text === null) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  return text;
};
const read = (obj) =>
  readReleaseConfig("/proj", {
    readFileFn: reading(typeof obj === "string" ? obj : JSON.stringify(obj)),
  });

test("absent config gives safe defaults", () => {
  const r = readReleaseConfig("/proj", { readFileFn: reading(null) });
  assert.equal(r.ios.testflightExternal, false);
  assert.deepEqual(r.ios.stacks, []);
  assert.equal(r.ios.admob, null);
  assert.deepEqual(r.errors, []);
  const noBlock = read({ engine: "godot" });
  assert.equal(noBlock.ios.testflightExternal, false);
  assert.deepEqual(noBlock.errors, []);
});

test('string "true" does not opt in and is reported in errors', () => {
  const r = read({ release: { ios: { testflightExternal: "true" } } });
  assert.equal(r.ios.testflightExternal, false);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /testflightExternal/);
  assert.equal(
    read({ release: { ios: { testflightExternal: true } } }).ios.testflightExternal,
    true,
  );
});

test("unknown stack names are reported in errors, not loaded", () => {
  const r = read({ release: { ios: { stacks: ["firebase", "crashlytics"] } } });
  assert.deepEqual(r.ios.stacks, ["firebase"]);
  assert.deepEqual(r.ios.unknownStacks, ["crashlytics"]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /crashlytics/);
});

test("unparsable config.json reports one error", () => {
  const r = read("{ not json");
  assert.equal(r.errors.length, 1);
  assert.equal(r.ios.testflightExternal, false);
  assert.deepEqual(r.ios.stacks, []);
});

test("admob, nativePlugins and gameAnalytics declarations are read with defaults", () => {
  const r = read({
    release: {
      ios: {
        admob: { units: [{ file: "scripts/ads.gd", const: "REWARDED_IOS" }] },
        nativePlugins: [{ path: "ios/plugins/privacy" }],
        gameAnalytics: { secretsFile: "config/ga_ios.tres" },
      },
    },
  });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ios.admob.appIdKey, "general/ios/app_id");
  assert.equal(r.ios.admob.units.length, 1);
  assert.equal(r.ios.admob.testFlag, null);
  assert.deepEqual(r.ios.nativePlugins, [{ path: "ios/plugins/privacy", tracked: false }]);
  assert.equal(r.ios.gameAnalytics.secretsFile, "config/ga_ios.tres");
});

test("wrong field types are errors", () => {
  const r = read({ release: { ios: { stacks: "firebase", nativePlugins: [{ path: 3 }] } } });
  assert.ok(r.errors.length >= 2);
  assert.deepEqual(r.ios.stacks, []);
  assert.deepEqual(r.ios.nativePlugins, []);
});
