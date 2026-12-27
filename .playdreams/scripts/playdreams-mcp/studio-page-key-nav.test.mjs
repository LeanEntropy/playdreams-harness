// Keys and Settings are editable however the studio was opened. The page key used to live in page
// memory only, so the nav's full-page move from the Gallery (any plain studio_open) to Keys or
// Settings lost it and both pages went read-only; only /playdreams-keys, which lands on Keys with a
// fresh code, could edit. The studio's service worker now holds the key for the tab, in memory only:
// sessionStorage is on disk, where a game's own code could read it. These tests run
// the shell's real inline script in a vm against a real studio host, and keep the boundary: a
// foreign page, a keyless request and a fresh (capture) tab still cannot write.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BUDGET_ROUTE, ENV_ROUTE } from "./approvals.mjs";
import { browser, host, loadPage, memStorage } from "./studio-browser-testkit.mjs";
import { httpRequest } from "./studio-testkit.mjs";

const headers = (app, { key, origin } = {}) => ({
  "x-sprite-studio-token": app.ctx.token,
  origin: origin ?? `http://127.0.0.1:${app.port}`,
  "content-type": "application/json",
  "x-pd-generation": String(app.ctx.generation),
  ...(key ? { "x-pd-page-key": key } : {}),
});

/** A Keys save and a Settings save, both carrying `key` (and `origin`): their HTTP statuses. */
async function writeBoth(app, key, origin) {
  const got = await httpRequest(app.port, { path: ENV_ROUTE, headers: headers(app) });
  assert.equal(got.status, 200, got.text);
  const env = await httpRequest(app.port, {
    method: "POST",
    path: ENV_ROUTE,
    headers: headers(app, { key, origin }),
    body: {
      file: "project",
      version: got.json.version.project,
      changes: [{ key: "PD_DUMMY_TEST_VALUE", op: "set", value: "dummy-not-a-key" }],
    },
  });
  const budget = await httpRequest(app.port, {
    method: "POST",
    path: BUDGET_ROUTE,
    headers: headers(app, { key, origin }),
    body: { changes: { perRunUsd: 1 } },
  });
  return { env, budget };
}

test("a plain studio_open, then the nav to Keys and Settings: both pages hold the key and save", async () => {
  const { app, opened, origin } = await host();
  try {
    await app.invoke("studio_open", {}, { via: "mcp" });
    const tab = memStorage();
    const gallery = await loadPage(opened[0], tab, origin);
    assert.equal(gallery.ready.ok, true);
    assert.equal(gallery.pageKey, app.ctx.pageKey);
    for (const path of ["/art-studio/keys", "/art-studio/settings"]) {
      const page = await loadPage(`${origin}${path}`, tab, origin);
      assert.equal(page.ready.ok, true, path);
      assert.equal(page.pageKey, app.ctx.pageKey, `${path} kept the page key across the move`);
    }
    const { env, budget } = await writeBoth(
      app,
      (await loadPage(`${origin}/art-studio/keys`, tab, origin)).pageKey,
    );
    assert.equal(env.status, 200, env.text);
    assert.ok(!env.text.includes("dummy-not-a-key"), "no value in the response");
    assert.equal(budget.status, 200, budget.text);
  } finally {
    delete process.env.PD_DUMMY_TEST_VALUE;
    await app.close();
  }
});

test("/playdreams-keys (studio_open route keys) still lands on an editable Keys page", async () => {
  const { app, opened, origin } = await host();
  try {
    await app.invoke("studio_open", { route: "keys" }, { via: "mcp" });
    assert.equal(new URL(opened[0]).pathname, "/art-studio/keys");
    const page = await loadPage(opened[0], memStorage(), origin);
    assert.equal(page.pageKey, app.ctx.pageKey);
    const { env, budget } = await writeBoth(app, page.pageKey);
    assert.equal(env.status, 200, env.text);
    assert.equal(budget.status, 200, budget.text);
  } finally {
    delete process.env.PD_DUMMY_TEST_VALUE;
    await app.close();
  }
});

test("a foreign page, a keyless request and a fresh tab still cannot write", async () => {
  const { app, opened, origin } = await host();
  try {
    await app.invoke("studio_open", {}, { via: "mcp" });
    const key = (await loadPage(opened[0], memStorage(), origin)).pageKey;
    const foreign = await writeBoth(app, key, "http://evil.example");
    assert.equal(foreign.env.status, 403, foreign.env.text);
    assert.equal(foreign.budget.status, 403, foreign.budget.text);
    const keyless = await writeBoth(app, null);
    assert.equal(keyless.env.json.code, "BAD_PAGE_KEY");
    assert.equal(keyless.budget.json.code, "BAD_PAGE_KEY");
    // A capture's tab (given the token before the page loads) gets a session, no page key.
    const capture = await loadPage(`${origin}/art-studio/keys`, memStorage(), origin, {
      SS_PAGE: { linkToken: app.ctx.token },
    });
    // A key in the address is no way in: addresses are kept in the browser's history.
    const link = await loadPage(
      `${origin}/art-studio/keys#t=${app.ctx.token}`,
      memStorage(),
      origin,
    );
    assert.equal(link.ready.code, "NO_SESSION");
    assert.deepEqual([capture.ready.ok, capture.pageKey], [true, null]);
    // A tab that outlived its host: the stale key is refused, not honoured.
    const stale = await writeBoth(app, "f".repeat(64));
    assert.equal(stale.env.json.code, "BAD_PAGE_KEY");
  } finally {
    await app.close();
  }
});

// A real host's generation is its lock nonce, a hex string (studio-host-lock.mjs). The shell used to
// rebuild it on a codeless load (a reload, any nav link) as Number(ssGen): NaN for a nonce, so the
// chat (which starts only with a generation) silently never mounted after the first page.
test("a reload or nav keeps the host's nonce generation, so the chat still starts", async () => {
  const nonce = "a3f09c1e5b7d4e2f8a6c0b9d1e2f3a4b";
  const { app, opened, origin } = await host({ generation: nonce });
  try {
    await app.invoke("studio_open", {}, { via: "mcp" });
    const tab = memStorage();
    const first = await loadPage(opened[0], tab, origin);
    assert.equal(first.generation, nonce);
    for (const path of ["/art-studio/gallery", "/art-studio/images", "/art-studio/characters"]) {
      const page = await loadPage(`${origin}${path}`, tab, origin);
      assert.equal(page.ready.ok, true, path);
      assert.equal(page.generation, nonce, `${path} kept the generation the chat sends`);
    }
    const history = await httpRequest(app.port, {
      path: "/api/chat/history",
      headers: { ...headers(app), "x-pd-generation": String(first.generation) },
    });
    assert.equal(history.status, 200, history.text);
  } finally {
    await app.close();
  }
});

test("nothing the browser saves signs anyone in, and reloads and several tabs keep the session", async () => {
  const { app, opened, origin } = await host({ generation: "b4e19c1e5b7d4e2f8a6c0b9d1e2f3a4c" });
  const { token, pageKey } = app.ctx;
  try {
    const [one, two] = [memStorage(), memStorage()];
    for (const tab of [one, two]) {
      await app.invoke("studio_open", {}, { via: "mcp" });
      assert.ok((await loadPage(opened.at(-1), tab, origin)).pageKey === pageKey);
    }
    const both = async (path = "/art-studio/gallery") => {
      for (const tab of [one, two]) {
        const page = await loadPage(`${origin}${path}`, tab, origin);
        assert.ok(page.linkToken === token && page.pageKey === pageKey);
      }
    };
    await both();
    browser.restart(); // it was idle: each page gives its keys back as it goes
    await both("/art-studio/images");
    for (const saved of [one.all(), two.all()])
      for (const secret of [token, pageKey, new URL(opened[0]).searchParams.get("code")])
        assert.equal(saved.includes(secret), false);

    // A restored tab: its old page never said goodbye. Another tab of this same host lends.
    browser.restart();
    delete one.page;
    assert.ok((await loadPage(`${origin}/art-studio/keys`, one, origin)).pageKey === pageKey);
    // Not for a tab of another host's session, nor for one that never had any.
    browser.restart();
    delete one.page;
    one.setItem("ssGen", "0".repeat(32));
    assert.equal(
      (await loadPage(`${origin}/art-studio/keys`, one, origin)).ready.code,
      "NO_SESSION",
    );
    const bookmark = await loadPage(`${origin}/art-studio/keys`, memStorage(), origin);
    assert.equal(bookmark.ready.code, "NO_SESSION");
    // A page key that the host refused stays away after a reload.
    await (await loadPage(`${origin}/art-studio/keys`, two, origin)).drop();
    const later = await loadPage(`${origin}/art-studio/keys`, two, origin);
    assert.deepEqual([later.ready.ok, later.pageKey], [true, null]);
  } finally {
    await app.close();
  }
});
