// @policy-exempt: unit test of the capability scan; it walks only its own temp fixture trees
import assert from "node:assert/strict";
import cp from "node:child_process";
import nodeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { groupSets, loadScanInputs, scanDue, scanMembers } from "./capability-scan.mjs";
import { hashContent } from "./install-into.mjs";

const DAY = 86_400_000;
const STOCK_REL = ".playdreams/scripts/art-gen.mjs";
const STOCK_V1 = "export const v = 1;\n";
const STOCK_V2 = "export const v = 2;\nexport const w = 3;\n";
const TMP = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".tmp");
const roots = [];
after(() => {
  for (const r of roots) nodeFs.rmSync(r, { recursive: true, force: true });
});

function put(root, rel, text) {
  const p = join(root, rel);
  nodeFs.mkdirSync(dirname(p), { recursive: true });
  nodeFs.writeFileSync(p, typeof text === "string" ? text : JSON.stringify(text));
  return p;
}

// A temp project: stock-hashes, template manifest, one stock file at V2.
function project({ stock = true, manifest = true } = {}) {
  nodeFs.mkdirSync(TMP, { recursive: true });
  const root = nodeFs.mkdtempSync(join(TMP, "c1-scan-"));
  roots.push(root);
  put(root, STOCK_REL, STOCK_V2);
  const fmt = [hashContent("export const a = 1;\n")];
  const hashes = { [STOCK_REL]: [hashContent(STOCK_V1), hashContent(STOCK_V2)] };
  if (stock) put(root, ".playdreams/stock-hashes.json", { ...hashes, [FMT_REL]: fmt });
  const files = [".playdreams/scripts/shipped.test.mjs"];
  if (manifest) put(root, ".playdreams/template-manifest.json", { managed: { files } });
  return root;
}
const FMT_REL = ".playdreams/scripts/lib/fmt.mjs";
const baseBlob = (root, rel, hash, text) => {
  put(root, ".playdreams/install-base/manifest.json", { schema: 1, files: { [rel]: hash } });
  put(root, `.playdreams/install-base/blobs/${hash}`, text);
};
const assetsCfg = (root, p) =>
  put(root, ".playdreams/config.json", { artStudio: { projectAssets: p } });

const inputsOf = (root) => {
  const inputs = loadScanInputs(root, { fsLike: nodeFs });
  assert.equal(inputs.verifiable, true, inputs.reason);
  return inputs;
};
const scan = (root, opts = {}) =>
  scanMembers(root, inputsOf(root), { fsLike: nodeFs, now: Date.now() + 10_000, ...opts });
const byRel = (r) => Object.fromEntries(r.members.map((m) => [m.rel, m]));

test("a stock file at any historical hash is not a member", () => {
  const root = project();
  assert.equal(scan(root).members.length, 0);
  put(root, STOCK_REL, STOCK_V1);
  const r = scan(root);
  assert.equal(r.complete, true);
  assert.equal(r.members.length, 0);
});

test("an edited stock file is modified, with line hashes", () => {
  const root = project();
  put(root, STOCK_REL, `${STOCK_V2}export const rig = "bones";\n\n`);
  const m = byRel(scan(root))[STOCK_REL];
  assert.equal(m.status, "modified");
  assert.equal(m.origin, "managed");
  assert.equal(m.lines, 3);
  assert.equal(m.churn, null, "no base text -> churn unknown");
  assert.equal(Object.keys(m.lineHashes).length, 3);
  for (const [h, n] of Object.entries(m.lineHashes)) {
    assert.match(h, /^[0-9a-f]{8}$/);
    assert.equal(n, 1);
  }
  assert.equal(m.hash, hashContent(`${STOCK_V2}export const rig = "bones";\n`));
});

test("churn against the install-base blob is the line multiset difference", () => {
  const root = project();
  baseBlob(root, STOCK_REL, "abc123", STOCK_V2);
  put(root, STOCK_REL, "export const v = 2;\nexport const w = 4;\nexport const x = 5;\n");
  assert.equal(byRel(scan(root))[STOCK_REL].churn, 3);
});

test("a formatting-only edit against its base blob is not a member", () => {
  const root = project();
  baseBlob(root, FMT_REL, "b10b", "export const a = 1;\n");
  put(root, FMT_REL, "export   const a = 1;\n\n\n");
  assert.equal(byRel(scan(root))[FMT_REL], undefined);
  put(root, FMT_REL, "export const a = 2;\n");
  assert.equal(byRel(scan(root))[FMT_REL].status, "modified");
});

test("a new file in a managed scope is added; a shipped test in managed.files is not", () => {
  const root = project();
  put(root, ".playdreams/scripts/art-rig.mjs", "a\n\nb\nc\n");
  put(root, ".playdreams/hooks/rig-hook.mjs", "x\n");
  put(root, ".claude/commands/rig.md", "# rig\n");
  put(root, ".playdreams/scripts/shipped.test.mjs", "test\n");
  put(root, "Game/scripts/player.gd", "extends Node\n");
  const m = byRel(scan(root));
  const rig = m[".playdreams/scripts/art-rig.mjs"];
  assert.deepEqual([rig.status, rig.churn, rig.lines], ["added", 3, 3]);
  assert.equal(m[".playdreams/hooks/rig-hook.mjs"].status, "added");
  assert.equal(m[".claude/commands/rig.md"].status, "added");
  assert.equal(m[".playdreams/scripts/shipped.test.mjs"], undefined);
  assert.equal(m["Game/scripts/player.gd"], undefined, "outside managed scope");
});

test("seeds, generated index, sidecars and junk are never members", () => {
  const root = project();
  for (const rel of [
    ".playdreams/scripts/model-router.mjs",
    ".claude/commands/new-game.md",
    ".playdreams/agent-extensions/scripts-index.md",
    ".playdreams/agent-extensions/scripts-index.json",
    ".playdreams/scripts/art-gen.mjs.harness-new",
    ".playdreams/scripts/art-gen.mjs.bak",
    ".playdreams/scripts/art-gen.mjs.orig",
    ".playdreams/scripts/art-gen.mjs.rej",
    ".playdreams/scripts/art-gen.mjs~",
    ".playdreams/scripts/node_modules/dep/index.js",
    ".playdreams/skills/x/__pycache__/a.pyc",
    ".playdreams/hooks/.DS_Store",
  ])
    put(root, rel, "something long enough\nto be a real file\n");
  assert.deepEqual(scan(root).members, []);
});

test("projectAssets module and a non-empty mcp-user.json are extension members", () => {
  const root = project();
  assetsCfg(root, "tools/assets.js");
  put(root, "tools/assets.js", "export default function mount(el) {\n  el.textContent = 'x';\n}\n");
  const servers = { rigger: { command: "node", args: ["rig.mjs"] }, remote: { url: "https://x" } };
  put(root, ".playdreams/mcp-user.json", JSON.stringify({ mcpServers: servers }, null, 2));
  const m = byRel(scan(root));
  const a = m["tools/assets.js"];
  assert.deepEqual([a.status, a.origin, a.lines], ["added", "extension", 3]);
  const u = m[".playdreams/mcp-user.json"];
  assert.deepEqual([u.status, u.origin, u.servers.length], ["added", "extension", 2]);
  for (const h of u.servers) assert.match(h, /^[0-9a-f]{8}$/);
  assert.notEqual(u.servers[0], u.servers[1]);
  const groups = groupSets(Object.values(m));
  assert.deepEqual(
    groups.get("art-studio").map((x) => x.rel),
    ["tools/assets.js"],
  );
  assert.deepEqual(
    groups.get("mcp").map((x) => x.rel),
    [".playdreams/mcp-user.json"],
  );
});

test("an empty mcp-user.json and a bad projectAssets path are not members", () => {
  const root = project();
  put(root, ".playdreams/mcp-user.json", { mcpServers: {} });
  assetsCfg(root, "../outside.js");
  assert.deepEqual(scan(root).members, []);
  put(root, ".playdreams/mcp-user.json", "{ not json");
  assert.deepEqual(scan(root).members, []);
});

test("missing or corrupt stock-hashes.json, or no manifest, is unverifiable", () => {
  for (const root of [project({ stock: false }), project({ manifest: false })]) {
    const r = loadScanInputs(root, { fsLike: nodeFs });
    assert.equal(r.verifiable, false);
    assert.match(r.reason, /missing/);
  }
  const root = project();
  put(root, ".playdreams/stock-hashes.json", "{ broken");
  const r = loadScanInputs(root, { fsLike: nodeFs });
  assert.equal(r.verifiable, false);
  assert.match(r.reason, /unparseable/);
  put(root, ".playdreams/stock-hashes.json", "[]");
  assert.equal(loadScanInputs(root, { fsLike: nodeFs }).verifiable, false);
});

function counting() {
  const reads = [];
  const fsLike = new Proxy(nodeFs, {
    get(t, k) {
      if (k !== "readFileSync") return t[k];
      return (p, ...a) => {
        reads.push(String(p).replaceAll("\\", "/"));
        return t.readFileSync(p, ...a);
      };
    },
  });
  const stockReads = () => reads.splice(0).filter((p) => p.endsWith(STOCK_REL)).length;
  return { fsLike, stockReads };
}

test("a cache hit skips the read; an entry within 2 s of its at is rehashed", () => {
  const root = project();
  const inputs = inputsOf(root);
  const { fsLike, stockReads } = counting();
  const now = Date.now() + 10_000;
  const first = scanMembers(root, inputs, { fsLike, now });
  assert.equal(stockReads(), 1);
  assert.equal(first.cache.fullAt, now);
  scanMembers(root, inputs, { fsLike, cache: first.cache, now: now + 1000 });
  assert.equal(stockReads(), 0, "cache hit");
  const { mtimeMs } = nodeFs.statSync(join(root, STOCK_REL));
  const entry = { ...first.cache.entries[STOCK_REL], at: mtimeMs + 1500 };
  const near = { ...first.cache, entries: { [STOCK_REL]: entry } };
  scanMembers(root, inputs, { fsLike, cache: near, now: now + 2000 });
  assert.equal(stockReads(), 1, "untrusted -> rehashed");
});

test("an equal-length edit with mtime restored is missed until fullAt is 7 days old", () => {
  const root = project();
  const p = join(root, STOCK_REL);
  const t = Math.floor(Date.now() / 1000) - 60;
  nodeFs.utimesSync(p, t, t);
  const inputs = inputsOf(root);
  const now = Date.now() + 10_000;
  const opts = (cache, at) => ({ fsLike: nodeFs, cache, now: at });
  const first = scanMembers(root, inputs, opts(null, now));
  nodeFs.writeFileSync(p, STOCK_V2.replace("w = 3", "w = 9"));
  nodeFs.utimesSync(p, t, t);
  const missed = scanMembers(root, inputs, opts(first.cache, now + DAY));
  assert.equal(missed.members.length, 0);
  assert.equal(missed.cache.fullAt, now);
  const found = scanMembers(root, inputs, opts(missed.cache, now + 7 * DAY));
  assert.equal(found.members[0]?.rel, STOCK_REL);
  assert.equal(found.cache.fullAt, now + 7 * DAY);
});

test("the deadline stops the scan with complete: false and the partial cache", () => {
  const root = project();
  for (let i = 0; i < 6; i++) put(root, `.playdreams/scripts/new-${i}.mjs`, `x${i}\n`);
  let tick = 0;
  const clock = () => tick++;
  const r = scanMembers(root, inputsOf(root), { fsLike: nodeFs, now: 1e13, deadline: 3, clock });
  assert.equal(r.complete, false);
  const n = Object.keys(r.cache.entries).length;
  assert.ok(n >= 1 && n < 7, `partial cache (${n})`);
  assert.equal(r.cache.fullAt ?? null, null, "fullAt only on completion");
  // The warm cache lets the next attempt finish.
  const next = scanMembers(root, inputsOf(root), { fsLike: nodeFs, cache: r.cache, now: 2e13 });
  assert.equal(next.complete, true);
  assert.equal(next.members.length, 6);
});

test("scanDue: no state, 24 h after attemptAt (complete or not), version change", () => {
  const now = Date.parse("2026-11-20T12:00:00Z");
  const iso = (ms) => new Date(ms).toISOString();
  const v = { now, version: "1.0.0" };
  assert.equal(scanDue(null, v), true);
  const base = { attemptAt: iso(now - DAY + 60_000), version: "1.0.0" };
  assert.equal(scanDue(base, v), false);
  assert.equal(scanDue({ ...base, scannedAt: null }, v), false, "an incomplete attempt counts");
  assert.equal(scanDue({ ...base, attemptAt: iso(now - DAY) }, v), true);
  assert.equal(scanDue({ ...base, scannedAt: null, attemptAt: iso(now - DAY) }, v), true);
  assert.equal(scanDue(base, { now, version: "1.1.0" }), true);
  assert.equal(scanDue({ version: "1.0.0" }, v), true, "no attemptAt");
});

test("groupSets groups members by area", () => {
  const g = groupSets([
    { rel: ".playdreams/scripts/art-a.mjs", origin: "managed" },
    { rel: ".playdreams/scripts/art-b.mjs", origin: "managed" },
    { rel: ".playdreams/hooks/h.mjs", origin: "managed" },
  ]);
  assert.deepEqual([...g.keys()].sort(), ["art-studio", "hooks"]);
  assert.equal(g.get("art-studio").length, 2);
});

test("the scan never spawns a process", () => {
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((k) => [k, cp[k]]));
  for (const k of names)
    cp[k] = () => {
      throw new Error(`spawned via ${k}`);
    };
  syncBuiltinESMExports();
  try {
    const root = project();
    put(root, STOCK_REL, "edited\n");
    assetsCfg(root, "tools/a.js");
    put(root, "tools/a.js", "export default 1;\n");
    put(root, ".playdreams/mcp-user.json", { mcpServers: { s: { command: "x" } } });
    assert.equal(scan(root).members.length, 3);
  } finally {
    Object.assign(cp, saved);
    syncBuiltinESMExports();
  }
});
