import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const CLI = fileURLToPath(new URL("./env-run.mjs", import.meta.url));
const CANARY = "fake-canary-e5a3c8";
const probe = (k) => `process.stdout.write(String(!!process.env.${k}))`;

function fixture() {
  const base = makeTempDir("env-run-");
  const home = join(base, "home");
  const studio = join(base, "studio");
  const game = join(base, "game");
  for (const d of [home, studio, game]) mkdirSync(d);
  writeFileSync(
    join(studio, ".env.publisher"),
    `OPENAI_API_KEY=${CANARY}\nSTUDIO_CUSTOM_TOKEN=${CANARY}-custom\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(game, ".env"), `PUBLISHER_ENV_FILE=${join(studio, ".env.publisher")}\n`);
  // os.tmpdir() is under the real home on Windows: every home/config root points at `home` (C6).
  const env = (extra = {}) =>
    spawnEnvForTests({
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      XDG_CONFIG_HOME: home,
      ...extra,
    });
  return { game, studio, env };
}
const run = (args, env) =>
  spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, encoding: "utf8", env });

test("default: a key only in the publisher file reaches the command", () => {
  const { game, env } = fixture();
  const r = run(["--root", game, "--", process.execPath, "-e", probe("OPENAI_API_KEY")], env());
  assert.equal(r.stdout, "true");
  assert.equal(r.status, 0);
});

test("--only: an unlisted secret is removed, EVEN when the parent OS env holds it", () => {
  const { game, env } = fixture();
  const r = run(
    ["--root", game, "--only", "FIGMA_PAT", "--", process.execPath, "-e", probe("OPENAI_API_KEY")],
    env({ OPENAI_API_KEY: "fake-parent-os" }),
  );
  assert.equal(r.stdout, "false");
  const k = run(
    [
      "--root",
      game,
      "--only",
      "OPENAI_API_KEY",
      "--",
      process.execPath,
      "-e",
      probe("OPENAI_API_KEY"),
    ],
    env(),
  );
  assert.equal(k.stdout, "true");
});

test("--only: an unregistered name the publisher file declares is removed too", () => {
  const { game, env } = fixture();
  const r = run(
    [
      "--root",
      game,
      "--only",
      "FIGMA_PAT",
      "--",
      process.execPath,
      "-e",
      probe("STUDIO_CUSTOM_TOKEN"),
    ],
    env(),
  );
  assert.equal(r.stdout, "false");
});

test("--web: nothing secret passes", () => {
  const { game, env } = fixture();
  const r = run(
    ["--root", game, "--web", "--", process.execPath, "-e", probe("OPENAI_API_KEY")],
    env(),
  );
  assert.equal(r.stdout, "false");
});

// A .cmd shim that forwards %* to node, exactly like npm's cmd-shim (npm.cmd, claude.cmd).
function cmdShim(dir) {
  const js = join(dir, "argv.js");
  writeFileSync(js, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
  writeFileSync(join(dir, "pdargv.cmd"), `@"${process.execPath}" "${js}" %*\r\n`);
}
const INJECTIONS = (marker) => [
  `x" & echo pwned> "${marker}" & rem "`,
  `a & echo pwned> "${marker}"`,
  `| echo pwned> "${marker}"`,
  "%OPENAI_API_KEY%",
  "!OPENAI_API_KEY!",
  "^caret ^^ ( ) < > , ; = *?",
  'back\\slash\\" q',
  "trail\\",
  "",
  "two  spaces",
];

test("Windows .cmd shim: injection strings and %VAR% reach the child VERBATIM, nothing executes, nothing expands", {
  skip: process.platform !== "win32",
}, async () => {
  const { existsSync } = await import("node:fs");
  const { game, studio, env } = fixture();
  const bin = join(studio, "bin");
  mkdirSync(bin);
  cmdShim(bin);
  const marker = join(studio, "pwned.txt");
  const args = INJECTIONS(marker);
  const e = env({ PATH: `${bin};${process.env.PATH}` });
  const r = run(["--root", game, "--", "pdargv", ...args], e);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(marker), false, "an injected command ran");
  assert.deepEqual(JSON.parse(r.stdout), args);
  assert.ok(!r.stdout.includes(CANARY), "%OPENAI_API_KEY% expanded to the secret");
});

test("Windows: lookup NEVER reaches the cwd — PATH=., PATH=tools, .\\evil and subdir\\evil do not run a local shim", {
  skip: process.platform !== "win32",
}, async () => {
  const { existsSync, rmSync } = await import("node:fs");
  const { game, studio, env } = fixture();
  const tools = join(studio, "tools");
  mkdirSync(tools);
  const marker = join(studio, "hijacked.txt");
  const shim = `@echo hijacked> "${marker}"\r\n`;
  writeFileSync(join(studio, "evil.cmd"), shim);
  writeFileSync(join(tools, "evil.cmd"), shim);
  const sys = `${process.env.SystemRoot}\\System32`;
  for (const [path, cmd] of [
    [`.;${sys}`, "evil"],
    [`;${sys}`, "evil"],
    [`tools;${sys}`, "evil"],
    [sys, ".\\evil"],
    [sys, "tools\\evil"],
    [sys, "tools/evil.cmd"],
  ]) {
    const r = spawnSync(process.execPath, [CLI, "--root", game, "--", cmd], {
      windowsHide: true,
      encoding: "utf8",
      env: env({ PATH: path }),
      cwd: studio,
    });
    assert.equal(existsSync(marker), false, `PATH=${path} ${cmd} ran a cwd-local shim`);
    assert.notEqual(r.status, 0, `PATH=${path} ${cmd}`);
    rmSync(marker, { force: true });
  }
  // the same shim on an ABSOLUTE PATH entry outside the cwd still runs
  spawnSync(process.execPath, [CLI, "--root", game, "--", "evil"], {
    windowsHide: true,
    env: env({ PATH: `${tools};${sys}` }),
    cwd: game,
  });
  assert.equal(existsSync(marker), true);
});

test("Windows: an ABSOLUTE PATH dir that is a junction into the cwd does not run the checkout's shim", {
  skip: process.platform !== "win32",
}, async () => {
  const { existsSync, symlinkSync } = await import("node:fs");
  const { game, studio, env } = fixture();
  const checkout = join(studio, "checkout");
  mkdirSync(checkout);
  const marker = join(studio, "junction-hijack.txt");
  writeFileSync(join(checkout, "evil.cmd"), `@echo hijacked> "${marker}"\r\n`);
  const trusted = join(studio, "trusted-bin");
  try {
    symlinkSync(checkout, trusted, "junction"); // what `mklink /J` creates; no admin needed
  } catch (e) {
    return assert.ok(true, `junction unavailable: ${e.code}`);
  }
  const sys = `${process.env.SystemRoot}\\System32`;
  const r = spawnSync(process.execPath, [CLI, "--root", game, "--", "evil"], {
    windowsHide: true,
    encoding: "utf8",
    env: env({ PATH: `${trusted};${sys}` }),
    cwd: checkout,
  });
  assert.equal(existsSync(marker), false, "a junctioned PATH dir resolved into the cwd");
  assert.notEqual(r.status, 0);
});

test("POSIX: an absolute PATH dir that is a symlink into the cwd is refused", {
  skip:
    process.platform === "win32" &&
    "POSIX symlink semantics (Windows covered by the junction test)",
}, async () => {
  const { chmodSync, symlinkSync } = await import("node:fs");
  const { resolvePosixCommand } = await import("./lib/win-cmd.mjs");
  const { studio } = fixture();
  const checkout = join(studio, "checkout");
  mkdirSync(checkout);
  writeFileSync(join(checkout, "evil"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(checkout, "evil"), 0o755);
  symlinkSync(checkout, join(studio, "trusted-bin"));
  const env = { PATH: `${join(studio, "trusted-bin")}:/usr/bin:/bin` };
  assert.equal(resolvePosixCommand("evil", { env, cwd: checkout }), null);
  assert.equal(
    resolvePosixCommand("evil", { env, cwd: studio + "/elsewhere-not-parent" }) !== null,
    true,
  );
});

test("Windows: an .exe on PATH runs directly (no shell) with args verbatim", {
  skip: process.platform !== "win32",
}, () => {
  const { game, env } = fixture();
  const r = run(
    [
      "--root",
      game,
      "--",
      "node",
      "-e",
      "process.stdout.write(process.argv[1])",
      "%OPENAI_API_KEY% & x",
    ],
    env(),
  );
  assert.equal(r.stdout, "%OPENAI_API_KEY% & x");
});

test("a missing publisher file: exit 3, nothing run, empty stdout, no value", () => {
  const { game, studio, env } = fixture();
  writeFileSync(
    join(game, ".env"),
    `PUBLISHER_ENV_FILE=${join(studio, "gone", ".env.publisher")}\n`,
  );
  const r = run(
    ["--root", game, "--", process.execPath, "-e", "process.stdout.write('RAN')"],
    env(),
  );
  assert.equal(r.status, 3);
  assert.equal(r.stdout, "");
  assert.ok(!r.stderr.includes(CANARY));
});
