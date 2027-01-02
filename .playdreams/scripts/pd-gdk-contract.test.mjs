// pd-gdk contract: mcp-probe's HTTP mode against the shipped mock (lib/pd-gdk-mock.mjs) built from
// .playdreams/mcp-contracts/pd-gdk.tools.json — the composed/installed/base entry selection, the
// schema deep-equal check, the no-key and old-token verdicts, and the OD-12 key order as the
// headers helper resolves it. Every CLI run is hermetic: synthetic keys in temp dirs only, the real
// PLAYDREAMS_* / publisher vars scrubbed, HOME and the key-file path pointed into the temp project.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawn } from "./lib/env-child.mjs";
import { classifyGdkFailure } from "./lib/gdk-failure.mjs";
import { startMockPdGdk } from "./lib/pd-gdk-mock.mjs";
import { PD_GDK_ORIGIN, PD_TEMPLATES_ORIGIN } from "./lib/pd-origins.mjs";
import { routePreload } from "./lib/test-route-fetch.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE = join(HERE, "mcp-probe.mjs");
const CONTRACT = JSON.parse(
  readFileSync(join(HERE, "..", "mcp-contracts", "pd-gdk.tools.json"), "utf8"),
);
// The entry shape the probe builds from the shipped upstream (hosted-support hostedServerEntry).
const BASE_ENTRY = {
  type: "http",
  headersHelper: "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN",
};
const UPSTREAMS = [".playdreams", "scripts", "playdreams-mcp", "hosted-upstreams.json"];
// Synthetic PD-key-shaped values (never a real key).
const KEY_A = `pdk_${"A".repeat(43)}`;
const KEY_B = `pdk_${"B".repeat(43)}`;
const OLD_TOKEN = "a".repeat(64);
// Only a canonical URL carries the PD key (plan §10): entries name canonical origins and the probe
// child reaches the loopback mocks through a `node --import` transport routing each origin to one.
// The installed / --entry entry uses GDK_ORIGIN; the shipped upstream a second canonical origin.
const GDK_ORIGIN = PD_GDK_ORIGIN;
const BASE_ORIGIN = PD_TEMPLATES_ORIGIN;
const ENTRY = () => ["--entry", JSON.stringify(entryFor(`${GDK_ORIGIN}/mcp`))];

const entryFor = (url) => ({ ...BASE_ENTRY, url });
const writeJson = (p, v) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
};

function project({ envKey, fileKey, mcpUrl, baseUrl, entryMock } = {}) {
  const root = makeTempDir("pd-gdk-contract-");
  mkdirSync(root, { recursive: true });
  const keyFile = join(root, "home", "auth", "pd-key.json");
  if (envKey) writeFileSync(join(root, ".env"), `PLAYDREAMS_MCP_TOKEN=${envKey}\n`);
  if (fileKey) writeJson(keyFile, { key: fileKey });
  if (mcpUrl)
    writeJson(join(root, ".mcp.json"), {
      mcpServers: { "pd-game-design-knowledge": entryFor(`${GDK_ORIGIN}/mcp`) },
    });
  const routes = {};
  const gdkMock = mcpUrl ?? entryMock;
  if (gdkMock) routes[GDK_ORIGIN] = new URL(gdkMock).origin;
  if (baseUrl) {
    routes[BASE_ORIGIN] = new URL(baseUrl).origin;
    writeJson(join(root, ".playdreams", "config.json"), { engine: "godot" });
    writeJson(join(root, ".playdreams", "engines", "godot", "mcp.json"), { mcpServers: {} });
    writeJson(join(root, ".playdreams", "mcp-base.json"), { mcpServers: {} });
    writeJson(join(root, ...UPSTREAMS), {
      upstreams: [{ group: "gdk", server: "pd-game-design-knowledge", url: `${BASE_ORIGIN}/mcp` }],
    });
  }
  const preload = Object.keys(routes).length ? routePreload(root, routes) : null;
  return { root, keyFile, preload };
}

function hermeticEnv({ root, keyFile }) {
  const env = spawnEnvForTests();
  for (const k of Object.keys(env))
    if (/^PLAYDREAMS_/i.test(k) || /PUBLISHER/i.test(k) || /TOKEN/i.test(k)) delete env[k];
  return {
    ...env,
    PLAYDREAMS_TEST_CHILD: "1",
    PLAYDREAMS_MCP_TOKEN_FILE: keyFile,
    HOME: join(root, "home"),
    USERPROFILE: join(root, "home"),
    HARNESS_TELEMETRY: "0",
  };
}

function runProbe(proj, args, server = "pd-game-design-knowledge") {
  return new Promise((done) => {
    const pre = proj.preload ? ["--import", proj.preload] : [];
    const argv = [...pre, PROBE, server, "--root", proj.root, "--json", ...args];
    const child = spawn(process.execPath, argv, {
      cwd: proj.root,
      env: hermeticEnv(proj),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("close", (code) => {
      let v = null;
      try {
        v = JSON.parse(out);
      } catch {
        /* reported below */
      }
      done({ code, v, out, err });
    });
  });
}

const auths = (mock) => mock.requests.map((r) => r.headers.authorization ?? null);

test("the probe passes against the composed entry with the user key", async () => {
  const mock = await startMockPdGdk({ contract: CONTRACT, key: KEY_A });
  try {
    const proj = project({ fileKey: KEY_A, entryMock: mock.url });
    const r = await runProbe(proj, ENTRY());
    assert.equal(r.v?.status, "pass", `${r.out}\n${r.err}`);
    assert.equal(r.code, 0);
    for (const c of ["probe:init", "probe:tools", "probe:schemas"])
      assert.equal(r.v.checks[c]?.ok, true, `${c}: ${JSON.stringify(r.v.checks[c])}`);
    assert.ok(auths(mock).every((a) => a === `Bearer ${KEY_A}`));
  } finally {
    await mock.close();
  }
});

test("the probe reads the installed entry by default and the shipped upstream with --from-base", async () => {
  const installed = await startMockPdGdk({ contract: CONTRACT, key: KEY_A, pageSize: 3 });
  const base = await startMockPdGdk({ contract: CONTRACT, key: KEY_A });
  try {
    const proj = project({ fileKey: KEY_A, mcpUrl: installed.url, baseUrl: base.url });
    const a = await runProbe(proj, []);
    assert.equal(a.v?.status, "pass", `${a.out}\n${a.err}`);
    assert.ok(installed.requests.some((q) => q.method === "tools/list"));
    assert.ok(installed.requests.filter((q) => q.method === "tools/list").length > 1, "paged");
    assert.equal(base.requests.length, 0);
    const b = await runProbe(proj, ["--from-base"]);
    assert.equal(b.v?.status, "pass", `${b.out}\n${b.err}`);
    assert.ok(base.requests.some((q) => q.method === "tools/list"));
    // the old CLI id still names the same server, and the contract stays keyed by service id
    const c = await runProbe(proj, ["--from-base"], "pd-gdk");
    assert.equal(c.v?.status, "pass", `${c.out}\n${c.err}`);
  } finally {
    await installed.close();
    await base.close();
  }
});

test("a served schema that drifted fails probe:schemas", async () => {
  const drifted = structuredClone(CONTRACT);
  delete drifted.tools.find((t) => t.name === "search_genres").inputSchema.properties.limit;
  const mock = await startMockPdGdk({ contract: drifted, key: KEY_A });
  try {
    const proj = project({ fileKey: KEY_A, entryMock: mock.url });
    const r = await runProbe(proj, ENTRY());
    assert.equal(r.v?.status, "fail", `${r.out}\n${r.err}`);
    assert.equal(r.code, 1);
    assert.equal(r.v.checks["probe:schemas"]?.ok, false);
    assert.match(r.v.checks["probe:schemas"].detail, /search_genres/);
    assert.doesNotMatch(r.v.checks["probe:schemas"].detail, /get_taxonomy/);
  } finally {
    await mock.close();
  }
});

test("no key is unverifiable, exit 2", async () => {
  const mock = await startMockPdGdk({ contract: CONTRACT });
  try {
    const proj = project({ entryMock: mock.url });
    const r = await runProbe(proj, ENTRY());
    assert.equal(r.v?.status, "unverifiable", `${r.out}\n${r.err}`);
    assert.equal(r.code, 2);
    assert.match(r.v.reason, /no key/);
    assert.ok(
      auths(mock).every((a) => a === null),
      "no Authorization reached the mock",
    );
  } finally {
    await mock.close();
  }
});

test("mcp-headers serves the key in the OD-12 order", async () => {
  const mock = await startMockPdGdk({ contract: CONTRACT });
  try {
    const cases = [
      [{ envKey: KEY_A, fileKey: KEY_B }, KEY_A, ".env beats the user file"],
      [{ fileKey: KEY_B }, KEY_B, "the user file alone"],
      [{ envKey: OLD_TOKEN, fileKey: KEY_B }, KEY_B, "an old token never hides a PD key"],
    ];
    for (const [opts, want, why] of cases) {
      mock.requests.length = 0;
      const r = await runProbe(project({ ...opts, entryMock: mock.url }), ENTRY());
      assert.equal(r.v?.status, "pass", `${why}: ${r.out}\n${r.err}`);
      assert.ok(mock.requests.length > 0, why);
      assert.ok(
        auths(mock).every((a) => a === `Bearer ${want}`),
        `${why}: wrong key served`,
      );
    }
  } finally {
    await mock.close();
  }
});

test("an old asset-bank token alone is unverifiable", async () => {
  const mock = await startMockPdGdk({ contract: CONTRACT, key: KEY_A });
  try {
    const proj = project({ envKey: OLD_TOKEN, entryMock: mock.url });
    const r = await runProbe(proj, ENTRY());
    assert.equal(r.v?.status, "unverifiable", `${r.out}\n${r.err}`);
    assert.equal(r.code, 2);
    assert.equal(r.v.reason, "missing");
    assert.equal(mock.requests[0]?.status, 401);
  } finally {
    await mock.close();
  }
});

test("the mock answers tool calls with synthetic bodies and the Worker's typed errors", async () => {
  const mock = await startMockPdGdk({
    contract: CONTRACT,
    bodies: { get_taxonomy: { content: [] } },
  });
  const call = async (name) => {
    const res = await fetch(mock.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.deepEqual((await call("get_taxonomy")).body.result, { content: [] });
    assert.equal((await call("search_genres")).body.result.content[0].text, "synthetic");
    const want = {
      rate_limited: { error: "rate_limited", retryAfterSec: 60 },
      quota_exhausted: { error: "quota_exhausted" },
      scope_forbidden: { error: "scope_forbidden" },
      content_unavailable: { error: "content_unavailable", retryAfterSec: 30 },
    };
    for (const [failWith, shape] of Object.entries(want)) {
      mock.state.failWith = failWith;
      const { result } = (await call("search_genres")).body;
      assert.equal(result.isError, true);
      assert.deepEqual(JSON.parse(result.content[0].text), shape);
    }
    mock.state.failWith = "500";
    assert.equal((await call("search_genres")).status, 500);
  } finally {
    await mock.close();
  }
});

// A scripted Civi discovery (search_genres -> get_genre_details), each tool result fed to
// classifyGdkFailure, the doctrine's action taken: one retry on retry 1 (after waitSec when given),
// stop on anything else that is not `continue`.
async function discover(url, { wait = async () => {} } = {}) {
  let id = 1;
  const call = async (name, args) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: id++,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const body = await res.json().catch(() => null);
    return { httpStatus: res.status, result: body?.result };
  };
  const steps = [
    ["search_genres", { query: "match three" }],
    ["get_genre_details", { genre_id: "casual/puzzle/match-3" }],
  ];
  const actions = [];
  for (const [name, args] of steps) {
    let v = classifyGdkFailure({ toolsPresent: true, ...(await call(name, args)), thing: name });
    actions.push(v.action);
    if (v.retry === 1) {
      if (v.waitSec) await wait(v.waitSec);
      v = classifyGdkFailure({ toolsPresent: true, ...(await call(name, args)), thing: name });
      actions.push(v.action);
    }
    if (v.action !== "continue") return { outcome: v, actions };
  }
  return { outcome: { action: "continue" }, actions };
}

test("a scripted Civi discovery meets the doctrine outcome for every row", async () => {
  const notFound = {
    content: [{ type: "text", text: "Genre not found: casual/x" }],
    isError: true,
  };
  const rows = [
    [{}, "continue", 2],
    [
      { failWith: "rate_limited", retryAfterSec: { rate_limited: 120 } },
      "retry-once-then-internal",
      2,
    ],
    [{ failWith: "content_unavailable" }, "retry-once-then-internal", 2],
    [{ failWith: "500" }, "retry-once-then-internal", 2],
    [{ failWith: "quota_exhausted" }, "ask-before-continuing", 1],
    [{ failWith: "scope_forbidden" }, "ask-before-continuing", 1],
    [{ bodies: { get_genre_details: notFound } }, "search-then-valid-id", 2],
  ];
  for (const [opts, action, calls] of rows) {
    const mock = await startMockPdGdk({ contract: CONTRACT, ...opts });
    try {
      const r = await discover(mock.url);
      const why = JSON.stringify(opts);
      assert.equal(r.outcome.action, action, why);
      assert.equal(mock.requests.filter((q) => q.method === "tools/call").length, calls, why);
    } finally {
      await mock.close();
    }
  }
  for (const reason of [
    "missing",
    "rotated",
    "revoked",
    "suspended",
    "untrusted-folder",
    "unknown",
  ])
    assert.equal(
      classifyGdkFailure({ toolsPresent: false, status: { reason } }).action,
      "ask-before-continuing",
      reason,
    );
  assert.equal(
    classifyGdkFailure({ toolsPresent: false, status: { reason: "ok" } }).action,
    "ask-before-continuing",
  );
  assert.equal(
    classifyGdkFailure({ toolsPresent: false, status: { reason: "unreachable" } }).action,
    "retry-once-then-internal",
  );
});

test("rate_limited with retryAfterSec 5 is retried exactly once", async () => {
  const mock = await startMockPdGdk({
    contract: CONTRACT,
    failWith: "rate_limited",
    retryAfterSec: { rate_limited: 5 },
  });
  const waits = [];
  try {
    const r = await discover(mock.url, {
      wait: async (sec) => {
        waits.push(sec);
        mock.state.failWith = null; // the limit lifts while we wait
      },
    });
    assert.deepEqual(waits, [5]);
    assert.deepEqual(r.actions, ["wait-and-retry", "continue", "continue"]);
    assert.equal(r.outcome.action, "continue");
    const names = mock.requests
      .filter((q) => q.method === "tools/call")
      .map((q) => q.body.params.name);
    assert.deepEqual(names, ["search_genres", "search_genres", "get_genre_details"]);
  } finally {
    await mock.close();
  }
});

test("a rate limit that does not lift stops after the one retry", async () => {
  const mock = await startMockPdGdk({
    contract: CONTRACT,
    failWith: "rate_limited",
    retryAfterSec: { rate_limited: 5 },
  });
  try {
    const r = await discover(mock.url);
    assert.deepEqual(r.actions, ["wait-and-retry", "wait-and-retry"]);
    assert.equal(mock.requests.filter((q) => q.method === "tools/call").length, 2);
  } finally {
    await mock.close();
  }
});
