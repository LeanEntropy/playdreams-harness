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
