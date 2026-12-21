import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyWorkflow } from "./ios-ci-detect.mjs";
import {
  fillTemplate,
  LISTING_TEMPLATE_REL,
  LISTING_WORKFLOW_REL,
  parseArgs,
  SECRETS,
  secretCommands,
} from "./ios-ci-init.mjs";
import { LISTING_SECRETS } from "./ios-ci-secrets.mjs";
import { PROTECTED_RELEASE_ENVIRONMENTS, RELEASE_ENVIRONMENT_VAR } from "./lib/release-gate.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS = path.resolve(HERE, "..", "..");
const TEMPLATE = readFileSync(path.join(HARNESS, LISTING_TEMPLATE_REL), "utf8");
const CLI = path.join(HERE, "ios-ci-init.mjs");

// Comment lines dropped: prose ABOUT a step must never satisfy a test about what the step runs.
const code = (s) =>
  s
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
const SRC = code(TEMPLATE);
const steps = SRC.split(/^\s*- name:/m);
const stepNamed = (re) => steps.find((s) => re.test(s.split("\n")[0])) ?? "";

test("listing template guards publish and repair with the exact phrase", () => {
  const guard = stepNamed(/guard/i);
  assert.ok(guard, "a guard step exists");
  assert.match(guard, /"PUBLISH LISTING"/);
  assert.match(guard, /"publish"/);
  assert.match(guard, /"repair"/);
  assert.match(guard, /exit 1/);
  assert.match(guard, /!= "PUBLISH LISTING"/, "an exact compare, not a substring match");
});

test("the guard step precedes every fastlane step", () => {
  const guardAt = SRC.search(/- name:\s*Guard/i);
  assert.ok(guardAt > 0);
  assert.ok(guardAt < SRC.indexOf("fastlane ios"));
  assert.ok(guardAt < SRC.indexOf("store-deploy.mjs"));
  // ...and it is the first step after checkout (an unnamed `- uses:` step, so still in steps[0]).
  assert.match(steps[0], /- uses: actions\/checkout/);
  assert.match(steps[1].split("\n")[0], /guard/i);
});

test("the listing job runs in the protected release environment the CI approval requires", () => {
  // lib/release-gate.mjs ciDispatch accepts a workflow_dispatch run only in one of these.
  const [envName] = PROTECTED_RELEASE_ENVIRONMENTS;
  const job = SRC.slice(SRC.indexOf("  listing:"), SRC.indexOf("    steps:"));
  assert.match(job, new RegExp(`^\\s{4}environment: ${envName}$`, "m"));
  assert.match(job, new RegExp(`^\\s{6}${RELEASE_ENVIRONMENT_VAR}: ${envName}$`, "m"));
  assert.match(TEMPLATE, /Required reviewers/, "the template says how to protect it");
});

test("listing template uses APPLE_ASC_ secret names only", () => {
  assert.equal(/secrets\.ASC_/.test(TEMPLATE), false);
  for (const s of LISTING_SECRETS) assert.match(SRC, new RegExp(`secrets\\.${s.name}\\b`));
  assert.equal(/IOS_DIST_P12|IOS_PROFILE/.test(SRC), false, "the listing job signs nothing");
});

test("app_version has no default", () => {
  const block = /\n\s{6}app_version:\n([\s\S]*?)\n\s{6}\w+:\n/.exec(SRC);
  assert.ok(block, "app_version input present");
  assert.match(block[1], /required:\s*true/);
  assert.equal(/^\s*default:/m.test(block[1]), false, "no `default:` key (prose may say the word)");
});

test("mode is a choice that defaults to verify", () => {
  const block = /\n\s{6}mode:\n([\s\S]*?)\n\s{6}\w+:\n/.exec(SRC)[1];
  assert.match(block, /type:\s*choice/);
  assert.match(block, /default:\s*verify/);
  for (const m of ["verify", "inspect", "repair", "publish"])
    assert.match(block, new RegExp(`- ${m}\\b`));
});

test("screenshot inputs reach the publish command", () => {
  const publish = stepNamed(/^\s*Publish/);
  assert.match(
    publish,
    /store-deploy\.mjs upload --store apple --release update --publish-metadata/,
  );
  assert.match(publish, /INCLUDE_SCREENSHOTS:\s*\$\{\{ inputs\.include_screenshots \}\}/);
  assert.match(publish, /OVERWRITE_SCREENSHOTS:\s*\$\{\{ inputs\.overwrite_screenshots \}\}/);
  assert.match(publish, /"\$INCLUDE_SCREENSHOTS" != "true" \]; then ARGS\+=\(--skip-screenshots\)/);
  assert.match(
    publish,
    /"\$OVERWRITE_SCREENSHOTS" = "true" \]; then ARGS\+=\(--overwrite-screenshots\)/,
  );
  assert.match(publish, /--app-version "\$APP_VERSION"/);
  assert.match(publish, /DELIVER_NUMBER_OF_THREADS:\s*"1"/);
});

test("validate runs blocking in every mode, and the record artifact is kept on failure", () => {
  const validate = stepNamed(/validate|audit/i);
  assert.match(validate, /store-deploy\.mjs validate --store apple --project \./);
  assert.equal(/if:/.test(validate), false, "no mode condition");
  assert.equal(/continue-on-error/.test(validate), false);
  assert.match(SRC, /name:\s*ios-listing-record/);
  assert.match(SRC, /\.playdreams\/var\/release\/publish-snapshots\//);
  assert.match(SRC, /\.playdreams\/var\/release\/publish-ledger\.jsonl/);
  assert.match(SRC, /fastlane\/report\.xml/);
});

test("the listing workflow is not read as an iOS release pipeline", () => {
  // Otherwise scaffolding it would make every later `--workflow testflight` refuse.
  const yaml = fillTemplate(TEMPLATE, { APPLE_APP_BUNDLE_ID: "dev.studio.game" });
  assert.equal(classifyWorkflow(yaml).ios, false);
  assert.equal(/@@[A-Z0-9_]+@@/.test(yaml), false);
});

test("parseArgs takes --workflow testflight|listing, default testflight", () => {
  assert.equal(parseArgs([]).workflow, "testflight");
  assert.equal(parseArgs(["--workflow", "listing"]).workflow, "listing");
  assert.throws(() => parseArgs(["--workflow", "android"]), /--workflow/);
  assert.equal(LISTING_WORKFLOW_REL, ".github/workflows/ios-listing.yml");
});

test("LISTING_SECRETS is the App Store Connect key only, from the same table", () => {
  assert.deepEqual(
    LISTING_SECRETS.map((s) => s.name),
    ["APPLE_ASC_KEY_ID", "APPLE_ASC_ISSUER_ID", "APPLE_ASC_KEY_P8_BASE64"],
  );
  for (const s of LISTING_SECRETS) assert.ok(SECRETS.includes(s));
});

const PRESETS = `[preset.0]

name="iOS"
platform="iOS"

[preset.0.options]

application/bundle_identifier="dev.studio.game"
`;

function fixture(workflows = {}) {
  const root = makeTempDir("pd-ios-listing-");
  writeFileSync(path.join(root, "export_presets.cfg"), PRESETS);
  // Deliberately no patch version: the listing workflow pins no engine, so it must not ask for one.
  writeFileSync(path.join(root, "project.godot"), 'config/features=PackedStringArray("4.7")\n');
  for (const [name, text] of Object.entries(workflows)) {
    mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
    writeFileSync(path.join(root, ".github/workflows", name), text);
  }
  return root;
}
const run = (args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(process.env),
  });

test("ios-ci-init --workflow listing --dry-run prints the listing workflow and the LISTING_SECRETS commands", () => {
  const root = fixture();
  try {
    const r = run(["--project", root, "--workflow", "listing", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /name: iOS store listing/);
    assert.match(r.stdout, /APPLE_APP_BUNDLE_ID: "dev\.studio\.game"/);
    for (const line of secretCommands(LISTING_SECRETS)) assert.ok(r.stdout.includes(line), line);
    assert.equal(/IOS_DIST_P12_BASE64/.test(r.stdout), false, "TestFlight-only secrets not asked");
    assert.equal(
      existsSync(path.join(root, LISTING_WORKFLOW_REL)),
      false,
      "dry-run writes nothing",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ios-ci-init --workflow listing writes the workflow", () => {
  const root = fixture();
  try {
    const r = run(["--project", root, "--workflow", "listing"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(readFileSync(path.join(root, LISTING_WORKFLOW_REL), "utf8"), /PUBLISH LISTING/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ios-ci-init refuses a second listing workflow", () => {
  const root = fixture({
    "x.yml":
      "jobs:\n  a:\n    steps:\n      - run: bundle exec fastlane ios publish_listing confirm:yes\n",
  });
  try {
    const r = run(["--project", root, "--workflow", "listing"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /\.github\/workflows\/x\.yml/);
    assert.equal(existsSync(path.join(root, LISTING_WORKFLOW_REL)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a comment mentioning publish_listing is not a listing workflow", () => {
  const root = fixture({
    "x.yml": "# we might add fastlane ios publish_listing later\non: push\n",
  });
  try {
    const r = run(["--project", root, "--workflow", "listing", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
