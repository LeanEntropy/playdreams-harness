import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "./action-registry.mjs";
import { openBrowser, openerArgv } from "./browser-open.mjs";
import { httpRequest, serveRoutes } from "./studio-testkit.mjs";
import { STUDIO_CORE_ACTIONS } from "./studio-tools.mjs";

const URL_WITH_AMP = "http://127.0.0.1:60946/sprite-studio?route=art&code=abc123";

function capture(platform) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { on() {}, unref() {} };
  };
  return { calls, open: (url) => openBrowser(url, { platform, spawnImpl }) };
}

test("windows opens through the URL protocol handler, never explorer.exe or cmd", () => {
  // explorer.exe splits a URL at '&': the browser got ?route=art without the code (BAD_TOKEN, no
  // chat panel) and the remainder opened a Documents window. cmd /c start splits it the same way.
  const [cmd, args] = openerArgv(URL_WITH_AMP, "win32");
  assert.equal(cmd, "rundll32.exe");
  assert.deepEqual(args, ["url.dll,FileProtocolHandler", URL_WITH_AMP]);
  assert.ok(!/explorer|cmd/i.test(cmd));
});

test("the URL is one intact argv element on every platform, with no shell", () => {
  for (const platform of ["win32", "darwin", "linux"]) {
    const c = capture(platform);
    c.open(URL_WITH_AMP);
    assert.equal(c.calls.length, 1, platform);
    const { args, opts } = c.calls[0];
    assert.equal(args.at(-1), URL_WITH_AMP, platform);
    assert.equal(args.filter((a) => a.includes("code=")).length, 1, platform);
    assert.equal(opts.shell, undefined, platform);
  }
  assert.deepEqual(openerArgv(URL_WITH_AMP, "darwin"), ["open", [URL_WITH_AMP]]);
  assert.deepEqual(openerArgv(URL_WITH_AMP, "linux"), ["xdg-open", [URL_WITH_AMP]]);
});

test("only http(s) URLs are opened: the protocol handler would launch a file or program", () => {
  for (const bad of [
    "file:///C:/Windows/System32/calc.exe",
    "C:\\x.exe",
    "javascript:alert(1)",
    "",
  ]) {
    const c = capture("win32");
    c.open(bad);
    assert.equal(c.calls.length, 0, bad);
  }
});

test("studio_open's code reaches /api/bootstrap intact: token and generation for the chat panel", async () => {
  const s = await serveRoutes();
  try {
    const open = STUDIO_CORE_ACTIONS.find((a) => a.name === "studio_open");
    const c = capture("win32");
    const r0 = await open.handler(
      { route: "gallery" },
      { ctx: { port: s.port }, bootstrap: s.bootstrap, opener: c.open },
    );
    const received = new URL(c.calls[0].args.at(-1));
    // The route is the page's path (the gallery shell), never a query nothing reads.
    assert.equal(received.pathname, "/art-studio/gallery");
    assert.equal(received.searchParams.get("route"), null);
    // No URL comes back: a model that printed one handed the artist a link that opens a sessionless
    // tab (NO_SESSION), since the code went to the browser and the codeless URL cannot start a session.
    assert.equal(r0.tab, "gallery");
    assert.equal(r0.message, "The studio is open in your browser.");
    assert.ok(!/https?:\/\/|127\.0\.0\.1|localhost/.test(JSON.stringify(r0)), JSON.stringify(r0));
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/bootstrap",
      headers: { origin: `http://127.0.0.1:${s.port}`, "content-type": "application/json" },
      body: { code: received.searchParams.get("code") },
    });
    // studio-chat.js mounts the panel only when sessionToken() && generation() are both set.
    assert.equal(r.status, 200);
    assert.equal(r.json.linkToken, s.ctx.token);
    assert.ok(r.json.generation !== undefined && r.json.generation !== null);
  } finally {
    await s.close();
  }
});

test("studio_open lands on the tab its route names; no route is Gallery; an unknown route is BAD_ARGS", async () => {
  const open = STUDIO_CORE_ACTIONS.find((a) => a.name === "studio_open");
  const deps = (c) => ({
    ctx: { port: 60946 },
    bootstrap: { issue: () => "c0de" },
    opener: c.open,
  });
  const cases = [
    [{ route: "gallery" }, "/art-studio/gallery"],
    [{ route: "sprites" }, "/art-studio"],
    [{}, "/art-studio/gallery"],
  ];
  for (const [args, path] of cases) {
    const c = capture("linux");
    const r = await invoke(
      "studio_open",
      args,
      { via: "mcp" },
      {
        actions: STUDIO_CORE_ACTIONS,
        deps: deps(c),
      },
    );
    const url = new URL(c.calls[0].args.at(-1));
    assert.equal(url.pathname, path, JSON.stringify(args));
    assert.equal(url.searchParams.get("code"), "c0de");
    assert.equal(r.tab, args.route ?? "gallery");
    assert.ok(!JSON.stringify(r).includes("127.0.0.1"), JSON.stringify(r));
  }
  for (const route of ["art", "Gallery", "../x"]) {
    const c = capture("linux");
    await assert.rejects(
      invoke(
        "studio_open",
        { route },
        { via: "mcp" },
        { actions: STUDIO_CORE_ACTIONS, deps: deps(c) },
      ),
      (e) => e.status === 400 && e.code === "BAD_ARGS",
      route,
    );
    assert.equal(c.calls.length, 0, route);
  }
  assert.equal(open.schema.properties.route.description.includes("e.g. art"), false);
});
