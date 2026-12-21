import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { isArchived } from "./companion-archive.mjs";
import { writePage } from "./companion-page.mjs";
import { lookup } from "./companion-registry.mjs";
import {
  clearServeState,
  contentType,
  createCompanionServer,
  handleManage,
  handleReply,
  launchDetached,
  safePath,
  serveStatePath,
  serveStatus,
  startWithRegistry,
  writeServeState,
} from "./companion-serve.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Every test that binds a port is bounded whatever runner starts this file (node --test has no
// default timeout), every fetch has a deadline, and t.after closes the server even when an
// assertion throws mid-test — a server left listening keeps the file alive forever.
const T = { timeout: 30_000 };
const FETCH_MS = 10_000;
const fetchT = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(FETCH_MS), ...opts });
const closeAfter = (t, ...servers) =>
  t.after(() =>
    Promise.all(
      servers.map(
        (s) =>
          new Promise((r) => {
            s.closeAllConnections?.();
            s.close(() => r());
          }),
      ),
    ),
  );

test("contentType maps known extensions and falls back to octet-stream", () => {
  assert.match(contentType("a.html"), /text\/html/);
  assert.match(contentType("b.PNG"), /image\/png/);
  assert.match(contentType("c.mp4"), /video\/mp4/);
  assert.equal(contentType("d.xyz"), "application/octet-stream");
});

test("contentType maps .mjs to a JS content-type (client ES module import)", () => {
  assert.match(contentType("companion-reply-queue.mjs"), /text\/javascript/);
});

test("safePath resolves within root and refuses traversal / absolute escapes", () => {
  const root = resolve("/srv/project");
  assert.equal(
    safePath(root, "/docs/companion/index.html"),
    join(root, "docs/companion/index.html"),
  );
  assert.equal(safePath(root, "/art/hero.png"), join(root, "art/hero.png"));
  assert.equal(safePath(root, "/../../etc/passwd"), null, "traversal blocked");
  assert.equal(safePath(root, "/..%2f..%2fetc/passwd"), null, "encoded traversal blocked");
});

test("handleReply appends a normalized reply; bad json throws", async () => {
  const dir = makeTempDir("companion-serve-");
  try {
    const p = join(dir, "replies.events");
    await handleReply(
      JSON.stringify({
        scope: "page:art-mood",
        ref: "art/v2.png",
        verdict: "approve",
        comment: "yes",
      }),
      p,
    );
    const line = JSON.parse(readFileSync(p, "utf8").trim());
    assert.equal(line.scope, "page:art-mood");
    assert.equal(line.verdict, "approve");
    await assert.rejects(() => handleReply("{not json", p), /bad json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleReply carries amends/withdrawn/origin and stamps an id; ignores junk fields", async () => {
  const dir = makeTempDir("companion-amend-");
  try {
    const p = join(dir, "replies.events");
    const edit = await handleReply(
      JSON.stringify({
        scope: "session:x",
        ref: "a",
        comment: "edited",
        amends: "r1",
        origin: "composer",
        junk: "ignore me",
      }),
      p,
    );
    assert.equal(edit.amends, "r1", "amends passes through the whitelist");
    assert.equal(edit.origin, "composer");
    assert.ok(edit.id, "a fresh id is stamped");
    assert.equal("junk" in edit, false, "unknown fields never persist");

    const drop = await handleReply(
      JSON.stringify({ scope: "session:x", ref: "a", amends: "r1", withdrawn: true }),
      p,
    );
    assert.equal(drop.withdrawn, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server serves a file, redirects /, and writes a reply via POST /api/reply", T, async (t) => {
  const root = makeTempDir("companion-root-");
  try {
    mkdirSync(join(root, "docs", "companion"), { recursive: true });
    writeFileSync(join(root, "docs", "companion", "index.html"), "<h1>hi</h1>");
    const repliesPath = join(root, "docs", "companion", "replies.events");
    const server = createCompanionServer({ root, repliesPath });
    closeAfter(t, server);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    const redirect = await fetchT(`${base}/`, { redirect: "manual" });
    assert.equal(redirect.status, 302);

    const file = await fetchT(`${base}/docs/companion/index.html`);
    assert.equal(file.status, 200);
    assert.match(await file.text(), /<h1>hi<\/h1>/);

    const forbidden = await fetchT(`${base}/../../../etc/hosts`);
    assert.ok(forbidden.status === 403 || forbidden.status === 404, "traversal not served");

    // As the served page does: same Origin + the session token (companion-serve-write-guard.test.mjs).
    const post = await fetchT(`${base}/api/reply`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: base,
        "X-Companion-Token": server.companionToken,
      },
      body: JSON.stringify({ scope: "round:5", ref: "B", verdict: "changes", comment: "warmer" }),
    });
    assert.equal(post.status, 200);
    assert.match((await post.json()).stored.comment, /warmer/);
    assert.ok(existsSync(repliesPath));
    assert.match(readFileSync(repliesPath, "utf8"), /"verdict":"changes"/);

    await new Promise((r) => server.close(r));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handleManage: archive then unarchive toggles the registry; bad json throws", async () => {
  const dir = makeTempDir("companion-manage-");
  try {
    writePage(
      { slug: "p1", title: "P1", author: "jen", blocks: [] },
      dir,
      () => "2026-06-01T00:00:00Z",
    );
    const a = await handleManage(JSON.stringify({ id: "p1", kind: "page" }), "archive", dir);
    assert.equal(a.ok, true);
    assert.equal(isArchived(dir, "p1"), true);
    await handleManage(JSON.stringify({ id: "p1", kind: "page" }), "unarchive", dir);
    assert.equal(isArchived(dir, "p1"), false);
    await assert.rejects(() => handleManage("{bad", "archive", dir), /bad json/);
    await assert.rejects(
      () => handleManage(JSON.stringify({ kind: "page" }), "archive", dir),
      /id/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleManage: delete refuses a non-archived entry, succeeds once archived", async () => {
  const dir = makeTempDir("companion-del-");
  try {
    writePage(
      { slug: "p1", title: "P1", author: "jen", blocks: [] },
      dir,
      () => "2026-06-01T00:00:00Z",
    );
    await assert.rejects(
      () => handleManage(JSON.stringify({ id: "p1", kind: "page" }), "delete", dir),
      /not archived|non-archived/i,
    );
    assert.ok(existsSync(join(dir, "pages", "p1.page.json")), "source survives a refused delete");
    await handleManage(JSON.stringify({ id: "p1", kind: "page" }), "archive", dir);
    await handleManage(JSON.stringify({ id: "p1", kind: "page" }), "delete", dir);
    assert.equal(existsSync(join(dir, "pages", "p1.page.json")), false, "archived source deleted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "server routes /api/archive + /api/delete; delete-before-archive returns 409",
  T,
  async (t) => {
    const root = makeTempDir("companion-manage-srv-");
    try {
      const companionDir = join(root, "docs", "companion");
      writePage(
        { slug: "p1", title: "P1", author: "jen", blocks: [] },
        companionDir,
        () => "2026-06-01T00:00:00Z",
      );
      const server = createCompanionServer({ root, companionDir });
      closeAfter(t, server);
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const port = server.address().port;
      const base = `http://127.0.0.1:${port}`;
      const POST = (path, body) =>
        fetchT(`${base}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: base,
            "X-Companion-Token": server.companionToken,
          },
          body: JSON.stringify(body),
        });

      const early = await POST("/api/delete", { id: "p1", kind: "page" });
      assert.equal(early.status, 409, "cannot delete before archiving");
      assert.ok(existsSync(join(companionDir, "pages", "p1.page.json")));

      const arch = await POST("/api/archive", { id: "p1", kind: "page" });
      assert.equal(arch.status, 200);
      assert.equal(isArchived(companionDir, "p1"), true);

      const del = await POST("/api/delete", { id: "p1", kind: "page" });
      assert.equal(del.status, 200);
      assert.equal(existsSync(join(companionDir, "pages", "p1.page.json")), false);

      await new Promise((r) => server.close(r));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("startWithRegistry binds a free port and registers the subdomain", T, async (t) => {
  const root = makeTempDir("comp-srv-");
  const reg = join(tmpdir(), `creg-srv-${process.pid}.json`);
  rmSync(reg, { force: true });
  const { server, port, subdomain } = await startWithRegistry({
    root,
    preferredPort: 0,
    subdomain: "srvtest",
    registryFile: reg,
  });
  closeAfter(t, server);
  try {
    assert.equal(subdomain, "srvtest");
    assert.ok(port > 0);
    assert.equal(lookup("srvtest", reg).port, port);
  } finally {
    server.close();
    rmSync(reg, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("startWithRegistry with register:false serves but does NOT register", T, async (t) => {
  const root = makeTempDir("comp-srv-off-");
  const reg = join(tmpdir(), `creg-srv-off-${process.pid}.json`);
  rmSync(reg, { force: true });
  const { server, registered } = await startWithRegistry({
    root,
    preferredPort: 0,
    subdomain: "offtest",
    registryFile: reg,
    register: false,
  });
  closeAfter(t, server);
  try {
    assert.equal(registered, false);
    assert.equal(lookup("offtest", reg), null); // nothing registered when cloudflare disabled
  } finally {
    server.close();
    rmSync(reg, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

// --- I008: the server gets REAPED, so liveness must be PROVEN ----------------
// A `run_in_background` server dies with the session/agent that started it (observed
// twice within minutes from the MAIN session). Printing a URL is therefore not
// evidence the site is up: serveStatus probes the pid AND the port.
test("serveStatePath defaults to the project's gitignored state dir", () => {
  const root = makeTempDir("companion-root-");
  const p = serveStatePath(root).replaceAll("\\", "/");
  assert.ok(p.startsWith(`${root.replaceAll("\\", "/")}/.playdreams/var/state/`), p);
});

test("serveStatePath is per-project and stable", () => {
  const tmp = makeTempDir("companion-state-");
  try {
    const a = serveStatePath("/proj/one", tmp);
    const b = serveStatePath("/proj/one", tmp);
    const c = serveStatePath("/proj/two", tmp);
    assert.equal(a, b, "same root -> same record");
    assert.notEqual(a, c, "different roots never collide");
    assert.ok(a.startsWith(tmp), "runtime state lives in the dir it is given");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("serveStatus: no record at all -> not alive, with a reason", async () => {
  const tmp = makeTempDir("companion-status-");
  try {
    const st = await serveStatus({
      root: "/proj/none",
      tmp,
      fetchImpl: async () => ({ ok: true }),
    });
    assert.equal(st.alive, false);
    assert.match(st.reason, /no companion server recorded/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("serveStatus: a REAPED server (pid gone) reports dead + stale, never a URL to trust", async () => {
  const tmp = makeTempDir("companion-reaped-");
  const root = "/proj/reaped";
  try {
    writeServeState(
      {
        pid: 424242,
        port: 4178,
        url: "http://127.0.0.1:4178/x.html",
        startedAt: "2026-07-21T10:00:00Z",
      },
      root,
      tmp,
    );
    const st = await serveStatus({
      root,
      tmp,
      pidAlive: () => false,
      fetchImpl: async () => assert.fail("must not probe a dead pid"),
    });
    assert.equal(st.alive, false);
    assert.equal(st.stale, true);
    assert.match(st.reason, /reaped/);
    assert.match(st.reason, /424242/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("serveStatus: pid alive but the port does not answer -> dead (a recycled pid is not a server)", async () => {
  const tmp = makeTempDir("companion-noport-");
  const root = "/proj/noport";
  try {
    writeServeState({ pid: 4242, port: 4178, url: "http://127.0.0.1:4178/x.html" }, root, tmp);
    const st = await serveStatus({
      root,
      tmp,
      pidAlive: () => true,
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(st.alive, false);
    assert.match(st.reason, /did not answer/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("serveStatus: pid alive + port answering -> alive, with the url to hand over", async () => {
  const tmp = makeTempDir("companion-alive-");
  const root = "/proj/alive";
  try {
    writeServeState({ pid: 4242, port: 4180, url: "http://127.0.0.1:4180/x.html" }, root, tmp);
    let probed = "";
    const st = await serveStatus({
      root,
      tmp,
      pidAlive: () => true,
      fetchImpl: async (u, o) => {
        probed = `${o.method} ${u}`;
        return { ok: true, status: 200 };
      },
    });
    assert.equal(st.alive, true);
    assert.equal(st.port, 4180);
    assert.equal(probed, "HEAD http://127.0.0.1:4180/x.html");
    clearServeState(root, tmp);
    assert.equal((await serveStatus({ root, tmp })).alive, false, "cleanup removes the record");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("launchDetached spawns its own process group, unref'd, with stdio to a log file", () => {
  const tmp = makeTempDir("companion-detach-");
  const root = makeTempDir("companion-detach-root-");
  try {
    let opts = null;
    let argv = null;
    let unrefs = 0;
    const r = launchDetached({
      root,
      tmp,
      args: ["--port", "4178"],
      spawnImpl: (_node, a, o) => {
        argv = a;
        opts = o;
        return { pid: 999, unref: () => unrefs++ };
      },
    });
    assert.equal(r.pid, 999);
    assert.equal(unrefs, 1, "unref'd so this shell does not wait on it");
    assert.equal(opts.detached, true, "own process group — survives the shell being reaped");
    assert.deepEqual(argv.slice(1), ["--port", "4178"], "flags pass through");
    assert.match(argv[0], /companion-serve\.mjs$/);
    assert.equal(opts.stdio[0], "ignore");
    assert.equal(opts.stdio[1], opts.stdio[2], "stdout+stderr share the log fd");
    assert.ok(existsSync(r.logPath), "the log file is opened so a failed start is diagnosable");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
