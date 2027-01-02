// The two independent upload switches: HARNESS_TELEMETRY governs usage rows only and
// PLAYDREAMS_REPORT_INSIGHTS the `insights` stream. Each defaults on; an unrecognised value reads as
// off. The removed PLAYDREAMS_SHARE_LESSONS is ignored whatever it says.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_INSIGHTS, TELEMETRY_LOG } from "../paths.mjs";
import { loadFlags } from "../telemetry.mjs";
import { put } from "./agent-lesson.fixtures.test.mjs";
import {
  allowedStreams,
  anyUpload,
  HIDDEN_SHARE_KEYS,
  INSIGHTS_SWITCH,
  shareDefault,
  shareFlags,
  shareMayUpload,
  shareSwitchLines,
  USAGE_STREAMS,
} from "./share-switches.mjs";
import { readCursor } from "./telemetry-cursor.mjs";
import { collectEntries } from "./telemetry-streams.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const flags = (env) => loadFlags(makeTempDir("share-sw-"), env);
const sorted = (s) => [...s].sort();
const RETIRED = "PLAYDREAMS_SHARE_LESSONS";

test("the key names", () => {
  assert.deepEqual([...HIDDEN_SHARE_KEYS], [RETIRED]);
  assert.equal(INSIGHTS_SWITCH, "PLAYDREAMS_REPORT_INSIGHTS");
});

test("unset = on; off values = off; an unrecognised value = off and flagged", () => {
  assert.deepEqual(shareFlags({}), { insights: true });
  for (const v of ["off", "0", "false", "no", "OFF"])
    assert.deepEqual(shareFlags({ [INSIGHTS_SWITCH]: v }), { insights: false }, v);
  for (const v of ["on", "1", "true", "yes"])
    assert.deepEqual(shareFlags({ [INSIGHTS_SWITCH]: v }), { insights: true }, v);
  const typo = shareFlags({ [INSIGHTS_SWITCH]: "typo-value" });
  assert.deepEqual(typo, { insights: false, insightsUnknown: true });
  const lines = shareSwitchLines(typo);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /PLAYDREAMS_REPORT_INSIGHTS.*unrecognised value, treated as off/);
  assert.doesNotMatch(lines[0], /typo-value/);
});

test("(d) defaults: every stream is allowed", () => {
  assert.deepEqual(sorted(allowedStreams(flags({}))), sorted([...USAGE_STREAMS, "insights"]));
});

test("(a) an explicit value: HARNESS_TELEMETRY=off or none never stops insights", () => {
  for (const v of ["off", "none", "typo"]) {
    const s = allowedStreams(flags({ HARNESS_TELEMETRY: v, [INSIGHTS_SWITCH]: "on" }));
    assert.deepEqual(sorted(s), ["insights"], v);
  }
});

test("opted out: an unset insights switch inherits off from HARNESS_TELEMETRY off / none / an alias off", () => {
  for (const env of [
    { HARNESS_TELEMETRY: "off" },
    { HARNESS_TELEMETRY: "none" },
    { HARNESS_TELEMETRY: "0" },
    { HARNESS_TELEMETRY_AUTOSEND: "false" },
  ]) {
    const f = shareFlags(env);
    assert.deepEqual(f, { insights: false, insightsInherited: true }, JSON.stringify(env));
    assert.equal(allowedStreams(flags(env)).size, 0, JSON.stringify(env));
    assert.equal(shareSwitchLines(f).length, 0, "an inherited off is not an unrecognised value");
  }
  for (const env of [{}, { HARNESS_TELEMETRY: "on" }, { HARNESS_TELEMETRY: "1" }]) {
    assert.deepEqual(shareFlags(env), { insights: true }, JSON.stringify(env));
  }
  const d = shareDefault({ HARNESS_TELEMETRY: "off" });
  assert.deepEqual([d.value, d.inherited], ["off", true]);
  assert.match(d.note, /HARNESS_TELEMETRY/);
  assert.deepEqual(shareDefault({}), { value: "on", inherited: false, note: "" });
});

test("(b) the insights switch withholds only its own stream", () => {
  const s = allowedStreams(flags({ HARNESS_TELEMETRY: "on", [INSIGHTS_SWITCH]: "off" }));
  assert.deepEqual(sorted(s), sorted(USAGE_STREAMS));
});

test("both off: nothing may upload", () => {
  const f = flags({ HARNESS_TELEMETRY: "none", [INSIGHTS_SWITCH]: "0" });
  assert.equal(allowedStreams(f).size, 0);
  assert.equal(anyUpload(f), false);
  assert.equal(anyUpload(flags({ HARNESS_TELEMETRY: "none" })), false, "inherits off");
  assert.equal(anyUpload(flags({ HARNESS_TELEMETRY: "none", [INSIGHTS_SWITCH]: "on" })), true);
});

test("a broken config fails closed on the insights switch too", () => {
  const root = makeTempDir("share-sw-broken-");
  writeFileSync(join(root, ".env"), "PUBLISHER_ENV_FILE=relative/not-absolute\n");
  const f = loadFlags(root, {});
  assert.equal(f.configError, true, "fixture: a relative publisher path is a config error");
  assert.equal(f.insights, false);
});

test("collectEntries reads only the allowed streams and holds the others' cursors", () => {
  const root = makeTempDir("share-sw-collect-");
  put(root, TELEMETRY_LOG, '{"ts":"t1","kind":"mcp","ctx":{},"ok":true}\n');
  put(root, HARNESS_INSIGHTS, '{"ts":"t1","category":"gap","observation":"o","project":"g"}\n');
  const all = collectEntries(root);
  assert.deepEqual(sorted(new Set(all.entries.map((e) => e.stream))), ["insights", "telemetry"]);
  const only = collectEntries(root, { streams: new Set(["insights"]) });
  assert.deepEqual([...new Set(only.entries.map((e) => e.stream))], ["insights"]);
  assert.equal(only.ends.telemetry, readCursor(root).telemetry, "telemetry cursor held");
  assert.equal(only.ends.insights, 1);
});

test("a leftover PLAYDREAMS_SHARE_LESSONS is ignored, without an error or a warning", () => {
  for (const v of ["on", "off", "typo-value"]) {
    const root = makeTempDir("share-sw-leftover-");
    writeFileSync(join(root, ".env"), `${RETIRED}=${v}\n`);
    const f = loadFlags(root, {});
    assert.deepEqual(f, loadFlags(makeTempDir("share-sw-none-"), {}), v);
    assert.deepEqual(shareSwitchLines(f), [], v);
    assert.equal(shareMayUpload({ HARNESS_TELEMETRY: "none", [RETIRED]: v }), false, v);
  }
});
