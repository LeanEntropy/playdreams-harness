import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assetRequirement,
  binaryPlan,
  buildBundlePlan,
  bundleReport,
  checklistMarkdown,
  copyPasteMarkdown,
  fieldLabel,
  imageSlotPlan,
  imagesReadme,
  listingFileContent,
  listingPlan,
  localesOf,
  runtimeLaunchStatus,
} from "./store-bundle.mjs";
import { loadSpec } from "./store-spec.mjs";

// A `present` shape mirroring store-deploy.gatherPresent (fields carry {chars,text}; images carry {name,path,width,height,alpha}).
function playPresent({ titleText = "My Game", featAlpha = false } = {}) {
  return {
    fields: {
      title: { locales: { "en-US": { chars: [...titleText].length, text: titleText } } },
      shortDescription: { locales: { "en-US": { chars: 11, text: "A short one" } } },
      fullDescription: {
        locales: { "en-US": { chars: 30, text: "A full description of the game" } },
      },
    },
    assets: {
      icon: [{ name: "icon.png", path: "/p/icon.png", width: 512, height: 512, alpha: true }],
      featureGraphic: [
        {
          name: "featureGraphic.png",
          path: "/p/fg.png",
          width: 1024,
          height: 500,
          alpha: featAlpha,
        },
      ],
      phoneScreenshots: [
        { name: "1.png", path: "/p/1.png", width: 1080, height: 1920, alpha: false },
        { name: "2.png", path: "/p/2.png", width: 1080, height: 1920, alpha: false },
      ],
    },
  };
}

test("fieldLabel prefers the spec label, falls back to the key", () => {
  const play = loadSpec("play");
  assert.equal(fieldLabel(play.fields.find((f) => f.key === "title")), "App name");
  assert.equal(fieldLabel({ key: "x" }), "x");
});

test("localesOf unions field locales; defaults to en-US when empty", () => {
  assert.deepEqual(
    localesOf({ fields: { a: { locales: { fr: {} } }, b: { locales: { "en-US": {} } } } }),
    ["en-US", "fr"],
  );
  assert.deepEqual(localesOf({}), ["en-US"]);
});

test("listingFileContent annotates char count vs the limit and flags over-limit", () => {
  const ok = listingFileContent({ label: "App name", locale: "en-US", text: "Hi", maxChars: 30 });
  assert.match(ok, /# App name — 2\/30\n/);
  assert.doesNotMatch(ok, /OVER LIMIT/);
  const over = listingFileContent({
    label: "App name",
    locale: "en-US",
    text: "x".repeat(31),
    maxChars: 30,
  });
  assert.match(over, /31\/30/);
  assert.match(over, /\[X\] OVER LIMIT/);
});

test("listingPlan emits one annotated file per field/locale and TODO for a missing field", () => {
  const play = loadSpec("play");
  const files = listingPlan(play, "update", playPresent());
  const title = files.find((f) => f.key === "title" && f.locale === "en-US");
  assert.equal(title.path, "listing/en-US/title.txt");
  assert.match(title.content, /# App name — 7\/30/);
  // releaseNotes not provided -> a TODO file, not a crash
  const notes = files.find((f) => f.key === "releaseNotes");
  assert.match(notes.path, /releaseNotes\.TODO\.txt$/);
  assert.match(notes.content, /not provided/);
});

test("assetRequirement states size, format, alpha, and count", () => {
  const play = loadSpec("play");
  const feat = assetRequirement(play.assets.find((a) => a.key === "featureGraphic"));
  assert.match(feat, /1024x500/);
  assert.match(feat, /NO alpha channel/);
  assert.match(feat, /count 1-1/);
  const inBinary = assetRequirement(loadSpec("apple").assets.find((a) => a.key === "appIcon"));
  assert.match(inBinary, /IN the app binary/);
});

test("imageSlotPlan classifies present-correct, present-wrong-size, and missing", () => {
  const play = loadSpec("play");
  const good = imageSlotPlan(play, "update", playPresent());
  assert.equal(good.find((s) => s.key === "icon").status, "present-correct");
  assert.equal(good.find((s) => s.key === "featureGraphic").status, "present-correct");
  // wrong-size feature graphic (alpha present where none allowed) -> present-wrong-size
  const badAlpha = imageSlotPlan(play, "update", playPresent({ featAlpha: true }));
  const fg = badAlpha.find((s) => s.key === "featureGraphic");
  assert.equal(fg.status, "present-wrong-size");
  assert.ok(fg.problems.length > 0);
  // no images at all -> required missing, optional absent
  const none = imageSlotPlan(play, "update", { fields: {}, assets: {} });
  assert.equal(none.find((s) => s.key === "icon").status, "missing");
  assert.equal(none.find((s) => s.key === "sevenInchScreenshots").status, "absent-optional");
});

test("imageSlotPlan carries source paths for copying and folder per slot", () => {
  const slots = imageSlotPlan(loadSpec("play"), "update", playPresent());
  const phone = slots.find((s) => s.key === "phoneScreenshots");
  assert.equal(phone.folder, "images/phoneScreenshots");
  assert.deepEqual(
    phone.files.map((f) => f.path),
    ["/p/1.png", "/p/2.png"],
  );
});

test("Apple imagesReadme carries the genuine-device-screenshot mandate and device slots", () => {
  const apple = loadSpec("apple");
  const slots = imageSlotPlan(apple, "new", { fields: {}, assets: {} });
  const readme = imagesReadme(apple, "new", slots);
  assert.match(readme, /GENUINE device screenshots/);
  assert.match(readme, /iOS Simulator/);
  assert.match(readme, /snapshot.*screengrab|screengrab/);
  assert.match(readme, /iPhone 6\.9/);
  assert.match(readme, /iPad 13/);
});

test("checklistMarkdown lists binary, fields, images, console-only steps, submit", () => {
  const play = loadSpec("play");
  const plan = buildBundlePlan({ spec: play, flow: "new", present: playPresent() });
  const md = checklistMarkdown(play, "new", {
    items: plan.report.fields
      .map((f) => ({ key: f.key, status: f.status, detail: "" }))
      .concat(plan.report.images.map((i) => ({ key: i.key, status: i.status, detail: "" }))),
    summary: { ready: plan.report.ready, blocked: plan.report.blocked },
  });
  assert.match(md, /## 1\. Binary/);
  assert.match(md, /## 2\. Listing text/);
  assert.match(md, /## 3\. Images/);
  assert.match(md, /Data Safety/);
  assert.match(md, /## 5\. Submit/);
});

test("binaryPlan copies a present artifact, else a graceful TODO naming the build path", () => {
  const present = binaryPlan("play", "/x/app-release.aab");
  assert.equal(present.present, true);
  assert.equal(present.targetName, "app-release.aab");
  const missing = binaryPlan("play", null);
  assert.equal(missing.present, false);
  assert.match(missing.todo, /export-android\.mjs/);
  const apple = binaryPlan("apple", null);
  assert.match(apple.todo, /macOS \+ Xcode/);
});

test("buildBundlePlan report shape: fields, images, artifact, ready/blocked, console steps", () => {
  const play = loadSpec("play");
  const plan = buildBundlePlan({
    spec: play,
    flow: "update",
    present: playPresent(),
    artifact: "/x/app.aab",
    // Play requires a passing release-verify verdict for a green/ready-to-upload bundle.
    verification: {
      ok: true,
      reason: "verified for internal",
      artifactHash: "sha256:abc",
      screenshotPath: "/p/human.png",
    },
  });
  const r = plan.report;
  assert.equal(r.store, "play");
  assert.equal(r.flow, "update");
  assert.equal(r.artifact.present, true);
  assert.equal(r.artifact.name, "app.aab");
  assert.equal(r.artifact.sha256, "sha256:abc");
  assert.equal(r.ready, true, JSON.stringify(r.blocked));
  assert.equal(r.readyToUpload, true);
  assert.equal(r.verification.verified, true);
  assert.equal(r.verification.screenshotPath, "/p/human.png");
  assert.ok(r.fields.find((f) => f.key === "title").locales[0].chars === 7);
  assert.ok(r.consoleStepsRemaining.some((c) => c.key === "dataSafety"));
});

test("runtimeLaunchStatus: play maps a verdict to ok/fail; no verdict or apple ⇒ no gate", () => {
  const play = loadSpec("play");
  assert.equal(runtimeLaunchStatus(play, { ok: true, reason: "verified" }).status, "ok");
  assert.equal(runtimeLaunchStatus(play, { ok: false, reason: "no record" }).status, "fail");
  assert.equal(runtimeLaunchStatus(play, null), null, "no binary ⇒ no launch gate");
  assert.equal(runtimeLaunchStatus(loadSpec("apple"), { ok: true }), null);
});

test("bundle self-declares NOT VERIFIED (readyToUpload false) when the binary is unverified", () => {
  const play = loadSpec("play");
  // A present binary but NO passing release-verify verdict (fail-closed).
  const plan = buildBundlePlan({
    spec: play,
    flow: "update",
    present: playPresent(),
    artifact: "/x/app.aab",
    verification: { ok: false, reason: "no release-verify ledger", artifactHash: "sha256:zzz" },
  });
  assert.equal(plan.report.readyToUpload, false, "unverified ⇒ never ready to upload");
  assert.equal(plan.report.verification.verified, false);
  assert.ok(plan.report.blocked.includes("runtimeLaunch"), "runtime-launch gate blocks");
  // CHECKLIST.md shouts the unverified state loudly.
  assert.match(plan.checklist, /NOT VERIFIED — DO NOT UPLOAD/);
  assert.match(plan.checklist, /sha256:zzz/);
});

test("a no-binary play bundle stays listing-ready but never upload-ready (no launch gate without a binary)", () => {
  const play = loadSpec("play");
  const plan = buildBundlePlan({
    spec: play,
    flow: "update",
    present: playPresent(),
    artifact: null,
    verification: null,
  });
  assert.equal(plan.report.ready, true, "listing is complete");
  assert.equal(plan.report.readyToUpload, false, "no binary ⇒ never ready to upload");
  assert.equal(plan.report.verification.verified, false);
  assert.ok(!plan.report.blocked.includes("runtimeLaunch"), "no launch gate without a binary");
  assert.doesNotMatch(plan.checklist, /NOT VERIFIED/);
});

test("a verified bundle stamps the hash + verdict and drops the NOT VERIFIED banner", () => {
  const play = loadSpec("play");
  const plan = buildBundlePlan({
    spec: play,
    flow: "update",
    present: playPresent(),
    artifact: "/x/app.aab",
    verification: {
      ok: true,
      reason: "verified for internal",
      artifactHash: "sha256:good",
      screenshotPath: "/p/human.png",
    },
  });
  assert.equal(plan.report.readyToUpload, true);
  assert.match(plan.checklist, /RELEASE VERIFIED/);
  assert.doesNotMatch(plan.checklist, /NOT VERIFIED/);
  assert.match(plan.checklist, /sha256:good/);
  assert.match(plan.checklist, /\/p\/human\.png/);
});

test("buildBundlePlan degrades: empty project + no artifact -> blocked, not-ready, no crash", () => {
  const play = loadSpec("play");
  const plan = buildBundlePlan({
    spec: play,
    flow: "new",
    present: { fields: {}, assets: {} },
    artifact: null,
  });
  assert.equal(plan.report.ready, false);
  assert.equal(plan.report.readyToUpload, false);
  assert.equal(plan.binary.present, false);
  assert.ok(plan.report.blocked.includes("title"));
  assert.ok(plan.copyPaste.includes("REQUIRED"));
  assert.ok(plan.listingFiles.length > 0);
});

test("copyPasteMarkdown labels every field in console order, per locale, with an over-limit flag", () => {
  const play = loadSpec("play");
  const md = copyPasteMarkdown(play, "update", playPresent({ titleText: "x".repeat(40) }));
  assert.match(md, /## Locale: en-US/);
  assert.match(md, /### App name {2}\(40\/30\) {2}\[X\] OVER/);
  assert.match(md, /### Short description/);
  // order: App name before Short description before Full description
  assert.ok(md.indexOf("App name") < md.indexOf("Short description"));
  assert.ok(md.indexOf("Short description") < md.indexOf("Full description"));
});
