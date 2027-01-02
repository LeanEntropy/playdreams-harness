// The known-value matcher (Keys plan G3): values from every env layer, the OS values of secret keys
// and of names the files declare, the PD key file and detected candidates; 8+ characters only; raw
// and JSON-escaped; rebuilt when a layer file changes. Fake values only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  createKnownValues,
  forgetDetected,
  guardedKey,
  rememberDetected,
} from "./env-known-values.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fake = (p) => `${p}_${randomBytes(12).toString("hex")}`;

function project() {
  const root = makeTempDir("known-values-");
  const pubDir = join(makeTempDir("known-values-pub-"), fake("pubdir"));
  mkdirSync(pubDir, { recursive: true });
  const pub = join(pubDir, ".env.publisher");
  const v = {
    secret: fake("sec"),
    custom: fake("cus"),
    pub: fake("pub"),
    local: fake("loc"),
    os: fake("os"),
    osDeclared: fake("osd"),
    path: `C:\\${fake("dir")}\\godot.exe`,
    url: `https://${fake("host")}.example/x`,
    pd: `pdk_${"A".repeat(43)}`,
    pubPath: pub,
  };
  writeFileSync(pub, `GEMINI_API_KEY=${v.pub}\n`, { mode: 0o600 });
  writeFileSync(
    join(root, ".env"),
    [
      `PUBLISHER_ENV_FILE=${pub}`,
      `OPENAI_API_KEY=${v.secret}`,
      `MY_CUSTOM=${v.custom}`,
      `GODOT_BIN=${v.path}`,
      `JEN_COMFYUI_URL=${v.url}`,
      "COMPANION_PORT=8787",
      "JEN_GEMINI_MODEL=gemini-model-long-name",
      "SHORT_ONE=abc",
      "MY_DECLARED=",
      "",
    ].join("\n"),
  );
  writeFileSync(join(root, ".env.local"), `FIGMA_PAT=${v.local}\n`);
  const keyFile = join(makeTempDir("known-values-key-"), "pd-key.json");
  writeFileSync(keyFile, JSON.stringify({ key: v.pd }));
  const osEnv = { TELEGRAM_BOT_TOKEN: v.os, MY_DECLARED: v.osDeclared, PATH: "C:\\Windows\\x" };
  return { root, v, osEnv, keyFile };
}

const PATH_CTX = { platform: process.platform, home: "/no-such-home-dir", osEnv: {} };

test("redact replaces every guarded value with [REDACTED:NAME], deep, raw and JSON-escaped", () => {
  const { root, v, osEnv, keyFile } = project();
  const kv = createKnownValues({ root, osEnv, keyFile, pathCtx: PATH_CTX });
  const blob = {
    a: `x ${v.secret} y`,
    b: [v.custom, { c: v.pub }],
    d: `${v.local} ${v.os} ${v.osDeclared} ${v.pd}`,
    e: JSON.stringify({ p: v.path }),
    f: v.url,
    g: `publisher at ${v.pubPath}`,
  };
  const out = JSON.stringify(kv.redact(blob));
  for (const [name, val] of Object.entries(v))
    assert.ok(!out.includes(val), `${name} survived the matcher`);
  assert.match(out, /\[REDACTED:OPENAI_API_KEY\]/);
  assert.match(out, /\[REDACTED:GODOT_BIN\]/);
  assert.match(out, /\[REDACTED:PLAYDREAMS_MCP_TOKEN\]/);
});

test("ordinary values pass: ports, switches, non-secret words, short values, unrelated OS vars", () => {
  const { root, osEnv, keyFile } = project();
  const kv = createKnownValues({ root, osEnv, keyFile, pathCtx: PATH_CTX });
  const text = "port 8787 model gemini-model-long-name abc C:\\Windows\\x";
  assert.equal(kv.redact(text), text);
  assert.equal(kv.contains(text), null);
});

test("contains names the key a text carries, never the value", () => {
  const { root, v, osEnv, keyFile } = project();
  const kv = createKnownValues({ root, osEnv, keyFile, pathCtx: PATH_CTX });
  assert.equal(kv.contains(`here: ${v.secret}`), "OPENAI_API_KEY");
  assert.equal(kv.contains("nothing here"), null);
});

test("a file edit from another process rebuilds the set (mtime or size)", () => {
  const { root, osEnv, keyFile } = project();
  const kv = createKnownValues({ root, osEnv, keyFile, pathCtx: PATH_CTX });
  const fresh = fake("fresh");
  assert.equal(kv.redact(fresh), fresh);
  writeFileSync(join(root, ".env.local"), `FIGMA_PAT=${fresh}\nEXTRA=1\n`);
  assert.equal(kv.redact(fresh), "[REDACTED:FIGMA_PAT]");
});

test("a broken publisher file still guards the project files and the publisher path", () => {
  const root = makeTempDir("known-values-broken-");
  const secret = fake("sec");
  const missing = join(makeTempDir("known-values-gone-"), "nope", ".env.publisher");
  writeFileSync(join(root, ".env"), `PUBLISHER_ENV_FILE=${missing}\nOPENAI_API_KEY=${secret}\n`);
  const kv = createKnownValues({ root, osEnv: {}, keyFile: join(root, "none.json") });
  assert.equal(kv.redact(`${secret} ${missing}`).includes(secret), false);
  assert.equal(kv.redact(missing).includes(missing), false);
});

test("detected candidates join the set while this process holds them", () => {
  const root = makeTempDir("known-values-detect-");
  const kv = createKnownValues({ root, osEnv: {}, keyFile: join(root, "none.json") });
  const p = `/opt/${fake("godot")}/godot`;
  rememberDetected({ GODOT_BIN: [{ path: p, source: "found in PATH" }] });
  try {
    assert.equal(kv.redact(`found ${p}`), "found [REDACTED:GODOT_BIN]");
  } finally {
    forgetDetected();
  }
  assert.equal(kv.redact(p), p);
});

test("a path to a key file is no longer a secret but its value is still kept out of tool output", () => {
  for (const k of [
    "APPLE_ASC_KEY_P8",
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    "GA4_SERVICE_ACCOUNT_JSON",
    "IOS_DIST_P12_PATH",
    "IOS_PROFILE_PATH",
    "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
  ])
    assert.equal(guardedKey(k), true, k);
});
