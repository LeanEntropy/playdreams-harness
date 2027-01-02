// Shared helpers for the playdreams-mcp studio suites (imported by *.test.mjs only, never by the
// server). Temp projects come from makeTempDir; nothing here launches a browser.
import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { spawnSync } from "../lib/env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";

/** A temp project. `git: true` makes it a repo whose .gitignore covers the studio and the store. */
export function makeProject({ git = false } = {}) {
  const root = makeTempDir("pd-studio-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ engine: "godot" }));
  if (git) {
    writeFileSync(
      join(root, ".gitignore"),
      "**/.playdreams/var/state/\n**/.playdreams/var/jen/sprite-studio/\n",
    );
    const r = spawnSync("git", ["init", "-q", root], {
      env: spawnEnvForTests(process.env),
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`git init failed: ${r.stderr}`);
  }
  return root;
}

/**
 * A primary working tree plus two linked worktrees (one nested, one outside), git's on-disk layout
 * built by hand (no git spawn). → { main, wt1, wt2 }.
 */
export function makeCheckouts() {
  const base = makeTempDir("pd-studio-home-");
  const main = join(base, "main");
  mkdirSync(join(main, ".git"), { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  const add = (name, wt) => {
    const admin = join(main, ".git", "worktrees", name);
    mkdirSync(admin, { recursive: true });
    writeFileSync(join(admin, "commondir"), "../..\n");
    writeFileSync(join(admin, "HEAD"), "ref: refs/heads/x\n");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(admin, "gitdir"), `${join(wt, ".git")}\n`);
    writeFileSync(join(wt, ".git"), `gitdir: ${admin}\n`);
    return wt;
  };
  const wt1 = add("a", join(main, ".claude", "worktrees", "a"));
  const wt2 = add("b", join(base, "elsewhere", "b"));
  return { main, wt1, wt2 };
}

/** In-process store deps for a temp project that is not a git repo: the ignore probe passes. */
export const ignoredStoreDeps = Object.freeze({ exec: () => ({ status: 0 }) });

/** One HTTP request with full control of Host, Origin and content type. */
export function httpRequest(port, { method = "GET", path = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          text += c;
        });
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

/** Poll `fn` until it returns a truthy value or `timeoutMs` passes. */
export async function waitFor(fn, timeoutMs = 5000, label = "condition") {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await delay(20);
  }
}

/**
 * An in-memory fs with the studio-host adapter shape. `view(step)` returns an adapter whose every
 * operation first awaits `step(op, path)`, so a test can order two processes' operations.
 */
export function memFs() {
  const files = new Map();
  const removed = [];
  const fail = (code) => Object.assign(new Error(code), { code });
  const view = (step = async () => {}) => ({
    async readdir(dir) {
      await step("readdir", dir);
      return [...files.keys()]
        .filter((p) => dirname(p) === dir)
        .map((p) => p.slice(dir.length + 1));
    },
    async readFile(p) {
      await step("readFile", p);
      if (!files.has(p)) throw fail("ENOENT");
      return files.get(p);
    },
    async createExclusive(p, data) {
      await step("create", p);
      if (files.has(p)) throw fail("EEXIST");
      files.set(p, data);
    },
    async writeFile(p, data) {
      await step("write", p);
      files.set(p, data);
    },
    async rename(a, b) {
      await step("rename", a);
      if (!files.has(a)) throw fail("ENOENT");
      files.set(b, files.get(a));
      files.delete(a);
    },
    async rm(p) {
      await step("rm", p);
      removed.push(p);
      files.delete(p);
    },
    async mkdir() {},
  });
  return { files, removed, view };
}

/** A JSON-RPC client over in-memory streams for startServer. */
export function rpcPipes() {
  const input = new PassThrough();
  const output = new PassThrough();
  const errorOutput = new PassThrough();
  errorOutput.resume();
  const waiters = new Map();
  const notes = [];
  const frames = [];
  let buf = "";
  output.setEncoding("utf8");
  output.on("data", (c) => {
    buf += c;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      frames.push(line);
      const msg = JSON.parse(line);
      if (msg.method) notes.push(msg);
      else waiters.get(msg.id)?.(msg);
    }
  });
  let next = 100;
  const call = (method, params) => {
    const id = next++;
    const p = new Promise((r) => waiters.set(id, r));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return p;
  };
  const init = async (clientName = "claude-code") => {
    await call("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: clientName },
    });
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  };
  const tool = async (name, args = {}) =>
    (await call("tools/call", { name, arguments: args })).result;
  return { input, output, errorOutput, call, init, tool, notes, frames };
}

/**
 * The live routes on a plain in-process HTTP server with a fixed token, no worker and no store.
 * `over` replaces any of the route deps (fence, invoke, chatSink, now).
 */
export async function serveRoutes(over = {}) {
  const { createServer } = await import("node:http");
  const { createLiveRoutes } = await import("./live-stream.mjs");
  const { createLinkHub } = await import("./link-hub.mjs");
  const { createChatStore } = await import("./chat-store.mjs");
  const { createBootstrap } = await import("./studio-bootstrap.mjs");
  const now = over.now ?? Date.now;
  const ctx = {
    port: null,
    token: "t".repeat(64),
    pageKey: "k".repeat(64),
    generation: over.generation ?? 1,
    hostLinkId: "lnk_host",
  };
  let store = null;
  const hub = createLinkHub({ now, onChange: () => store?.linksChanged?.() });
  store =
    over.chatSink ??
    createChatStore({
      hub,
      hostLinkId: ctx.hostLinkId,
      now,
      files: over.files ?? null,
      isAlive: over.isAlive,
      listening: over.listening,
    });
  const bootstrap = createBootstrap({ ctx, now });
  const routes = createLiveRoutes({
    ctx,
    hub,
    chatSink: store,
    bootstrap,
    invoke: over.invoke,
    approvals: over.approvals,
    fence: over.fence ?? (async () => false),
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const close = () =>
    new Promise((r) => {
      hub.close();
      server.closeAllConnections();
      server.close(() => r());
    });
  return { port: ctx.port, ctx, hub, store, bootstrap, server, close };
}

/** Page-route headers for a serveRoutes or studio app context `s` ({ port, ctx }). */
export const pageHeaders = (s, extra = {}) => ({
  "x-sprite-studio-token": s.ctx.token,
  origin: `http://127.0.0.1:${s.port}`,
  "content-type": "application/json",
  "x-pd-generation": String(s.ctx.generation),
  ...extra,
});

/** POST /api/chat as the page. */
export const postChat = (s, body, extra) =>
  httpRequest(s.port, { method: "POST", path: "/api/chat", headers: pageHeaders(s, extra), body });

/** An open /api/live stream (as tab `tab` when given); `events` collects every { event, data } frame. */
export function openLive(s, { tab, page } = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = request(
      {
        host: "127.0.0.1",
        port: s.port,
        path: tab
          ? `/api/live?tab=${encodeURIComponent(tab)}${page ? `&page=${encodeURIComponent(page)}` : ""}`
          : "/api/live",
        headers: { host: `127.0.0.1:${s.port}`, ...pageHeaders(s) },
      },
      (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          buf += c;
          for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(frame)?.[1];
            const data = /^data: (.*)$/m.exec(frame)?.[1];
            events.push({ event: ev, data: data ? JSON.parse(data) : null });
          }
        });
        resolve({ events, close: () => req.destroy() });
      },
    );
    req.on("error", (e) => (e.code === "ECONNRESET" ? null : reject(e)));
    req.end();
  });
}
