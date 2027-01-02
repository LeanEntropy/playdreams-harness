// sol re-review finding: vite.config exposure the static regex missed (quoted / computed keys,
// spreads, helper-built define). Two layers: the prototype's REAL Vite resolves the config, and
// without Vite the check fails closed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { checkClientExposure } from "./env-client-guard.mjs";
import { registryScrubNames } from "./env-keys.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const CANARY = "fake-canary-vite-5e1d0b";
const result = () => ({ scrub: registryScrubNames(), env: { OPENAI_API_KEY: CANARY } });
const keys = (f) => [...new Set(f.map((x) => x.key))].sort();
const noLeak = (x) => assert.ok(!JSON.stringify(x).includes(CANARY));
const TEMPLATES = ["phaser-vite", "threejs-vite"].map((t) =>
  join(HARNESS_ROOT, ".playdreams/engines/web/templates", t, "vite.config.ts"),
);

function proto(files, viteResolve) {
  const dir = makeTempDir("guard-vite-");
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  const r = checkClientExposure({ result: result(), dir, mode: "development", viteResolve });
  noLeak(r);
  return r;
}
const noVite = () => null;

test("FALLBACK (no Vite): the reviewer's quoted-key exploits are refused", () => {
  for (const [config, key] of [
    ['export default {"envPrefix":""}', "envPrefix"],
    ["export default {'envPrefix': ''}", "envPrefix"],
    ["export default {`envPrefix`: ``}", "envPrefix"],
    ['export default {"envDir":"../shared"}', "envDir"],
    ['export default {"define": buildDefines()}', "define"],
    ["export default { define: helper() }", "define"],
    ["const e = loadEnv('development', '.', '');\nexport default {}", "loadEnv"],
  ])
    assert.ok(keys(proto({ "vite.config.ts": config }, noVite)).includes(key), config);
});

test("FALLBACK (no Vite): computed keys, spreads and dynamic assembly are refused", () => {
  for (const config of [
    'export default {["env" + "Prefix"]: ""}',
    "const k = 'envPre' + 'fix';\nexport default {[k]: ''}",
    "export default { ...base }",
    "const c = {};\nObject.assign(c, extra);\nexport default c",
  ])
    assert.ok(proto({ "vite.config.ts": config }, noVite).length > 0, config);
});

test("FALLBACK (no Vite): the shipped templates' exact shape passes", () => {
  for (const t of TEMPLATES)
    assert.deepEqual(proto({ "vite.config.ts": readFileSync(t, "utf8") }, noVite), [], t);
});

test("RESOLVED layer (injected resolver): prefix, envDir, define and exposed env are all checked", () => {
  const cases = [
    [{ envPrefix: [""], envDir: null, define: {}, exposed: {} }, "envPrefix"],
    [{ envPrefix: ["OPENAI_"], envDir: null, define: {}, exposed: {} }, "envPrefix"],
    [{ envPrefix: ["VITE_"], envDir: resolve("/elsewhere"), define: {}, exposed: {} }, "envDir"],
    [
      { envPrefix: ["VITE_"], envDir: null, define: { K: JSON.stringify(CANARY) }, exposed: {} },
      "define",
    ],
    [
      {
        envPrefix: ["VITE_"],
        envDir: null,
        define: { K: JSON.stringify(btoa(CANARY)) },
        exposed: {},
      },
      "define",
    ],
    [{ envPrefix: ["VITE_"], envDir: null, define: {}, exposed: { VITE_X: CANARY } }, "VITE_X"],
    [{ error: true }, "vite.config"],
  ];
  for (const [resolved, key] of cases)
    assert.ok(keys(proto({ "vite.config.ts": "x" }, () => resolved)).includes(key), key);
  const clean = {
    envPrefix: ["VITE_"],
    envDir: null,
    define: { __N__: "1" },
    exposed: { VITE_OK: "hi" },
  };
  assert.deepEqual(
    proto({ "vite.config.ts": 'export default {"define":{}}' }, () => clean),
    [],
  );
});

// The REAL Vite path. Vite is not installed in this worktree; the sibling web-prototypes workspace
// has one. Link it into a temp prototype's node_modules; skip (visibly) when it is absent.
const VITE_CANDIDATES = [
  process.env.PD_TEST_VITE_DIR,
  resolve(HARNESS_ROOT, "..", "playdreams-web-prototypes", "node_modules", "vite"),
  resolve(HARNESS_ROOT, "..", "..", "..", "playdreams-web-prototypes", "node_modules", "vite"),
].filter(Boolean);
const VITE = VITE_CANDIDATES.find((p) => existsSync(join(p, "package.json")));

function realProto(files) {
  const dir = makeTempDir("guard-realvite-");
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(VITE, join(dir, "node_modules", "vite"), "junction");
  writeFileSync(join(dir, "package.json"), '{"name":"p","type":"module","private":true}');
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  const r = checkClientExposure({ result: result(), dir, mode: "development" });
  noLeak(r);
  return r;
}

test("REAL Vite: a command-dependent config is judged for the command the harness RUNS — buildDist names it", {
  skip: !VITE && "no Vite install found (set PD_TEST_VITE_DIR)",
  timeout: 240000,
}, async () => {
  const { buildDist } = await import("../web-run-util.mjs");
  const { clientGuard } = await import("./env-client-guard.mjs");
  const dir = makeTempDir("guard-realvite-cmd-");
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(VITE, join(dir, "node_modules", "vite"), "junction");
  writeFileSync(join(dir, "package.json"), '{"name":"p","type":"module","private":true}');
  writeFileSync(
    join(dir, "vite.config.ts"),
    'export default ({ command }) => command === "serve" ? {} : { envPrefix: "", envDir: "../shared" };',
  );
  let built = false;
  const said = [];
  const b = buildDist(dir, {
    warn: (line) => said.push(line),
    run: () => {
      built = true;
      return { ok: true, exitCode: 0, output: "" };
    },
  });
  // Only a password or key inside the page stops a web build; a config that could let one in is named.
  assert.equal(clientGuard(dir, { command: "build", mode: "production" }).ok, false);
  assert.match(
    said.join("\n"),
    /vite\.config .*may hold a password or key/,
    "the build path must name the file",
  );
  assert.deepEqual([b.ok, built], [true, true], "and the build goes on");
  assert.equal(clientGuard(dir, { command: "serve", mode: "development" }).ok, true);
  assert.equal(clientGuard(dir).ok, false, "no command named → every combination is checked");
});

test("REAL Vite: the quoted empty envPrefix, an OPENAI_ prefix and a loadEnv(…,'') define are refused; the template passes", {
  skip: !VITE && "no Vite install found (set PD_TEST_VITE_DIR)",
  timeout: 240000,
}, () => {
  assert.ok(keys(realProto({ "vite.config.ts": 'export default {"envPrefix":""}' })).length > 0);
  const prefixed = realProto({
    ".env": `OPENAI_API_KEY=${CANARY}\n`,
    "vite.config.ts": 'export default {"envPrefix":["VITE_","OPENAI_"]}',
  });
  assert.ok(keys(prefixed).includes("envPrefix") && keys(prefixed).includes("OPENAI_API_KEY"));
  const viaDefine = realProto({
    ".env": `PRIVATE=${CANARY}\n`,
    "vite.config.ts":
      'import { loadEnv } from "vite";\nconst build = (m) => ({ K: JSON.stringify(loadEnv(m, process.cwd(), "").PRIVATE) });\nexport default ({ mode }) => ({ ["def" + "ine"]: build(mode) });',
  });
  assert.ok(keys(viaDefine).includes("define"), JSON.stringify(keys(viaDefine)));
  assert.deepEqual(realProto({ "vite.config.ts": readFileSync(TEMPLATES[0], "utf8") }), []);
});
