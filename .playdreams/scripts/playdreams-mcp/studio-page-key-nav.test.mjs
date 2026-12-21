// Keys and Settings are editable however the studio was opened. The page key used to live in page
// memory only, so the nav's full-page move from the Gallery (any plain studio_open) to Keys or
// Settings lost it and both pages went read-only; only /playdreams-keys, which lands on Keys with a
// fresh code, could edit. The shell now keeps the key in the tab's sessionStorage. These tests run
// the shell's real inline script in a vm against a real studio host, and keep the boundary: a
// foreign page, a keyless request and a fresh (capture) tab still cannot write.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { renderShell, SHELL_PATHS } from "../sprite-studio-shell.mjs";
import { BUDGET_ROUTE, ENV_ROUTE } from "./approvals.mjs";
import { createStudioApp } from "./studio-app.mjs";
import { httpRequest, ignoredStoreDeps, makeProject } from "./studio-testkit.mjs";

const routeOf = (path) => Object.entries(SHELL_PATHS).find(([, p]) => p === path)?.[0];

/** The shell's inline session script for a route (the one that defines SS_READY). */
function sessionScript(route) {
  const html = renderShell({ route });
  const blocks = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const s = blocks.find((b) => b.includes("SS_READY"));
  assert.ok(s, `no session script on ${route}`);
  return s;
}

const memStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
};

/** One page load in one tab: `storage` is the tab's sessionStorage; fetch goes to the host. */
async function loadPage(href, storage, origin) {
  const u = new URL(href);
  const sandbox = {
    URLSearchParams,
    JSON,
    Number,
    String,
    Object,
    location: { hash: u.hash, search: u.search, pathname: u.pathname },
    history: { replaceState: () => {} },
    sessionStorage: storage,
    fetch: (path, init = {}) =>
      fetch(`${origin}${path}`, { ...init, headers: { ...init.headers, Origin: origin } }),
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(sessionScript(routeOf(u.pathname)), sandbox);
  const ready = await sandbox.SS_READY;
  return {
    ready,
    pageKey: sandbox.SS_PAGE?.pageKey ?? null,
    generation: sandbox.SS_PAGE?.generation,
  };
}

async function host({ generation = 1 } = {}) {
  const root = makeProject();
  writeFileSync(join(root, ".gitignore"), ".env\n");
  const opened = [];
  const app = await createStudioApp({
    root,
    generation,
    hostLinkId: "lnk_h1",
    storeDeps: ignoredStoreDeps,
    isAlive: () => true,
    opener: (u) => opened.push(u),
    login: null,
    osEnvSnapshot: {},
  });
  return { app, opened, origin: `http://127.0.0.1:${app.port}` };
}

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
    // A capture's tab (token in the fragment, its own sessionStorage) gets a session, no page key.
    const capture = await loadPage(
      `${origin}/art-studio/keys#t=${app.ctx.token}`,
      memStorage(),
      origin,
    );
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
