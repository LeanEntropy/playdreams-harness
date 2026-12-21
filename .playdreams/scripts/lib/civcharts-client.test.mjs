// civcharts-client: key lookup, the request, error mapping, retry/cooldown and the auth probe.
// Every fetch is stubbed; no network. Keys are synthetic canaries.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { CivchartsError, checkInput, civchartsGet, civchartsKey } from "./civcharts-client.mjs";
import { resetAuthMemory } from "./civcharts-http.mjs";
import { ENV_NAME, json, KEY, project, stub } from "./civcharts-testkit.mjs";
import { containsSecretShape } from "./redact-secrets.mjs";
import { spawnEnvForTests } from "./test-tmp.mjs";

const get = (root, fetchImpl, extra = {}) =>
  civchartsGet({ root, endpoint: "charts", osEnv: {}, fetchImpl, sleep: async () => {}, ...extra });
async function rejects(p) {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof CivchartsError, String(e));
    assert.match(e.message, /^civcharts unavailable: /);
    return e;
  }
  assert.fail("expected a CivchartsError");
}
function storeText(root) {
  const dir = join(root, ".playdreams", "var", "cache", "civcharts");
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {}
  return names.map((n) => readFileSync(join(dir, n), "utf8")).join("\n");
}

test("the key: project file, then OS; none → no key; the precedence comes from resolveEnv", () => {
  assert.equal(civchartsKey({ root: project(), osEnv: {} }).key, KEY);
  assert.equal(civchartsKey({ root: project(), osEnv: {} }).layer, "project");
  assert.equal(civchartsKey({ root: project(null), osEnv: {} }).reason, "no key");
  assert.equal(
    civchartsKey({ root: project(null), osEnv: { CIVCHARTS_API_KEY: KEY } }).layer,
    "os",
  );
});

test("input checks run before any key lookup or request", () => {
  assert.match(checkInput("nope"), /unknown endpoint/);
  assert.match(checkInput("game", {}), /needs an id/);
  assert.match(checkInput("game", { id: "com.foo" }), /android:/);
  assert.equal(checkInput("game", { id: "android:com.foo.bar" }), null);
  assert.equal(checkInput("history", { id: "ios:12345", from: "2026-01-01" }), null);
  assert.match(checkInput("search", {}), /needs q/);
  assert.match(checkInput("charts", { label: "x" }), /does not take label/);
  assert.match(checkInput("game", { id: "ios:1" }, true), /all is not supported/);
});

test("no key → unavailable, no request; an env config error → unavailable", async () => {
  resetAuthMemory();
  const s = stub(() => json({ data: [] }));
  const e = await rejects(get(project(null), s.fetchImpl));
  assert.equal(e.kind, "unavailable");
  assert.match(e.message, /no key/);
  assert.equal(s.calls.length, 0);
  const root = project(null);
  writeFileSync(join(root, ENV_NAME), "PUBLISHER_ENV_FILE=relative/x\n");
  assert.match((await rejects(get(root, s.fetchImpl))).message, /env config error/);
});

test("the request: Bearer header, no redirect follow, key never in URL, result or cache", async () => {
  resetAuthMemory();
  const root = project();
  const s = stub(() =>
    json({ data: [{ id: "android:a" }], next: null, asOf: "2026-11-25" }, 200, {
      "x-request-cost": "1",
      "ratelimit-remaining": "99",
    }),
  );
  const r = await get(root, s.fetchImpl, { params: { store: "android", limit: 3 } });
  assert.deepEqual(r.data, [{ id: "android:a" }]);
  assert.equal(r.meta.remaining, 99);
  const { url, init } = s.calls[0];
  assert.equal(new URL(url).origin, "https://civcharts.com");
  assert.equal(new URL(url).pathname, "/api/v1/charts");
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.redirect, "manual");
  assert.equal(url.includes(KEY), false);
  assert.equal(JSON.stringify(r).includes(KEY), false);
  assert.equal(storeText(root).includes(KEY.slice(3)), false);
  assert.equal(containsSecretShape(storeText(root)), false);
});

test("error mapping: unavailable codes vs API errors; 3xx is never followed", async () => {
  const cases = [
    [503, "busy", "unavailable"],
    [503, "apiOff", "unavailable"],
    [429, "dailyLimit", "unavailable"],
    [500, "oops", "unavailable"],
    [404, "notFound", "api"],
    [403, "noApiAccess", "api"],
    [401, "badKey", "api"],
  ];
  for (const [status, code, kind] of cases) {
    resetAuthMemory();
    const s = stub(() => json({ error: { code, message: `${code} said ${KEY}` } }, status));
    const e = await rejects(get(project(), s.fetchImpl));
    assert.equal(e.kind, kind, code);
    assert.equal(e.code, code);
    assert.equal(e.message.includes(KEY.slice(3)), false, "redacted");
  }
  resetAuthMemory();
  const r = stub(
    () => new Response("", { status: 302, headers: { location: "https://evil.test/" } }),
  );
  assert.equal((await rejects(get(project(), r.fetchImpl))).code, "redirect");
  assert.equal(r.calls.length, 1);
});

test("Retry-After ≤ 10 s is retried once; a longer one is not and sets a cooldown", async () => {
  resetAuthMemory();
  const root = project();
  const slept = [];
  const s = stub((_u, n) =>
    n === 1 ? json({ error: { code: "busy" } }, 503, { "retry-after": "2" }) : json({ data: [] }),
  );
  await get(root, s.fetchImpl, { sleep: async (ms) => slept.push(ms) });
  assert.deepEqual(slept, [2000]);
  assert.equal(s.calls.length, 2);
  const root2 = project();
  const t = stub(() => json({ error: { code: "busy" } }, 503, { "retry-after": "30" }));
  await rejects(get(root2, t.fetchImpl));
  const again = await rejects(get(root2, t.fetchImpl, { fresh: true }));
  assert.match(again.message, /cooling down/);
  assert.equal(t.calls.length, 1);
});

test("auth: ten simultaneous calls send ONE probe; a 401 blocks the key until its file changes", async () => {
  resetAuthMemory();
  const root = project();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const s = stub(async () => {
    await gate;
    return json({ error: { code: "badKey", message: "bad key" } }, 401);
  });
  const calls = Array.from({ length: 10 }, (_, i) =>
    get(root, s.fetchImpl, { params: { limit: i + 1 } }).catch((e) => e),
  );
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.calls.length, 1, "one request while the probe is pending");
  release();
  const errs = await Promise.all(calls);
  assert.ok(errs.every((e) => e instanceof CivchartsError));
  assert.equal(s.calls.length, 1);
  resetAuthMemory(); // a new process: the block is on disk
  await rejects(get(root, s.fetchImpl, { params: { limit: 99 } }));
  assert.equal(s.calls.length, 1, "known-bad key sends nothing");
  writeFileSync(join(root, ENV_NAME), `CIVCHARTS_API_KEY=${KEY}x\n`);
  const ok = stub(() => json({ data: [] }));
  await get(root, ok.fetchImpl);
  assert.equal(ok.calls.length, 1, "a changed env file allows a new probe");
});

test("auth: a second PROCESS sends nothing while this one holds the probe lock", async () => {
  resetAuthMemory();
  const root = project();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const s = stub(async () => {
    await gate;
    return json({ data: [] });
  });
  const mine = get(root, s.fetchImpl);
  await new Promise((r) => setTimeout(r, 50));
  const client = pathToFileURL(join(import.meta.dirname, "civcharts-client.mjs")).href;
  const code = `const { civchartsGet } = await import(${JSON.stringify(client)});
let n = 0;
try { await civchartsGet({ root: ${JSON.stringify(root)}, endpoint: "charts", params: { limit: 7 }, osEnv: {},
  fetchImpl: async () => { n++; return new Response("{}"); } }); console.log("ok", n); }
catch (e) { console.log(e.code, n); }`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
    timeout: 30_000,
  });
  release();
  await mine;
  assert.equal(child.stdout.trim(), "authProbe 0", child.stderr);
});

test("auth: an unwritable store refuses an unverified key; a verified one keeps working", async () => {
  resetAuthMemory();
  const root = project();
  const ok = stub(() => json({ data: [] }));
  await get(root, ok.fetchImpl, { fresh: true }); // verified in this process
  const broken = (code) => ({
    readPage: () => null,
    writePage: () => code,
    cooldown: () => null,
    setCooldown() {},
    readAuth: () => null,
    writeAuth: () => code,
    acquireProbe() {
      throw Object.assign(new Error("x"), { code });
    },
    releaseProbe() {},
  });
  const r = await get(root, ok.fetchImpl, { store: broken("ENOSPC") });
  assert.equal(r.meta.cache, "off: ENOSPC");
  resetAuthMemory();
  const e = await rejects(get(root, ok.fetchImpl, { store: broken("EACCES") }));
  assert.equal(e.code, "authState");
  assert.match(e.message, /EACCES/);
  assert.equal(ok.calls.length, 2);
});
