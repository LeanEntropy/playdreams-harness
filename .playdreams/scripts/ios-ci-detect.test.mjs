// @policy-exempt: unit test of iOS CI detection
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  classifyWorkflow,
  findIosWorkflows,
  gapReport,
  probeCapabilities,
} from "./ios-ci-detect.mjs";
import { TEMPLATE_REL } from "./ios-ci-init.mjs";

const HARNESS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TEMPLATE = readFileSync(path.join(HARNESS, TEMPLATE_REL), "utf8");

// The shape a project that solved iOS CI on its own actually has. Modelled on a real shipped
// pipeline (fastlane-driven, SDK floor present, its own preflight script, an `external:` input, and
// NO artifact check between xcodebuild and the upload), not on an invented one — the point of these
// probes is to be right about pipelines nobody wrote for them, and the file is deliberately named
// something other than the scaffolder's own path.
const EXISTING = `name: iOS TestFlight
on:
  workflow_dispatch:
    inputs:
      build_number:
        required: false
      external:
        description: "Distribute to EXTERNAL testers."
        type: boolean
        default: false
concurrency:
  group: ios-testflight
jobs:
  testflight:
    runs-on: macos-latest
    steps:
      - uses: actions/checkout@v4
      - name: Select Xcode
        run: |
          sudo xcode-select -switch /Applications/Xcode_26.app/Contents/Developer
          SDK=$(xcodebuild -showsdks | sed -n 's/.*iphoneos\\([0-9][0-9]*\\).*/\\1/p' | head -1)
          if [ -n "\${SDK:-}" ] && [ "$SDK" -lt 26 ]; then exit 1; fi
      - name: iOS readiness preflight
        run: node dev/tools/release-ios/preflight-ios.mjs
      - name: Export the Xcode project
        run: node dev/tools/release-ios/export-ios.mjs .export/ios/game.ipa
      - name: Archive, sign and upload to TestFlight
        env:
          APPLE_TEAM_ID: \${{ secrets.APPLE_TEAM_ID }}
          ASC_KEY_ID: \${{ secrets.ASC_KEY_ID }}
        run: bundle exec fastlane ios beta external:\${{ inputs.external }}
      - name: Upload Crashlytics dSYMs
        continue-on-error: true
        run: find .export/ios -name upload-symbols
`;

const ANDROID = `name: Android
on: [workflow_dispatch]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: node .playdreams/scripts/export-android.mjs --release
`;

// A mac job that is NOT a release: the exact thing a filename-blind detector must not mistake for a
// pipeline, and the reason `runs-on: macos` is only a weak signal.
const MAC_TESTS = `name: CI
on: [push]
jobs:
  test:
    runs-on: macos-latest
    steps:
      - run: npm test
`;

const fsWith = (files) => ({
  readdirSync: (dir) => {
    const d = String(dir).replaceAll("\\", "/");
    if (!d.endsWith(".github/workflows")) throw new Error("ENOENT");
    return Object.keys(files);
  },
  readFileSync: (p) => {
    const name = String(p).replaceAll("\\", "/").split("/").pop();
    if (!(name in files)) throw new Error("ENOENT");
    return files[name];
  },
});

const byId = (probes) => Object.fromEntries(probes.map((p) => [p.id, p]));

test("classify: a real self-built iOS pipeline is recognised", () => {
  const c = classifyWorkflow(EXISTING);
  assert.equal(c.ios, true);
  assert.ok(c.strong.length >= 1, "needs at least one strong signal");
});

test("classify: the harness's own template is recognised as an iOS pipeline", () => {
  assert.equal(classifyWorkflow(TEMPLATE).ios, true);
});

test("classify: a mac unit-test job is NOT an iOS pipeline", () => {
  const c = classifyWorkflow(MAC_TESTS);
  assert.equal(c.ios, false);
  assert.deepEqual(c.strong, []);
});

test("classify: an Android release workflow is NOT an iOS pipeline", () => {
  assert.equal(classifyWorkflow(ANDROID).ios, false);
});

test("classify: an .ipa named once in prose is not enough on its own", () => {
  assert.equal(classifyWorkflow("# we do not build an .ipa here\njobs: {}\n").ios, false);
});

// THE DUPLICATE-PIPELINE CASE. The old guard was existsSync on the scaffolder's own path, so this
// project — pipeline present, different filename — got a second workflow written beside it.
test("findIosWorkflows: detects a pipeline whatever the file is named", () => {
  const found = findIosWorkflows("/proj", {
    fsLike: fsWith({ "release-ios.yml": EXISTING, "android.yml": ANDROID, "ci.yml": MAC_TESTS }),
  });
  assert.deepEqual(
    found.map((f) => f.rel),
    [".github/workflows/release-ios.yml"],
  );
});

test("findIosWorkflows: .yaml is a workflow too", () => {
  const found = findIosWorkflows("/proj", { fsLike: fsWith({ "testflight.yaml": EXISTING }) });
  assert.equal(found.length, 1);
});

test("findIosWorkflows: a greenfield project with no .github is empty, not an error", () => {
  assert.deepEqual(findIosWorkflows("/proj", { fsLike: fsWith({}) }), []);
});

test("findIosWorkflows: an unreadable workflow file is skipped, never a false detection", () => {
  const fsLike = {
    readdirSync: () => ["broken.yml"],
    readFileSync: () => {
      throw new Error("EACCES");
    },
  };
  assert.deepEqual(findIosWorkflows("/proj", { fsLike }), []);
});

test("probes: the scaffolded template passes every probe it is the reference for", () => {
  const p = byId(probeCapabilities(TEMPLATE));
  assert.equal(p["sdk-floor"].state, "present");
  assert.equal(p["preupload-artifact-verify"].state, "present");
  // Its gate is a harness script with a known fail-closed contract, so this is a verdict, not a
  // question — the distinction the probe draws on OWNERSHIP rather than on any project's name.
  assert.equal(p["gate-enforcement"].state, "present");
  assert.equal(p["external-distribution-gated"].state, "present");
  assert.equal(p["source-preflight"].state, "present");
});

test("source-preflight is present only when the workflow runs preflight-ios.mjs", () => {
  assert.equal(byId(probeCapabilities(EXISTING))["source-preflight"].state, "present");
  const mentioned = `runs-on: macos-latest
  # run node .playdreams/scripts/preflight-ios.mjs locally before dispatching this
  - run: xcodebuild -exportArchive
`;
  assert.equal(byId(probeCapabilities(mentioned))["source-preflight"].state, "absent");
  assert.equal(byId(probeCapabilities(ANDROID))["source-preflight"].state, "absent");
});

test("probes: a real self-built pipeline gets credit for the gate it does have", () => {
  const p = byId(probeCapabilities(EXISTING));
  assert.equal(p["sdk-floor"].state, "present");
});

test("probes: no artifact check between xcodebuild and the upload is reported", () => {
  const p = byId(probeCapabilities(EXISTING));
  assert.equal(p["preupload-artifact-verify"].state, "absent");
});

test("probes: automated external distribution is reported", () => {
  const p = byId(probeCapabilities(EXISTING));
  assert.equal(p["external-distribution-gated"].state, "absent");
});

test("external-distribution-gated is absent for a raw distribute_external lane and present for store-testflight.mjs", () => {
  const gate = (src) => byId(probeCapabilities(src))["external-distribution-gated"];
  const raw = `runs-on: macos-latest
    steps:
      - run: bundle exec fastlane run upload_to_testflight distribute_external:true
`;
  assert.equal(gate(raw).state, "absent");
  const gated = `on:
  workflow_dispatch:
    inputs:
      external:
        type: boolean
jobs:
  send:
    runs-on: ubuntu-latest
    steps:
      - run: node .playdreams/scripts/store-testflight.mjs --external --build-number 7 --short-version 1.2.0 --groups "A" --confirm "\${{ inputs.confirm }}"
`;
  assert.equal(gate(gated).state, "present");
  assert.match(gate(gated).note, /store-testflight\.mjs/);
  // Routing through the sender does not excuse a raw path beside it.
  assert.equal(gate(`${gated}      - run: fastlane ios beta external:true\n`).state, "absent");
  // A comment that names the sender is not a route through it.
  assert.equal(gate(`# node .playdreams/scripts/store-testflight.mjs\n${raw}`).state, "absent");
});

// The honest-uncertainty case. Whether `preflight-ios.mjs` exits non-zero on a blocker is not
// readable from the YAML, so the probe must ASK rather than assert either way.
test("probes: a project-owned checker is undetermined, and names the question", () => {
  const p = byId(probeCapabilities(EXISTING))["gate-enforcement"];
  assert.equal(p.state, "undetermined");
  assert.match(p.note, /preflight-ios\.mjs/);
  assert.match(p.note, /EXIT NON-ZERO/);
});

test("probes: continue-on-error on a gate step is a verdict, not a question", () => {
  const soft = EXISTING.replace(
    "      - name: iOS readiness preflight\n        run:",
    "      - name: iOS readiness preflight\n        continue-on-error: true\n        run:",
  );
  const p = byId(probeCapabilities(soft))["gate-enforcement"];
  assert.equal(p.state, "absent");
  assert.match(p.note, /continue-on-error/);
});

test("probes: a continue-on-error step that is NOT a gate does not count against the pipeline", () => {
  // EXISTING already carries `continue-on-error: true` on its dSYM-upload step, which is a
  // deliberate and correct use. Only gate-shaped steps may trip this probe.
  assert.notEqual(byId(probeCapabilities(EXISTING))["gate-enforcement"].state, "absent");
});

test("probes: verification that runs AFTER the upload is not verification", () => {
  const late = `runs-on: macos-latest
  - run: xcodebuild -exportArchive
  - run: xcrun altool --upload-app -f app.ipa
  - run: node .playdreams/scripts/verify-ipa.mjs --artifact app.ipa
`;
  const p = byId(probeCapabilities(late))["preupload-artifact-verify"];
  assert.equal(p.state, "absent");
  assert.match(p.note, /AFTER the upload/);
});

test("probes: a thrown probe degrades to undetermined, never to a false verdict", () => {
  const boom = [
    {
      id: "boom",
      title: "t",
      why: "w",
      detect() {
        throw new Error("nope");
      },
    },
  ];
  assert.equal(probeCapabilities("x", boom)[0].state, "undetermined");
});

test("gapReport: leads with what is missing and states why it matters", () => {
  const text = gapReport([
    { rel: ".github/workflows/release-ios.yml", signals: ["xcodebuild"], text: EXISTING },
  ]).join("\n");
  assert.match(text, /release-ios\.yml/);
  const firstX = text.indexOf("[X]");
  const firstV = text.indexOf("[V]");
  assert.ok(
    firstX >= 0 && firstV >= 0 && firstX < firstV,
    "absent items must precede present ones",
  );
  assert.match(text, /why it matters/);
});

// ── the update path ───────────────────────────────────────────────────────────────────────
// The scaffolded workflow is the PROJECT's file, and the only thing that makes that true is the
// harness never shipping anything into `.github/`. That is a property of the manifest, not of any
// promise in a comment, so it is asserted here rather than trusted: the day someone adds a workflow
// to the managed surface, an updater that overwrites project-owned CI is one release away.
test("update path: the harness ships nothing into a project's .github/", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(HARNESS, ".playdreams", "template-manifest.json"), "utf8"),
  );
  const managed = [...(manifest.managed.directories ?? []), ...(manifest.managed.files ?? [])].map(
    (p) => p.replaceAll("\\", "/"),
  );
  assert.deepEqual(
    managed.filter((p) => p.startsWith(".github/")),
    [],
    "a managed .github/ path would put the updater in charge of the project's own CI",
  );
});

test("update path: the CI scaffold's own modules ARE managed, so an update delivers them", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(HARNESS, ".playdreams", "template-manifest.json"), "utf8"),
  );
  const files = manifest.managed.files ?? [];
  // The refusal is only as good as its presence in an updated project: ios-ci-init.mjs imports this
  // module, so shipping one without the other breaks the scaffolder on the first run after update.
  for (const rel of [
    ".playdreams/scripts/ios-ci-init.mjs",
    ".playdreams/scripts/ios-ci-detect.mjs",
  ])
    assert.ok(files.includes(rel), `${rel} must be in the managed surface`);
});

test("apple-credentials: canonical and deprecated names match; comments and look-alikes do not", () => {
  const has = (t) => classifyWorkflow(t).signals.includes("apple-credentials");
  assert.ok(has("env:\n  X: ${{ secrets.APPLE_ASC_KEY_ID }}"));
  assert.ok(has("env:\n  X: ${{ secrets.ASC_KEY_ID }}"));
  assert.ok(!has("env:\n  MY_ASC_KEY_IDX: 1"));
  assert.ok(!has("# ASC_KEY_ID is set in the org\nruns-on: macos"));
  assert.ok(!has("XAPPLE_TEAM_IDS: 1"));
});
