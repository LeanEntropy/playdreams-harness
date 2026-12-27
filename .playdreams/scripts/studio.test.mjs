import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createLinkClient, readLinkToken } from "./playdreams-mcp/link-client.mjs";
import { inProcessWorkerFactory } from "./playdreams-mcp/studio-app.mjs";
import { studioPaths } from "./playdreams-mcp/studio-host.mjs";
import { createStudioRuntime } from "./playdreams-mcp/studio-runtime.mjs";
import { httpRequest, makeProject, openLive, waitFor } from "./playdreams-mcp/studio-testkit.mjs";
import { TAB_PATHS } from "./sprite-studio-assets/studio-reducer.js";
import { openStudio, parseArgs, USAGE } from "./studio.mjs";

// Every opener here is a stub: no test opens a real browser.
const stubOpener = () => {
  const urls = [];
  const fn = (u) => urls.push(u);
  fn.urls = urls;
  return fn;
};

const redeem = (port, code) =>
  httpRequest(port, {
    method: "POST",
    path: "/api/bootstrap",
    headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    body: { code },
  });

test("parseArgs: open with a route, gallery by default, anything else refused", () => {
  assert.deepEqual(parseArgs(["open"]), { cmd: "open", route: "gallery" });
  assert.deepEqual(parseArgs(["open", "--route", "sprites"]), { cmd: "open", route: "sprites" });
  assert.deepEqual(parseArgs(["open", "--route=sprites"]), { cmd: "open", route: "sprites" });
  assert.deepEqual(parseArgs(["open", "--route", "images"]), { cmd: "open", route: "images" });
  assert.match(parseArgs(["open", "--route", "nope"]).error, /route/);
  assert.match(parseArgs(["open", "--route", "nope"]).error, /images/, "the error names images");
  assert.match(USAGE, /gallery\|sprites\|images/);
  assert.match(parseArgs([]).error, /usage/);
  assert.match(parseArgs(["close"]).error, /usage/);
});

test("open starts a host, opens the stub with a one-time code that redeems once", async () => {
  const root = makeProject({ git: true });
  const opener = stubOpener();
  const lines = [];
  const s = await openStudio({
    root,
    route: "sprites",
    cwd: root,
    opener,
    log: (l) => lines.push(l),
  });
  try {
    assert.equal(s.role, "host");
    assert.ok(s.port > 0);
    assert.equal(opener.urls.length, 1);
    const u = new URL(opener.urls[0]);
    assert.equal(u.host, `127.0.0.1:${s.port}`);
    assert.equal(u.searchParams.get("edit"), "w-main", "the tab saves into the cwd's checkout");
    assert.equal(u.pathname, new URL(`http://x${TAB_PATHS.sprites}`).pathname);
    const code = u.searchParams.get("code");
    assert.ok(code && code.length >= 32);
    // The host is registered where every playdreams process looks for it.
    const host = JSON.parse(readFileSync(studioPaths(root).hostFile, "utf8"));
    assert.equal(host.port, s.port);
    assert.equal(host.pid, process.pid);
    assert.equal(host.protocol, 2);
    assert.equal(host.nonce, s.generation);
    assert.equal(host.url, `http://127.0.0.1:${s.port}/`);
    // Neither the code nor the link token reaches the output; no URL is printed as a link.
    const out = lines.join("\n");
    assert.match(out, new RegExp(`port ${s.port}`));
    assert.ok(!out.includes(code), "code never printed");
    assert.ok(!out.includes(readLinkToken(root)), "token never printed");
    assert.ok(out.includes(`The studio is open in your browser (port ${s.port}). Ctrl+C to stop.`));
    assert.ok(!/https?:\/\//.test(out), "no http:// URL printed");
    const first = await redeem(s.port, code);
    assert.equal(first.status, 200);
    assert.equal(first.json.generation, s.generation);
    const again = await redeem(s.port, code);
    assert.equal(again.status, 410);
    assert.equal(again.json.code, "ALREADY_USED");
    // The CLI host is not a chat session: no link of its own, so chat waits for a real one.
    assert.deepEqual(s.app.hub.list(), []);
  } finally {
    await s.close();
  }
});

test("a browser that cannot be opened ends the host and says why", async () => {
  const root = makeProject({ git: true });
  const opener = () => {
    throw new Error("no browser was found");
  };
  await assert.rejects(
    openStudio({ root, cwd: root, opener, log: () => {} }),
    /no browser was found/,
  );
  assert.equal(existsSync(studioPaths(root).hostFile), false);
  const s = await openStudio({ root, cwd: root, opener: stubOpener(), log: () => {} });
  assert.equal(s.role, "host", "the lock is free again");
  await s.close();
});

test("open reuses a host another playdreams process already runs", async () => {
  const root = makeProject({ git: true });
  const hostOpener = stubOpener();
  const rt = createStudioRuntime({
    root,
    spawnWorker: inProcessWorkerFactory({ opener: hostOpener }),
    intervalMs: 50,
  });
  rt.start();
  try {
    await waitFor(() => rt.status().role === "host" && rt.status().port, 15000, "runtime host");
    const { port, generation } = rt.status();
    const cliOpener = stubOpener();
    const lines = [];
    const s = await openStudio({ root, opener: cliOpener, log: (l) => lines.push(l) });
    assert.equal(s.role, "reused");
    assert.equal(s.port, port);
    assert.equal(s.generation, generation);
    assert.equal(cliOpener.urls.length, 0, "the running host opens the browser, not the CLI");
    assert.equal(hostOpener.urls.length, 1);
    const u = new URL(hostOpener.urls[0]);
    assert.equal(u.pathname, new URL(`http://x${TAB_PATHS.gallery}`).pathname);
    const r = await redeem(port, u.searchParams.get("code"));
    assert.equal(r.status, 200);
    const rec = JSON.parse(readFileSync(studioPaths(root).hostFile, "utf8"));
    assert.equal(rec.nonce, generation, "no second host");
    const out = lines.join("\n");
    assert.ok(out.includes(`The studio is open in your browser (port ${port}).`));
    assert.ok(!/https?:\/\//.test(out), "no http:// URL printed");
    await s.close();
  } finally {
    await rt.stop();
  }
});

test("a session that connects later gets the chat, and the page hears the link change", async () => {
  const root = makeProject({ git: true });
  const s = await openStudio({ root, opener: stubOpener(), log: () => {} });
  try {
    const page = { port: s.port, ctx: s.app.ctx };
    const live = await openLive(page, { tab: "tab_1" });
    const client = createLinkClient({
      port: s.port,
      token: readLinkToken(root),
      generation: s.generation,
      link: { linkId: "lnk_session1", pid: process.pid, client: "claude-code", channel: false },
    });
    await client.register();
    await waitFor(
      () => live.events.some((e) => e.event === "links" && e.data.links.length === 1),
      5000,
      "links event",
    );
    const sent = await httpRequest(s.port, {
      method: "POST",
      path: "/api/chat",
      headers: {
        "x-sprite-studio-token": s.app.ctx.token,
        origin: `http://127.0.0.1:${s.port}`,
        "content-type": "application/json",
        "x-pd-generation": String(s.generation),
      },
      body: { tabId: "tab_1", text: "hello" },
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.targetLinkId, "lnk_session1");
    const read = await client.chat("read", {});
    assert.equal(read.messages?.[0]?.text, "hello");
    client.stop();
    live.close();
  } finally {
    await s.close();
  }
});

test("closing the CLI host removes host.json and frees the lock for the next open", async () => {
  const root = makeProject({ git: true });
  const s = await openStudio({ root, opener: stubOpener(), log: () => {} });
  assert.equal(s.role, "host");
  await s.close();
  assert.equal(existsSync(studioPaths(root).hostFile), false);
  const again = await openStudio({ root, opener: stubOpener(), log: () => {} });
  try {
    assert.equal(again.role, "host");
    assert.notEqual(again.generation, s.generation, "a new host instance");
  } finally {
    await again.close();
  }
});
