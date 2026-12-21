// pd-key.mjs and lib/pd-key-login.mjs against the in-process mock pd-auth. Every CLI run gets a temp
// HOME/USERPROFILE, a temp PLAYDREAMS_MCP_TOKEN_FILE, a temp --root and canned ssh answers
// (PLAYDREAMS_PD_KEY_FAKE_SSH), so nothing here reads a real key, .env or SSH key, or reaches the net.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { GITHUB_URL, PD_AUTH_URL } from "./lib/pd-auth-client.mjs";
import { startMockPdAuth } from "./lib/pd-auth-mock.mjs";
import { startMockPdGdk } from "./lib/pd-gdk-mock.mjs";
import { pendingPath, readKeyFile } from "./lib/pd-key-file.mjs";
import { APPROVE_LINE, loginStart, loginWait, reconnectLine } from "./lib/pd-key-login.mjs";
import { FIX_LINES, fixLine } from "./lib/pd-key-reasons.mjs";
import { PD_GDK_ORIGIN, PD_USERS_ORIGIN } from "./lib/pd-origins.mjs";
import { routePreload } from "./lib/test-route-fetch.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { readMigrations } from "./migrations/pd-gdk.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "pd-key.mjs");
const LEGACY = "a".repeat(64);
const DOT_ENV = [".", "env"].join("");
const fakePub = () => `ssh-ed25519 ${randomBytes(51).toString("base64")}`;
const seen = [];

async function setup(users) {
  const mock = await startMockPdAuth({ users });
  mock.state.interval = 0.2;
  const home = makeTempDir("pdkey-");
  const root = join(home, "proj");
  mkdirSync(root, { recursive: true });
  const keyFile = join(home, ".playdreams", "auth", "pd-key.json");
  const env = {};
  return { mock, home, root, keyFile, env, fetchFn: mock.fetchFn, preload: mock.preload(home) };
}

// Spawns the CLI; `onLine(line)` sees each stdout line as it arrives (to approve mid-wait).
function cli(ctx, args, { fakeSsh = {}, onLine } = {}) {
  const env = spawnEnvForTests({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: ctx.home,
    USERPROFILE: ctx.home,
    PLAYDREAMS_MCP_TOKEN_FILE: ctx.keyFile,
    ...ctx.env,
    PLAYDREAMS_PD_KEY_FAKE_SSH: JSON.stringify(fakeSsh),
  });
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", ctx.preload, CLI, ...args, "--root", ctx.root],
      {
        windowsHide: true,
        env,
      },
    );
    let stdout = "";
    let stderr = "";
    let buf = "";
    child.stdout.setEncoding("utf8").on("data", (c) => {
      stdout += c;
      buf += c;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop();
      for (const l of parts) onLine?.(l);
    });
    child.stderr.setEncoding("utf8").on("data", (c) => {
      stderr += c;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      seen.push(stdout, stderr);
      if (/pdk_/.test(stdout + stderr)) return reject(new Error("an output carries a key"));
      resolve({ code, stdout, stderr, lines: stdout.split(/\r?\n/).filter(Boolean) });
    });
  });
}

// The in-process twin of the CLI's fake ssh: ssh-add lists `agent`, ssh-keygen writes a .sig.
const fakeRun = (agent) => (cmd, args) => {
  if (cmd === "ssh-add") return { status: 0, stdout: agent.join("\n"), stderr: "" };
  if (cmd === "ssh-keygen") {
    writeFileSync(`${args.at(-1)}.sig`, "SIG");
    return { status: 0, stdout: "", stderr: "" };
  }
  // The key file's ACL step (a failed icacls now refuses the write): faked as done.
  if (cmd === "icacls") return { status: 0, stdout: "", stderr: "" };
  return { status: null, stdout: "", stderr: "", error: new Error("ENOENT") };
};

// Signs alice in by SSH `n` times in-process (into a scratch key file); returns her key.
async function signedInKey(ctx, pub, n = 1) {
  const keyFile = join(makeTempDir("pdkey-scratch-"), "pd-key.json");
  for (let i = 0; i < n; i++) {
    const r = await loginStart({
      login: "alice",
      env: ctx.env,
      fetchFn: ctx.fetchFn,
      run: fakeRun([pub]),
      keyFile,
    });
    assert.equal(r.ok, true, r.reason);
  }
  return ctx.mock.state.keyOf("alice");
}
const putEnv = (ctx, value) =>
  writeFileSync(join(ctx.root, DOT_ENV), `PLAYDREAMS_MCP_TOKEN=${value}\n`);
const call = (ctx, path, key, method = "GET") =>
  fetch(`${ctx.mock.url}${path}`, { method, headers: { authorization: `Bearer ${key}` } });
const whoami = async (ctx, key) => {
  const r = await call(ctx, "/v1/whoami", key);
  return { status: r.status, body: await r.json() };
};

// One case: its own mock (alice, with an SSH key on GitHub when `withKey`) and temp dirs.
const it = (name, withKey, fn) =>
  test(name, async () => {
    const pub = fakePub();
    const ctx = await setup({ alice: { id: 1, keys: withKey ? [pub] : [] } });
    try {
      await fn(ctx, pub);
    } finally {
      await ctx.mock.close();
    }
  });

// Each case owns its mock and temp dirs, so they run side by side (a node start costs ~1 s here).
describe("pd-key", { concurrency: 4 }, () => {
  it("login falls through from SSH to device flow and says why", false, async (ctx) => {
    const r = await cli(ctx, ["login", "--github", "alice"], {
      onLine: (l) => l.startsWith("[pd-key] pending:") && ctx.mock.state.approve("alice"),
    });
    assert.equal(r.stderr.split(/\r?\n/).filter((l) => l.startsWith("[pd-key] note:")).length, 1);
    const pending = `[pd-key] pending: ${APPROVE_LINE} https://github.com/login/device MOCK-1000`;
    assert.equal(r.lines[0], pending);
    assert.match(r.lines[1], /^\[pd-key\] ok: signed in as alice \(key [0-9a-f]{8}, via device\)$/);
    // no direct HTTP PD entry in this project: the unified server picks the key up itself
    assert.ok(!r.lines.includes(reconnectLine(ctx.root)));
    assert.equal(r.code, 0);
    // the key file is written atomically: no temp file left beside it
    const temps = readdirSync(dirname(ctx.keyFile)).filter((n) => n.endsWith(".tmp"));
    assert.deepEqual(temps, []);
    assert.equal(readKeyFile(ctx.keyFile).key_id, ctx.mock.state.keyOf("alice").key_id);
  });

  it(
    "--start returns pending at once and --wait finishes in a fresh process",
    false,
    async (ctx) => {
      const s = await cli(ctx, ["login", "--github", "alice", "--start"]);
      assert.equal(s.code, 3);
      assert.match(s.lines[0], /^\[pd-key\] pending: /);
      const pf = pendingPath(ctx.keyFile);
      assert.ok(existsSync(pf));
      if (process.platform !== "win32") assert.equal(statSync(pf).mode & 0o777, 0o600);
      ctx.mock.state.approve("alice");
      const w = await cli(ctx, ["login", "--wait"]);
      assert.equal(w.code, 0, w.stdout);
      assert.match(w.lines[0], /^\[pd-key\] ok: signed in as alice/);
      assert.ok(!existsSync(pf));
    },
  );

  it("--wait honours slow_down", false, async (ctx) => {
    let t = 0;
    ctx.mock.state.now = () => t;
    ctx.mock.state.interval = 5;
    const sleeps = [];
    const sleep = async (ms) => {
      sleeps.push(ms);
      t += ms;
    };
    const { env, keyFile } = ctx;
    const s = await loginStart({
      login: "alice",
      env,
      fetchFn: ctx.fetchFn,
      run: fakeRun([]),
      keyFile,
    });
    assert.equal(s.reason, "pending");
    ctx.mock.state.pollQueue.push("slow_down");
    ctx.mock.state.approve("alice");
    const r = await loginWait({ env: ctx.env, fetchFn: ctx.fetchFn, keyFile: ctx.keyFile, sleep });
    assert.equal(r.ok, true, r.reason);
    assert.ok(sleeps[0] >= 5000, `first poll after the interval (${sleeps})`);
    assert.ok(sleeps[1] >= 10000, `slow_down adds 5 s (${sleeps})`);
    const polls = ctx.mock.requests.filter((q) => q.path === "/v1/login/poll");
    assert.equal(polls.filter((q) => q.status === 429).length, 1, "only the forced slow_down");
  });

  it("an expired device code ends with its fix line", false, async (ctx) => {
    assert.equal((await cli(ctx, ["login", "--github", "alice", "--start"])).code, 3);
    ctx.mock.state.pollQueue.push("expired_token");
    const w = await cli(ctx, ["login", "--wait"]);
    assert.equal(w.code, 1);
    assert.deepEqual(w.lines, [
      "[pd-key] device-code-expired",
      "Fix: Code expired. Re-run: pd-key.mjs login --github alice --start",
    ]);
  });

  it("a lost response is recovered by signing in again", true, async (ctx, pub) => {
    ctx.mock.state.dropOk = 1;
    const first = await cli(ctx, ["login", "--github", "alice"], { fakeSsh: { agent: [pub] } });
    assert.equal(first.code, 1);
    const issued = ctx.mock.state.keyOf("alice").key_id;
    const again = await cli(ctx, ["login", "--github", "alice"], { fakeSsh: { agent: [pub] } });
    assert.equal(again.code, 0, again.stdout);
    assert.equal(again.lines[0], `[pd-key] ok: signed in as alice (key ${issued}, via ssh)`);
  });

  it("missing --github is a usage error", false, async (ctx) => {
    const r = await cli(ctx, ["login"]);
    assert.equal(r.code, 2);
    assert.ok(r.lines.includes("Fix: Add --github <your-github-username>"));
  });

  it(
    "status shows the source and the last three sign-ins, never the value",
    true,
    async (ctx, pub) => {
      putEnv(ctx, (await signedInKey(ctx, pub, 4)).key);
      const r = await cli(ctx, ["status"]);
      assert.equal(r.code, 0, r.stdout);
      assert.match(r.lines[0], /^\[pd-key\] ok: alice key [0-9a-f]{8} from \.env, 0\/3000 today; /);
      assert.equal((r.lines[0].match(/ssh \S+ ZZ AS64496/g) ?? []).length, 3);
    },
  );

  it("status names a rejected key", true, async (ctx, pub) => {
    const { key } = await signedInKey(ctx, pub);
    putEnv(ctx, key);
    await call(ctx, "/v1/rotate", key, "POST");
    const r = await cli(ctx, ["status"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ["[pd-key] rotated", `Fix: ${fixLine("rotated")}`]);
  });

  it("ensure copies a .env key to the user file after whoami, silently", true, async (ctx, pub) => {
    const { key, key_id } = await signedInKey(ctx, pub);
    putEnv(ctx, key);
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual(r.lines, [`[pd-key] ok: key ${key_id} from .env`]);
    assert.equal(r.stderr, "");
    assert.equal(readKeyFile(ctx.keyFile).key, key);
  });

  it("ensure does not copy a rejected .env key", true, async (ctx, pub) => {
    putEnv(ctx, (await signedInKey(ctx, pub)).key);
    ctx.mock.state.setStatus("alice", "removed");
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ["[pd-key] revoked", `Fix: ${FIX_LINES.revoked}`]);
    assert.ok(!existsSync(ctx.keyFile));
    assert.ok(!/legacy|old asset-bank token/i.test(r.stdout + r.stderr));
  });

  it("ensure never copies an old token, and signs in past it", false, async (ctx) => {
    putEnv(ctx, LEGACY);
    const bare = await cli(ctx, ["ensure"]);
    assert.equal(bare.code, 4);
    assert.equal(readKeyFile(ctx.keyFile)?.key, undefined);
    const r = await cli(ctx, ["ensure", "--github", "alice"]);
    assert.ok([0, 3].includes(r.code), r.stdout);
    assert.ok(!/from \.env/.test(r.stdout));
    assert.notEqual(readKeyFile(ctx.keyFile)?.key, LEGACY);
    assert.ok(ctx.mock.requests.some((q) => q.path === "/v1/login/start"));
    assert.ok(!ctx.mock.requests.some((q) => JSON.stringify(q).includes(LEGACY)));
  });

  it("ensure without a key or a login asks for identity", false, async (ctx) => {
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 4);
    assert.equal(r.lines[0], "[pd-key] needs-identity");
  });

  it("ensure remembers the login it was given", false, async (ctx) => {
    ctx.mock.state.failWith = "unreachable";
    const r = await cli(ctx, ["ensure", "--github", "alice"]);
    assert.equal(r.code, 1);
    assert.equal(readKeyFile(ctx.keyFile).identity.login, "alice");
  });

  it("logout removes only the local file; rotate cuts every copy", true, async (ctx, pub) => {
    const ssh = { fakeSsh: { agent: [pub] } };
    assert.equal((await cli(ctx, ["login", "--github", "alice"], ssh)).code, 0);
    const old = readKeyFile(ctx.keyFile).key;
    const out = await cli(ctx, ["logout"]);
    assert.equal(out.code, 0);
    assert.match(out.lines[0], /^\[pd-key\] ok: removed the local key file/);
    assert.ok(!existsSync(ctx.keyFile));
    assert.equal((await whoami(ctx, old)).status, 200);
    assert.equal((await cli(ctx, ["login", "--github", "alice"], ssh)).code, 0);
    const rot = await cli(ctx, ["rotate"]);
    assert.equal(rot.code, 0, rot.stdout);
    assert.match(rot.lines[0], /^\[pd-key\] ok: rotated — new key [0-9a-f]{8} on every machine/);
    assert.ok(!rot.lines.includes(reconnectLine(ctx.root)), "a replaced key needs no reconnect");
    const w = await whoami(ctx, old);
    assert.equal(w.status, 401);
    assert.equal(w.body.reason, "rotated");
    assert.equal(readKeyFile(ctx.keyFile).key, ctx.mock.state.keyOf("alice").key);
    assert.notEqual(readKeyFile(ctx.keyFile).key, old);
  });

  it("a login refreshes the catalogue", true, async (ctx, pub) => {
    const catalogue = {
      contentVersion: "v1",
      genres: [{ id: "casual/puzzle/match-3", name: "Match-3", tags: [] }],
      ids: ["casual", "casual/puzzle", "casual/puzzle/match-3"],
    };
    const gdk = await startMockPdGdk({ catalogue });
    const cache = join(ctx.root, ".playdreams", ".cache", "pd-gdk", "catalogue.json");
    try {
      // The key goes only to the canonical pd-gdk origin from the shipped upstreams file; the
      // child's fetch routes that origin (and pd-auth's) to the mocks.
      const GDK = PD_GDK_ORIGIN;
      const up = join(ctx.root, ".playdreams", "scripts", "playdreams-mcp");
      mkdirSync(up, { recursive: true });
      const upstreams = [{ group: "gdk", server: "pd-game-design-knowledge", url: `${GDK}/mcp` }];
      writeFileSync(join(up, "hosted-upstreams.json"), JSON.stringify({ upstreams }));
      const routes = {
        [PD_AUTH_URL]: ctx.mock.url,
        [PD_USERS_ORIGIN]: ctx.mock.url,
        [GITHUB_URL]: ctx.mock.url,
        [GDK]: new URL(gdk.url).origin,
      };
      ctx.preload = routePreload(ctx.home, routes, "pd-key-gdk-route.mjs");
      const r = await cli(ctx, ["login", "--github", "alice"], { fakeSsh: { agent: [pub] } });
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.ok(existsSync(cache), "the catalogue was cached after the key was written");
      const onDisk = JSON.parse(readFileSync(cache, "utf8"));
      assert.equal(onDisk.contentVersion, "v1");
      assert.deepEqual(onDisk.ids, catalogue.ids);
      const got = gdk.requests.find((q) => q.path === "/v1/catalogue");
      assert.equal(got.headers.authorization, `Bearer ${readKeyFile(ctx.keyFile).key}`);
      // a refresh that fails never fails the login
      gdk.state.catalogue = null;
      const again = await cli(ctx, ["login", "--github", "alice"], { fakeSsh: { agent: [pub] } });
      assert.equal(again.code, 0, again.stdout + again.stderr);
      assert.ok(!again.lines.includes(reconnectLine(ctx.root)));
    } finally {
      await gdk.close();
    }
  });

  it("a successful ensure completes a pending migration", true, async (ctx, pub) => {
    const scripts = dirname(CLI);
    const contract = JSON.parse(
      readFileSync(join(scripts, "..", "mcp-contracts", "pd-gdk.tools.json"), "utf8"),
    );
    const gdk = await startMockPdGdk({ contract });
    try {
      const old = join(ctx.root, ".playdreams", "mcp-servers", "game-design-knowledge");
      mkdirSync(old, { recursive: true });
      writeFileSync(join(old, "server.ts"), "// the old server\n");
      const state = join(ctx.root, ".playdreams", "var", "state", "migrations.json");
      mkdirSync(dirname(state), { recursive: true });
      writeFileSync(state, JSON.stringify({ pdGdk: "pending" }));
      // The probe's entry is the shipped upstream (playdreams-mcp/hosted-upstreams.json).
      const up = join(ctx.root, ".playdreams", "scripts", "playdreams-mcp");
      mkdirSync(up, { recursive: true });
      const upstreams = [{ group: "gdk", server: "pd-game-design-knowledge", url: gdk.url }];
      writeFileSync(join(up, "hosted-upstreams.json"), JSON.stringify({ upstreams }));
      putEnv(ctx, (await signedInKey(ctx, pub)).key);
      const r = await cli(ctx, ["ensure"]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(readMigrations(ctx.root).gdkRename, "done", r.stdout);
      assert.ok(!existsSync(old), "the old directory is gone");
      assert.ok(r.lines.includes(reconnectLine(ctx.root)), r.stdout);
      assert.ok(gdk.requests.some((q) => JSON.stringify(q).includes("tools/list")));
    } finally {
      await gdk.close();
    }
  });

  it("--help lists one command per line", false, async (ctx) => {
    const r = await cli(ctx, ["--help"]);
    assert.equal(r.code, 0);
    assert.ok(r.lines.length >= 7);
    for (const l of r.lines) assert.match(l, /^ {2}pd-key\.mjs \S/);
  });
});

test("no output of any command contains a key", () => {
  assert.ok(seen.length > 20, "the cases above ran");
  for (const s of seen) assert.ok(!s.includes("pdk_"));
  assert.ok(!readFileSync(CLI, "utf8").includes("pdk_"));
});
