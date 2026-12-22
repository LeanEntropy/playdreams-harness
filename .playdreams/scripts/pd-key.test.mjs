// pd-key.mjs and lib/pd-key-login.mjs against the in-process mock pd-auth. Every CLI run gets a temp
// HOME/USERPROFILE, a temp PLAYDREAMS_MCP_TOKEN_FILE and a temp --root, so nothing here reads a real
// key, .env, gh token or SSH key, or reaches the net. Keys come from the mock's state.mint (a finished
// website sign-in); the website flow itself is pd-key-connect.test.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PD_AUTH_URL } from "./lib/pd-auth-client.mjs";
import { startMockPdAuth } from "./lib/pd-auth-mock.mjs";
import { startMockPdGdk } from "./lib/pd-gdk-mock.mjs";
import { readKeyFile } from "./lib/pd-key-file.mjs";
import { reconnectLine } from "./lib/pd-key-login.mjs";
import { FIX_LINES, fixLine } from "./lib/pd-key-reasons.mjs";
import { PD_GDK_ORIGIN, PD_USERS_ORIGIN } from "./lib/pd-origins.mjs";
import { routePreload } from "./lib/test-route-fetch.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { readMigrations } from "./migrations/pd-gdk.mjs";
import { RETIRED_LINE } from "./pd-key.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "pd-key.mjs");
const LEGACY = "a".repeat(64);
const DOT_ENV = [".", "env"].join("");
const seen = [];

async function setup(users) {
  const mock = await startMockPdAuth({ users });
  const home = makeTempDir("pdkey-");
  const root = join(home, "proj");
  mkdirSync(root, { recursive: true });
  const keyFile = join(home, ".playdreams", "auth", "pd-key.json");
  const env = {};
  return { mock, home, root, keyFile, env, fetchFn: mock.fetchFn, preload: mock.preload(home) };
}

// Spawns the CLI; `onLine(line)` sees each stdout line as it arrives (to approve mid-wait).
function cli(ctx, args, { onLine } = {}) {
  const env = spawnEnvForTests({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: ctx.home,
    USERPROFILE: ctx.home,
    PLAYDREAMS_MCP_TOKEN_FILE: ctx.keyFile,
    ...ctx.env,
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

// Signs alice in `n` times (a finished website sign-in each); returns her key.
function signedInKey(ctx, n = 1) {
  for (let i = 0; i < n; i++) assert.equal(ctx.mock.state.mint("alice")[0], 200);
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

// One case: its own mock (alice) and temp dirs.
const it = (name, fn) =>
  test(name, async () => {
    const ctx = await setup({ alice: { id: 1 } });
    try {
      await fn(ctx);
    } finally {
      await ctx.mock.close();
    }
  });

// Each case owns its mock and temp dirs, so they run side by side (a node start costs ~1 s here).
describe("pd-key", { concurrency: 4 }, () => {
  it("sign-in is website-only: login, detect-login and --github-device are refused", async (ctx) => {
    for (const args of [
      ["login", "--github", "alice"],
      ["login", "--github", "alice", "--start"],
      ["login", "--wait"],
      ["connect", "--github-device", "--github", "alice"],
      ["detect-login"],
    ]) {
      const r = await cli(ctx, args);
      assert.equal(r.code, 2, args.join(" "));
      assert.deepEqual(r.stderr.split(/\r?\n/).filter(Boolean), [RETIRED_LINE], args.join(" "));
      assert.equal(r.stdout, "", args.join(" "));
    }
    assert.match(RETIRED_LINE, /website-only.*Google or GitHub.*pd-key\.mjs connect$/);
    assert.equal(ctx.mock.requests.length, 0, "a retired flag reaches no server");
    assert.ok(!existsSync(ctx.keyFile));
  });

  it("--allow-gh and --github are ignored with a note, never read", async (ctx) => {
    putEnv(ctx, signedInKey(ctx).key);
    const r = await cli(ctx, ["ensure", "--allow-gh", "--github", "alice"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const notes = r.stderr.split(/\r?\n/).filter(Boolean);
    assert.equal(notes.length, 2);
    assert.match(notes[0], /^\[pd-key\] note: --allow-gh is ignored: sign-in is website-only now/);
    assert.match(notes[1], /^\[pd-key\] note: --github is ignored: /);
  });

  it("status shows the source and the last three sign-ins, never the value", async (ctx) => {
    putEnv(ctx, signedInKey(ctx, 4).key);
    const r = await cli(ctx, ["status"]);
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.lines[0], /^\[pd-key\] ok: alice key [0-9a-f]{8} from \.env, 0\/3000 today; /);
    assert.equal((r.lines[0].match(/connect \S+ ZZ AS64496/g) ?? []).length, 3);
  });

  it("status names a rejected key", async (ctx) => {
    const { key } = signedInKey(ctx);
    putEnv(ctx, key);
    await call(ctx, "/v1/rotate", key, "POST");
    const r = await cli(ctx, ["status"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ["[pd-key] rotated", `Fix: ${fixLine("rotated")}`]);
  });

  it("ensure copies a .env key to the user file after whoami, silently", async (ctx) => {
    const { key, key_id } = signedInKey(ctx);
    putEnv(ctx, key);
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual(r.lines, [`[pd-key] ok: key ${key_id} from .env`]);
    assert.equal(r.stderr, "");
    assert.equal(readKeyFile(ctx.keyFile).key, key);
  });

  it("ensure does not copy a rejected .env key", async (ctx) => {
    putEnv(ctx, signedInKey(ctx).key);
    ctx.mock.state.setStatus("alice", "removed");
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ["[pd-key] revoked", `Fix: ${FIX_LINES.revoked}`]);
    assert.ok(!existsSync(ctx.keyFile));
    assert.ok(!/legacy|old asset-bank token/i.test(r.stdout + r.stderr));
  });

  it("ensure never copies an old token and never starts a sign-in", async (ctx) => {
    putEnv(ctx, LEGACY);
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ["[pd-key] missing", `Fix: ${FIX_LINES.missing}`]);
    assert.equal(readKeyFile(ctx.keyFile)?.key, undefined);
    assert.equal(ctx.mock.requests.length, 0, "no sign-in request of any kind");
  });

  it("ensure without a key points at the website sign-in", async (ctx) => {
    const r = await cli(ctx, ["ensure"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ["[pd-key] missing", `Fix: ${FIX_LINES.missing}`]);
    assert.match(FIX_LINES.missing, /Google or GitHub: pd-key\.mjs connect/);
  });

  it("logout removes only the local file; rotate cuts every copy", async (ctx) => {
    putEnv(ctx, signedInKey(ctx).key);
    assert.equal((await cli(ctx, ["ensure"])).code, 0);
    writeFileSync(join(ctx.root, DOT_ENV), "");
    const old = readKeyFile(ctx.keyFile).key;
    const out = await cli(ctx, ["logout"]);
    assert.equal(out.code, 0);
    assert.match(out.lines[0], /^\[pd-key\] ok: removed the local key file/);
    assert.ok(!existsSync(ctx.keyFile));
    assert.equal((await whoami(ctx, old)).status, 200);
    putEnv(ctx, old);
    assert.equal((await cli(ctx, ["ensure"])).code, 0);
    writeFileSync(join(ctx.root, DOT_ENV), "");
    const rot = await cli(ctx, ["rotate"]);
    assert.equal(rot.code, 0, rot.stdout);
    // Was "on every machine at next sign-in": the retired login fetched the shared key; now each other
    // machine signs in with connect and gets its own device key.
    assert.match(
      rot.lines[0],
      /^\[pd-key\] ok: rotated — new key [0-9a-f]{8} on this machine; other machines: sign in again with pd-key\.mjs connect/,
    );
    assert.ok(!rot.lines.includes(reconnectLine(ctx.root)), "a replaced key needs no reconnect");
    const w = await whoami(ctx, old);
    assert.equal(w.status, 401);
    assert.equal(w.body.reason, "rotated");
    assert.equal(readKeyFile(ctx.keyFile).key, ctx.mock.state.keyOf("alice").key);
    assert.notEqual(readKeyFile(ctx.keyFile).key, old);
  });

  it("ensure refreshes the catalogue", async (ctx) => {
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
        [GDK]: new URL(gdk.url).origin,
      };
      ctx.preload = routePreload(ctx.home, routes, "pd-key-gdk-route.mjs");
      putEnv(ctx, signedInKey(ctx).key);
      const r = await cli(ctx, ["ensure"]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.ok(existsSync(cache), "the catalogue was cached after the key was written");
      const onDisk = JSON.parse(readFileSync(cache, "utf8"));
      assert.equal(onDisk.contentVersion, "v1");
      assert.deepEqual(onDisk.ids, catalogue.ids);
      const got = gdk.requests.find((q) => q.path === "/v1/catalogue");
      assert.equal(got.headers.authorization, `Bearer ${readKeyFile(ctx.keyFile).key}`);
      // a refresh that fails never fails the ensure
      gdk.state.catalogue = null;
      const again = await cli(ctx, ["ensure"]);
      assert.equal(again.code, 0, again.stdout + again.stderr);
      assert.ok(!again.lines.includes(reconnectLine(ctx.root)));
    } finally {
      await gdk.close();
    }
  });

  it("a successful ensure completes a pending migration", async (ctx) => {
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
      putEnv(ctx, signedInKey(ctx).key);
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

  it("--help lists one command per line and no retired method", async (ctx) => {
    const r = await cli(ctx, ["--help"]);
    assert.equal(r.code, 0);
    assert.ok(r.lines.length >= 6);
    for (const l of r.lines) assert.match(l, /^ {2}pd-key\.mjs \S/);
    assert.doesNotMatch(r.stdout, /login|--github|--allow-gh|detect-login|\bgh\b|SSH/);
  });
});

test("no output of any command contains a key", () => {
  assert.ok(seen.length > 20, "the cases above ran");
  for (const s of seen) assert.ok(!s.includes("pdk_"));
  assert.ok(!readFileSync(CLI, "utf8").includes("pdk_"));
});
