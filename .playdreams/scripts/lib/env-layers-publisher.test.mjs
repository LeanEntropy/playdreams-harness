import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const quiet = () => {};
const CANARY = "fake-canary-0d4b7f19ae63";
const slices = (s) => Array.from({ length: s.length - 3 }, (_, i) => s.slice(i, i + 4));
const leaks = (text) => slices(CANARY).some((x) => String(text).includes(x));

// A studio dir outside the injected (empty) home. os.tmpdir() is under the REAL home on Windows,
// so the real home is never used here (plan correction C6).
function studio(publisherText) {
  const base = makeTempDir("env-pub-");
  const home = join(base, "home");
  mkdirSync(home);
  const dir = join(base, "studio");
  mkdirSync(dir);
  const file = join(dir, ".env.publisher");
  if (publisherText !== undefined) writeFileSync(file, publisherText, { mode: 0o600 });
  const root = join(base, "game");
  mkdirSync(root);
  const pathCtx = { platform: process.platform, home, osEnv: {} };
  return { base, home, dir, file, root, pathCtx };
}
const resolveIn = (s, projectEnv, osEnv = {}) => {
  writeFileSync(join(s.root, ".env"), projectEnv);
  return resolveEnv({ root: s.root, mainRoot: null, osEnv, pathCtx: s.pathCtx, warn: quiet });
};
const codeOf = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof EnvConfigError, String(e));
    return e;
  }
  assert.fail("expected an EnvConfigError");
};

test("precedence with a publisher file: project > publisher > OS", () => {
  const s = studio(`OPENAI_API_KEY=${CANARY}\nSLACK_DELIVERY_CHANNEL=Cpub\nA=pub\n`);
  const r = resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\nA=proj\n`, {
    OPENAI_API_KEY: "os",
    B: "os",
  });
  assert.equal(r.sources.OPENAI_API_KEY, "publisher");
  assert.equal(r.sources.A, "project");
  assert.equal(r.sources.B, "os");
  assert.ok(r.publisherFile);
});

test("set but missing → PUBLISHER_MISSING, path on the error only; an in-repo .env.publisher is NOT used", () => {
  const s = studio(undefined);
  writeFileSync(join(s.root, ".env.publisher"), `OPENAI_API_KEY=${CANARY}\n`);
  const e = codeOf(() => resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`));
  assert.equal(e.code, "PUBLISHER_MISSING");
  assert.equal(e.status, "absent");
  // Diagnostics name the file by role (Keys plan G5): the path stays on the error for code.
  assert.equal(e.path, s.file);
  assert.ok(!e.message.includes(s.file), "the message never carries the publisher path");
  assert.match(e.message, /publisher file/);
});

test("directory → UNREADABLE; relative → PATH_REJECTED; under home → PATH_REJECTED", () => {
  const s = studio(undefined);
  mkdirSync(s.file);
  assert.equal(
    codeOf(() => resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`)).code,
    "PUBLISHER_UNREADABLE",
  );
  assert.equal(
    codeOf(() => resolveIn(s, "PUBLISHER_ENV_FILE=studio/.env.publisher\n")).code,
    "PUBLISHER_PATH_REJECTED",
  );
  const inHome = join(s.home, ".env.publisher");
  writeFileSync(inHome, "A=1\n", { mode: 0o600 });
  assert.equal(
    codeOf(() => resolveIn(s, `PUBLISHER_ENV_FILE=${inHome}\n`)).code,
    "PUBLISHER_PATH_REJECTED",
  );
});

test("a publisher file that declares PUBLISHER_ENV_FILE → PUBLISHER_CHAINED", () => {
  const s = studio("PUBLISHER_ENV_FILE=/srv/other/.env.publisher\n");
  assert.equal(
    codeOf(() => resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`)).code,
    "PUBLISHER_CHAINED",
  );
});

test("a client-exposed key in the publisher file is refused BY NAME, value absent", () => {
  const s = studio(`VITE_OPENAI=${CANARY}\n`);
  const e = codeOf(() => resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`));
  assert.equal(e.code, "CLIENT_PREFIX_IN_PUBLISHER");
  assert.match(e.message, /VITE_OPENAI/);
  assert.ok(!leaks(e.message));
});

test("duplicates: booleans only, OVERRIDABLE keys excluded, no value slice anywhere but env", () => {
  const s = studio(
    `OPENAI_API_KEY=${CANARY}\nSLACK_BOT_TOKEN=${CANARY}\nSLACK_DELIVERY_CHANNEL=Cpub\n`,
  );
  const r = resolveIn(
    s,
    `PUBLISHER_ENV_FILE=${s.file}\nOPENAI_API_KEY=${CANARY}\nSLACK_BOT_TOKEN=other-value-1\nSLACK_DELIVERY_CHANNEL=Cgame\n`,
  );
  const byKey = Object.fromEntries(r.duplicates.map((d) => [d.key, d]));
  assert.deepEqual(byKey.OPENAI_API_KEY, {
    key: "OPENAI_API_KEY",
    fileLayer: "project",
    match: true,
  });
  assert.equal(byKey.SLACK_BOT_TOKEN.match, false);
  assert.equal(byKey.SLACK_DELIVERY_CHANNEL, undefined);
  assert.ok(!leaks(JSON.stringify(r.duplicates)));
  assert.ok(!leaks(JSON.stringify({ ...r, env: undefined, scrub: [...r.scrub] })));
});

test("scrub holds secret, publisher-class, publisher-declared names and their aliases", () => {
  const s = studio("STUDIO_ONLY_THING=x\nRUNCOMFY_TOKEN=y\n");
  const r = resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`);
  for (const k of [
    "STUDIO_ONLY_THING",
    "RUNCOMFY_TOKEN",
    "RUNCOMFY_API_KEY",
    "UNITY_MCP_TOKEN",
    "APPLE_TEAM_ID",
  ])
    assert.ok(r.scrub.has(k), k);
  assert.ok(!r.scrub.has("GODOT_BIN"));
});

test("resolved env carries the publisher-keys marker; copying env alone keeps the scrub fail-closed", async () => {
  const { childEnv } = await import("./env-child.mjs");
  const s = studio(`NEW_VENDOR_TOKEN=${CANARY}\n`);
  const r = resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`);
  const target = { PATH: "/bin", ...r.env }; // what store-deploy's entry does
  assert.equal(childEnv({ base: target }).NEW_VENDOR_TOKEN, undefined);
  // an inherited marker (a harness child of a parent that resolved) stays in the union
  const child = resolveIn(s, "A=1\n", { ...target });
  assert.ok(child.scrub.has("NEW_VENDOR_TOKEN"));
});

test("the project's declaration wins over a fallback root's", () => {
  const s = studio("P=from-first\n");
  const other = studio("P=from-second\n");
  writeFileSync(join(s.root, ".env"), `PUBLISHER_ENV_FILE=${s.file}\n`);
  writeFileSync(join(other.root, ".env"), `PUBLISHER_ENV_FILE=${other.file}\n`);
  const r = resolveEnv({
    root: s.root,
    fallbackRoots: [other.root],
    mainRoot: null,
    osEnv: {},
    pathCtx: s.pathCtx,
    warn: quiet,
  });
  assert.equal(r.env.P, "from-first");
});

test("a fallback root's PUBLISHER_ENV_FILE is IGNORED, with a key-name-only warning", () => {
  const s = studio(`OPENAI_API_KEY=${CANARY}\nP=from-fallback\n`);
  const fallback = studio("P=unused\n");
  writeFileSync(join(s.root, ".env"), "A=proj\n");
  writeFileSync(join(fallback.root, ".env"), `PUBLISHER_ENV_FILE=${s.file}\n`);
  const warned = [];
  const r = resolveEnv({
    root: s.root,
    fallbackRoots: [fallback.root],
    mainRoot: null,
    osEnv: {},
    pathCtx: s.pathCtx,
    warn: (m) => warned.push(m),
  });
  assert.equal(r.publisherFile, null);
  assert.equal(r.env.P, undefined);
  assert.equal(r.env.OPENAI_API_KEY, undefined);
  assert.ok(warned.some((m) => /PUBLISHER_ENV_FILE/.test(m) && /fallback/.test(m)));
  assert.ok(!warned.join("\n").includes(s.file), "the warning names the key, never the value");
});

test("the main checkout's PUBLISHER_ENV_FILE still counts for a worktree", () => {
  const s = studio("P=from-main\n");
  const main = join(s.base, "main");
  mkdirSync(main);
  writeFileSync(join(s.root, ".env"), "A=wt\n");
  writeFileSync(join(main, ".env.local"), `PUBLISHER_ENV_FILE=${s.file}\n`);
  const r = resolveEnv({
    root: s.root,
    mainRoot: main,
    osEnv: {},
    pathCtx: s.pathCtx,
    warn: quiet,
  });
  assert.equal(r.env.P, "from-main");
});

test("loadEnvOrExit: missing → exit 3 (absent), rejected → exit 1 (fail); stderr names the file by role, never a path or value", () => {
  const s = studio(undefined);
  const lib = new URL("./env-layers.mjs", import.meta.url).href;
  const run = (envText) => {
    writeFileSync(join(s.root, ".env"), envText);
    const code = `import { loadEnvOrExit } from ${JSON.stringify(lib)};
loadEnvOrExit(${JSON.stringify(s.root)}, {}, { mainRoot: null, pathCtx: ${JSON.stringify(s.pathCtx)} });
process.stdout.write("loaded");`;
    return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
    });
  };
  const missing = run(`PUBLISHER_ENV_FILE=${s.file}\nOPENAI_API_KEY=${CANARY}\n`);
  assert.equal(missing.status, 3);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /ABSENT.*publisher file/);
  assert.ok(!missing.stderr.includes(s.file), "stderr never carries the publisher path");
  assert.ok(!leaks(missing.stderr));
  const rejected = run("PUBLISHER_ENV_FILE=relative/.env.publisher\n");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /FAIL/);
});

test("CIVCHARTS_API_KEY: the project file wins over the publisher file, with no DUPLICATE row", () => {
  const s = studio("CIVCHARTS_API_KEY=cc_publisher_value_0001\n");
  const both = resolveIn(
    s,
    `PUBLISHER_ENV_FILE=${s.file}\nCIVCHARTS_API_KEY=cc_project_value_0002\n`,
  );
  assert.equal(both.env.CIVCHARTS_API_KEY, "cc_project_value_0002");
  assert.equal(both.sources.CIVCHARTS_API_KEY, "project");
  assert.equal(
    both.duplicates.some((d) => d.key === "CIVCHARTS_API_KEY"),
    false,
  );
  const pubOnly = resolveIn(s, `PUBLISHER_ENV_FILE=${s.file}\n`);
  assert.equal(pubOnly.env.CIVCHARTS_API_KEY, "cc_publisher_value_0001");
  assert.equal(pubOnly.sources.CIVCHARTS_API_KEY, "publisher");
});

test("the deprecated jen-config delegate picks up the publisher layer", async () => {
  const { loadEnvLocalWins } = await import("../jen-config.mjs");
  const s = studio(`FIGMA_PAT=${CANARY}\n`);
  writeFileSync(join(s.root, ".env"), `PUBLISHER_ENV_FILE=${s.file}\n`);
  // The delegate uses the DEFAULT path context (os.homedir() + process.env). The temp studio sits
  // under the real home and %LOCALAPPDATA% on Windows, so point every home/config root at the fake
  // home for the duration of the call.
  const names = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME"];
  const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  for (const k of names) process.env[k] = s.home;
  try {
    const base = {};
    loadEnvLocalWins(s.root, base, undefined, null);
    assert.equal(base.FIGMA_PAT, CANARY);
  } finally {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
});
