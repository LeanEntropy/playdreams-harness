import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { runResolve } from "./mcp-resolve.mjs";

// mcp-resolve must judge .mcp.json against what the CURRENT fragments compose — not only against a
// sidecar — so a change living in mcp-base.json is never reported as "nothing to resolve", and a
// sidecar composed from a stale mix is never adopted.

const ROOT = "/proj";
const at = (rel) => join(ROOT, rel);
const ACTIVE = at(".mcp.json");
const SIDECAR = at(".mcp.json.harness-new");
const BASE = ".playdreams/mcp-base.json";
const FRAG = ".playdreams/engines/godot/mcp.json";
const BUILD = "run: node .playdreams/scripts/mcp-build.mjs";

const base = { mcpServers: { "pd-design-knowledge": { url: "new" } } };
const frag = { mcpServers: { "engine-tools": { command: "node" } } };
const composed = { mcpServers: { ...base.mcpServers, ...frag.mcpServers } };

function capture() {
  const chunks = [];
  return { out: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

function fakeFs(files) {
  const store = new Map(Object.entries(files));
  return {
    writes: [],
    existsSync: (p) => store.has(p),
    readFileSync: (p) => {
      if (!store.has(p)) throw new Error(`ENOENT ${p}`);
      return store.get(p);
    },
    readdirSync: () => {
      throw new Error("ENOENT");
    },
    writeFileSync(p, data) {
      store.set(p, data);
      this.writes.push(p);
    },
    rmSync(p) {
      store.delete(p);
    },
  };
}

const project = (extra = {}) => ({
  [at(".playdreams/config.json")]: JSON.stringify({ engine: "godot" }),
  [at(BASE)]: JSON.stringify(base),
  [at(FRAG)]: JSON.stringify(frag),
  ...extra,
});

test("no sidecar, .mcp.json identical to the composition → still 'nothing to resolve'", () => {
  const fsLike = fakeFs(project({ [ACTIVE]: JSON.stringify(composed) }));
  const cap = capture();
  const res = runResolve({ root: ROOT, out: cap.out, fsLike });
  assert.match(cap.text(), /nothing to resolve/);
  assert.equal(res.ok, true);
});

test("no sidecar, .mcp.json differs from the composition → tells you to run mcp-build", () => {
  const stale = { mcpServers: { "pd-gdk": { url: "old" }, ...frag.mcpServers } };
  const fsLike = fakeFs(project({ [ACTIVE]: JSON.stringify(stale) }));
  const cap = capture();
  const res = runResolve({ root: ROOT, out: cap.out, fsLike });
  assert.ok(cap.text().includes(BUILD), cap.text());
  assert.doesNotMatch(cap.text(), /nothing to resolve/);
  assert.equal(fsLike.writes.length, 0, "advisory only — writes nothing");
  assert.equal(res.noop, false);
});

test("no sidecar, a pending mcp-base.json sidecar → resolve it first, then mcp-build", () => {
  const fsLike = fakeFs(
    project({ [ACTIVE]: JSON.stringify(composed), [at(`${BASE}.harness-new`)]: "{}" }),
  );
  const cap = capture();
  const res = runResolve({ root: ROOT, out: cap.out, fsLike });
  assert.ok(
    cap
      .text()
      .includes(
        "resolve .playdreams/mcp-base.json.harness-new first (node .playdreams/scripts/resolve-sidecars.mjs), then run node .playdreams/scripts/mcp-build.mjs",
      ),
    cap.text(),
  );
  assert.doesNotMatch(cap.text(), /nothing to resolve/);
  assert.equal(res.ok, false);
});

test("a .mcp.json sidecar while a fragment is pending → --apply refuses", () => {
  const fsLike = fakeFs(
    project({
      [ACTIVE]: JSON.stringify({ mcpServers: {} }),
      [SIDECAR]: JSON.stringify(composed),
      [at(`${BASE}.harness-new`)]: "{}",
    }),
  );
  const cap = capture();
  const res = runResolve({ root: ROOT, argv: ["--apply"], out: cap.out, fsLike });
  assert.ok(cap.text().includes("mcp-base.json.harness-new first"), cap.text());
  assert.equal(res.ok, false);
  assert.equal(fsLike.writes.length, 0, "nothing adopted");
  assert.ok(fsLike.existsSync(SIDECAR), "sidecar left in place");
});

test("a STALE .mcp.json sidecar (server names ≠ composition) is reported and never adopted", () => {
  const staleMix = { mcpServers: { "pd-gdk": { url: "old" }, ...frag.mcpServers } };
  const fsLike = fakeFs(
    project({ [ACTIVE]: JSON.stringify({ mcpServers: {} }), [SIDECAR]: JSON.stringify(staleMix) }),
  );
  const cap = capture();
  const res = runResolve({ root: ROOT, argv: ["--apply"], out: cap.out, fsLike });
  assert.match(cap.text(), /STALE/);
  assert.ok(cap.text().includes(BUILD), cap.text());
  assert.equal(res.ok, false);
  assert.equal(fsLike.writes.length, 0, "stale sidecar not adopted");
});

test("a sidecar matching the composition's server names is still adopted on --apply", () => {
  const fsLike = fakeFs(
    project({ [ACTIVE]: JSON.stringify({ mcpServers: {} }), [SIDECAR]: JSON.stringify(composed) }),
  );
  const cap = capture();
  const res = runResolve({ root: ROOT, argv: ["--apply"], out: cap.out, fsLike });
  assert.equal(res.ok, true);
  assert.equal(res.applied, true);
  assert.deepEqual(JSON.parse(fsLike.readFileSync(ACTIVE)), composed);
});
