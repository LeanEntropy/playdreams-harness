import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALIASES,
  aliasesOf,
  CLIENT_PREFIXES,
  canonicalName,
  classOf,
  isClientExposed,
  isSecretKey,
  KEY_LISTS,
  missingKeyMessage,
  OVERRIDABLE,
  registryScrubNames,
} from "./env-keys.mjs";

test("aliases map old names to canonical names; ASC_KEY_P8_BASE64 is content, not a path", () => {
  assert.deepEqual(ALIASES, {
    RUNCOMFY_API_KEY: "RUNCOMFY_TOKEN",
    PLAY_PACKAGE_NAME: "GOOGLE_PLAY_PACKAGE_NAME",
    IOS_BUNDLE_ID: "APPLE_APP_BUNDLE_ID",
    ASC_KEY_ID: "APPLE_ASC_KEY_ID",
    ASC_ISSUER_ID: "APPLE_ASC_ISSUER_ID",
    ASC_KEY_P8_BASE64: "APPLE_ASC_KEY_P8_BASE64",
    SLACK_BUILDS_CHANNEL: "SLACK_DELIVERY_CHANNEL",
  });
  assert.notEqual(ALIASES.ASC_KEY_P8_BASE64, "APPLE_ASC_KEY_P8");
  assert.equal(canonicalName("ASC_KEY_ID"), "APPLE_ASC_KEY_ID");
  assert.equal(canonicalName("GODOT_BIN"), "GODOT_BIN");
  assert.deepEqual(aliasesOf("APPLE_ASC_KEY_ID"), ["ASC_KEY_ID"]);
});

test("every canonical alias target is a registered key, and no alias is client-exposed", () => {
  const all = new Set(Object.values(KEY_LISTS).flat());
  for (const [old, canon] of Object.entries(ALIASES)) {
    assert.ok(all.has(canon), `${canon} (alias target of ${old}) is not registered`);
    assert.ok(!all.has(old), `${old} is an alias and must not also be a registered key`);
    assert.ok(
      !isClientExposed(old) && !isClientExposed(canon),
      `${old}/${canon} is client-exposed`,
    );
  }
});

test("all nine client prefixes are detected", () => {
  assert.equal(CLIENT_PREFIXES.length, 9);
  for (const p of CLIENT_PREFIXES) assert.ok(isClientExposed(`${p}X`), p);
  assert.ok(!isClientExposed("OPENAI_API_KEY"));
});

test("a key belongs to at most one class; no registered key is client-exposed", () => {
  const seen = new Map();
  for (const [cls, keys] of Object.entries(KEY_LISTS))
    for (const k of keys) {
      assert.ok(!seen.has(k), `${k} is in both ${seen.get(k)} and ${cls}`);
      seen.set(k, cls);
      assert.ok(!isClientExposed(k), `${k} is client-exposed`);
    }
});

test("classes, secret flags and aliases hold", () => {
  assert.equal(classOf("OPENAI_API_KEY"), "publisher");
  assert.equal(classOf("GODOT_BIN"), "project");
  assert.equal(classOf("JAVA_HOME"), "machine");
  assert.equal(classOf("SOMETHING_UNKNOWN"), "unclassified");
  assert.equal(classOf("ASC_KEY_ID"), "publisher"); // through its alias
  assert.equal(classOf("PUBLISHER_ENV_FILE"), "project");
  for (const k of [
    "GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD",
    "UNITY_MCP_TOKEN",
    "IOS_PROFILE_BASE64",
    "GOOGLE_SERVICE_INFO_PLIST_BASE64",
    "APPLE_ASC_KEY_P8_BASE64",
    "IOS_DIST_P12_PASSWORD",
    "RUNCOMFY_API_KEY",
  ])
    assert.ok(isSecretKey(k), `${k} must be SECRET`);
  // A path to a key file is not a secret; the file it names is.
  for (const k of [
    "GODOT_BIN",
    "JAVA_HOME",
    "PATH",
    "APPLE_APP_BUNDLE_ID",
    "APPLE_ASC_KEY_P8",
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    "GA4_SERVICE_ACCOUNT_JSON",
    "IOS_DIST_P12_PATH",
    "IOS_PROFILE_PATH",
    "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
  ])
    assert.ok(!isSecretKey(k), `${k} must not be SECRET`);
  for (const k of OVERRIDABLE) assert.equal(classOf(k), "publisher", `${k} is OVERRIDABLE`);
});

test("registryScrubNames holds secrets, publisher keys and their aliases, but not PATH/GODOT_BIN", () => {
  const s = registryScrubNames();
  for (const k of [
    "OPENAI_API_KEY",
    "UNITY_MCP_TOKEN",
    "APPLE_TEAM_ID",
    "ASC_KEY_ID",
    "RUNCOMFY_API_KEY",
  ])
    assert.ok(s.has(k), k);
  for (const k of ["PATH", "GODOT_BIN", "JAVA_HOME", "PLAYDREAMS_NO_HMR"]) assert.ok(!s.has(k), k);
  s.add("MUTATED");
  assert.ok(!registryScrubNames().has("MUTATED"), "every call returns a fresh set");
});

test("missingKeyMessage names the right file for each class", () => {
  const root = "/p";
  assert.match(
    missingKeyMessage("OPENAI_API_KEY", { root, publisherFile: "/srv/s/.env.publisher" }),
    /PUBLISHER key.*the publisher file/,
  );
  // Files by role, never by path (Keys plan G5).
  assert.doesNotMatch(
    missingKeyMessage("OPENAI_API_KEY", { root, publisherFile: "/srv/s/.env.publisher" }),
    /\/srv\/s/,
  );
  assert.doesNotMatch(missingKeyMessage("GODOT_BIN", { root: "/p/game" }), /\/p\/game/);
  // No publisher file declared: point at .env; the publisher file is optional, never the lead.
  const unset = missingKeyMessage("OPENAI_API_KEY", { root });
  assert.match(unset, /^OPENAI_API_KEY is not set — add it to .*\.env/);
  assert.match(unset, /optional/);
  assert.doesNotMatch(unset, /PUBLISHER key/);
  assert.match(missingKeyMessage("GODOT_BIN", { root }), /add it to .*\.env/);
  assert.match(missingKeyMessage("JAVA_HOME", { root }), /MACHINE key/);
});

test("secret by name: every credential-named registered key is in SECRET_KEYS", () => {
  const credential = /(_PASSWORD|_TOKEN|_TOKEN_\d+|_SECRET|_API_KEY|_PAT|_KEY)$/;
  const missing = Object.values(KEY_LISTS)
    .flat()
    .filter((k) => credential.test(k) && !/_KEY_ID$/.test(k) && !isSecretKey(k));
  assert.deepEqual(missing, [], "a credential-named key that env-child would pass to children");
  assert.equal(isSecretKey("GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD"), true);
});
