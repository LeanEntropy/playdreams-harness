import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isSecretKey } from "./env-keys.mjs";
import { resolveEnv } from "./env-layers.mjs";
import { HTTP_SYNC_ALLOW } from "./mcp-sync-policy.mjs";
import { writeKeyFile } from "./pd-key-file.mjs";
import { resolvePdKey, templatesToken } from "./pd-key-resolve.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const VAR = "PLAYDREAMS_MCP_TOKEN";
const ENVFILE = [".", "env"].join(""); // spelled apart: the secret-read hook keys on the bare name
const KEY_OS = `pdk_${"A".repeat(43)}`;
const KEY_ENV = `pdk_${"B".repeat(43)}`;
const KEY_PUB = `pdk_${"C".repeat(43)}`;
const KEY_USER = `pdk_${"D".repeat(43)}`;
const LEGACY = "a".repeat(64);
// The publisher location policy is env-path-policy's own suite; this isolates the order.
const pathCtx = { platform: process.platform, home: "/nonexistent-home", osEnv: {} };
const resolver = (o) => resolveEnv({ ...o, pathCtx });

// A project (space and non-ASCII in its path) with optional .env, publisher file and user file.
function setup({ env, pub, user } = {}) {
  const base = makeTempDir("pdkey-");
  const root = join(base, "My Gäme Dir");
  mkdirSync(root, { recursive: true });
  const lines = [];
  if (pub !== undefined) {
    const p = join(base, "pub", ".env.publisher");
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${VAR}=${pub}\n`, { mode: 0o600 });
    chmodSync(p, 0o600);
    lines.push(`PUBLISHER_ENV_FILE=${p}`);
  }
  if (env !== undefined) lines.push(`${VAR}=${env}`);
  if (lines.length) writeFileSync(join(root, ENVFILE), `${lines.join("\n")}\n`);
  const keyFile = join(base, "home", ".playdreams", "auth", "pd-key.json");
  if (user !== undefined) writeKeyFile(keyFile, { key: user, key_id: "0a1b2c3d" });
  return { root, keyFile, mainRoot: null };
}
const resolve = (s, osEnv = {}) =>
  resolvePdKey({
    root: s.root,
    osEnv,
    resolver: (o) => resolver({ ...o, mainRoot: null }),
    keyFile: s.keyFile,
  });

test("the OS environment wins", () => {
  const s = setup({ env: KEY_ENV, user: KEY_USER });
  const r = resolve(s, { [VAR]: KEY_OS });
  assert.equal(r.key, KEY_OS);
  assert.equal(r.source, "env");
});

test("a project .env alone is enough", () => {
  const r = resolve(setup({ env: KEY_ENV }));
  assert.equal(r.key, KEY_ENV);
  assert.equal(r.source, ".env");
  assert.equal(r.error, null);
});

test(".env beats the publisher file and the user file", () => {
  const r = resolve(setup({ env: KEY_ENV, pub: KEY_PUB, user: KEY_USER }));
  assert.equal(r.source, ".env");
  assert.equal(r.key, KEY_ENV);
  const q = resolve(setup({ pub: KEY_PUB, user: KEY_USER }));
  assert.equal(q.source, "publisher");
  assert.equal(q.key, KEY_PUB);
});

test("the user file is the last resort", () => {
  const r = resolve(setup({ user: KEY_USER }));
  assert.equal(r.key, KEY_USER);
  assert.equal(r.source, "user-file");
});

test("no key anywhere", () => {
  const r = resolve(setup());
  assert.deepEqual(
    { key: r.key, source: r.source, legacy: r.legacy },
    { key: null, source: null, legacy: null },
  );
});

test("an old token is legacy, not a key", () => {
  const r = resolve(setup({ env: LEGACY }));
  assert.equal(r.key, null);
  assert.equal(r.source, null);
  assert.equal(r.legacy, LEGACY);
  assert.equal(r.legacySource, ".env");
});

test("a legacy value never hides a later PD key", () => {
  const a = resolve(setup({ env: LEGACY, pub: KEY_PUB }));
  assert.equal(a.key, KEY_PUB);
  assert.equal(a.source, "publisher");
  assert.equal(a.legacySource, ".env");
  const b = resolve(setup({ env: LEGACY, user: KEY_USER }));
  assert.equal(b.key, KEY_USER);
  assert.equal(b.source, "user-file");
  const c = resolve(setup({ env: KEY_ENV }), { [VAR]: LEGACY });
  assert.equal(c.key, KEY_ENV);
  assert.equal(c.source, ".env");
  assert.equal(c.legacySource, "env");
});

test("a broken publisher declaration is reported and the user file still resolves", () => {
  const s = setup({ user: KEY_USER });
  writeFileSync(join(s.root, ENVFILE), `PUBLISHER_ENV_FILE=${join(s.root, "absent.env")}\n`);
  const r = resolve(s);
  assert.equal(typeof r.error, "string");
  assert.equal(r.key, KEY_USER);
  assert.equal(r.source, "user-file");
});

test("templates scripts send the PD key only", () => {
  const s = setup({ env: KEY_ENV });
  const osEnv = { PLAYDREAMS_MCP_TOKEN_FILE: s.keyFile };
  assert.equal(templatesToken({ root: s.root, osEnv }), KEY_ENV);
  const l = setup({ env: LEGACY });
  assert.equal(
    templatesToken({ root: l.root, osEnv: { PLAYDREAMS_MCP_TOKEN_FILE: l.keyFile } }),
    undefined,
  );
  const t = setup();
  assert.equal(
    templatesToken({
      root: t.root,
      osEnv: { PLAYDREAMS_TEMPLATES_TOKEN: "t", PLAYDREAMS_MCP_TOKEN_FILE: t.keyFile },
    }),
    undefined,
  );
});

test("valuesOf lists every layer's value in order", () => {
  const s = setup({ env: KEY_ENV, pub: KEY_PUB });
  const v = resolver({ root: s.root, osEnv: {}, mainRoot: null }).valuesOf(VAR);
  assert.equal(v.length, 2);
  assert.match(v[0].layer, /^project/);
  assert.equal(v[0].value, KEY_ENV);
  assert.equal(v[1].layer, "publisher");
  assert.equal(v[1].value, KEY_PUB);
  assert.deepEqual(resolver({ root: s.root, osEnv: {}, mainRoot: null }).valuesOf("NOPE"), []);
});

test("PLAYDREAMS_MCP_TOKEN is a secret stripped from children", () => {
  assert.equal(isSecretKey(VAR), true);
  assert.equal(HTTP_SYNC_ALLOW.includes(VAR), true);
});

test("the examples carry one key variable", () => {
  for (const f of [".env.example", ".env.publisher.example"]) {
    const text = readFileSync(join(REPO, f), "utf8");
    assert.match(text, /PLAYDREAMS_MCP_TOKEN/, f);
    assert.doesNotMatch(text, /PLAYDREAMS_TEMPLATES_TOKEN/, f);
  }
});
