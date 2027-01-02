import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { payloadOf } from "./lib/telemetry-chunks.mjs";
import { STREAMS } from "./lib/telemetry-streams.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { LAST_SYNC } from "./paths.mjs";
import {
  DISCLOSURE_FILE,
  DISCLOSURE_LINES,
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
  // off now stops usage rows only (insights have their own switch)
  assert.match(OFF_LINE, /HARNESS_TELEMETRY=off sends no usage rows/);
  assert.match(OFF_LINE, /HARNESS_TELEMETRY=none/);
});

test("shown once: the first call returns the text and records it, the next returns null", () => {
  const root = makeTempDir("disclosure-");
  assert.equal(disclosureShown(root), false);
  assert.equal(disclosureOnce(root, { env: {} }), DISCLOSURE_LINES.join("\n"));
  assert.ok(existsSync(join(root, DISCLOSURE_FILE)));
  // rev 3: no project name leaves, and uploads are linked to a signed-in account
  assert.equal(JSON.parse(readFileSync(join(root, DISCLOSURE_FILE), "utf8")).rev, 3);
  assert.equal(disclosureShown(root), true);
  assert.equal(disclosureOnce(root, { env: {} }), null);
});

test("both switches off owes no notice and records nothing", () => {
  const root = makeTempDir("disclosure-");
  const allOff = { none: true, on: false, insights: false };
  assert.equal(disclosureOnce(root, { env: {}, switchState: allOff }), null);
  assert.equal(existsSync(join(root, DISCLOSURE_FILE)), false);
});

test("opted out through telemetry (insights switch unset) owes no notice", async () => {
  const { loadFlags } = await import("./telemetry.mjs");
  for (const v of ["off", "none"]) {
    const root = makeTempDir("disclosure-optout-");
    const s = loadFlags(root, { HARNESS_TELEMETRY: v });
    assert.equal(disclosureOnce(root, { env: {}, switchState: s }), null, v);
  }
});

test("HARNESS_TELEMETRY=none with insights on still owes the notice", () => {
  const root = makeTempDir("disclosure-");
  const switchState = { none: true, on: false, insights: true };
  assert.equal(disclosureOnce(root, { env: {}, switchState }), DISCLOSURE_LINES.join("\n"));
});

test("the banner warns about an unrecognised insights switch without echoing its value", () => {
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

test("the disclosure names two switches; it and the banner never mention lessons", () => {
  const text = DISCLOSURE_LINES.join("\n");
  assert.doesNotMatch(text, /LESSONS|lesson/i);
  assert.match(text, /PLAYDREAMS_REPORT_INSIGHTS=off/);
  assert.match(text, /two things/);
  const root = makeTempDir("disclosure-paused-");
  assert.equal(disclosureOnce(root, { env: {} }), text, "the owed notice is the two-switch text");
  const lines = telemetryBannerLines(makeTempDir("tel-banner-paused-"), {
    env: { PLAYDREAMS_SHARE_LESSONS: "typo-value" },
  });
  assert.deepEqual(lines, [], "no warning about a leftover removed switch");
});

test("a project that saw revision 2 sees the corrected notice once", () => {
  const root = makeTempDir("disclosure-rev2-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, DISCLOSURE_FILE), '{"rev":2,"shownAt":"t","via":"session"}');
  assert.equal(disclosureShown(root), false, "uploads wait for the new text");
  assert.equal(disclosureOnce(root, { env: {} }), DISCLOSURE_LINES.join("\n"));
  assert.equal(disclosureOnce(root, { env: {} }), null);
});

// What the notice calls each field that can identify a project, against what payloadOf really sends.
const IDENTITY = {
  project: /project's name|project name/i,
  folder: /folder name/i,
  projectIdentity: /git (remote|address)/i,
  projectId: /random project id/i,
  version: /harness version/i,
};

test("the notice names exactly the identity fields an upload carries", () => {
  const rows = Object.keys(STREAMS).map((stream, lineNo) => ({
    stream,
    lineNo,
    rec: { project: "p", projectIdentity: "i" },
  }));
  // The meta telemetry-sync.mjs builds; the folder name is its `project` label.
  const meta = { project: "p", projectId: "id", version: "1.2.3", sentAt: "now" };
  const payload = payloadOf(meta, rows);
  const keys = new Set();
  JSON.stringify(payload, (k, v) => {
    keys.add(k);
    return v;
  });
  const text = DISCLOSURE_LINES.join("\n");
  for (const [field, re] of Object.entries(IDENTITY))
    assert.equal(re.test(text), keys.has(field), `${field}: notice and payload disagree`);
});

test("the notice says which text is dropped, what stays home, and the account link", () => {
  const text = DISCLOSURE_LINES.join("\n");
  assert.match(text, /`comment` and `notes` fields are dropped/);
  assert.match(text, /agent notes.*sent after this filtering/);
  assert.match(text, /this project only.*stay on this machine/);
  assert.match(text, /signed in.*linked to your PlayDreams account/);
});
