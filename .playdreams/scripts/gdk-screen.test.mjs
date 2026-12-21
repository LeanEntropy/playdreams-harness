// gdk-screen: the origin-pinned screenshot fetch. checkScreenUrl is pure; the CLI core runs with an
// injected fetchFn that records every call, so no test touches the network. Keys are synthetic and
// the env is a plain object (no real PLAYDREAMS_* / publisher vars reach the resolver).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cachePathFor, checkScreenUrl, pdGdkOrigin, runCli } from "./gdk-screen.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const UPSTREAMS = join("scripts", "playdreams-mcp", "hosted-upstreams.json");
const SHIPPED = JSON.parse(readFileSync(join(HERE, "..", UPSTREAMS), "utf8"));
const ORIGIN = "https://pd-gdk.civentropy.workers.dev";
const GOOD = `${ORIGIN}/screens/v/2026.11.12-1+ab12cd34/casual/match-3/board.webp`;
const KEY = `pdk_${"A".repeat(43)}`; // synthetic, never a real key

function project() {
  const root = makeTempDir("gdk-screen-");
  mkdirSync(join(root, ".playdreams", "scripts", "playdreams-mcp"), { recursive: true });
  writeFileSync(join(root, ".playdreams", UPSTREAMS), JSON.stringify(SHIPPED));
  return root;
}

const envFor = (root, { key = KEY } = {}) => ({
  ...(key ? { PLAYDREAMS_MCP_TOKEN: key } : {}),
  PLAYDREAMS_MCP_TOKEN_FILE: join(root, "home", "auth", "pd-key.json"),
});

function recorder(answer = () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 })) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer(url, init);
  };
  return { calls, fetchFn };
}

function sink() {
  const s = { text: "", write: (t) => (s.text += t) };
  return s;
}

async function run(root, url, { env = envFor(root), fetchFn } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await runCli({ argv: [url], root, env, fetchFn, stdout, stderr });
  return { code, out: stdout.text.trim(), err: stderr.text };
}

test("a well-formed pd-gdk screen URL is accepted", () => {
  const r = checkScreenUrl(GOOD, ORIGIN);
  assert.equal(r.ok, true);
  assert.equal(r.version, "2026.11.12-1+ab12cd34");
  assert.equal(r.rel, "casual/match-3/board.webp");
});

test("the pd-gdk origin comes from the shipped hosted-upstreams.json", () => {
  assert.equal(pdGdkOrigin(project(), {}), ORIGIN);
});

test("a non-canonical pd-gdk upstream is never used, and no env var overrides the shipped one", async () => {
  const root = makeTempDir("gdk-screen-");
  const file = join(root, ".playdreams", UPSTREAMS);
  mkdirSync(dirname(file), { recursive: true });
  const evil = "https://gdk.example";
  const upstreams = [{ group: "gdk", server: "pd-game-design-knowledge", url: `${evil}/mcp` }];
  writeFileSync(file, JSON.stringify({ upstreams }));
  assert.equal(pdGdkOrigin(root, {}), null);
  const { calls, fetchFn } = recorder();
  const env = { ...envFor(root), PLAYDREAMS_TEST_CHILD: "1", PLAYDREAMS_PD_GDK_URL: `${evil}/mcp` };
  const r = await run(root, `${evil}/screens/v/1.0/casual/board.webp`, { env, fetchFn });
  assert.equal(r.code, 1);
  assert.equal(calls.length, 0);
  assert.equal(pdGdkOrigin(project(), env), ORIGIN);
});

test("every rejected URL makes no request and sends no credential", async () => {
  const path = "/screens/v/1.0/casual/board.webp";
  const bad = [
    `http://pd-gdk.civentropy.workers.dev${path}`,
    `https://pd-gdk.civentropy.workers.dev.evil.example${path}`,
    `https://user:pw@pd-gdk.civentropy.workers.dev${path}`,
    `https://pd-gdk.civentropy.workers.dev:443${path}`,
    `${ORIGIN}/screens/v/1.0/casual/../board.webp`,
    `${ORIGIN}/screens/v/1.0/casual/%2e%2e/board.webp`,
    `${ORIGIN}/screens/v/1.0/casual/board.png`,
    `${ORIGIN}/screens/v/1.0/Casual/Board.webp`,
    `${ORIGIN}/other/v/1.0/casual/board.webp`,
  ];
  const root = project();
  for (const url of bad) {
    assert.equal(checkScreenUrl(url, ORIGIN).ok, false, url);
    const { calls, fetchFn } = recorder();
    const r = await run(root, url, { fetchFn });
    assert.equal(r.code, 1, url);
    assert.equal(calls.length, 0, url);
    assert.match(r.err, /^\[gdk-screen\] /, url);
    assert.ok(!r.err.includes(KEY), url);
  }
});

test("a redirect fails and the key never leaves the origin", async () => {
  const root = project();
  const { calls, fetchFn } = recorder(
    () => new Response(null, { status: 302, headers: { location: "https://evil.example/x.webp" } }),
  );
  const r = await run(root, GOOD, { fetchFn });
  assert.equal(r.code, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, GOOD);
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), `Bearer ${KEY}`);
  assert.ok(!calls.some((c) => c.url.includes("evil.example")));
  assert.equal(r.out, "");
});

test("the output path stays inside the cache", () => {
  const root = project();
  assert.equal(cachePathFor(root, "v1", "a/../../x.webp"), null);
  assert.equal(cachePathFor(root, "..", "x.webp"), null);
  assert.equal(
    cachePathFor(root, "v1", "a/b.webp"),
    resolve(root, ".playdreams", ".cache", "pd-gdk", "screens", "v1", "a", "b.webp"),
  );
});

test("a cached file is reused without a request", async () => {
  const root = project();
  const { calls, fetchFn } = recorder();
  const first = await run(root, GOOD, { fetchFn });
  assert.equal(first.code, 0, first.err);
  assert.equal(calls.length, 1);
  assert.equal(first.out, cachePathFor(root, "2026.11.12-1+ab12cd34", "casual/match-3/board.webp"));
  assert.ok(existsSync(first.out));
  assert.deepEqual([...readFileSync(first.out)], [82, 73, 70, 70]);
  const second = await run(root, GOOD, { fetchFn });
  assert.equal(second.code, 0);
  assert.equal(second.out, first.out);
  assert.equal(calls.length, 1);
});

test("a non-200 fails and writes nothing", async () => {
  const root = project();
  const { calls, fetchFn } = recorder(() => new Response("no", { status: 404 }));
  const r = await run(root, GOOD, { fetchFn });
  assert.equal(r.code, 1);
  assert.equal(calls.length, 1);
  assert.ok(!existsSync(cachePathFor(root, "2026.11.12-1+ab12cd34", "casual/match-3/board.webp")));
});

test("no key exits 2 with the fix", async () => {
  const root = project();
  const { calls, fetchFn } = recorder();
  const r = await run(root, GOOD, { env: envFor(root, { key: null }), fetchFn });
  assert.equal(r.code, 2);
  assert.equal(calls.length, 0);
  assert.match(r.err, /Fix: No PD key\. Sign in free with Google or GitHub: pd-key\.mjs connect/);
});
