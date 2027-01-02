// The "Get a key" table: every link is https, every key is a registered secret, and no path, number,
// switch or other non-key parameter carries one. The catalogue hands the link out for secrets only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { entryOf, isRegistered, kindOf } from "./env-catalogue.mjs";
import { KEY_LINKS, keyLinkOf } from "./env-key-links.mjs";
import { isSecretKey, KEY_LISTS } from "./env-keys.mjs";

const PATH_NAME = /_(BIN|PATH|HOME|ROOT|DIR|JAR|TEMPLATES|XCODEPROJ|CLOUDFLARED|FILE)$/;

test("every link is an https URL with no userinfo, query or fragment", () => {
  assert.ok(Object.keys(KEY_LINKS).length >= 8);
  for (const [key, url] of Object.entries(KEY_LINKS)) {
    const u = new URL(url);
    assert.equal(u.protocol, "https:", key);
    assert.equal(u.username + u.password + u.search + u.hash, "", key);
  }
});

test("every linked key is a registered secret, never a path or a parameter", () => {
  for (const key of Object.keys(KEY_LINKS)) {
    assert.ok(isRegistered(key), `${key} is registered`);
    assert.ok(isSecretKey(key), `${key} is a secret`);
    assert.ok(!PATH_NAME.test(key), `${key} names a path`);
    assert.ok(
      !["path", "int", "number", "port", "bool", "url"].includes(kindOf(key)),
      `${key} is a ${kindOf(key)}`,
    );
  }
  for (const key of ["GODOT_BIN", "JAVA_HOME", "ANDROID_SDK_ROOT", "PLAYDREAMS_MCP_TOKEN"])
    assert.equal(keyLinkOf(key), null, key);
  for (const key of [
    "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
    "IOS_DIST_P12_PATH",
    "APPLE_ASC_KEY_P8",
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    "GA4_SERVICE_ACCOUNT_JSON",
    "JEN_MONTHLY_BUDGET_USD",
  ])
    assert.equal(keyLinkOf(key), null, key);
});

test("no path key in the registry has a link", () => {
  for (const key of Object.values(KEY_LISTS).flat())
    if (kindOf(key) === "path") assert.equal(keyLinkOf(key), null, key);
});

test("the catalogue carries the link for secrets only", () => {
  assert.equal(entryOf("GEMINI_API_KEY").keyUrl, KEY_LINKS.GEMINI_API_KEY);
  assert.equal(entryOf("GODOT_BIN").keyUrl, null);
  assert.equal(entryOf("MY_OWN_PARAM").keyUrl, null);
});
