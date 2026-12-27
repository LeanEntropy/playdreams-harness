// The iOS build goes on whatever is found; the step right before the upload refuses because of it. Both
// halves, and the notice for a workflow file that still stops the build itself.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sayOnce } from "../migrations/ios-workflow-notice.mjs";
import { sdkFindings } from "../verify-ipa.mjs";
import { confirmSecret } from "./build-secrets.mjs";
import { iosUploadFindings, saveIosFindings } from "./ios-upload-findings.mjs";
import { workflowEdits } from "./ios-workflow-stops.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const TEMPLATE = readFileSync(
  fileURLToPath(new URL("../../engines/godot/ci/ios-testflight.yml.tmpl", import.meta.url)),
  "utf8",
);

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

// The steps as they were scaffolded up to 1.222.0.
const OLD = TEMPLATE.replace("preflight-ios.mjs --before-build", "preflight-ios.mjs").replace(
  /if \[ -z "\$\{sdk:-\}" \][\s\S]*?\n {10}fi/,
  `if [ -z "\${sdk:-}" ] || [ "$sdk" -lt "$XCODE_SDK_FLOOR" ]; then
            echo "::error::iphoneos SDK $sdk is below the required floor $XCODE_SDK_FLOOR. HARD FAIL."
            exit 1
          fi`,
);

test("the workflow written today needs no edit; an older one is told both, with line numbers", () => {
  assert.deepEqual(workflowEdits(TEMPLATE), []);
  const edits = workflowEdits(OLD);
  assert.equal(edits.length, 2);
  const lines = OLD.split("\n");
  const at = edits.map((e) => lines[Number(/line (\d+)/.exec(e)[1]) - 1]);
  assert.match(at[0], /node \.playdreams\/scripts\/preflight-ios\.mjs/);
  assert.match(at[1], /^\s*exit 1$/);
});

test("the update says it once and leaves the project's file alone", () => {
  const root = makeTempDir("ios-notice-");
  const file = join(root, ".github/workflows/release-ios.yml");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, OLD);
  const said = [];
  const log = (m) => said.push(m);
  sayOnce(root, { log });
  sayOnce(root, { log });
  assert.equal(said.length, 1);
  assert.match(said[0], /release-ios\.yml[\s\S]*add " --before-build"[\s\S]*delete "exit 1"/);
  assert.equal(readFileSync(file, "utf8"), OLD);
  const none = makeTempDir("ios-notice-none-");
  sayOnce(none, { log });
  assert.equal(said.length, 1, "no workflow, nothing to say");
});
