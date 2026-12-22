import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { LAST_SYNC } from "./paths.mjs";
import {
  DISCLOSURE_FILE,
  DISCLOSURE_LINES,
  DISCLOSURE_LINES_WITH_LESSONS,
  disclosureOnce,
  disclosureShown,
  failureLine,
  OFF_LINE,
  recordDisclosure,
  telemetryBannerLines,
} from "./telemetry-banner.mjs";

test("an old env file with AUTOSEND=false is reported by the banner (key name only)", () => {
  const root = makeTempDir("tel-banner-");
  writeFileSync(join(root, ".env"), "HARNESS_TELEMETRY_AUTOSEND=false\n");
  const lines = telemetryBannerLines(root, { env: {} });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /HARNESS_TELEMETRY_AUTOSEND is deprecated/);
  assert.match(lines[0], /currently OFF/);
});

test("nothing to say on a clean install", () => {
  assert.deepEqual(telemetryBannerLines(makeTempDir("tel-banner-clean-"), { env: {} }), []);
});

test("the banner warns about an unrecognised switch without echoing its value", () => {
  const root = makeTempDir("tel-banner-unknown-");
  const lines = telemetryBannerLines(root, { env: { HARNESS_TELEMETRY: "typo-value" } });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /HARNESS_TELEMETRY.*unrecognised value, treated as off/);
  assert.doesNotMatch(lines[0], /typo-value/);
});

test("the upload-failure line appears from the second consecutive failure", () => {
  assert.equal(failureLine(null), null);
  assert.equal(failureLine({ ok: false, consecutiveFailures: 1, err: "HTTP 500" }), null);
  assert.equal(failureLine({ ok: true, consecutiveFailures: 0 }), null);
  const root = makeTempDir("tel-banner-fail-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, LAST_SYNC),
    JSON.stringify({ ok: false, consecutiveFailures: 2, err: "HTTP 500", ts: "t" }),
  );
  const lines = telemetryBannerLines(root, { env: {} });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /failed 2 times in a row \(last: HTTP 500/);
});

test("the disclosure names what is sent, where, and the full off switch", () => {
  const text = DISCLOSURE_LINES.join("\n");
  assert.match(text, /ON by default/);
  assert.match(text, /playdreams-telemetry\.civentropy\.workers\.dev/);
  assert.match(text, /TELEMETRY\.md/);
  assert.match(text, /never uploaded/);
  assert.ok(text.includes(OFF_LINE));
  // off now stops usage rows only (lessons and insights have their own switches)
  assert.match(OFF_LINE, /HARNESS_TELEMETRY=off sends no usage rows/);
  assert.match(OFF_LINE, /HARNESS_TELEMETRY=none/);
});

test("shown once: the first call returns the text and records it, the next returns null", () => {
  const root = makeTempDir("disclosure-");
  assert.equal(disclosureShown(root), false);
  assert.equal(disclosureOnce(root, { env: {} }), DISCLOSURE_LINES.join("\n"));
  assert.ok(existsSync(join(root, DISCLOSURE_FILE)));
  // rev 2: the three independent switches (lessons and insights no longer follow telemetry)
  assert.equal(JSON.parse(readFileSync(join(root, DISCLOSURE_FILE), "utf8")).rev, 2);
  assert.equal(disclosureShown(root), true);
  assert.equal(disclosureOnce(root, { env: {} }), null);
});

test("all three switches off owes no notice and records nothing", () => {
  const root = makeTempDir("disclosure-");
  const allOff = { none: true, on: false, lessons: false, insights: false };
  assert.equal(disclosureOnce(root, { env: {}, switchState: allOff }), null);
  assert.equal(existsSync(join(root, DISCLOSURE_FILE)), false);
});

test("opted out through telemetry (share switches unset) owes no notice", async () => {
  const { loadFlags } = await import("./telemetry.mjs");
  for (const v of ["off", "none"]) {
    const root = makeTempDir("disclosure-optout-");
    const s = loadFlags(root, { HARNESS_TELEMETRY: v });
    assert.equal(disclosureOnce(root, { env: {}, switchState: s }), null, v);
  }
});

test("HARNESS_TELEMETRY=none with a share switch on still owes the notice", () => {
  for (const s of [
    { none: true, on: false, lessons: true, insights: true },
    { none: true, on: false, lessons: false, insights: true },
    { none: true, on: false, lessons: true, insights: false },
  ]) {
    const root = makeTempDir("disclosure-");
    assert.equal(disclosureOnce(root, { env: {}, switchState: s }), DISCLOSURE_LINES.join("\n"));
  }
});

test("the re-enable notice names all three switches and recommends keeping lessons and insights on", () => {
  const text = DISCLOSURE_LINES_WITH_LESSONS.join("\n");
  for (const k of ["HARNESS_TELEMETRY", "PLAYDREAMS_SHARE_LESSONS", "PLAYDREAMS_REPORT_INSIGHTS"])
    assert.ok(text.includes(k), k);
  assert.match(text, /independent/i);
  assert.match(text, /PLAYDREAMS_SHARE_LESSONS=off/);
  assert.match(text, /PLAYDREAMS_REPORT_INSIGHTS=off/);
  assert.match(text, /[Rr]ecommended: on/);
  assert.match(text, /nominated for the shared knowledge base/);
  assert.match(text, /already set HARNESS_TELEMETRY to off or none/);
  assert.match(text, /project.{0,40}name/i);
});

test("the banner warns about an unrecognised share switch without echoing its value", () => {
  const lines = telemetryBannerLines(makeTempDir("tel-banner-share-"), {
    env: { PLAYDREAMS_REPORT_INSIGHTS: "typo-value" },
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /PLAYDREAMS_REPORT_INSIGHTS.*unrecognised value, treated as off/);
  assert.doesNotMatch(lines[0], /typo-value/);
});

test("under the test runner it stays silent unless env is passed explicitly", () => {
  const root = makeTempDir("disclosure-");
  assert.equal(disclosureOnce(root), null); // node --test sets NODE_TEST_CONTEXT
  assert.equal(disclosureShown(root), false);
});

test("disclosureShown accepts any of several roots (worktree + main checkout)", () => {
  const a = makeTempDir("disclosure-");
  const b = makeTempDir("disclosure-");
  recordDisclosure(b);
  assert.equal(disclosureShown(a, b), true);
  assert.equal(disclosureShown(a, null), false);
});

// Lesson sharing is paused: the notice and the banner name no lessons switch at all.
test("lesson sharing paused: the disclosure and banner never mention lessons", () => {
  const text = DISCLOSURE_LINES.join("\n");
  assert.doesNotMatch(text, /LESSONS|lesson/i);
  assert.match(text, /PLAYDREAMS_REPORT_INSIGHTS=off/);
  assert.match(text, /two things/);
  const root = makeTempDir("disclosure-paused-");
  assert.equal(disclosureOnce(root, { env: {} }), text, "the owed notice is the two-switch text");
  const lines = telemetryBannerLines(makeTempDir("tel-banner-paused-"), {
    env: { PLAYDREAMS_SHARE_LESSONS: "typo-value" },
  });
  assert.deepEqual(lines, [], "no warning about a switch nobody is offered");
  assert.match(
    DISCLOSURE_LINES_WITH_LESSONS.join("\n"),
    /PLAYDREAMS_SHARE_LESSONS=off/,
    "kept for re-enable",
  );
});
