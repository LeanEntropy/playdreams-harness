import assert from "node:assert/strict";
import { test } from "node:test";
import { deprecatedSwitchLine, telemetrySwitch } from "./telemetry-switch.mjs";

test("on by default", () => {
  assert.deepEqual(telemetrySwitch({}), {
    on: true,
    none: false,
    source: "default",
    deprecated: [],
  });
});

test("HARNESS_TELEMETRY turns it off and on", () => {
  for (const v of ["false", "0", "off", "no", "OFF", "disable", " disabled "]) {
    const sw = telemetrySwitch({ HARNESS_TELEMETRY: v });
    assert.equal(sw.on, false, v);
    assert.ok(!sw.unknown, v);
  }
  for (const v of ["true", "1", "on", "yes", "enable", " ENABLED "])
    assert.equal(telemetrySwitch({ HARNESS_TELEMETRY: v }).on, true, v);
  assert.equal(telemetrySwitch({ HARNESS_TELEMETRY: "" }).on, true, "blank is unset");
  assert.equal(telemetrySwitch({ HARNESS_TELEMETRY: "  " }).on, true);
});

test("unrecognised HARNESS_TELEMETRY values mean off and flag the setting", () => {
  for (const v of ["of", "offf", "maybe", "0ff"]) {
    const sw = telemetrySwitch({ HARNESS_TELEMETRY: v });
    assert.equal(sw.on, false, v);
    assert.equal(sw.none, false, v);
    assert.equal(sw.source, "HARNESS_TELEMETRY", v);
    assert.equal(sw.unknown, true, v);
  }
});

test("either deprecated key set to false means off, and is reported", () => {
  const a = telemetrySwitch({ HARNESS_TELEMETRY_AUTOSEND: "false" });
  assert.equal(a.on, false);
  assert.deepEqual(a.deprecated, ["HARNESS_TELEMETRY_AUTOSEND"]);
  const c = telemetrySwitch({
    HARNESS_TELEMETRY_COLLECTION: "false",
    HARNESS_TELEMETRY_AUTOSEND: "true",
  });
  assert.equal(c.on, false);
  assert.equal(c.deprecated.length, 2);
  assert.equal(telemetrySwitch({ HARNESS_TELEMETRY_AUTOSEND: "true" }).on, true);
});

test("the new key wins over a deprecated one", () => {
  const s = telemetrySwitch({ HARNESS_TELEMETRY: "on", HARNESS_TELEMETRY_AUTOSEND: "false" });
  assert.equal(s.on, true);
  assert.deepEqual(s.deprecated, ["HARNESS_TELEMETRY_AUTOSEND"]);
});

test("the banner line names the deprecated keys, never a value, and only when present", () => {
  assert.equal(deprecatedSwitchLine(telemetrySwitch({})), null);
  const line = deprecatedSwitchLine(telemetrySwitch({ HARNESS_TELEMETRY_AUTOSEND: "false" }));
  assert.match(line, /HARNESS_TELEMETRY_AUTOSEND is deprecated/);
  assert.match(line, /currently OFF/);
});

test("HARNESS_TELEMETRY=none is the full off switch (off, and flagged none)", () => {
  for (const v of ["none", "NONE", " strict "]) {
    const s = telemetrySwitch({ HARNESS_TELEMETRY: v });
    assert.equal(s.on, false, v);
    assert.equal(s.none, true, v);
    assert.ok(!s.unknown, v);
  }
  assert.equal(telemetrySwitch({ HARNESS_TELEMETRY: "off" }).none, false, "off keeps the floor");
  assert.equal(telemetrySwitch({ HARNESS_TELEMETRY_AUTOSEND: "false" }).none, false);
});
