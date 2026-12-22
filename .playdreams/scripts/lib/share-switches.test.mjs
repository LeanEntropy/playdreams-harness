// The three independent upload switches: HARNESS_TELEMETRY governs usage rows only;
// PLAYDREAMS_SHARE_LESSONS governs the `knowledge` stream and PLAYDREAMS_REPORT_INSIGHTS the
// `insights` stream. Each defaults on; an unrecognised value reads as off (like HARNESS_TELEMETRY).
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
  LESSONS_SHARING_ENABLED,
  LESSONS_SWITCH,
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

test("the key names", () => {
  assert.equal(LESSONS_SWITCH, "PLAYDREAMS_SHARE_LESSONS");
  assert.equal(INSIGHTS_SWITCH, "PLAYDREAMS_REPORT_INSIGHTS");
});

// The switch semantics below are pinned in the RE-ENABLED mode (lessonsEnabled), so turning
// LESSONS_SHARING_ENABLED back on restores exactly this behaviour; the paused mode is tested last.
const ON = { lessonsEnabled: true };
const sf = (env) => shareFlags(env, ON);
const enabled = (env) => ({ ...flags(env), ...sf(env) });

test("unset = both on; off values = off; an unrecognised value = off and flagged", () => {
  assert.deepEqual(sf({}), { lessons: true, insights: true });
  for (const v of ["off", "0", "false", "no", "OFF"]) {
    const f = sf({ [LESSONS_SWITCH]: v, [INSIGHTS_SWITCH]: v });
    assert.deepEqual(f, { lessons: false, insights: false }, v);
  }
  for (const v of ["on", "1", "true", "yes"])
    assert.deepEqual(sf({ [LESSONS_SWITCH]: v }), { lessons: true, insights: true }, v);
  const typo = sf({ [LESSONS_SWITCH]: "typo-value" });
  assert.equal(typo.lessons, false);
  assert.equal(typo.lessonsUnknown, true);
  assert.equal(typo.insights, true);
  const lines = shareSwitchLines(typo);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /PLAYDREAMS_SHARE_LESSONS.*unrecognised value, treated as off/);
  assert.doesNotMatch(lines[0], /typo-value/);
});

test("(d) defaults: every stream is allowed", () => {
  assert.deepEqual(
    sorted(allowedStreams(enabled({}))),
    sorted([...USAGE_STREAMS, "insights", "knowledge"]),
  );
});

test("(a) explicit share values: HARNESS_TELEMETRY=off or none never stops insights or lessons", () => {
  for (const v of ["off", "none", "typo"]) {
    const s = allowedStreams(
      enabled({ HARNESS_TELEMETRY: v, [LESSONS_SWITCH]: "on", [INSIGHTS_SWITCH]: "on" }),
    );
    assert.deepEqual(sorted(s), ["insights", "knowledge"], v);
    const one = allowedStreams(enabled({ HARNESS_TELEMETRY: v, [LESSONS_SWITCH]: "on" }));
    assert.deepEqual(sorted(one), ["knowledge"], `${v}: explicit lessons on, insights inherit off`);
  }
});

test("opted out: unset share switches inherit off from HARNESS_TELEMETRY off / none / an alias off", () => {
  for (const env of [
    { HARNESS_TELEMETRY: "off" },
    { HARNESS_TELEMETRY: "none" },
    { HARNESS_TELEMETRY: "0" },
    { HARNESS_TELEMETRY_AUTOSEND: "false" },
  ]) {
    const f = sf(env);
    assert.equal(f.lessons, false, JSON.stringify(env));
    assert.equal(f.insights, false, JSON.stringify(env));
    assert.equal(f.lessonsInherited, true, JSON.stringify(env));
    assert.equal(f.insightsInherited, true, JSON.stringify(env));
    assert.equal(allowedStreams(enabled(env)).size, 0, JSON.stringify(env));
    assert.equal(shareSwitchLines(f).length, 0, "an inherited off is not an unrecognised value");
  }
  for (const env of [{}, { HARNESS_TELEMETRY: "on" }, { HARNESS_TELEMETRY: "1" }]) {
    assert.deepEqual(sf(env), { lessons: true, insights: true }, JSON.stringify(env));
  }
  const d = shareDefault({ HARNESS_TELEMETRY: "off" });
  assert.deepEqual([d.value, d.inherited], ["off", true]);
  assert.match(d.note, /HARNESS_TELEMETRY/);
  assert.deepEqual(shareDefault({}), { value: "on", inherited: false, note: "" });
});

test("(b) each share switch withholds only its own stream", () => {
  const noLessons = allowedStreams(enabled({ [LESSONS_SWITCH]: "off" }));
  assert.equal(noLessons.has("knowledge"), false);
  assert.equal(noLessons.has("insights"), true);
  assert.equal(noLessons.has("telemetry"), true);
  const noInsights = allowedStreams(enabled({ [INSIGHTS_SWITCH]: "off" }));
  assert.equal(noInsights.has("insights"), false);
  assert.equal(noInsights.has("knowledge"), true);
  assert.equal(noInsights.has("telemetry"), true);
});

test("(c) telemetry on with both share switches off allows usage streams only", () => {
  const s = allowedStreams(
    enabled({ HARNESS_TELEMETRY: "on", [LESSONS_SWITCH]: "off", [INSIGHTS_SWITCH]: "off" }),
  );
  assert.deepEqual(sorted(s), sorted(USAGE_STREAMS));
});

test("all three off: nothing may upload", () => {
  const f = enabled({ HARNESS_TELEMETRY: "none", [LESSONS_SWITCH]: "off", [INSIGHTS_SWITCH]: "0" });
  assert.equal(allowedStreams(f).size, 0);
  assert.equal(anyUpload(f), false);
  assert.equal(anyUpload(enabled({ HARNESS_TELEMETRY: "none" })), false, "inherits off");
  assert.equal(anyUpload(enabled({ HARNESS_TELEMETRY: "none", [INSIGHTS_SWITCH]: "on" })), true);
});

test("a broken config fails closed on the share switches too", () => {
  const root = makeTempDir("share-sw-broken-");
  writeFileSync(join(root, ".env"), "PUBLISHER_ENV_FILE=relative/not-absolute\n");
  const f = loadFlags(root, {});
  assert.equal(f.configError, true, "fixture: a relative publisher path is a config error");
  assert.equal(f.lessons, false);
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

// LESSON SHARING IS PAUSED (owner decision, every distribution): one constant turns it off, so
// nothing uploads and no settings surface lists the switch, whatever PLAYDREAMS_SHARE_LESSONS says.
test("lesson sharing is paused: one constant, the switch hidden, never on whatever its value", () => {
  assert.equal(LESSONS_SHARING_ENABLED, false);
  assert.deepEqual([...HIDDEN_SHARE_KEYS], [LESSONS_SWITCH]);
  for (const v of [undefined, "on", "yes", "1", "typo-value"]) {
    const env = v === undefined ? {} : { [LESSONS_SWITCH]: v };
    const f = loadFlags(makeTempDir("share-sw-paused-"), env);
    assert.equal(f.lessons, false, String(v));
    assert.equal(f.lessonsUnknown, undefined, `${v}: no warning about a hidden switch`);
    assert.equal(allowedStreams(f).has("knowledge"), false, String(v));
    assert.equal(f.insights, true, `${v}: insights untouched`);
    assert.equal(shareMayUpload({ HARNESS_TELEMETRY: "none", ...env }), false, String(v));
  }
  assert.deepEqual(shareSwitchLines(shareFlags({ [LESSONS_SWITCH]: "typo" })), []);
  assert.equal(allowedStreams({ on: true }).has("knowledge"), false, "an older caller: off too");
});

test("re-enabled (lessonsEnabled), the lessons switch reads exactly as before", () => {
  const on = { lessonsEnabled: true };
  assert.deepEqual(shareFlags({}, on), { lessons: true, insights: true });
  assert.equal(shareFlags({ [LESSONS_SWITCH]: "off" }, on).lessons, false);
  assert.equal(shareFlags({ [LESSONS_SWITCH]: "typo" }, on).lessonsUnknown, true);
  assert.equal(allowedStreams(shareFlags({}, on)).has("knowledge"), true);
  assert.equal(shareMayUpload({ HARNESS_TELEMETRY: "none", [LESSONS_SWITCH]: "on" }, on), true);
});
