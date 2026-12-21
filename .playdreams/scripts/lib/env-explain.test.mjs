import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { envBannerLines, explainRows, renderExplain, renderVerify } from "./env-explain.mjs";
import { resolveEnv } from "./env-layers.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const CANARY = "fake-cnry-15chr"; // 15 characters
const slices = Array.from({ length: CANARY.length - 3 }, (_, i) => CANARY.slice(i, i + 4));
const clean = (label, text) => {
  for (const s of slices) assert.ok(!String(text).includes(s), `${label} leaks a value slice`);
};

function fixture() {
  const base = makeTempDir("env-explain-");
  const home = join(base, "home");
  const studio = join(base, "studio");
  const root = join(base, "game");
  for (const d of [home, studio, root]) mkdirSync(d);
  const pub = join(studio, ".env.publisher");
  writeFileSync(
    pub,
    `OPENAI_API_KEY=${CANARY}\nSLACK_BOT_TOKEN=${CANARY}\nJAVA_HOME=/jdk\nGODOT_BIN=/g\n`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(root, ".env"),
    `PUBLISHER_ENV_FILE=${pub}\nOPENAI_API_KEY=${CANARY}\nSLACK_BOT_TOKEN=different-value\nRUNCOMFY_API_KEY=${CANARY}\n`,
  );
  const pathCtx = { platform: process.platform, home, osEnv: {} };
  return {
    base,
    home,
    root,
    pub,
    result: resolveEnv({
      root,
      mainRoot: null,
      osEnv: { JAVA_HOME: "/os-jdk", ANDROID_SDK_ROOT: "/sdk" },
      pathCtx,
      warn: () => {},
    }),
  };
}

test("rows: source per key and the flags", () => {
  const { result } = fixture();
  const rows = Object.fromEntries(explainRows(result).map((r) => [r.key, r]));
  assert.equal(rows.OPENAI_API_KEY.source, "project");
  assert.deepEqual(rows.OPENAI_API_KEY.alsoIn, ["publisher"]);
  assert.ok(rows.OPENAI_API_KEY.flags.includes("DUPLICATE"));
  assert.ok(rows.RUNCOMFY_TOKEN.flags.includes("DEPRECATED(RUNCOMFY_API_KEY)"));
  assert.equal(rows.JAVA_HOME.source, "publisher");
  assert.ok(rows.JAVA_HOME.flags.includes("MACHINE-KEY-IN-PUBLISHER"));
  assert.ok(rows.GODOT_BIN.flags.includes("IN-PUBLISHER-BUT-PROJECT-CLASS"));
  assert.equal(rows.ANDROID_SDK_ROOT.source, "os");
  assert.equal(rows.RUNCOMFY_API_KEY, undefined, "deprecated names are a flag, not a row");
});

test("verify: MATCH / DIFFERS booleans; fail verdict on any DIFFERS", () => {
  const { result } = fixture();
  const { text, v } = renderVerify(result);
  assert.match(text, /OPENAI_API_KEY\s+MATCH/);
  assert.match(text, /SLACK_BOT_TOKEN\s+DIFFERS/);
  assert.equal(v.status, "fail");
});

test("LOAD-BEARING: no 4-character slice of a value in any output", () => {
  const { result, root } = fixture();
  const rows = explainRows(result);
  clean("renderExplain", renderExplain(result, rows, { root }));
  clean("renderExplain --json", renderExplain(result, rows, { root, json: true }));
  clean("rows", JSON.stringify(rows));
  clean("renderVerify", renderVerify(result).text);
  clean("duplicates", JSON.stringify(result.duplicates));
});

test("the CLI (env-sync --explain / --verify-publisher) leaks nothing on stdout or stderr", () => {
  const { root, home } = fixture();
  const cli = fileURLToPath(new URL("../env-sync.mjs", import.meta.url));
  // The temp dir sits under the real home on Windows; point every home/config root at `home`.
  const env = spawnEnvForTests({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home,
  });
  for (const flag of ["--explain", "--verify-publisher"]) {
    const r = spawnSync(process.execPath, [cli, flag, "--root", root], {
      windowsHide: true,
      encoding: "utf8",
      env,
    });
    clean(`${flag} stdout`, r.stdout);
    clean(`${flag} stderr`, r.stderr);
    assert.ok(r.stdout.includes("OPENAI_API_KEY"), `${flag} lists names`);
  }
});

test("banner lines: a broken publisher file is shown with its path and code", () => {
  const lines = envBannerLines({
    newKeys: ["X"],
    publisher: {
      status: "error",
      code: "PUBLISHER_MISSING",
      message: "PUBLISHER_ENV_FILE points at /srv/s/.env.publisher, which does not exist",
      duplicates: [],
      deprecated: [],
    },
  });
  assert.match(lines[0], /PUBLISHER_MISSING.*\/srv\/s\/\.env\.publisher/);
  assert.match(lines.at(-1), /1 new config key/);
});

test("the banner nudges until a key exists", async () => {
  const NUDGE =
    "[pd-key] no PD key — run: node .playdreams/scripts/pd-key.mjs connect";
  assert.ok(envBannerLines({ pdKey: { present: false } }).includes(NUDGE));
  assert.ok(!envBannerLines({ pdKey: { present: true } }).some((l) => l.startsWith("[pd-key]")));
  assert.ok(!envBannerLines({}).some((l) => l.startsWith("[pd-key]")));
  // checkEnv: one resolvePdKey call against a temp project and a temp key file, no network
  const { checkEnv } = await import("../env-sync.mjs");
  const base = makeTempDir("env-pdkey-");
  const root = join(base, "game");
  mkdirSync(root);
  const keyFile = join(base, "auth", "pd-key.json");
  const osEnv = { PLAYDREAMS_MCP_TOKEN_FILE: keyFile };
  assert.deepEqual(checkEnv({ root, osEnv, keyFile }).pdKey, { present: false });
  const key = ["pdk", "A".repeat(43)].join("_");
  writeFileSync(join(root, [".", "env"].join("")), `PLAYDREAMS_MCP_TOKEN=${key}\n`);
  assert.deepEqual(checkEnv({ root, osEnv, keyFile }).pdKey, { present: true });
  writeFileSync(join(root, [".", "env"].join("")), `PLAYDREAMS_MCP_TOKEN=${"a".repeat(64)}\n`);
  assert.deepEqual(
    checkEnv({ root, osEnv, keyFile }).pdKey,
    { present: false },
    "legacy is no key",
  );
  // under the test runner with no key file named, the real user key file is never read
  assert.equal(checkEnv({ root }).pdKey, undefined);
});

test("the banner shows a pending migration and nothing once done", async () => {
  const PENDING =
    "[mcp-rename] design-knowledge migration pending — run: node .playdreams/scripts/pd-key.mjs ensure";
  assert.ok(envBannerLines({ pdGdk: "pending" }).includes(PENDING));
  assert.ok(!envBannerLines({ pdGdk: "done" }).some((l) => l.startsWith("[mcp-rename]")));
  assert.ok(!envBannerLines({}).some((l) => l.startsWith("[mcp-rename]")));
  // checkEnv carries the project's migration state from migrations.json
  const { checkEnv } = await import("../env-sync.mjs");
  const { MIGRATIONS_REL } = await import("../migrations/pd-gdk.mjs");
  const root = makeTempDir("env-pdgdk-");
  const state = join(root, MIGRATIONS_REL);
  mkdirSync(dirname(state), { recursive: true });
  writeFileSync(state, JSON.stringify({ pdGdk: "pending" }));
  assert.equal(checkEnv({ root }).pdGdk, "pending");
  assert.ok(envBannerLines(checkEnv({ root })).includes(PENDING));
  writeFileSync(state, JSON.stringify({ pdGdk: "done" }));
  assert.equal(checkEnv({ root }).pdGdk, undefined, "the 1.185 step alone is not this rename");
  writeFileSync(state, JSON.stringify({ pdGdk: "done", gdkRename: "done" }));
  assert.equal(checkEnv({ root }).pdGdk, "done");
  assert.ok(!envBannerLines(checkEnv({ root })).some((l) => l.startsWith("[mcp-rename]")));
});

test("absent state with the old directory shows pending; absent without it shows nothing", async () => {
  const { checkEnv } = await import("../env-sync.mjs");
  const { MIGRATIONS_REL, OLD_DIR_REL } = await import("./mcp-renamed.mjs");
  const root = makeTempDir("env-pdgdk-old-");
  assert.equal(
    checkEnv({ root }).pdGdk,
    undefined,
    "no state, no old directory: nothing to migrate",
  );
  assert.ok(!envBannerLines(checkEnv({ root })).some((l) => l.startsWith("[mcp-rename]")));
  mkdirSync(join(root, OLD_DIR_REL), { recursive: true });
  assert.equal(
    checkEnv({ root }).pdGdk,
    "pending",
    "an update from the released harness ran no migration yet",
  );
  assert.ok(
    envBannerLines(checkEnv({ root })).some((l) =>
      l.startsWith("[mcp-rename] design-knowledge migration pending"),
    ),
  );
  // a recorded `done` wins over a leftover directory
  const state = join(root, MIGRATIONS_REL);
  mkdirSync(dirname(state), { recursive: true });
  writeFileSync(state, JSON.stringify({ gdkRename: "done" }));
  assert.equal(checkEnv({ root }).pdGdk, "done");
});
