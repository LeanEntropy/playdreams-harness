// Subprocess goldens for "publisher unset = unchanged" (requirement 4). Every CLI here takes its
// root from the CWD or an explicit argument — never a module-relative harness root, so no test here
// can read the real harness .env (plan correction C7). Values are fake; every stream is checked for
// the canary.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PD_TEMPLATES_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const SCRIPTS = fileURLToPath(new URL(".", import.meta.url));
const CANARY = "fake-canary-77e2c0a91f";

// The OS names a CLI needs to run, and none of the registry keys.
const OS_KEEP = [
  "PATH",
  "Path",
  "SystemRoot",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "ComSpec",
  "PATHEXT",
  "WINDIR",
];
function childEnv(extra = {}) {
  const env = {};
  for (const k of OS_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  return spawnEnvForTests({ ...env, ...extra });
}
const node = (args, { cwd, env = childEnv() }) =>
  spawnSync(process.execPath, args, {
    windowsHide: true,
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
function insideRepo(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true;
    if (dirname(d) === d) return false;
  }
}
const clean = (r) => assert.ok(!`${r.stdout}${r.stderr}`.includes(CANARY), "a value leaked");

test("G1 plain loader CLI (jen-config): .env > .env.local > OS presence, unchanged", (t) => {
  const dir = makeTempDir("golden-g1-");
  if (insideRepo(dir)) return t.skip("os.tmpdir() is inside a git repository on this machine");
  writeFileSync(join(dir, ".env"), `OPENAI_API_KEY=${CANARY}\nTELEGRAM_BOT_TOKEN=${CANARY}\n`);
  writeFileSync(join(dir, ".env.local"), `GEMINI_API_KEY=${CANARY}\n`);
  const r = node([join(SCRIPTS, "jen-config.mjs")], {
    cwd: dir,
    env: childEnv({ FIGMA_PAT: CANARY }),
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.backend, "openai");
  assert.deepEqual(out.secretsPresent, {
    runcomfy: false,
    openai: true,
    google: true,
    dashscope: false,
    figma: true,
    telegram: false,
  });
  assert.equal(r.stderr, "");
  clean(r);
});

const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnvForTests(),
  }).trim();

test("G2 worktree SessionStart path (engine-version): a linked worktree and a nested dir read the MAIN .env", () => {
  const base = makeTempDir("golden-g2-");
  const main = join(base, "main");
  mkdirSync(main);
  g(main, "init", "-q", "-b", "main");
  g(main, "config", "user.email", "t@example.com");
  g(main, "config", "user.name", "T");
  g(main, "config", "commit.gpgsign", "false");
  writeFileSync(join(main, "a.txt"), "a\n");
  g(main, "add", "a.txt");
  g(main, "commit", "-q", "-m", "a");
  const wt = join(base, "wt");
  g(main, "worktree", "add", "-q", wt, "-b", "wt");
  mkdirSync(join(wt, "nested"));
  const bin = join(base, "bin", "Godot_v4.6.2-stable_fake.exe");
  mkdirSync(dirname(bin));
  writeFileSync(bin, ""); // never executes: the version comes from the file name
  writeFileSync(join(main, ".env"), `GODOT_BIN=${bin}\n`);
  for (const cwd of [wt, join(wt, "nested")]) {
    const r = node([join(SCRIPTS, "engine-version.mjs")], { cwd });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `[engine-version] active: 4.6 (templates dir: 4.6.2.stable) — ${bin}\n`);
  }
});

test("G3 child-spawning launcher (mcp-env-launch): mapped var reaches the server; missing warns by name", () => {
  const root = makeTempDir("golden-g3-");
  const lib = new URL("./mcp-env-launch.mjs", import.meta.url).href;
  const launch = (rootDir) =>
    node(
      [
        "--input-type=module",
        "-e",
        `import { launch } from ${JSON.stringify(lib)};
launch({ argv: ["--map", "FIGMA_API_KEY=FIGMA_PAT", "--", process.execPath, "-e", "process.stdout.write(String(!!process.env.FIGMA_API_KEY))"], root: ${JSON.stringify(rootDir)} });`,
      ],
      { cwd: rootDir },
    );
  writeFileSync(join(root, ".env"), `FIGMA_PAT=${CANARY}\n`);
  const on = launch(root);
  assert.equal(on.stdout, "true");
  assert.equal(on.status, 0, on.stderr);
  clean(on);
  const empty = makeTempDir("golden-g3-");
  const off = launch(empty);
  assert.equal(off.stdout, "false");
  assert.match(off.stderr, /FIGMA_PAT is not set/);
});

// D3: a Group-6 CLI now reads .env AND the publisher file. PLAYDREAMS_MCP_TOKEN (the one PD key) is
// a PUBLISHER key; templates is sent only a well-formed PD key, so the canary has that shape (built
// apart, so no scanner sees a literal key). The stub answers 500 so match-template never writes its cache.
const PD_CANARY = ["pdk", "_", "C".repeat(43)].join("");
// Stub the transport in the child: a loopback HTTP server must never receive a PD key.
function matchTemplate(cwd, env = childEnv()) {
  const stub = join(cwd, "fetch.cjs");
  writeFileSync(
    stub,
    `globalThis.fetch = async (url, { headers }) => {
      const ok = url === "${PD_TEMPLATES_ORIGIN}/index.json" && headers.authorization === "Bearer ${PD_CANARY}";
      require("node:fs").appendFileSync("seen.jsonl", JSON.stringify(ok) + "\\n");
      return { ok: false, status: 500 };
    };`,
  );
  const r = node(
    [
      "--require",
      stub,
      join(SCRIPTS, "match-template.mjs"),
      "--json",
      "--engine",
      "godot",
      "puzzle",
    ],
    { cwd, env },
  );
  assert.equal(r.status, 0, r.stderr);
  const seen = readFileSync(join(cwd, "seen.jsonl"), "utf8").trim().split("\n");
  assert.deepEqual(
    seen.map((line) => JSON.parse(line)),
    [true],
  );
  clean(r);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(PD_CANARY), "the key leaked");
}

test("D3: match-template sends the token from .env", () => {
  const dir = makeTempDir("golden-d3-");
  writeFileSync(
    join(dir, ".env"),
    `PLAYDREAMS_TEMPLATES_URL=${PD_TEMPLATES_ORIGIN}\nPLAYDREAMS_MCP_TOKEN=${PD_CANARY}\n`,
  );
  matchTemplate(dir);
});

test("D3: match-template sends the token from the PUBLISHER file", () => {
  const base = makeTempDir("golden-d3p-");
  const home = join(base, "home");
  const studio = join(base, "studio");
  const game = join(base, "game");
  for (const d of [home, studio, game]) mkdirSync(d);
  writeFileSync(join(studio, ".env.publisher"), `PLAYDREAMS_MCP_TOKEN=${PD_CANARY}\n`, {
    mode: 0o600,
  });
  writeFileSync(
    join(game, ".env"),
    `PUBLISHER_ENV_FILE=${join(studio, ".env.publisher")}\nPLAYDREAMS_TEMPLATES_URL=${PD_TEMPLATES_ORIGIN}\n`,
  );
  // The temp dir sits under the real home on Windows; point every home/config root at `home`
  // (plan correction C6). os.homedir() reads USERPROFILE (Windows) and HOME (POSIX).
  const env = childEnv({
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home,
  });
  matchTemplate(game, env);
});
