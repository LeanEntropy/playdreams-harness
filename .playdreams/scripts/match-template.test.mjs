import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { templatesToken } from "./lib/pd-key-resolve.mjs";
import { PD_ASSETS_ORIGIN, PD_TEMPLATES_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import {
  fetchIndex,
  loadFallbackIndexSync,
  parseCliArgs,
  recordNone,
  scoreTemplates,
  signInNote,
} from "./match-template.mjs";
import { loadState, saveState, STATE_PATH } from "./scope-state.mjs";

test("recordNone refuses even a weak match and leaves the ledger untouched", () => {
  const root = makeTempDir("tmpl-match-");
  const path = join(root, STATE_PATH);
  saveState({ engine: { engine: "godot" } }, path);
  const before = readFileSync(path, "utf8");
  const result = recordNone({ ranked: [{ id: "mahjong", score: 9 }], engine: "godot", root });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "matches");
  assert.equal(loadState(path).templateScan, undefined);
  assert.equal(readFileSync(path, "utf8"), before);
});

test("recordNone stamps an empty Godot ranking with no template id", () => {
  const root = makeTempDir("tmpl-none-");
  const path = join(root, STATE_PATH);
  saveState({ engine: { engine: "godot" } }, path);
  assert.deepEqual(recordNone({ ranked: [], engine: "godot", query: "odd orbit", root }), {
    ok: true,
  });
  const { templateScan } = loadState(path);
  assert.equal(templateScan.status, "none");
  assert.equal(templateScan.templateId, null);
  assert.equal(templateScan.notes, 'query: "odd orbit"');
  assert.ok(templateScan.decidedAt);
});

test("recordNone refuses web before touching a ledger", () => {
  let stamps = 0;
  const result = recordNone({ ranked: [], engine: "web", stamp: () => stamps++ });
  assert.deepEqual(result, { ok: false, reason: "web" });
  assert.equal(stamps, 0);
});

test("--record-none is consumed without changing the search", () => {
  const p = parseCliArgs(["calm", "--record-none", "mahjong", "--engine", "godot"]);
  assert.equal(p.query, "calm mahjong");
  assert.equal(p.recordNone, true);
  assert.equal(parseCliArgs(["mahjong"]).recordNone, false);
});

// No catalog URL, publisher settings or real key file in the child's environment.
function cli(root, script, ...args) {
  return spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
    cwd: root,
    encoding: "utf8",
    env: spawnEnvForTests({
      HARNESS_TELEMETRY: "none",
      PLAYDREAMS_MCP_TOKEN_FILE: join(root, "absent.json"),
      GIT_CEILING_DIRECTORIES: join(root, ".."),
    }),
    harnessChild: true,
  });
}

test("--record-none exits 1 on matches and web, writes only on an empty project scan", () => {
  const root = makeTempDir("tmpl-cli-");
  const path = join(root, STATE_PATH);
  const run = (...args) => cli(root, "match-template.mjs", ...args, "--record-none");
  assert.equal(run("zzzz", "--engine", "web").status, 1);
  assert.equal(loadState(path), null);
  saveState({ engine: { engine: "godot" } }, path);
  const before = readFileSync(path, "utf8");
  const match = run("mahjong");
  assert.equal(match.status, 1);
  assert.match(match.stderr, /\[X\] FAIL.*STOP and ask the user/);
  assert.match(match.stdout, /STOP and ask the user/);
  assert.equal(readFileSync(path, "utf8"), before);
  const empty = run("zzzz", "--genre", "unlisted/genre", "--json");
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).query, "zzzz");
  const { templateScan } = loadState(path);
  assert.equal(templateScan.status, "none");
  assert.match(templateScan.notes, /zzzz/);
  assert.match(templateScan.notes, /unlisted\/genre/);
});

test("an empty scan without a project ledger is unverifiable and creates no ledger", () => {
  const root = makeTempDir("tmpl-no-ledger-");
  const result = cli(root, "match-template.mjs", "zzzz", "--engine", "godot", "--record-none");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /UNVERIFIABLE.*scope-state\.json/);
  assert.equal(loadState(join(root, STATE_PATH)), null);
});

test("--record-none cannot manufacture an empty scan by omitting the idea or changing engines", () => {
  const root = makeTempDir("tmpl-project-");
  const path = join(root, STATE_PATH);
  saveState({ engine: { engine: "godot" } }, path);
  for (const args of [[], ["mahjong", "--engine", "unity"]]) {
    const result = cli(root, "match-template.mjs", "--record-none", ...args);
    assert.equal(result.status, 1);
    assert.equal(loadState(path).templateScan, undefined);
  }
});

test("direct scope-state CLI honors both user overrides only for valid inputs", () => {
  const root = makeTempDir("tmpl-override-");
  const path = join(root, STATE_PATH);
  const feature = { id: "F1", fixAttempts: 3, fixBudget: 3 };
  saveState({ feature }, path);
  const run = (...args) => cli(root, "scope-state-cli.mjs", ...args);
  const budget = (id, n) => run("set-fix-budget", "--feature", id, "--n", n);
  assert.notEqual(budget("F2", "5").status, 0);
  assert.notEqual(budget("F1", "0").status, 0);
  assert.notEqual(budget("F1", "4.5").status, 0);
  assert.deepEqual(loadState(path), { feature });
  assert.equal(budget("F1", "5").status, 0);
  assert.deepEqual(loadState(path).feature, { ...feature, fixBudget: 5 });
  assert.equal(run("stamp-template-scan", "--status", "skipped-by-user").status, 0);
  assert.equal(loadState(path).templateScan.status, "skipped-by-user");
});

// Scoring runs against the bundled fallback registry
// (.playdreams/code-templates/matching-index.json) — it guards the real data
// and is the offline source of truth. Network fetch is exercised separately.

test("the fallback registry loads and lists the shipped templates", () => {
  const ids = loadFallbackIndexSync().templates.map((t) => t.id);
  assert.ok(ids.includes("mahjong-solitaire"));
  assert.ok(ids.length >= 7);
});

test("a themed title: 'calm mahjong' resolves to mahjong-solitaire as a strong match", () => {
  const ranked = scoreTemplates("a calm mahjong tile-matching game");
  assert.equal(ranked[0].id, "mahjong-solitaire");
  assert.equal(ranked[0].strong, true);
});

test("even a bare title ('calm mahjong') flags the strong match", () => {
  const ranked = scoreTemplates("calm mahjong");
  assert.equal(ranked[0].id, "mahjong-solitaire");
  assert.equal(ranked[0].strong, true);
});

test("'tank battle game' resolves to tanks-3d", () => {
  assert.equal(scoreTemplates("a 3d tank battle game")[0].id, "tanks-3d");
});

test("'match 3 candy swap puzzle' resolves to match3-classic", () => {
  assert.equal(scoreTemplates("a match 3 candy swap puzzle")[0].id, "match3-classic");
});

test("an explicit genre id is decisive", () => {
  assert.equal(
    scoreTemplates("", { genreId: "casual/puzzle/bubble-shooter" })[0].id,
    "bubble-shooter",
  );
});

test("an unrelated idea yields no false strong match", () => {
  const ranked = scoreTemplates("a turn-based fishing dungeon crawler with dialogue trees");
  if (ranked.length) assert.notEqual(ranked[0].strong, true);
});

test("results are sorted by score and carry engine, version, and an apply command (not a fake local path)", () => {
  const ranked = scoreTemplates("mahjong tiles");
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score);
  assert.equal(ranked[0].engine, "godot");
  assert.equal(ranked[0].path, undefined, "no fake local code-templates path");
  assert.match(ranked[0].applyCmd, /apply-template\.mjs mahjong-solitaire/);
});

test("engine filter is fail-closed: asking for unity yields no godot matches", () => {
  assert.equal(scoreTemplates("mahjong", { engine: "unity" }).length, 0);
  assert.equal(scoreTemplates("mahjong", { engine: "godot" })[0].id, "mahjong-solitaire");
});

// --- CLI argument parsing. The regression here was total: a single quoted
// argument lost its only token, so the documented invocation always reported
// "no template matches" and the template-first non-negotiable silently failed
// open into hand-authoring a game the catalog already had. ---

test("a single quoted argument survives — the documented invocation form", () => {
  assert.equal(
    parseCliArgs(["mahjong solitaire tile-matching puzzle"]).query,
    "mahjong solitaire tile-matching puzzle",
  );
  assert.equal(
    scoreTemplates(parseCliArgs(["mahjong solitaire puzzle"]).query)[0].id,
    "mahjong-solitaire",
  );
});

test("a one-token query survives", () => {
  assert.equal(parseCliArgs(["mahjong"]).query, "mahjong");
});

test("unquoted multi-word arguments are joined intact (the first word is not dropped)", () => {
  assert.equal(parseCliArgs(["mahjong", "solitaire", "puzzle"]).query, "mahjong solitaire puzzle");
});

test("--genre / --engine / --json are consumed and never leak into the query", () => {
  const p = parseCliArgs([
    "--json",
    "calm",
    "mahjong",
    "--genre",
    "casual/puzzle",
    "--engine",
    "godot",
  ]);
  assert.equal(p.query, "calm mahjong");
  assert.equal(p.genreId, "casual/puzzle");
  assert.equal(p.engineFlag, "godot");
  assert.equal(p.asJson, true);
});

test("a leading --genre flag is consumed without eating the query", () => {
  const p = parseCliArgs(["--genre", "casual/puzzle/bubble-shooter", "bubble shooter"]);
  assert.equal(p.query, "bubble shooter");
  assert.equal(p.genreId, "casual/puzzle/bubble-shooter");
});

test("--engine alone is consumed without eating the query", () => {
  const p = parseCliArgs(["mahjong solitaire puzzle", "--engine", "godot"]);
  assert.equal(p.query, "mahjong solitaire puzzle");
  assert.equal(p.engineFlag, "godot");
  assert.equal(p.genreId, undefined);
});

test("flag order does not matter: --engine before --genre parses identically", () => {
  const engineFirst = parseCliArgs([
    "--engine",
    "godot",
    "calm",
    "mahjong",
    "--genre",
    "casual/puzzle",
  ]);
  const genreFirst = parseCliArgs([
    "--genre",
    "casual/puzzle",
    "calm",
    "mahjong",
    "--engine",
    "godot",
  ]);
  for (const p of [engineFirst, genreFirst]) {
    assert.equal(p.query, "calm mahjong");
    assert.equal(p.genreId, "casual/puzzle");
    assert.equal(p.engineFlag, "godot");
  }
});

test("fetchIndex warns once and withholds the key from foreign origins", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const url of ["https://other.host", PD_ASSETS_ORIGIN, `${PD_TEMPLATES_ORIGIN}:8443`]) {
    const doFetch = t.mock.fn(async () => ({ ok: true, json: async () => ({ templates: [] }) }));
    const result = await fetchIndex({ url, token: "k", doFetch, cacheDir: null });
    assert.equal(result.source, "hosted");
    const [target, opts] = doFetch.mock.calls[0].arguments;
    assert.equal(target, `${url}/index.json`);
    assert.equal(new Headers(opts.headers).get("authorization"), null);
    assert.equal(warn.mock.callCount(), 1);
    const [line] = warn.mock.calls[0].arguments;
    assert.match(line, /warning.*without.*key/i);
    assert.doesNotMatch(line, /[\r\n]|Bearer/);
    warn.mock.resetCalls();
  }
});

test("fetchIndex returns the hosted index when the fetch succeeds", async () => {
  const hosted = {
    version: 1,
    templates: [
      { id: "x", name: "X", engine: "godot", keywords: ["x"], genreIds: [], features: [] },
    ],
  };
  const doFetch = async () => ({ ok: true, json: async () => hosted });
  // A temp cache: the default is the repo's real .playdreams/.cache, which this stub would overwrite.
  const cacheDir = makeTempDir("tmpl-cache-");
  try {
    const { index, source } = await fetchIndex({
      url: "https://svc",
      token: "t",
      doFetch,
      cacheDir,
    });
    assert.equal(source, "hosted");
    assert.equal(index.templates[0].id, "x");
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("fetchIndex falls back to the bundled registry when no url is configured", async () => {
  // Hermetic: fetchIndex defaults url to process.env.PLAYDREAMS_TEMPLATES_URL, so on a machine where
  // that's set, fetchIndex({}) would hit the live catalog and return "hosted". Clear it to genuinely
  // exercise the "no url configured" path, then restore.
  const saved = process.env.PLAYDREAMS_TEMPLATES_URL;
  delete process.env.PLAYDREAMS_TEMPLATES_URL;
  try {
    const { index, source } = await fetchIndex({});
    assert.equal(source, "fallback");
    assert.ok(index.templates.length >= 7);
  } finally {
    if (saved === undefined) delete process.env.PLAYDREAMS_TEMPLATES_URL;
    else process.env.PLAYDREAMS_TEMPLATES_URL = saved;
  }
});

test("fetchIndex falls back when the fetch fails, then serves the cache on a later failure", async () => {
  const cacheDir = makeTempDir("tmpl-cache-");
  const hosted = {
    version: 1,
    templates: [
      { id: "cached", name: "C", engine: "godot", keywords: [], genreIds: [], features: [] },
    ],
  };
  try {
    // 1) network error, cold cache -> fallback
    const a = await fetchIndex({
      url: "https://svc",
      cacheDir,
      doFetch: async () => {
        throw new Error("offline");
      },
    });
    assert.equal(a.source, "fallback");
    // 2) success -> writes cache
    await fetchIndex({
      url: "https://svc",
      cacheDir,
      doFetch: async () => ({ ok: true, json: async () => hosted }),
    });
    // 3) network error, warm cache -> cache
    const c = await fetchIndex({
      url: "https://svc",
      cacheDir,
      doFetch: async () => {
        throw new Error("offline");
      },
    });
    assert.equal(c.source, "cache");
    assert.equal(c.index.templates[0].id, "cached");
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

// Hermetic: the project is a temp dir (also the cwd, for the default `token = templatesToken()`),
// the key-file override points into it, and the machine's own token variables are cleared, so
// neither a real key nor a real old token can reach the fake fetch. Failures name no header value.
test("fetchIndex sends the PD key when one resolves", async () => {
  const dir = makeTempDir("tmpl-key-");
  const root = join(dir, "game");
  mkdirSync(root, { recursive: true });
  const vars = ["PLAYDREAMS_MCP_TOKEN", "PLAYDREAMS_TEMPLATES_TOKEN", "PUBLISHER_ENV_FILE"];
  const saved = Object.fromEntries(
    [...vars, "PLAYDREAMS_MCP_TOKEN_FILE"].map((k) => [k, process.env[k]]),
  );
  const cwd = process.cwd();
  for (const k of vars) delete process.env[k];
  process.env.PLAYDREAMS_MCP_TOKEN_FILE = join(dir, "auth", "pd-key.json");
  process.chdir(root);
  const key = ["pdk", "_", "A".repeat(43)].join("");
  const sent = async (envText, osExtra = {}) => {
    writeFileSync(join(root, [".", "env"].join("")), envText);
    const osEnv = { PLAYDREAMS_MCP_TOKEN_FILE: process.env.PLAYDREAMS_MCP_TOKEN_FILE, ...osExtra };
    let request;
    const doFetch = async (_u, opts) => {
      request = opts;
      return { ok: true, json: async () => ({ version: 1, templates: [] }) };
    };
    const cacheDir = join(dir, "cache");
    await fetchIndex({
      url: PD_TEMPLATES_ORIGIN,
      token: templatesToken({ root, osEnv }),
      doFetch,
      cacheDir,
    });
    assert.equal(request.redirect, "error");
    return request.headers;
  };
  try {
    const withKey = await sent(`PLAYDREAMS_MCP_TOKEN=${key}\n`);
    assert.ok(withKey.authorization === `Bearer ${key}`, "the .env PD key is sent");
    const legacy = await sent(`PLAYDREAMS_MCP_TOKEN=${"a".repeat(64)}\n`);
    assert.ok(!("authorization" in legacy), "an old asset-bank token is not sent to templates");
    process.env.PLAYDREAMS_TEMPLATES_TOKEN = "t"; // the real OS env, where the old default read it
    const old = await sent("", { PLAYDREAMS_TEMPLATES_TOKEN: "t" });
    assert.ok(!("authorization" in old), "PLAYDREAMS_TEMPLATES_TOKEN is not sent");
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused or keyless catalog fetch falls back AND says how to sign in", async () => {
  const refused = (status) => async () => ({ ok: false, status, json: async () => ({}) });
  for (const [token, status] of [
    [undefined, 401],
    ["pdk_x", 401],
    ["pdk_x", 403],
  ]) {
    const r = await fetchIndex({
      url: PD_TEMPLATES_ORIGIN,
      token,
      cacheDir: null,
      doFetch: refused(status),
    });
    assert.equal(r.source, "fallback");
    assert.equal(r.signIn, true, `${token} ${status}`);
    assert.match(
      signInNote(r),
      /not signed in to PlayDreams.*Google or GitHub: pd-key\.mjs connect \(or the Keys page\)/,
    );
  }
  const offline = await fetchIndex({
    url: PD_TEMPLATES_ORIGIN,
    token: "pdk_x",
    cacheDir: null,
    doFetch: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(offline.signIn, false, "a network failure with a key is not a sign-in problem");
  assert.equal(signInNote(offline), null);
  assert.equal(signInNote({ source: "hosted", signIn: true }), null);
});
