import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { childEnv, execFile, scrubNames, spawnCmdDetached, spawnSync } from "./env-child.mjs";
import { PUBLISHER_KEYS_MARKER } from "./env-keys.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const CANARY = "fake-canary-5c1f8e2a7b";
const BASE = {
  PATH: "/bin",
  GODOT_BIN: "/g",
  OPENAI_API_KEY: CANARY,
  APPLE_TEAM_ID: "fake-team",
  SLACK_BOT_TOKEN: CANARY,
  ASC_KEY_ID: "fake-old",
};

test("scrubs secret and publisher keys (and aliases) with NO publisher file; keeps PATH/GODOT_BIN (D4)", () => {
  const out = childEnv({ base: BASE, result: { scrub: scrubNames() } });
  assert.equal(out.PATH, "/bin");
  assert.equal(out.GODOT_BIN, "/g");
  for (const k of ["OPENAI_API_KEY", "APPLE_TEAM_ID", "SLACK_BOT_TOKEN", "ASC_KEY_ID"])
    assert.equal(out[k], undefined, k);
  assert.ok(!JSON.stringify(out).includes(CANARY));
});

test("keep accepts exact names, PREFIX_* globs and *", () => {
  assert.equal(childEnv({ base: BASE, keep: ["APPLE_TEAM_ID"] }).APPLE_TEAM_ID, "fake-team");
  const g = childEnv({ base: { ...BASE, APPLE_ASC_KEY_ID: "k" }, keep: ["APPLE_*"] });
  assert.equal(g.APPLE_ASC_KEY_ID, "k");
  assert.equal(g.OPENAI_API_KEY, undefined);
  assert.equal(childEnv({ base: BASE, keep: ["*"] }).OPENAI_API_KEY, CANARY);
});

test("extra cannot restore a scrubbed key (merge first, scrub last)", () => {
  const out = childEnv({
    base: { PATH: "/bin" },
    extra: { OPENAI_API_KEY: CANARY, PLAYDREAMS_NO_HMR: "1" },
  });
  assert.equal(out.OPENAI_API_KEY, undefined);
  assert.equal(out.PLAYDREAMS_NO_HMR, "1");
});

test("legacyNames back-fills deprecated names only for KEPT canonical keys", () => {
  const base = { APPLE_ASC_KEY_ID: "k", OPENAI_API_KEY: CANARY };
  const out = childEnv({ base, keep: ["APPLE_ASC_*"], legacyNames: true });
  assert.equal(out.ASC_KEY_ID, "k");
  assert.equal(out.RUNCOMFY_API_KEY, undefined);
});

test("a name the publisher file declares (unclassified) is scrubbed through result.scrub", () => {
  const result = { scrub: new Set([...scrubNames(), "STUDIO_ONLY_THING"]) };
  assert.equal(
    childEnv({ base: { STUDIO_ONLY_THING: CANARY }, result }).STUDIO_ONLY_THING,
    undefined,
  );
});

test("no module-global scrub state: env-child exports no setter", async () => {
  const mod = await import("./env-child.mjs");
  assert.equal(mod.setLastScrub, undefined);
});

test("fail closed: with NO scrub set passed, names the env's publisher-keys marker lists are scrubbed", () => {
  const base = {
    PATH: "/bin",
    NEW_VENDOR_TOKEN: CANARY,
    [PUBLISHER_KEYS_MARKER]: "NEW_VENDOR_TOKEN",
  };
  const out = childEnv({ base });
  assert.equal(out.NEW_VENDOR_TOKEN, undefined);
  assert.equal(out.PATH, "/bin");
  assert.equal(childEnv({ base, keep: ["NEW_VENDOR_TOKEN"] }).NEW_VENDOR_TOKEN, CANARY);
});

test("an explicit `scrub` option on the spawn wrappers reaches the child", () => {
  const env = spawnEnvForTests({ ...process.env, NEW_VENDOR_TOKEN: CANARY });
  const code = "process.stdout.write(String(!!process.env.NEW_VENDOR_TOKEN))";
  const r = spawnSync(process.execPath, ["-e", code], {
    env,
    encoding: "utf8",
    scrub: new Set(["NEW_VENDOR_TOKEN"]),
  });
  assert.equal(r.stdout, "false");
});

test("Windows: scrubbing ignores name case", { skip: process.platform !== "win32" }, () => {
  assert.equal(childEnv({ base: { openai_api_key: CANARY } }).openai_api_key, undefined);
});

const probe =
  "process.stdout.write(JSON.stringify({o: !!process.env.OPENAI_API_KEY, p: !!process.env.PATH}))";

test("spawnSync wrapper: the child never sees a scrubbed key; keepEnv lets one through", () => {
  const env = spawnEnvForTests({ ...process.env, OPENAI_API_KEY: CANARY });
  const a = spawnSync(process.execPath, ["-e", probe], { env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(a.stdout), { o: false, p: true });
  const b = spawnSync(process.execPath, ["-e", probe], {
    env,
    encoding: "utf8",
    keepEnv: ["OPENAI_API_KEY"],
  });
  assert.deepEqual(JSON.parse(b.stdout), { o: true, p: true });
});

test("harnessChild passes the env through for node, and throws for anything else", () => {
  const env = spawnEnvForTests({ ...process.env, OPENAI_API_KEY: CANARY });
  const r = spawnSync(process.execPath, ["-e", probe], {
    env,
    encoding: "utf8",
    harnessChild: true,
  });
  assert.equal(JSON.parse(r.stdout).o, true);
  assert.throws(() => spawnSync("git", ["--version"], { harnessChild: true }), TypeError);
});

test("execFile keeps its promisify form ({stdout, stderr})", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    "-e",
    "process.stdout.write('ok')",
  ]);
  assert.equal(stdout, "ok");
});

test("spawnCmdDetached runs the command with its cwd and a scrubbed env", async () => {
  const dir = makeTempDir("ecd-");
  try {
    const out = path.join(dir, "probe.json");
    const env = spawnEnvForTests({ ...process.env, OPENAI_API_KEY: CANARY, KEEP_ME: "1" });
    const code = `require('fs').writeFileSync('probe.json',JSON.stringify({o:!!process.env.OPENAI_API_KEY,k:process.env.KEEP_ME}))`;
    const child = spawnCmdDetached("node", ["-e", code], { cwd: dir, env, stdio: "ignore" });
    child.unref();
    assert.ok(child.pid > 0);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !existsSync(out)) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), { o: false, k: "1" });
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* best effort */
    }
  }
});

test("spawnCmdDetached fails as ENOENT for a command not on PATH", () => {
  assert.throws(() => spawnCmdDetached("no-such-cmd-5c1f8e", []), { code: "ENOENT" });
});

test("git's safe folders reach a child the way git reads them", {
  skip: process.platform !== "win32",
}, () => {
  const base = {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: "C:\\games\\mine",
    GIT_CONFIG_KEY_1: "core.editor",
    GIT_CONFIG_VALUE_1: "C:\\tools\\edit.exe",
  };
  const out = childEnv({ base });
  assert.equal(out.GIT_CONFIG_VALUE_0, "C:/games/mine");
  assert.equal(out.GIT_CONFIG_VALUE_1, "C:\\tools\\edit.exe");
  assert.equal(base.GIT_CONFIG_VALUE_0, "C:\\games\\mine", "the caller's own stays as it was");
});

test("a server started below PowerShell does not keep PowerShell's output open", {
  skip: process.platform !== "win32",
}, () => {
  const dir = makeTempDir("apart it's a ");
  const lib = JSON.stringify(new URL("./env-child.mjs", import.meta.url).href);
  const server =
    "console.log(process.cwd());console.log('key',process.env.OPENAI_API_KEY);setTimeout(()=>{},60000)";
  writeFileSync(path.join(dir, "server.js"), server);
  writeFileSync(
    path.join(dir, "start.mjs"),
    `import { spawnCmdApart } from ${lib};
const c = spawnCmdApart("node", ["server.js"], { cwd: process.cwd(), logPath: "log.txt", env: process.env });
for (let i = 0; i < 100 && !(await import("node:fs")).readFileSync("log.txt", { flag: "a+" }).includes("key"); i++)
  await new Promise((r) => setTimeout(r, 100));
console.log(c.pid, c.exitCode);`,
  );
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", "node start.mjs"], {
    cwd: dir,
    env: { ...process.env, OPENAI_API_KEY: CANARY },
    encoding: "utf8",
    timeout: 40_000,
  });
  const [pid, exit] = r.stdout.trim().split(" ");
  try {
    assert.equal(r.error, undefined, "the command came back while the server runs");
    assert.equal(exit, "null", r.stderr);
    const log = readFileSync(path.join(dir, "log.txt"), "utf8");
    assert.ok(log.includes(path.basename(dir)), log);
    assert.ok(!log.includes(CANARY));
  } finally {
    spawnSync("taskkill", ["/PID", pid, "/T", "/F"]);
  }
});
