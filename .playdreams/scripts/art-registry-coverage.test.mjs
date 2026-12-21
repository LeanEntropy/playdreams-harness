// Provenance coverage, enforced by code (doctrine #8): every paid-generation path the tree can take
// must reach the art registry. Four decidable checks, each a function of a SCAN ROOT so it is proven
// to fire on a planted fixture before it is trusted on the real tree.
//   (a) a paid-host literal lives only in PAID_HOST_ALLOWLIST (a new caller is a new unregistered path)
//   (b) every registered video provider registers its clip on success
//   (c) every entrypoint importing art-registry-record.mjs is a GENERATOR_CLIS entry (or the server)
//   (d) every image backend shapeRequest knows has a registry test in jen-generate.test.mjs
// @policy-test
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadIndex } from "./art-registry.mjs";
import { GENERATOR_CLIS } from "./art-registry-record.mjs";
import { PAID_HOSTS } from "./bypass-rules.mjs";
import {
  deps,
  IDS,
  REQUEST,
  reserveOne,
  SUBMIT_OPTS,
  store,
  stubProvider,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { advanceTake, submitTake } from "./sprite-studio-take-run.mjs";
import { PROVIDERS } from "./video-providers/index.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

// Measured 2026-11-17: exactly these files name a paid generation host. Each is either the provider
// transport (whose callers register), a config/price table, or a test-only network fixture.
// video-model-profiles.mjs is a price/knowledge table: it cites the hosts' doc pages and takes its
// API endpoints from the adapters that own them, so it never holds a callable base of its own.
// lib/env-defaults.mjs and lib/env-key-links.mjs are Keys-page display tables (a key's faded default,
// a provider's "Get a key" console link): pure data, no import or fetch of any host.
export const PAID_HOST_ALLOWLIST = Object.freeze([
  "bypass-rules.mjs",
  "jen-config.mjs",
  "jen-generate.mjs",
  "runcomfy-models.mjs",
  "video-model-profiles.mjs",
  "lib/env-defaults.mjs",
  "lib/env-key-links.mjs",
  "lib/veo-net-fixtures.mjs",
  "lib/wan-net-fixtures.mjs",
  "video-providers/veo.mjs",
  "video-providers/wan-dashscope.mjs",
  "video-providers/wan-http.mjs",
  "video-providers/wan-modes.mjs",
]);
// The server is a non-CLI entrypoint that records through the studio libraries.
const RECORDING_SERVER = "companion-serve.mjs";

const isTest = (name) => /\.test\.m?js$|(?:^test_.*|_test)\.py$/.test(name);

/** Non-test .mjs/.js/.py files under root, as forward-slash paths relative to it. */
export function sourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(?:mjs|js|py)$/.test(e.name) && !isTest(e.name))
        out.push(relative(root, p).replaceAll("\\", "/"));
    }
  };
  walk(root);
  return out.sort();
}
const read = (root, rel) => readFileSync(join(root, rel), "utf8");

/** (a) Files naming a paid host that are not on the allowlist. */
export function paidHostOffenders(root, allow = PAID_HOST_ALLOWLIST) {
  const ok = new Set(allow);
  return sourceFiles(root).filter((rel) => {
    const src = read(root, rel);
    return PAID_HOSTS.some((h) => h.res.some((re) => re.test(src))) && !ok.has(rel);
  });
}

const ENTRY_GUARD = [
  /\bisEntrypoint\(\s*import\.meta\.url/,
  /^.*import\.meta\.url.*[!=]==?.*$|^.*[!=]==?.*import\.meta\.url.*$/m,
];
const IMPORTS_RECORD = /["'](?:\.\.?\/)+(?:[\w-]+\/)*art-registry-record\.mjs["']/;

/** (c) Entrypoints importing the record lib directly that are neither generator CLIs nor the server. */
export function unlistedRecordEntrypoints(root, clis = GENERATOR_CLIS) {
  const ok = new Set([...clis, RECORDING_SERVER]);
  return sourceFiles(root).filter((rel) => {
    if (!rel.endsWith(".mjs")) return false;
    const src = read(root, rel);
    return IMPORTS_RECORD.test(src) && ENTRY_GUARD.some((re) => re.test(src)) && !ok.has(rel);
  });
}

/** (d) Backends shapeRequest branches on that have no `registry: backend === "<b>"` test. */
export function backendsWithoutRegistryTest(root) {
  const src = read(root, "jen-generate.mjs");
  const start = src.indexOf("export function shapeRequest(");
  assert.ok(start >= 0, "shapeRequest not found in jen-generate.mjs");
  const end = src.indexOf("\n}\n", start);
  const body = src.slice(start, end < 0 ? undefined : end);
  const backends = [...new Set([...body.matchAll(/backend === "([\w-]+)"/g)].map((m) => m[1]))];
  assert.ok(backends.length > 0, "no backend literal parsed from shapeRequest");
  const tests = read(root, "jen-generate.test.mjs");
  return backends.filter((b) => !tests.includes(`registry: backend === "${b}"`));
}

// ── red first: every check fires on a planted fixture ───────────────────────

function plantedRoot() {
  const root = makeTempDir("art-coverage-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("jen-config.mjs", 'export const B = "https://generativelanguage.googleapis.com";\n');
  put("rogue-gen.mjs", 'await fetch("https://api.openai.com/v1/images/generations");\n');
  put("rogue-gen.test.mjs", 'const u = "https://fal.run/x";\n');
  put("lib/quiet.mjs", 'export const NOT_A_HOST = "nofal.ai";\n');
  put(
    "rogue-cli.mjs",
    'import { recordArt } from "./art-registry-record.mjs";\nif (isEntrypoint(import.meta.url)) recordArt();\n',
  );
  put(
    "rogue-lib.mjs",
    'import { recordArt } from "./art-registry-record.mjs";\nexport { recordArt };\n',
  );
  put(
    "jen-generate.mjs",
    'export function shapeRequest(req) {\n  if (backend === "openai") {}\n  if (backend === "newco") {}\n}\n',
  );
  put("jen-generate.test.mjs", "test('registry: backend === \"openai\" records', () => {});\n");
  return root;
}

test("(a) fires on a planted paid-host file and spares the allowlist, tests and look-alikes", () => {
  assert.deepEqual(paidHostOffenders(plantedRoot()), ["rogue-gen.mjs"]);
});

test("(c) fires on a planted guarded entrypoint, never on a library", () => {
  assert.deepEqual(unlistedRecordEntrypoints(plantedRoot()), ["rogue-cli.mjs"]);
});

test("(d) fires on a planted backend with no registry test", () => {
  assert.deepEqual(backendsWithoutRegistryTest(plantedRoot()), ["newco"]);
});

// ── the real tree ───────────────────────────────────────────────────────────

test("(a) paid-host literals live only in PAID_HOST_ALLOWLIST", () => {
  assert.ok(sourceFiles(SCRIPTS).length > 200, "the scripts tree is enumerable");
  assert.deepEqual(
    paidHostOffenders(SCRIPTS),
    [],
    "a new file names a paid generation host: route the call through a registered harness path",
  );
  const stale = PAID_HOST_ALLOWLIST.filter((rel) => {
    try {
      return !PAID_HOSTS.some((h) => h.res.some((re) => re.test(read(SCRIPTS, rel))));
    } catch {
      return true;
    }
  });
  assert.deepEqual(stale, [], "allowlist entries that no longer name a paid host: delete them");
});

test("(c) every entrypoint importing art-registry-record.mjs is a GENERATOR_CLIS entry or the server", () => {
  assert.deepEqual(unlistedRecordEntrypoints(SCRIPTS), []);
  const missing = GENERATOR_CLIS.filter((c) => !sourceFiles(SCRIPTS).includes(c));
  assert.deepEqual(missing, [], "GENERATOR_CLIS names a file that is not on disk");
});

test("(d) every image backend in shapeRequest has a registry test", () => {
  assert.deepEqual(backendsWithoutRegistryTest(SCRIPTS), []);
});

const repoOf = (root) => root.slice(0, -(join(STORE_REL).length + 1));

test("(b) every registered video provider registers its clip on success", async () => {
  const entries = Object.values(PROVIDERS);
  assert.ok(entries.length >= 2, "the provider registry is enumerable");
  for (const p of entries) {
    const { providerId } = p.info;
    const modelId = p.info.models[0].id;
    const root = store(`art-coverage-${providerId}-`);
    const provider = stubProvider({
      poll: () => ({ state: "succeeded", billing: { status: "charged", usd: 0.1 }, error: null }),
    });
    provider.info = p.info;
    const opts = { ...SUBMIT_OPTS, providerId, modelId, request: { ...REQUEST, modelId } };
    reserveOne(root);
    await submitTake(root, IDS, opts, deps(provider));
    const out = await advanceTake(root, IDS, deps(provider));
    assert.equal(out.jobState, "succeeded", providerId);
    const recs = [...loadIndex(repoOf(root)).records.values()];
    assert.equal(recs.length, 1, `${providerId}: exactly one record`);
    const [r] = recs;
    assert.equal(r.generator.provider, providerId);
    assert.equal(r.generator.model, modelId);
    const events = readFileSync(join(repoOf(root), ".playdreams/var/art/registry/events.jsonl"));
    const types = String(events)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).type);
    assert.deepEqual(types, ["created"], `${providerId}: one created event`);
  }
});
