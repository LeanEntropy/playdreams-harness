// `tool-currency.mjs install` offline (real npm, file: tarballs): a new tool comes from the project's
// tool-latest cache — the same newest-past-the-release-age pick, pinned to the CACHED integrity;
// `--offline` never fetches; an unreachable registry falls back to the cache; nothing cached is one
// line and exit 2 (never 1). --dry-run reports the buckets and never fetches or installs.
import assert from "node:assert/strict";
import nodeFs, { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { main } from "../tool-currency.mjs";
import { resolveExternal } from "./local-pkg.mjs";
import { writeJson } from "./mcp-external.mjs";
import { tarballIntegrity, writeNpmShim } from "./npm-fixtures.mjs";
import { npmWorld } from "./tool-apply-fixtures.mjs";

const C7 = "@upstash/context7-mcp";
const NOW = Date.parse("2026-11-07T12:00:00Z");
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();
const WIN = process.platform === "win32";
let W;

/** figma-developer-mcp provided globally, so context7 is the only tool to install. */
function env() {
  const dir = join(W.T, `g${++W.n}`);
  const d = join(dir, "node_modules", "figma-developer-mcp");
  writeJson(nodeFs, join(d, "package.json"), {
    name: "figma-developer-mcp",
    version: "0.14.0",
    bin: { "figma-developer-mcp": "cli.js" },
  });
  writeFileSync(join(d, "cli.js"), "");
  writeNpmShim(dir, "figma-developer-mcp", "node_modules/figma-developer-mcp/cli.js");
  return WIN ? { PATH: dir, PATHEXT: ".CMD" } : { PATH: dir };
}
function project({ cache } = {}) {
  const root = join(W.T, `p${++W.n}`);
  writeJson(nodeFs, join(root, ".playdreams/config.json"), {});
  if (cache)
    writeJson(nodeFs, join(root, ".playdreams/var/state/tool-latest.json"), {
      tools: { context7: { versions: cache } },
    });
  return root;
}
const CACHE = () => [
  { version: "4.6.0", publishedAt: ago(1), integrity: tarballIntegrity(W.tgz[`${C7}@4.6.0`]) },
  { version: "4.5.0", publishedAt: ago(30), integrity: tarballIntegrity(W.tgz[`${C7}@4.5.0`]) },
];
const noFetch = async () => {
  throw new Error("fetch must not be called");
};
async function install(root, { args = [], fetchFn = noFetch } = {}) {
  const out = [];
  const code = await main(["install", ...args], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn,
    applyOpts: { npm: W.npm, specFor: W.specFor, env: env(), probe: async () => ({ ok: true }) },
  });
  return { code, text: out.join("\n") };
}
const ver = (root) => resolveExternal(C7, null, { root })?.version ?? null;

before(() => {
  W = npmWorld("tool-install-offline-");
});

test("--offline: the tool-latest cache's newest past the release age, pinned to its integrity; no fetch", async () => {
  const root = project({ cache: CACHE() });
  const r = await install(root, { args: ["--offline"] });
  assert.equal(r.code, 0, r.text);
  assert.equal(ver(root), "4.5.0");
  assert.ok(
    W.npm.calls.some((c) => c.args.includes("--offline")),
    "npm runs offline too",
  );
});

test("an unreachable registry falls back to the cache", async () => {
  const root = project({ cache: CACHE() });
  const r = await install(root, { fetchFn: async () => ({ ok: false, status: 503 }) });
  assert.equal(r.code, 0, r.text);
  assert.equal(ver(root), "4.5.0");
});

test("offline with nothing cached: one line, exit 2 — never 1", async () => {
  const root = project();
  const r = await install(root, { args: ["--offline"] });
  assert.equal(r.code, 2);
  assert.match(
    r.text,
    /\[tools\] context7: not installed — offline and nothing cached\. The harness works without it; run tool-currency\.mjs install when online\./,
  );
  assert.equal(ver(root), null);
});

test("a cached integrity that does not match the tarball is never installed", async () => {
  const bad = CACHE().map((c) => ({ ...c, integrity: "sha512-bad" }));
  const root = project({ cache: bad });
  const r = await install(root, { args: ["--offline"] });
  assert.equal(r.code, 2);
  assert.match(r.text, /context7: not installed — integrity mismatch/);
});

test("--dry-run reports what it would do and never fetches or installs", async () => {
  const root = project();
  const calls = W.npm.calls.length;
  const r = await install(root, { args: ["--dry-run"] });
  assert.equal(r.code, 0);
  assert.match(r.text, /context7: would install the newest version past the release age/);
  assert.match(r.text, /figma-developer-mcp: found global 0\.14\.0/);
  assert.equal(W.npm.calls.length, calls);
  assert.equal(ver(root), null);
});

test("a global install's integrity is recorded from npm's hidden lockfile; without one, version-only", async () => {
  const root = project({ cache: CACHE() });
  const e = env();
  const nm = join(e.PATH, "node_modules");
  writeJson(nodeFs, join(nm, ".package-lock.json"), {
    packages: {
      "node_modules/figma-developer-mcp": { version: "0.14.0", integrity: "sha512-glob" },
    },
  });
  const out = [];
  await main(["install", "--offline"], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn: noFetch,
    applyOpts: { npm: W.npm, specFor: W.specFor, env: e, probe: async () => ({ ok: true }) },
  });
  const rec = JSON.parse(
    readFileSync(join(root, ".playdreams/mcp-external/resolved.json"), "utf8"),
  );
  assert.deepEqual(rec["figma-developer-mcp"], {
    from: "global",
    version: "0.14.0",
    integrity: "sha512-glob",
  });
});

test("offline restore of a recorded global: with its integrity it installs; version-only says why not", async () => {
  const withInt = project();
  writeJson(nodeFs, join(withInt, ".playdreams/mcp-external/resolved.json"), {
    context7: { from: "global", version: "4.5.0", integrity: CACHE()[1].integrity },
  });
  const a = await install(withInt, { args: ["--offline"] });
  assert.equal(a.code, 0, a.text);
  assert.match(a.text, /context7: restored 4\.5\.0/);
  const bare = project();
  writeJson(nodeFs, join(bare, ".playdreams/mcp-external/resolved.json"), {
    context7: { from: "global", version: "4.5.0", record: "version-only" },
  });
  const b = await install(bare, { args: ["--offline"] });
  assert.equal(b.code, 2);
  assert.match(
    b.text,
    /context7: not installed — 4\.5\.0: the record is version-only and no integrity is cached \(offline\)/,
  );
});
