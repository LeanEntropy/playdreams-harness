import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { missingWarning, parseArgs, readDotEnv, resolveMappings } from "./mcp-env-launch.mjs";

const HERE = nodePath.dirname(fileURLToPath(import.meta.url));
const LAUNCHER = nodePath.join(HERE, "mcp-env-launch.mjs");
// A generated driver imports the launcher by absolute path — which on Windows MUST be a file:// URL
// ("C:/..." parses as protocol 'c:' → ERR_UNSUPPORTED_ESM_URL_SCHEME).
const LAUNCHER_URL = JSON.stringify(pathToFileURL(LAUNCHER).href);

test("parseArgs splits --map pairs from the command after --", () => {
  const out = parseArgs(["--map", "FIGMA_API_KEY=FIGMA_PAT", "--", "node", "server.js", "--stdio"]);
  assert.deepEqual(out.maps, [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }]);
  assert.equal(out.command, "node");
  assert.deepEqual(out.args, ["server.js", "--stdio"]);
});

test("parseArgs rejects a malformed invocation rather than launching a half-configured server", () => {
  assert.throws(() => parseArgs(["--map", "NOEQUALS", "--", "node"]), /DEST=SRC/);
  assert.throws(() => parseArgs(["--map", "=SRC", "--", "node"]), /DEST=SRC/);
  assert.throws(() => parseArgs(["--map", "DEST=", "--", "node"]), /DEST=SRC/);
  assert.throws(() => parseArgs(["--map", "A=B", "--"]), /no command to launch/);
  assert.throws(() => parseArgs(["--oops", "x", "--", "node"]), /unexpected argument/);
});

// THE precedence rule: the project's LOCAL `.env` WINS over a global OS env var (the in-BOTH case).
test("resolveMappings: .env wins over OS env (a per-project value overrides a global OS var)", () => {
  const { env, missing } = resolveMappings(
    [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }],
    { FIGMA_PAT: "from-os" },
    { FIGMA_PAT: "from-dotenv" },
  );
  assert.deepEqual(env, { FIGMA_API_KEY: "from-dotenv" });
  assert.deepEqual(missing, []);
});

test("resolveMappings: .env fills the var in when the OS env has none", () => {
  const { env, missing } = resolveMappings(
    [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }],
    {},
    { FIGMA_PAT: "from-dotenv" },
  );
  assert.deepEqual(env, { FIGMA_API_KEY: "from-dotenv" });
  assert.deepEqual(missing, []);
});

test("resolveMappings: with src set nowhere, an OS-set DEST is left for the server to read", () => {
  // Branch 3: neither .env[src] nor osEnv[src] is set, but the DEST itself is exported in the OS
  // env — leave it (the server reads it directly), don't re-inject, don't report it missing.
  const { env, missing } = resolveMappings(
    [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }],
    { FIGMA_API_KEY: "caller-set-it-directly" },
    {},
  );
  assert.deepEqual(env, {}, "no injection — the server reads the OS-set DEST itself");
  assert.deepEqual(missing, [], "an OS-set DEST is not missing");
});

test("resolveMappings: .env[src] overrides even an OS-set DEST (local .env wins, fully)", () => {
  const { env } = resolveMappings(
    [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }],
    { FIGMA_API_KEY: "caller-set-it-directly" },
    { FIGMA_PAT: "from-dotenv" },
  );
  assert.deepEqual(env, { FIGMA_API_KEY: "from-dotenv" });
});

test("resolveMappings: empty string counts as MISSING, not as a value", () => {
  // An empty PAT is not a value — it is the silent no-op this whole shim exists to eradicate.
  // An OS var set to "" must therefore NOT shadow a real value sitting in .env.
  const { env, missing } = resolveMappings(
    [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }],
    { FIGMA_PAT: "" },
    { FIGMA_PAT: "from-dotenv" },
  );
  assert.deepEqual(env, { FIGMA_API_KEY: "from-dotenv" });
  assert.deepEqual(missing, []);
  // ...and with nothing anywhere, it is reported missing rather than injected as "".
  const bare = resolveMappings(
    [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }],
    { FIGMA_PAT: "" },
    {},
  );
  assert.deepEqual(bare.env, {});
  assert.deepEqual(bare.missing, [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }]);
});

test("resolveMappings: a var missing from BOTH sources is reported, never invented", () => {
  const { env, missing } = resolveMappings(
    [
      { dest: "FIGMA_API_KEY", src: "FIGMA_PAT" },
      { dest: "GODOT_PATH", src: "GODOT_BIN" },
    ],
    { GODOT_BIN: "C:/Godot/godot.exe" },
    {},
  );
  assert.deepEqual(env, { GODOT_PATH: "C:/Godot/godot.exe" });
  assert.deepEqual(missing, [{ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }]);
});

test("missingWarning names the var and where to set it, and never carries a value", () => {
  const w = missingWarning({ dest: "FIGMA_API_KEY", src: "FIGMA_PAT" }, "/proj");
  assert.match(w, /FIGMA_PAT is not set — add it to /);
  assert.doesNotMatch(w, /PUBLISHER key/, "no publisher file declared: never pushed toward one");
  assert.match(w, /\.env/);
  assert.match(w, /fail to start/i, "silent death is the failure mode being eradicated");
});

test("readDotEnv returns FILE-layer values only (project + publisher), never OS values", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const root = makeTempDir("mcp-dotenv-");
  writeFileSync(join(root, ".env"), "FIGMA_PAT=from-file\n");
  writeFileSync(join(root, ".env.local"), "GODOT_BIN=/g\n");
  const saved = process.env.ONLY_IN_OS;
  process.env.ONLY_IN_OS = "x";
  try {
    const out = readDotEnv(root);
    assert.equal(out.FIGMA_PAT, "from-file");
    assert.equal(out.GODOT_BIN, "/g");
    assert.equal(out.ONLY_IN_OS, undefined);
  } finally {
    if (saved === undefined) delete process.env.ONLY_IN_OS;
    else process.env.ONLY_IN_OS = saved;
  }
});

// ---- end-to-end: the shim in the real stdio path -------------------------------------------

// A stand-in "MCP server": echoes the injected var to stdout so we can assert it arrived.
function withFixture(fn) {
  const dir = makeTempDir("mcp-env-");
  try {
    writeFileSync(
      nodePath.join(dir, "server.mjs"),
      'process.stdout.write(process.env.FIGMA_API_KEY ?? "<unset>");\nprocess.exit(Number(process.env.EXIT_WITH ?? 0));\n',
    );
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The launcher's CLI resolves the harness root from its own location, so exercise `launch()` with an
// injected root instead — same code path, fixture-controlled .env.
test("end-to-end: child receives the .env value; stdout carries ONLY the child's bytes", () => {
  withFixture((dir) => {
    writeFileSync(nodePath.join(dir, ".env"), "FIGMA_PAT=dotenv-value-123\n");
    const driver = nodePath.join(dir, "drive.mjs");
    writeFileSync(
      driver,
      `import { launch } from ${LAUNCHER_URL};\n` +
        `launch({ argv: ["--map", "FIGMA_API_KEY=FIGMA_PAT", "--", process.execPath, "server.mjs"], root: ${JSON.stringify(dir)}, osEnv: { ...process.env, FIGMA_PAT: undefined } });\n`,
    );
    const r = spawnSync(process.execPath, [driver], {
      windowsHide: true,
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(r.stdout, "dotenv-value-123", "child got the .env value AND stdout is byte-clean");
    assert.equal(r.status, 0);
  });
});

test("end-to-end: a missing var warns on STDERR only — stdout stays byte-clean", () => {
  withFixture((dir) => {
    writeFileSync(nodePath.join(dir, ".env"), "# no FIGMA_PAT here\n");
    const driver = nodePath.join(dir, "drive.mjs");
    writeFileSync(
      driver,
      `import { launch } from ${LAUNCHER_URL};\n` +
        `launch({ argv: ["--map", "FIGMA_API_KEY=FIGMA_PAT", "--", process.execPath, "server.mjs"], root: ${JSON.stringify(dir)}, osEnv: { PATH: process.env.PATH } });\n`,
    );
    const r = spawnSync(process.execPath, [driver], {
      windowsHide: true,
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(
      r.stdout,
      "<unset>",
      "not one diagnostic byte on stdout — JSON-RPC is uncorrupted",
    );
    assert.match(r.stderr, /FIGMA_PAT is not set/);
    assert.match(r.stderr, /\.env/);
  });
});

test("end-to-end: the child's exit code propagates (a dead server is not reported as healthy)", () => {
  withFixture((dir) => {
    const driver = nodePath.join(dir, "drive.mjs");
    writeFileSync(
      driver,
      `import { launch } from ${LAUNCHER_URL};\n` +
        `launch({ argv: ["--", process.execPath, "server.mjs"], root: ${JSON.stringify(dir)}, osEnv: { ...process.env, EXIT_WITH: "3" } });\n`,
    );
    const r = spawnSync(process.execPath, [driver], {
      windowsHide: true,
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(r.status, 3, "exit code must survive the shim");
  });
});

test("a missing publisher file: one stderr line, exit 1, EMPTY stdout, no server spawned", async () => {
  const { spawnEnvForTests } = await import("./lib/test-tmp.mjs");
  const root = makeTempDir("mcp-launch-pub-");
  const nowhere =
    process.platform === "win32"
      ? "C:\\projects\\pd-nowhere-studio-7f3a\\.env.publisher"
      : "/srv/pd-nowhere-studio-7f3a/.env.publisher";
  writeFileSync(nodePath.join(root, ".env"), `PUBLISHER_ENV_FILE=${nowhere}\n`);
  const code = `import { runLauncher } from ${LAUNCHER_URL};
runLauncher({ root: ${JSON.stringify(root)}, argv: ["--map", "A=B", "--", process.execPath, "-e", "process.stdout.write('SERVER-RAN')"] });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trim().split("\n").length, 1);
  // Keys plan G5: the line names the file by role, never by path.
  assert.match(r.stderr, /publisher file \(PUBLISHER_ENV_FILE\) does not exist/);
  assert.doesNotMatch(r.stderr, /pd-nowhere-studio-7f3a/);
});

test("the launched server loses unrelated secrets and gets its mapped DEST", async () => {
  const { spawnEnvForTests } = await import("./lib/test-tmp.mjs");
  const root = makeTempDir("mcp-launch-env-");
  writeFileSync(nodePath.join(root, ".env"), "FIGMA_PAT=fake-pat-value\n");
  const probe =
    "process.stdout.write(JSON.stringify({dest: !!process.env.FIGMA_API_KEY, other: !!process.env.OPENAI_API_KEY}))";
  const code = `import { runLauncher } from ${LAUNCHER_URL};
runLauncher({ root: ${JSON.stringify(root)}, argv: ["--map", "FIGMA_API_KEY=FIGMA_PAT", "--", process.execPath, "-e", ${JSON.stringify(probe)}] });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests({
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      OPENAI_API_KEY: "fake-os-key",
    }),
  });
  assert.deepEqual(JSON.parse(r.stdout), { dest: true, other: false });
});
