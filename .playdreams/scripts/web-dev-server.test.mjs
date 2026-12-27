import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  forcedPortArgs,
  keyFor,
  NO_HMR_ENV,
  parseViteUrl,
  pidAlive,
  readRegistry,
  slugForDir,
  spawnNpmScriptDetached,
  writeRegistry,
} from "./web-dev-server.mjs";

test("parseViteUrl pulls the Local: URL out of plain log text", () => {
  const log = "  VITE v5.4.0  ready in 300 ms\n\n  ➜  Local:   http://localhost:5173/\n";
  assert.equal(parseViteUrl(log), "http://localhost:5173");
});

test("parseViteUrl strips ANSI codes wrapped mid-URL (Vite colorizes the port)", () => {
  const log = "  ➜  Local:   http://localhost:\x1b[1m5173\x1b[22m/\n";
  assert.equal(parseViteUrl(log), "http://localhost:5173");
});

test("parseViteUrl returns null when no Local: line exists", () => {
  assert.equal(parseViteUrl("npm run dev\nsome unrelated output"), null);
  assert.equal(parseViteUrl(""), null);
  assert.equal(parseViteUrl(null), null);
});

test("forcedPortArgs forces port + host + strictPort", () => {
  const args = forcedPortArgs(4321);
  assert.ok(args.includes("4321") || args.some((a) => String(a).includes("4321")));
  assert.ok(args.some((a) => String(a).includes("--strictPort")));
});

test("slugForDir is filesystem-safe and stable", () => {
  const slug = slugForDir("C:\\projects\\proto one!");
  assert.match(slug, /^[a-z0-9-]+$/);
  assert.equal(slug, slugForDir("C:\\projects\\proto one!"), "same dir -> same slug");
});

test("keyFor normalizes a dir to a stable registry key", () => {
  assert.equal(keyFor("C:\\a\\b"), keyFor("C:\\a\\b"));
  assert.notEqual(keyFor("C:\\a\\b"), keyFor("C:\\a\\c"));
});

test("registry round-trips through read/write; missing file reads as empty", () => {
  const dir = makeTempDir("wds-reg-");
  const regPath = path.join(dir, "dev-servers.json");
  try {
    assert.deepEqual(readRegistry(regPath), {}, "missing file -> {}");
    const reg = { [keyFor("/p")]: { pid: 123, url: "http://localhost:5173" } };
    writeRegistry(reg, regPath);
    assert.deepEqual(readRegistry(regPath), reg);
    writeFileSync(regPath, "{corrupt");
    assert.deepEqual(readRegistry(regPath), {}, "corrupt file -> {} (never throws)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pidAlive is true for this process and false for an absurd pid", () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(999999999), false);
});

// ── HMR suppression while the harness owns the server (1.2) ──
// The template's vite.config.ts reads this variable; the harness sets it only for
// its own runs, so a human `npm run dev` keeps HMR. Proven end to end here: the
// detached child must actually SEE the variable, which is the part that breaks
// silently if the spawn stops inheriting/merging env.
test("spawnNpmScriptDetached passes the harness HMR-off env var to the child", async () => {
  const dir = makeTempDir("wds-env-");
  try {
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "envprobe",
        private: true,
        // Writes a FILE, not stdout: on Windows a detached child's redirected
        // stdio silently drops everything (the same gotcha pickFreePort documents).
        scripts: {
          dev: "node -e \"require('fs').writeFileSync('probe.txt','NO_HMR='+process.env.PLAYDREAMS_NO_HMR)\"",
        },
      }),
    );
    const probe = path.join(dir, "probe.txt");
    const { logPath } = spawnNpmScriptDetached(dir, "dev", `envprobe-${process.pid}`, [], {
      [NO_HMR_ENV]: "1",
    });
    // npm alone takes seconds to start here, and far longer while a full suite loads the machine:
    // poll with a generous deadline — a probe that ran returns as soon as its file appears.
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline && !existsSync(probe)) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const npmLog = () =>
      existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-2000) : "(no npm log)";
    assert.ok(existsSync(probe), `the probe script never ran; npm log:\n${npmLog()}`);
    assert.equal(readFileSync(probe, "utf8"), "NO_HMR=1", `child never saw ${NO_HMR_ENV}`);
  } finally {
    // The npm wrapper can still hold the dir for a moment on Windows (EBUSY);
    // a leaked temp dir must never fail the assertion that already passed.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* best effort */
    }
  }
});

test("a dev server child never receives a secret, even one passed in extraEnv", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./web-dev-server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "node:child_process"/);
  const { childEnv } = await import("./lib/env-child.mjs");
  const out = childEnv({
    base: { PATH: "/bin" },
    extra: { OPENAI_API_KEY: "fake-o", PLAYDREAMS_NO_HMR: "1" },
  });
  assert.deepEqual(out, { PATH: "/bin", PLAYDREAMS_NO_HMR: "1" });
});

test("stop kills only a leased process: a registered stranger pid survives", async (t) => {
  const { spawn } = await import("./lib/env-child.mjs");
  const { stopServer } = await import("./web-dev-server.mjs");
  const stranger = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
    stdio: "ignore",
  });
  t.after(() => stranger.kill());
  const dir = makeTempDir("wds-stranger-");
  const reg = readRegistry();
  reg[keyFor(dir)] = { dir, pid: stranger.pid, port: 1, url: "http://127.0.0.1:1/" };
  writeRegistry(reg);
  const r = await stopServer(dir);
  assert.equal(r.verdict, "unverifiable", "no lease: not provably ours");
  assert.equal(r.stopped, false);
  assert.equal(pidAlive(stranger.pid), true, "never killed");
  assert.equal(readRegistry()[keyFor(dir)], undefined, "the registry entry is dropped");
});

// A prototype whose `npm run dev` runs `script`, a server of its own below npm, as Vite is.
function npmGame(script) {
  const dir = makeTempDir("wds-game-");
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "g", private: true, scripts: { dev: "node dev.js" } }),
  );
  writeFileSync(path.join(dir, "dev.js"), script);
  return dir;
}
const SERVES = `const a = process.argv;
require("fs").writeFileSync("pid.txt", String(process.pid));
require("http").createServer((q, r) => r.end("ok")).listen(+a[a.indexOf("--port") + 1], "127.0.0.1");`;

test("stop ends the server itself, not only the program that started it", async () => {
  const { startServer, stopServer } = await import("./web-dev-server.mjs");
  // Three times: the times of one process in ten happen to agree without any allowance.
  for (let i = 0; i < 3; i++) {
    const dir = npmGame(SERVES);
    const started = await startServer(dir, { timeoutMs: 60_000 });
    assert.equal(started.ok, true, started.error);
    const pid = Number(readFileSync(path.join(dir, "pid.txt"), "utf8"));
    const r = await stopServer(dir);
    assert.deepEqual([r.ok, r.stopped, r.verdict], [true, true, "owned"]);
    for (let n = 0; n < 50 && pidAlive(pid); n++) await new Promise((s) => setTimeout(s, 100));
    assert.equal(pidAlive(pid), false, "the server below npm is gone");
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    assert.equal(existsSync(dir), false, "the game's folder is free");
  }
});

test("a server that goes on after stop is reported, and the command fails", async (t) => {
  const { createServer } = await import("node:http");
  const { spawn } = await import("./lib/env-child.mjs");
  const srv = createServer((_q, r) => r.end("still here"));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const { port } = srv.address();
  const dir = makeTempDir("wds-stays-");
  const writeEntry = () => {
    const reg = readRegistry();
    reg[keyFor(dir)] = { dir, pid: 999999999, port, url: `http://127.0.0.1:${port}/` };
    writeRegistry(reg);
  };
  t.after(() => {
    const reg = readRegistry();
    delete reg[keyFor(dir)];
    writeRegistry(reg);
  });
  writeEntry();
  const cli = spawn(process.execPath, [
    path.join(import.meta.dirname, "web-dev-server.mjs"),
    "stop",
    "--dir",
    dir,
  ]);
  let out = "";
  cli.stdout.on("data", (d) => {
    out += d;
  });
  const code = await new Promise((r) => cli.on("close", r));
  assert.equal(code, 1);
  const r = JSON.parse(out);
  assert.equal(r.stopped, false);
  assert.match(r.error, new RegExp(`still running.*port ${port}`));
  assert.ok(readRegistry()[keyFor(dir)], "it is still listed, so it can be stopped again");
});

test("a dev server that dies at once is not 'started' from an old log or another server", async () => {
  const { createServer } = await import("node:http");
  const { LOG_DIR, startServer } = await import("./web-dev-server.mjs");
  const { mkdirSync } = await import("node:fs");
  const other = createServer((_q, r) => r.end("another game"));
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  const dir = npmGame("process.exit(1);");
  const log = path.join(LOG_DIR, `${slugForDir(dir)}.log`);
  mkdirSync(LOG_DIR, { recursive: true });
  writeFileSync(log, "  Local:   http://127.0.0.1:5999/\n");
  try {
    const opts = { timeoutMs: 8000, basePort: other.address().port, count: 1 };
    const r = await startServer(dir, opts);
    assert.equal(r.ok, false, `reported as started: ${r.url}`);
    assert.match(r.error, /did not become reachable/);
    assert.equal(readRegistry()[keyFor(dir)], undefined);
  } finally {
    other.close();
    rmSync(log, { force: true });
  }
});

test("a caller that needs this game's own server never gets one found by looking around", async () => {
  const { createServer } = await import("node:http");
  const { startServer, stopServer } = await import("./web-dev-server.mjs");
  const other = createServer((_q, r) => r.end("another game"));
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  const dir = npmGame("setTimeout(() => {}, 60000);"); // runs, but serves nothing
  const opts = { timeoutMs: 6000, basePort: other.address().port, count: 1 };
  try {
    const strict = await startServer(dir, { ...opts, ownOnly: true });
    assert.equal(strict.ok, false, `accepted ${strict.url}`);
    const loose = await startServer(dir, opts);
    assert.equal(loose.port, other.address().port, "the fallback for unusual dev scripts stays");
    const again = await startServer(dir, { ...opts, ownOnly: true });
    assert.equal(again.ok, false, "nor one that an earlier start had found that way");
    assert.match(again.error, /may belong to another project/);
  } finally {
    other.close();
    other.closeAllConnections();
    await stopServer(dir);
  }
});
