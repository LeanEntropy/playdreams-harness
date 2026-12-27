// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  HARNESS_GITIGNORE_LINES,
  HARNESS_GITIGNORE_MARKER,
  install,
  SIGNING_CREDENTIAL_RULES,
  topUpHarnessGitignore,
  trackedCredentialPaths,
} from "./install-into.mjs";
import { REPO_ROOT } from "./install-into-testkit.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// The block shipped mobile ARTIFACT rules (*.apk/*.aab/*.ipa) but not one signing-credential
// pattern, so a project following any iOS guide could commit an App Store Connect key or a
// distribution certificate. Named explicitly, not "the list is non-empty": the point of the test
// is that a specific credential cannot be committed, so deleting a rule must fail it.
const REQUIRED_CREDENTIAL_RULES = [
  "*.p8", // App Store Connect API key — authenticates as the whole account
  "*.p12", // exported signing identity: certificate + private key
  "*.pfx",
  "*.pem",
  "*.key",
  "*.mobileprovision", // iOS profile: team id, entitlements, every device UDID
  "*.provisionprofile", // the macOS equivalent
  "*.cer",
  "*.certSigningRequest",
  "*.jks", // Android upload/release keystore
  "*.keystore",
  "export_credentials.cfg", // Godot's keystore passwords, in plaintext, beside the COMMITTED presets
  "service-account*.json", // Google Play publishing rights on every track
  "play-sa*.json",
];

test("the shipped block ignores signing CREDENTIALS, not only build artifacts", () => {
  for (const rule of REQUIRED_CREDENTIAL_RULES) {
    assert.ok(
      SIGNING_CREDENTIAL_RULES.includes(rule),
      `${rule} must stay in SIGNING_CREDENTIAL_RULES — trackedCredentialPaths reads it too`,
    );
    assert.ok(
      HARNESS_GITIGNORE_LINES.includes(rule),
      `${rule} never reaches a project: it is missing from the shipped ignore block`,
    );
  }
  // The artifacts that used to be the block's whole mobile story are still covered.
  for (const rule of ["*.apk", "*.aab", "*.ipa", "*.xcarchive/"])
    assert.ok(HARNESS_GITIGNORE_LINES.includes(rule), `${rule} missing`);
});

test("this repo's own .gitignore is a superset of the credential rules it ships", () => {
  // The harness repo is a git repo like any consumer's. Shipping a rule it does not itself apply
  // is how the two drift; the doctrine already claimed a coverage the shipped block did not have.
  const own = new Set(
    readFileSync(join(REPO_ROOT, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim()),
  );
  for (const rule of SIGNING_CREDENTIAL_RULES)
    assert.ok(own.has(rule), `the harness repo ships "${rule}" to projects but does not apply it`);
});

test("trackedCredentialPaths finds an ALREADY-COMMITTED credential (ignoring never untracks)", () => {
  // Fixture names are obviously fake and no file is read — this matches paths, never contents.
  const tracked = [
    "fastlane/AuthKey_FAKE00000.p8",
    "ios/profiles/Fake_Distribution.mobileprovision",
    "certs/fake-distribution.p12",
    "Game/android/fake-upload.keystore",
    "Game/export_credentials.cfg",
    "ci/service-account-fake.json",
    "nested/dir/deploy.key",
    // Not credentials: the extensions that merely look adjacent, and the presets that ARE source.
    "Game/export_presets.cfg",
    "docs/keystore-setup.md",
    "art/tiles/monkey.png",
    ".env.example",
  ];
  const hits = trackedCredentialPaths(tracked);
  assert.deepEqual(hits, [
    "Game/android/fake-upload.keystore",
    "Game/export_credentials.cfg",
    "certs/fake-distribution.p12",
    "ci/service-account-fake.json",
    "fastlane/AuthKey_FAKE00000.p8",
    "ios/profiles/Fake_Distribution.mobileprovision",
    "nested/dir/deploy.key",
  ]);
  // Backslash paths (a Windows `git ls-files` consumer) and case are both handled.
  assert.deepEqual(trackedCredentialPaths(["certs\\Fake.P8"]), ["certs/Fake.P8"]);
  assert.deepEqual(trackedCredentialPaths([]), []);
  assert.deepEqual(trackedCredentialPaths(["Game/export_presets.cfg"]), []);
});

test("install() reports a tracked credential rather than silently adding a useless rule", () => {
  const tmp = makeTempDir("gitignore-cred-");
  try {
    writeFileSync(join(tmp, ".gitignore"), "Library/\n");
    const report = install({
      sourceRoot: smallSource(),
      targetRoot: tmp,
      includeCodeTemplates: false,
      // Stands in for `git ls-files` — the real one shells out and fails open on a non-repo.
      gitTracked: () => ["fastlane/AuthKey_FAKE00000.p8", "art/tiles/monkey.png"],
    });
    assert.deepEqual(report.trackedCredentials, ["fastlane/AuthKey_FAKE00000.p8"]);
    // And the rules still landed, for the credentials not yet committed.
    assert.match(readFileSync(join(tmp, ".gitignore"), "utf8"), /^\*\.p8$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install() on a target with no git repo neither warns nor throws (fails open)", () => {
  const tmp = makeTempDir("gitignore-nogit-");
  try {
    const report = install({
      sourceRoot: smallSource(),
      targetRoot: tmp,
      includeCodeTemplates: false,
    });
    assert.deepEqual(report.trackedCredentials, [], "a non-repo target must produce no finding");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a fresh install ignores the art registry's caches and blobs but keeps events.jsonl committable", () => {
  const tmp = makeTempDir("gitignore-art-");
  try {
    execFileSync("git", ["init", "-q"], { windowsHide: true, cwd: tmp });
    install({ sourceRoot: smallSource(), targetRoot: tmp, includeCodeTemplates: false });
    const ignored = (rel) => {
      try {
        execFileSync("git", ["check-ignore", "-q", "--no-index", rel], {
          windowsHide: true,
          cwd: tmp,
        });
        return true;
      } catch (e) {
        if (e.status === 1) return false;
        throw e;
      }
    };
    const reg = ".playdreams/var/art/registry";
    for (const rel of [
      `${reg}/index.json`,
      `${reg}/index.json.1234.tmp`,
      `${reg}/blobs/${"a".repeat(64)}.png`,
      `${reg}/scan-cache.json`,
      `${reg}/pending-authored.jsonl`,
      `${reg}/failures.jsonl`,
      `${reg}/events.lock`,
      ".playdreams/var/art-registry-failures.jsonl",
      `${reg}/checkouts/index.json`,
      `${reg}/checkouts/w-main.scan.json`,
      ".playdreams/var/art/previews/ab/abcd.png",
      ".playdreams/var/art/locks/index.lock",
    ])
      assert.equal(ignored(rel), true, `${rel} must be ignored`);
    assert.equal(ignored(`${reg}/events.jsonl`), false, "events.jsonl is the committed truth");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("topUpHarnessGitignore brings the credential rules to a project installed before them", () => {
  // The whole point: existing projects have the marker already, so append-if-marker-absent
  // would have left every one of them able to commit a distribution certificate.
  const stale = `Library/\n\n${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n*.apk\n*.aab\n`;
  const out = topUpHarnessGitignore(stale);
  for (const rule of REQUIRED_CREDENTIAL_RULES)
    assert.ok(out.split(/\r?\n/).includes(rule), `top-up did not deliver ${rule}`);
  assert.match(out, /Library\//, "the project's own lines survive");
  assert.equal(out.match(/^\*\.apk$/gm).length, 1, "a rule it already had is not duplicated");
  assert.equal(topUpHarnessGitignore(out), out, "idempotent");
});
