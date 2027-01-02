// A standalone Companion never mints the studio token (plan 2026-11-18 Task 15, one studio per
// repository): only the host-lock holder does. A Companion started from worktree B while the Studio
// host runs from main leaves the host's token alone, every authenticated request keeps working, it
// prints the running host's link, and its own private space stays closed (no store file served).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gitWorktrees } from "./lib/art-write-testkit.mjs";
import { spawn } from "./lib/env-child.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { startServer } from "./playdreams-mcp/server.mjs";
import { inProcessWorkerFactory } from "./playdreams-mcp/studio-app.mjs";
import { studioPaths } from "./playdreams-mcp/studio-paths.mjs";
import { httpRequest, rpcPipes, waitFor } from "./playdreams-mcp/studio-testkit.mjs";

const SERVE = join(dirname(fileURLToPath(import.meta.url)), "companion-serve.mjs");

async function host(root) {
  const pipes = rpcPipes();
  const srv = await startServer({
    root,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: { spawnWorker: inProcessWorkerFactory(), intervalMs: 20 },
  });
  await pipes.init();
  const status = async () => (await pipes.tool("pd_status")).structuredContent;
  await waitFor(async () => (await status()).role === "host", 15000, "main hosts");
  const stop = async () => {
    pipes.input.end();
    await srv.done;
  };
  return { port: (await status()).port, stop };
}

const ping = (port, token) =>
  httpRequest(port, { path: "/api/link/ping", headers: { "x-sprite-studio-token": token } });

test("a Companion from worktree B keeps the Studio host's token; links still authenticate", async () => {
  const L = gitWorktrees("t15b-companion-");
  const h = await host(L.main);
  let child = null;
  try {
    const tokenFile = studioPaths(L.main).linkToken;
    const token = readFileSync(tokenFile, "utf8").trim();
    assert.equal((await ping(h.port, token)).status, 200, "the host answers its own token");
    const env = { ...spawnEnvForTests(process.env), COMPANION_CLOUDFLARE_ENABLED: "false" };
    child = spawn(process.execPath, [SERVE, "--no-build", "--port", "0", "--root", L.b], {
      cwd: L.b,
      env,
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (c) => {
      out += c;
    });
    child.stderr.on("data", (c) => {
      out += c;
    });
    await waitFor(() => /\[companion\] art studio/.test(out), 20000, "companion's studio line");
    assert.equal(readFileSync(tokenFile, "utf8").trim(), token, "the host's token is untouched");
    assert.equal((await ping(h.port, token)).status, 200, "an authenticated request still works");
    assert.match(
      out,
      /art studio: running; open it with node \.playdreams\/scripts\/studio\.mjs open/,
    );
    assert.equal(out.includes(token), false, "no key is printed");
    const port = Number(/open {2}http:\/\/127\.0\.0\.1:(\d+)\//.exec(out)?.[1]);
    assert.ok(port > 0, out);
    // The Companion's own private space is claimed and closed: no store file, no API answer.
    const secret = await httpRequest(port, {
      path: "/.playdreams/var/jen/sprite-studio/session-token",
    });
    assert.notEqual(secret.status, 200);
    assert.equal(String(secret.text ?? "").includes(token), false);
    const api = await httpRequest(port, {
      path: "/api/art-studio/library",
      headers: { "x-sprite-studio-token": token },
    });
    assert.notEqual(api.status, 200, "the companion does not serve the studio API");
  } finally {
    child?.kill();
    await h.stop();
  }
});
