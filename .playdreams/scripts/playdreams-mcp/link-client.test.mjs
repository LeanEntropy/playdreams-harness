import assert from "node:assert/strict";
import { test } from "node:test";
import { createLinkClient } from "./link-client.mjs";
import { inProcessWorkerFactory } from "./studio-app.mjs";
import { createStudioRuntime } from "./studio-runtime.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  serveRoutes,
  waitFor,
} from "./studio-testkit.mjs";

test("an attached process registers and receives only its own chat on long-poll", async () => {
  const s = await serveRoutes();
  const mk = (linkId) =>
    createLinkClient({
      port: s.port,
      token: s.ctx.token,
      generation: 1,
      // `channel: true`: only a link that can show channel pushes gets a message on its long-poll.
      link: {
        linkId,
        pid: 4242,
        client: "claude-code",
        branch: "main",
        startedAt: "now",
        channel: true,
      },
      pollTimeoutMs: 300,
    });
  const a = mk("lnk_a");
  const b = mk("lnk_b");
  try {
    await a.register();
    await b.register();
    assert.deepEqual(
      s.hub
        .list()
        .map((l) => l.linkId)
        .sort(),
      ["lnk_a", "lnk_b"],
    );
    const pa = a.poll();
    const pb = b.poll();
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/chat",
      headers: {
        "x-sprite-studio-token": s.ctx.token,
        origin: `http://127.0.0.1:${s.port}`,
        "content-type": "application/json",
        "x-pd-generation": "1",
      },
      body: { tabId: "tab1", text: "hello A", linkId: "lnk_a" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.targetLinkId, "lnk_a");
    const [ra, rb] = await Promise.all([pa, pb]);
    assert.deepEqual(
      ra.messages.map((m) => m.text),
      ["hello A"],
    );
    assert.deepEqual(rb.messages, []);
    const again = await a.poll();
    assert.deepEqual(again.messages, [], "a message is delivered once");
  } finally {
    a.stop();
    b.stop();
    await s.close();
  }
});

test("a poll with a bad token or for an unregistered link is refused", async () => {
  const s = await serveRoutes();
  try {
    const bad = createLinkClient({
      port: s.port,
      token: "wrong",
      generation: 1,
      link: { linkId: "lnk_x", pid: 1 },
    });
    await assert.rejects(bad.register(), (e) => e.status === 403);
    const ghost = createLinkClient({
      port: s.port,
      token: s.ctx.token,
      generation: 1,
      link: { linkId: "lnk_ghost", pid: 1 },
      pollTimeoutMs: 100,
    });
    await assert.rejects(ghost.poll(), (e) => e.status === 404);
  } finally {
    await s.close();
  }
});

test("takeover: the host exits, one attacher becomes host, and the other re-attaches to it", async () => {
  const root = makeProject();
  const alive = new Set([7001, 7002, 7003]);
  const mk = (pid) =>
    createStudioRuntime({
      root,
      pid,
      linkId: `lnk_${pid}`,
      isAlive: (p) => alive.has(p),
      spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps }),
      intervalMs: 30,
      pollTimeoutMs: 400,
    });
  const r1 = mk(7001);
  const r2 = mk(7002);
  const r3 = mk(7003);
  try {
    await r1.start();
    await waitFor(() => r1.status().role === "host" && r1.status().port, 5000, "r1 host");
    await Promise.all([r2.start(), r3.start()]);
    await waitFor(
      () => r2.status().role === "attached" && r3.status().role === "attached",
      5000,
      "r2, r3 attached",
    );
    await waitFor(() => r1.status().links.length === 3, 5000, "three links registered");
    const firstPort = r1.status().port;
    const firstHost = r1.status().generation;

    alive.delete(7001);
    await r1.stop();

    const [winner, other] = await waitFor(
      () => {
        const s2 = r2.status();
        const s3 = r3.status();
        if (s2.role === "host" && s3.role === "attached") return [r2, r3];
        if (s3.role === "host" && s2.role === "attached") return [r3, r2];
        return null;
      },
      8000,
      "one new host",
    );
    const w = winner.status();
    assert.notEqual(w.generation, firstHost, "a new host instance (nonce)");
    // 15 s, not 5: under a loaded full-suite run the new host's links view refreshed late once.
    await waitFor(() => other.status().generation === w.generation, 15000, "the other re-attached");
    await waitFor(
      () => winner.status().links.some((l) => l.linkId === other.status().linkId),
      15000,
      "the other registered with the new host",
    );
    assert.ok(w.port > 0);
    assert.ok(firstPort > 0);
  } finally {
    await Promise.all([r1.stop(), r2.stop(), r3.stop()]);
  }
});
