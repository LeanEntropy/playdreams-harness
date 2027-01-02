// The Google Play hand-off of a JS game: the real `store-deploy.mjs bundle` command says
// readyToUpload only for the very file whose package audit passed, and no harness command sends one.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordCapacitorAudit, recordCapacitorManifest } from "./capacitor-release-io.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { put } from "./lib/mobile-build-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { encodePng } from "./png-codec.mjs";
import { evaluateReleasePolicy } from "./release-policy.mjs";
import { recordLaunchSmoke, recordPackageAudit, sha256File } from "./release-verify-record.mjs";
import { resolveUploadPlan } from "./store-deploy.mjs";

const png = (width, height, colorType = 2) =>
  encodePng({ width, height, colorType, data: Buffer.alloc(width * height * 4, 90) });

/** A workspace with a complete listing and one app that has every record but the package audit. */
function workspace() {
  const root = makeTempDir("handoff-");
  const home = join(root, "release/my-game");
  const listing = join(home, "fastlane/metadata/android/en-US");
  put(join(listing, "title.txt"), "My Game");
  put(join(listing, "short_description.txt"), "Collect the orbs.");
  put(join(listing, "full_description.txt"), "Collect every orb.");
  put(join(listing, "images/icon.png"), png(512, 512, 6));
  put(join(listing, "images/featureGraphic.png"), png(1024, 500));
  for (const n of [1, 2]) put(join(listing, `images/phoneScreenshots/${n}.png`), png(1080, 1920));
  const aab = join(home, "builds/android-30000000/my-game.aab");
  put(aab, "AAB");
  const shot = join(root, "shot.png");
  put(shot, "PNG");
  const facts = { artifactHash: sha256File(aab), artifactPath: aab };
  const gate = { ok: true, checked: 9, projectChecked: 3 };
  const identity = { packageName: "com.studio.mygame", versionCode: 30000000 };
  recordCapacitorManifest(facts, { ...gate, ...identity, manifestDigest: "sha256:m" }, { root });
  recordLaunchSmoke({ ...facts, screenshotPath: shot, screenshotHash: sha256File(shot) }, { root });
  const audit = (over = {}, hash = facts.artifactHash) =>
    recordCapacitorAudit(
      { ...facts, artifactHash: hash },
      { ok: true, checked: 6, projectChecked: 5, rows: [], ...over },
      { root },
    );
  return { root, home, aab, audit, hash: facts.artifactHash };
}

function bundle({ root, home, aab }, more = []) {
  const script = join(HARNESS_ROOT, ".playdreams/scripts/store-deploy.mjs");
  const args = ["bundle", "--store", "play", "--release", "new", "--project", root];
  const r = spawnSync(
    process.execPath,
    [script, ...args, "--metadata-root", home, "--artifact", aab, ...more],
    { encoding: "utf8", env: spawnEnvForTests() },
  );
  return JSON.parse(r.stdout);
}

const storeDeploy = (...args) => {
  const script = join(HARNESS_ROOT, ".playdreams/scripts/store-deploy.mjs");
  const r = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  return { code: r.status, ...JSON.parse(r.stdout) };
};

test("the hand-off is ready only when this very file passed its package audit", () => {
  const states = {
    missing: () => {},
    failed: (w) => w.audit({ ok: false, rows: [{ id: "own-files", status: "fail", text: "x" }] }),
    "about nothing": (w) => w.audit({ projectChecked: 0 }),
    "about another file": (w) => w.audit({}, "sha256:another"),
  };
  for (const [name, prepare] of Object.entries(states)) {
    const w = workspace();
    prepare(w);
    const r = bundle(w);
    assert.equal(r.readyToUpload, false, name);
    assert.match(r.verification.reason, /package audit (of|was)/, name);
    assert.match(
      readFileSync(join(r.outDir, "CHECKLIST.md"), "utf8"),
      /NOT VERIFIED — DO NOT UPLOAD/,
    );
  }
  const w = workspace();
  w.audit();
  const r = bundle(w);
  assert.equal(r.readyToUpload, true, JSON.stringify([r.blocked, r.verification]));
  assert.deepEqual(readdirSync(join(r.outDir, "binary")), ["my-game.aab"]);
  assert.equal(r.outDir, join(w.home, "store-bundle/play-new"));
  assert.ok(existsSync(join(r.outDir, "CHECKLIST.md")));

  writeFileSync(w.aab, "changed after the checks");
  assert.equal(bundle(w).readyToUpload, false, "a changed file has no records");
});

test("Godot and Unity records are judged on internal as before", () => {
  for (const engine of ["godot", "unity"]) {
    const record = {
      engine,
      manifestDigest: "sha256:m",
      manifestGate: { ok: true },
      launchSmoke: { ok: true, blankFrameCheck: "pass" },
      deviceEvidence: { screenshotPath: "s", screenshotHash: "h" },
    };
    for (const stage of ["upload", "bundle"]) {
      const v = evaluateReleasePolicy({
        record,
        track: "internal",
        stage,
        root: makeTempDir("handoff-"),
        contract: null,
        corroborate: () => true,
        featureBuild: () => ({ record: null, hasContracts: false }),
      });
      assert.equal(v.ok, true, v.reason);
      assert.ok(!v.required.some((id) => /js|audit/i.test(id)), v.required.join());
    }
  }
});

test("no harness command uploads a JS game, whatever its records and keys say", () => {
  const w = workspace();
  w.audit();
  recordPackageAudit(
    { artifactHash: w.hash, ok: true, checked: 6, projectChecked: 6 },
    { root: w.root },
  );
  const ask = (o) =>
    resolveUploadPlan({
      store: "play",
      root: w.root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.studio.mygame" },
      placeholderFn: () => ({ ok: true, binding: "artifact", reason: "ok" }),
      recordPlaceholderFn: () => {},
      ...o,
    });
  for (const plan of [
    ask({ track: "internal", artifact: w.aab }),
    ask({ track: "closed", versionCode: 30000000 }),
  ]) {
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /upload it yourself in the Play Console/);
  }
});

test("the hand-off folder holds the checked app and no older one", () => {
  const w = workspace();
  w.audit();
  const first = bundle(w);
  assert.equal(first.readyToUpload, true);
  // As an earlier, unlisted run and a person would leave it.
  put(join(first.outDir, "binary/app-debug.apk"), "debug");
  put(join(first.outDir, "images/icon/mine.png"), "mine");
  const again = bundle(w);
  assert.equal(again.readyToUpload, true);
  assert.deepEqual(readdirSync(join(again.outDir, "binary")), ["my-game.aab"]);
  assert.equal(sha256File(join(again.outDir, "binary/my-game.aab")), w.hash);
  assert.equal(readFileSync(join(again.movedAside, "images/icon/mine.png"), "utf8"), "mine");

  // Another version: the older app goes.
  const next = join(w.home, "builds/android-30000001/next.aab");
  put(next, "NEXT");
  const other = bundle({ ...w, aab: next });
  assert.equal(other.readyToUpload, false);
  assert.deepEqual(readdirSync(join(other.outDir, "binary")), ["next.aab"]);
  assert.equal(other.movedAside, undefined);
});

test("a chosen folder with other things in it stops the bundle", () => {
  const w = workspace();
  w.audit();
  const outDir = join(w.root, "mine");
  put(join(outDir, "binary/debug.apk"), "debug");
  for (const more of [[], ["--dry-run"]]) {
    const r = bundle(w, ["--out", outDir, ...more]);
    assert.deepEqual([r.status, r.readyToUpload], ["folder_refused", false]);
    assert.match(r.detail, /binary\/debug\.apk.*Choose an empty folder/);
  }
  assert.deepEqual(readdirSync(outDir), ["binary"]);
  const empty = join(w.root, "empty");
  for (let i = 0; i < 2; i++)
    assert.equal(bundle(w, ["--out", empty]).readyToUpload, true, "again and again");
});

test("the report names no folder of this computer", () => {
  const w = workspace();
  w.audit();
  const { outDir } = bundle(w);
  for (const f of ["bundle-report.json", "CHECKLIST.md"]) {
    const text = readFileSync(join(outDir, f), "utf8").replaceAll("\\\\", "/").toLowerCase();
    assert.ok(!text.includes(w.root.replaceAll("\\", "/").toLowerCase()), f);
    assert.match(text, /shot\.png/, f);
  }
});

test("preflight offers a JS game its owner's upload and nothing else", () => {
  const w = workspace();
  put(join(w.home, "mobile/capacitor.config.json"), "{}");
  const web = makeTempDir("handoff-");
  put(join(web, ".playdreams/config.json"), JSON.stringify({ engine: "web" }));
  for (const args of [
    ["--project", w.root, "--metadata-root", w.home],
    ["--project", web],
  ]) {
    const r = storeDeploy("preflight", ...args);
    assert.deepEqual([r.code, r.ready], [0, false]);
    const { play, apple } = r.stores;
    assert.deepEqual(
      [play.tiers.tier1, play.tiers.tier2, play.tiers.tier3].map((t) => t.available),
      [false, false, true],
    );
    assert.equal(play.tiers.recommended, "tier3-manual");
    assert.equal(apple.tiers.recommended, null);
    assert.equal(r.next.length, 1);
    assert.match(r.next[0], /upload it yourself in the Play Console.*browser either/);
  }
  const godot = makeTempDir("handoff-");
  put(join(godot, ".playdreams/config.json"), JSON.stringify({ engine: "godot" }));
  const r = storeDeploy("preflight", "--project", godot);
  assert.equal(r.stores.play.tiers.tier2.available, true, "Godot and Unity keep every way");
  assert.equal(r.stores.play.ownerUploads, undefined);
});
