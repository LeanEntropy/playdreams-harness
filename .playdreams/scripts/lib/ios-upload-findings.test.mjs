// The iOS build goes on whatever is found; the step right before the upload refuses because of it. Both
// halves, and the notice for a workflow file that still stops the build itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sdkFindings } from "../verify-ipa.mjs";
import { confirmSecret } from "./build-secrets.mjs";
import { iosUploadFindings, saveIosFindings } from "./ios-upload-findings.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("the upload reads what both parts of the build found, and only for this build", () => {
  const root = makeTempDir("ios-findings-");
  const at = new Date("2026-12-26T10:00:00Z");
  assert.deepEqual(iosUploadFindings(root, at.getTime()), []);
  saveIosFindings(root, "preflight", ["no icon"], at);
  saveIosFindings(root, "export", ["placeholder bundle id"], at);
  assert.deepEqual(iosUploadFindings(root, at.getTime() + 1), ["no icon", "placeholder bundle id"]);
  assert.deepEqual(iosUploadFindings(root, at.getTime() - 1), [], "an .ipa made before this build");
  saveIosFindings(root, "export", [], at);
  assert.deepEqual(
    iosUploadFindings(root, at.getTime() + 1),
    ["no icon"],
    "a clean export clears it",
  );
});

test("a password or key inside the .ipa is asked about again at the upload", () => {
  const root = makeTempDir("ios-findings-secret-");
  const found = { file: "game.pck", name: "a private key" };
  saveIosFindings(root, "secrets", [found], new Date(0));
  assert.match(iosUploadFindings(root, 1)[0], /a private key in game\.pck/);
  confirmSecret(root, { ...found, platform: "ios", step: "upload", reason: "test" });
  assert.deepEqual(iosUploadFindings(root, 1), []);
});

test("an SDK below the floor refuses the upload; an unknown one is said", () => {
  assert.deepEqual(sdkFindings("iphoneos26.1", "26"), []);
  assert.equal(sdkFindings("iphoneos18.5", "26")[0].severity, "block");
  assert.equal(sdkFindings(null, 26)[0].severity, "unasserted");
  assert.deepEqual(sdkFindings("iphoneos18.5", null), [], "no floor was given");
});
