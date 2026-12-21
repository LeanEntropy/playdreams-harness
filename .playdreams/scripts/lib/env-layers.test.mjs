import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  loadEnvInto,
  normalizeAliases,
  parseEnvText,
  presenceOf,
  resolveEnv,
} from "./env-layers.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const quiet = () => {};
function project(files) {
  const root = makeTempDir("env-layers-");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

// FROZEN copy of jen-config's loaders as of v1.147.0. "Unset = identical" is proved against THIS,
// inlined so no fixture module has to ship (plan correction: sol finding #9).
function legacyLoadEnvFile(path, env) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const i = t.indexOf("=");
    const k = t.slice(0, i).trim();
    const v = t
      .slice(i + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (env[k] === undefined) env[k] = v;
  }
}
function legacyLoadEnvLocalWins(root, base, mainRoot) {
  const fileEnv = {};
  for (const f of [".env", ".env.local"]) legacyLoadEnvFile(join(root, f), fileEnv);
  if (mainRoot && resolve(mainRoot) !== resolve(root))
    for (const f of [".env", ".env.local"]) legacyLoadEnvFile(join(mainRoot, f), fileEnv);
  for (const [k, v] of Object.entries(fileEnv)) if (v !== "") base[k] = v;
  return base;
}

test("parseEnvText keeps the legacy grammar", () => {
  const text = '# c\n\nA=1\r\nB = " two "\nC=\'x\nA=dup\nexport D=4\nnoequals\nE=a=b\n';
  assert.deepEqual(parseEnvText(text), { A: "1", B: " two ", C: "x", "export D": "4", E: "a=b" });
});

test("precedence: .env > .env.local > main .env > main .env.local > OS, with sources", () => {
  const main = project({ ".env": "M=main\nL=main\n", ".env.local": "N=mainlocal\n" });
  const root = project({ ".env": "A=env\n", ".env.local": "A=local\nL=local\n" });
  const r = resolveEnv({ root, mainRoot: main, osEnv: { A: "os", O: "os", N: "os" }, warn: quiet });
  assert.deepEqual(
    [
      r.env.A,
      r.sources.A,
      r.env.L,
      r.sources.L,
      r.env.M,
      r.sources.M,
      r.env.N,
      r.sources.N,
      r.env.O,
      r.sources.O,
    ],
    [
      "env",
      "project",
      "local",
      "project-local",
      "main",
      "main-project",
      "mainlocal",
      "main-project-local",
      "os",
      "os",
    ],
  );
});

test("blank is unset in every layer", () => {
  const root = project({ ".env": "B=\n", ".env.local": "B=\nC=\n" });
  const r = resolveEnv({ root, mainRoot: null, osEnv: { B: "os" }, warn: quiet });
  assert.equal(r.env.B, "os");
  assert.equal(r.sources.B, "os");
  assert.equal(r.env.C, undefined);
});

test("GOLDEN: with the publisher unset, loadEnvInto equals the frozen legacy loader", () => {
  const fixtures = [
    [{ ".env": 'A=1\nB="q"\n', ".env.local": "A=2\nC=3\n" }, null, { A: "os", D: "os" }],
    [{ ".env": "# only comments\n\n" }, null, { K: "os" }],
    [{ ".env.local": "B=\n" }, null, { B: "os" }],
    [
      { ".env": "X=1\r\nexport Y=2\n" },
      { ".env": "X=main\nZ=main\n", ".env.local": "W=ml\n" },
      { W: "os" },
    ],
    [{}, { ".env": "Q=main\n" }, {}],
  ];
  for (const [files, mainFiles, os] of fixtures) {
    const root = project(files);
    const main = mainFiles ? project(mainFiles) : null;
    const legacy = legacyLoadEnvLocalWins(root, { ...os }, main);
    const now = loadEnvInto(root, { ...os }, { mainRoot: main, warn: quiet });
    assert.deepEqual(now, legacy, JSON.stringify(files));
  }
});

test("GOLDEN D1: a blank .env key no longer hides a non-blank .env.local value", () => {
  const root = project({ ".env": "B=\n", ".env.local": "B=x\n" });
  assert.equal(legacyLoadEnvLocalWins(root, { B: "os" }, null).B, "os"); // legacy: the blank .env line shadowed .env.local
  assert.equal(loadEnvInto(root, { B: "os" }, { mainRoot: null, warn: quiet }).B, "x"); // now: blank = unset
});

test("aliases: the old name fills the canonical per layer; a higher layer still wins", () => {
  const root = project({
    ".env": "ASC_KEY_ID=fromdotenv\n",
    ".env.local": "APPLE_ASC_KEY_ID=fromlocal\n",
  });
  const r = resolveEnv({ root, mainRoot: null, osEnv: {}, warn: quiet });
  assert.equal(r.env.APPLE_ASC_KEY_ID, "fromdotenv");
  assert.equal(r.sources.APPLE_ASC_KEY_ID, "project");
  assert.equal(r.env.ASC_KEY_ID, "fromdotenv", "the deprecated name stays set for old readers");
});

test("aliases: conflict warning names both keys and no value; OS aliases resolve", () => {
  const out = [];
  const vars = normalizeAliases(
    { ASC_KEY_ID: "aaaa1111", APPLE_ASC_KEY_ID: "bbbb2222" },
    "X",
    (m) => out.push(m),
  );
  assert.equal(vars.APPLE_ASC_KEY_ID, "bbbb2222");
  assert.match(out[0], /APPLE_ASC_KEY_ID.*ASC_KEY_ID/);
  assert.ok(!out.join().includes("aaaa") && !out.join().includes("bbbb"));
  const root = project({});
  assert.equal(
    resolveEnv({ root, mainRoot: null, osEnv: { RUNCOMFY_API_KEY: "t" }, warn: quiet }).env
      .RUNCOMFY_TOKEN,
    "t",
  );
});

test("warnings de-duplicate PER CALL: two resolves warn once each", () => {
  const root = project({ ".env": "RUNCOMFY_API_KEY=a\n", ".env.local": "RUNCOMFY_API_KEY=a\n" });
  const out = [];
  const warn = (m) => out.push(m);
  resolveEnv({ root, mainRoot: null, osEnv: {}, warn });
  resolveEnv({ root, mainRoot: null, osEnv: {}, warn });
  assert.equal(out.filter((m) => m.includes("RUNCOMFY_API_KEY")).length, 4); // 2 layers × 2 calls
  out.length = 0;
  const once = project({ ".env": "RUNCOMFY_API_KEY=a\n" });
  resolveEnv({ root: once, mainRoot: null, osEnv: { RUNCOMFY_API_KEY: "a" }, warn });
  assert.equal(new Set(out).size, out.length, "no message repeats within one call");
});

test("an OS-only PUBLISHER_ENV_FILE is ignored and noted", () => {
  const out = [];
  const r = resolveEnv({
    root: project({}),
    mainRoot: null,
    osEnv: { PUBLISHER_ENV_FILE: "/srv/x/.env.publisher" },
    warn: (m) => out.push(m),
  });
  assert.equal(r.publisherFile, null);
  assert.equal(r.env.PUBLISHER_ENV_FILE, undefined);
  assert.match(out.join("\n"), /IGNORED/);
});

test("fallbackRoots: the target project beats the harness root", () => {
  const harness = project({ ".env": "A=harness\nH=harness\n" });
  const target = project({ ".env": "A=target\n" });
  const r = resolveEnv({
    root: target,
    fallbackRoots: [harness],
    mainRoot: null,
    osEnv: {},
    warn: quiet,
  });
  assert.deepEqual([r.env.A, r.env.H, r.sources.H], ["target", "harness", "fallback"]);
});

test("presenceOf reports file or OS presence", () => {
  const root = project({ ".env": "GODOT_BIN=/g\n" });
  assert.deepEqual(presenceOf(root, ["GODOT_BIN", "GODOT_EDITOR_PATH"], { osEnv: {} }), {
    present: true,
    error: null,
  });
  assert.equal(presenceOf(project({}), ["GODOT_BIN"], { osEnv: {} }).present, false);
});
