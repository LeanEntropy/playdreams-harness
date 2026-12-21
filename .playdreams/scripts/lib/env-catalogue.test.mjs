// The Keys page schema: descriptions from the templates' comment blocks, kinds, and value
// checks whose messages name the key and the rule, never the value.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import {
  CREDENTIAL_NAME,
  descriptionsFromText,
  entryOf,
  isShownKey,
  kindOf,
  loadDescriptions,
  SHOWN_VALUE_KEYS,
  shownValue,
  validateValue,
} from "./env-catalogue.mjs";
import { KEY_LISTS } from "./env-keys.mjs";

test("a comment block describes the keys right under it; a blank line ends it", () => {
  const d = descriptionsFromText(
    "# Path to the tool. More words.\n# TOOL_BIN=C:/x\n# TOOL_HOME=C:/y\n\n# Other thing.\nOTHER=1\n# --- rule ---\nLONE=1\n",
  );
  assert.equal(d.get("TOOL_BIN"), "Path to the tool.");
  assert.equal(d.get("TOOL_HOME"), "Path to the tool.", "a group shares its block");
  assert.equal(d.get("OTHER"), "Other thing.");
  assert.equal(d.has("LONE"), false);
});

test("the shipped templates describe the common keys", () => {
  const d = loadDescriptions([HARNESS_ROOT]);
  for (const k of ["GODOT_BIN", "OPENAI_API_KEY", "FIGMA_PAT"]) assert.ok(d.get(k), k);
  assert.match(entryOf("PUBLISHER_ENV_FILE", d).description, /publisher file/);
});

test("kinds, and which values may be shown", () => {
  assert.equal(kindOf("GODOT_BIN"), "path");
  assert.equal(kindOf("COMPANION_PORT"), "port");
  assert.equal(kindOf("JEN_FIGMA_ENABLED"), "bool");
  assert.equal(kindOf("OPENAI_API_KEY"), "token");
  assert.equal(kindOf("MY_CUSTOM"), "token");
  assert.equal(isShownKey("GODOT_BIN"), true);
  assert.equal(isShownKey("OPENAI_API_KEY"), false, "a secret");
  assert.equal(isShownKey("MY_CUSTOM"), false, "an unregistered key counts as secret");
  assert.equal(entryOf("GODOT_BIN").showValue, true, "the catalogue carries the field");
  assert.equal(entryOf("JEN_BACKEND").showValue, false);
  assert.equal(entryOf("MY_CUSTOM").class, "unclassified");
});

test("validation messages never echo the value", () => {
  const canary = "pdcanary_value_91c2";
  const cases = [
    ["COMPANION_PORT", canary],
    ["COMPANION_PORT", "70000"],
    ["JEN_FIGMA_ENABLED", canary],
    ["UNITY_MCP_URL", canary],
    ["FIGMA_PAT", `${canary}\nX=1`],
    ["FIGMA_PAT", `${canary}${"x".repeat(17000)}`],
  ];
  for (const [k, v] of cases) {
    const bad = validateValue(k, v);
    assert.ok(bad, `${k} refused`);
    assert.ok(bad.message.startsWith(`${k}:`));
    assert.ok(!bad.message.includes(canary) && !bad.message.includes(v));
  }
  assert.equal(validateValue("FIGMA_PAT", canary), null);
  assert.equal(validateValue("COMPANION_PORT", ""), null, "empty is a clear");
});

test("values are an allowlist: every registered key not listed is hidden by default", () => {
  const listed = new Set(SHOWN_VALUE_KEYS);
  for (const k of listed)
    assert.ok(
      KEY_LISTS.project.includes(k) ||
        KEY_LISTS.machine.includes(k) ||
        KEY_LISTS.publisher.includes(k),
      `${k} is registered`,
    );
  for (const k of Object.values(KEY_LISTS).flat())
    if (!listed.has(k)) assert.equal(isShownKey(k), false, `${k} hidden unless allowlisted`);
  // A key registered tomorrow (any name, any class) is hidden until someone lists it.
  for (const k of ["NEW_TOOL_DIR", "NEW_TOOL_PORT", "NEW_SERVICE_URL"])
    assert.equal(isShownKey(k), false, k);
  for (const k of [
    "GODOT_ANDROID_KEYSTORE_DEBUG_USER",
    "GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD",
    "UNITY_MCP_URL",
    "PUBLISHER_ENV_FILE",
  ])
    assert.equal(isShownKey(k), false, k);
  assert.equal(
    SHOWN_VALUE_KEYS.some((k) => CREDENTIAL_NAME.test(k) && kindOf(k) !== "path"),
    false,
    "no credential-ish name listed, except a path",
  );
});

test("a path to a key file is not a secret: shown in full, plain input, path kind, no link", () => {
  for (const k of [
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    "GA4_SERVICE_ACCOUNT_JSON",
    "APPLE_ASC_KEY_P8",
    "IOS_DIST_P12_PATH",
    "IOS_PROFILE_PATH",
    "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
    "GODOT_ANDROID_KEYSTORE_DEBUG_PATH",
    "PLAYDREAMS_MCP_TOKEN_FILE",
  ]) {
    assert.equal(kindOf(k), "path", k);
    assert.equal(isShownKey(k), true, k);
    const e = entryOf(k);
    assert.equal(e.secret, false, k);
    assert.equal(e.showValue, true, k);
    assert.equal(e.keyUrl, null, k);
    assert.equal(shownValue(k, "C:/secure/AuthKey_X.p8"), "C:/secure/AuthKey_X.p8", k);
  }
  // The passwords and the base64 key CONTENT beside them stay secret and masked.
  for (const k of [
    "IOS_DIST_P12_PASSWORD",
    "IOS_DIST_P12_BASE64",
    "APPLE_ASC_KEY_P8_BASE64",
    "GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD",
    "GODOT_ANDROID_KEYSTORE_RELEASE_USER",
  ]) {
    assert.equal(isShownKey(k), false, k);
    assert.equal(entryOf(k).secret, true, k);
  }
});

test("a URL value with userinfo or a query string is never shown", () => {
  assert.equal(shownValue("GODOT_BIN", "C:/g.exe"), "C:/g.exe");
  assert.equal(shownValue("GODOT_BIN", "https://host/x"), "https://host/x");
  assert.equal(shownValue("GODOT_BIN", "https://user:pw@host/x"), undefined);
  assert.equal(shownValue("GODOT_BIN", "https://host/x?token=abc"), undefined);
  assert.equal(shownValue("OPENAI_API_KEY", "sk-x"), undefined);
});
