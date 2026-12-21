import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifyChanges,
  classifyPreservedServer,
  classifyServerChange,
  diffServers,
  readShippedNames,
  renderResolveReport,
  resolve,
  runResolve,
} from "./mcp-resolve.mjs";

// runResolve builds paths with node:path join (backslashes on Windows), so seed + assert with the
// same join — the fake fs is an exact-key map, unlike a real fs that normalizes separators.
const ROOT = "/proj";
const ACTIVE = join(ROOT, ".mcp.json");
const SIDECAR = join(ROOT, ".mcp.json.harness-new");

// A launch-fix sidecar (the mahjong case): the SAME servers as active, but every one relaunched
// through the vendored node shim instead of npx — a pure CHANGED set.
const STALE = {
  mcpServers: {
    "framelink-figma": { command: "npx", args: ["-y", "figma-developer-mcp", "--stdio"] },
    gopeak: { command: "npx", args: ["-y", "gopeak"], env: { GOPEAK_TOOL_PROFILE: "compact" } },
  },
};
const FRESH = {
  mcpServers: {
    "framelink-figma": {
      command: "node",
      args: [
        ".playdreams/scripts/mcp-env-launch.mjs",
        "--map",
        "FIGMA_API_KEY=FIGMA_PAT",
        "--",
        "node",
        "figma/bin.js",
      ],
    },
    gopeak: {
      command: "node",
      args: [
        ".playdreams/scripts/mcp-env-launch.mjs",
        "--map",
        "GODOT_PATH=GODOT_BIN",
        "--",
        "node",
        "gopeak/cli.js",
      ],
    },
  },
};

function capture() {
  const chunks = [];
  return { out: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

// An in-memory fs seeded with a { path: contents } map. Tracks writes + removals for assertions.
// `dirs` ({ path: [names] }) is optional — omit it and readdirSync throws like a real missing dir,
// which is exactly the degrade path the preserved-server classification has to survive.
function fakeFs(files = {}, dirs = {}) {
  const store = new Map(Object.entries(files));
  return {
    writes: [],
    removed: [],
    existsSync: (p) => store.has(p),
    readFileSync: (p) => {
      if (!store.has(p)) throw new Error(`ENOENT ${p}`);
      return store.get(p);
    },
    readdirSync: (p) => {
      if (!(p in dirs)) throw new Error(`ENOENT ${p}`);
      return dirs[p];
    },
    writeFileSync(p, data) {
      store.set(p, data);
      this.writes.push({ path: p, data });
    },
    rmSync(p) {
      store.delete(p);
      this.removed.push(p);
    },
    _store: store,
  };
}

test("no sidecar → noop, writes nothing", () => {
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(STALE) });
  const cap = capture();
  const r = runResolve({ root: ROOT, argv: [], out: cap.out, fsLike: fs });
  assert.equal(r.noop, true);
  assert.equal(fs.writes.length, 0);
  assert.equal(fs.removed.length, 0);
  assert.match(cap.text(), /nothing to resolve/);
});

test("diffServers: same servers, different launch → all CHANGED", () => {
  const diff = diffServers(STALE, FRESH);
  assert.deepEqual(diff.changed, ["framelink-figma", "gopeak"]);
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.same, []);
});

test("resolve: the sidecar version wins for a server in both", () => {
  const { resolved, preserved } = resolve(STALE, FRESH);
  assert.deepEqual(preserved, []);
  assert.deepEqual(resolved.mcpServers["framelink-figma"], FRESH.mcpServers["framelink-figma"]);
  assert.deepEqual(resolved.mcpServers.gopeak, FRESH.mcpServers.gopeak);
});

test("dry-run (default): shows the CHANGED diff and writes nothing", () => {
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(STALE), [SIDECAR]: JSON.stringify(FRESH) });
  const cap = capture();
  const r = runResolve({ root: ROOT, argv: [], out: cap.out, fsLike: fs });
  assert.equal(r.applied, false);
  assert.equal(fs.writes.length, 0, "dry-run writes nothing");
  assert.equal(fs.removed.length, 0, "dry-run removes nothing");
  assert.match(cap.text(), /DRY RUN/);
  assert.match(cap.text(), /FUNCTIONAL CHANGES \(2\)/);
  assert.match(cap.text(), /command: npx.*→.*node/, "shows npx → node shim at the field level");
});

test("--apply: writes the resolved config and removes the sidecar", () => {
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(STALE), [SIDECAR]: JSON.stringify(FRESH) });
  const cap = capture();
  const r = runResolve({ root: ROOT, argv: ["--apply"], out: cap.out, fsLike: fs });
  assert.equal(r.applied, true);
  assert.deepEqual(
    fs.writes.map((w) => w.path),
    [ACTIVE],
  );
  assert.deepEqual(fs.removed, [SIDECAR]);
  const written = JSON.parse(fs.writes[0].data);
  assert.deepEqual(written.mcpServers, FRESH.mcpServers, "the sidecar config is adopted verbatim");
  assert.match(cap.text(), /Restart Claude Code/);
});

test("a server only in active is PRESERVED (flagged) and carried forward", () => {
  const activeExtra = {
    mcpServers: { ...STALE.mcpServers, "my-custom": { command: "node", args: ["custom.js"] } },
  };
  const diff = diffServers(activeExtra, FRESH);
  assert.deepEqual(diff.removed, ["my-custom"], "reported as removed-in-sidecar");
  const { resolved, preserved } = resolve(activeExtra, FRESH);
  assert.deepEqual(preserved, ["my-custom"]);
  assert.deepEqual(resolved.mcpServers["my-custom"], { command: "node", args: ["custom.js"] });
  // and the report flags it clearly
  const text = renderResolveReport({ diff, preserved, active: activeExtra, sidecar: FRESH }).join(
    "\n",
  );
  assert.match(text, /PRESERVED \(1\)/);
  assert.match(text, /my-custom/);
  assert.match(text, /possibly user-added/);
  assert.match(text, /delete it manually/);
});

test("a server ADDED in the sidecar is reported and adopted", () => {
  const withNew = {
    mcpServers: { ...FRESH.mcpServers, "brand-new": { type: "http", url: "https://x" } },
  };
  const diff = diffServers(STALE, withNew);
  assert.deepEqual(diff.added, ["brand-new"]);
  const { resolved } = resolve(STALE, withNew);
  assert.deepEqual(resolved.mcpServers["brand-new"], { type: "http", url: "https://x" });
});

test("--apply preserves top-level non-mcpServers keys from the sidecar", () => {
  const fresh = { schemaHint: 2, mcpServers: FRESH.mcpServers };
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(STALE), [SIDECAR]: JSON.stringify(fresh) });
  runResolve({ root: ROOT, argv: ["--apply"], out: capture().out, fsLike: fs });
  const written = JSON.parse(fs.writes[0].data);
  assert.equal(written.schemaHint, 2, "top-level sidecar keys survive");
});

// A field-feedback case: a server whose ONLY diff is a ballooned `description` must be
// classified description-only (docs, no behavior change), NOT lumped in with real launch/env changes.
const BALLOON_ACTIVE = {
  mcpServers: {
    "asset-bank": { type: "http", url: "https://x", description: "short doc" },
    gopeak: {
      command: "npx",
      args: ["-y", "gopeak"],
      env: { GODOT_PATH: "x" },
      description: "old",
    },
  },
};
const BALLOON_SIDECAR = {
  mcpServers: {
    // asset-bank: only the description text changed (documentation, no behavior).
    "asset-bank": { type: "http", url: "https://x", description: "DOCS_BALLOON_9f2a_much_longer" },
    // gopeak: launch changed (npx→node shim) + env trimmed (shim owns GODOT_PATH) + description grew.
    gopeak: {
      command: "node",
      args: [
        ".playdreams/scripts/mcp-env-launch.mjs",
        "--map",
        "GODOT_PATH=GODOT_BIN",
        "--",
        "node",
      ],
      description: "FUNC_BALLOON_1919_chars_here",
    },
  },
};

test("classifyServerChange: description-only vs functional", () => {
  const docs = classifyServerChange(
    BALLOON_ACTIVE.mcpServers["asset-bank"],
    BALLOON_SIDECAR.mcpServers["asset-bank"],
  );
  assert.equal(docs.functional, false, "only the description differs → not functional");
  assert.equal(docs.descChanged, true);
  assert.deepEqual(docs.changedFields, []);

  const func = classifyServerChange(
    BALLOON_ACTIVE.mcpServers.gopeak,
    BALLOON_SIDECAR.mcpServers.gopeak,
  );
  assert.equal(func.functional, true, "command/args/env changed → functional");
  assert.ok(func.categories.launch && func.categories.env);
  assert.deepEqual(func.envDelta.removed, ["GODOT_PATH"], "the trimmed env key is reported");
});

test("classifyChanges + report: functional leads, description-only collapses, no balloon dumped", () => {
  const diff = diffServers(BALLOON_ACTIVE, BALLOON_SIDECAR);
  assert.deepEqual(diff.changed, ["asset-bank", "gopeak"]);
  const { functional, descriptionOnly, counts } = classifyChanges(
    diff.changed,
    BALLOON_ACTIVE,
    BALLOON_SIDECAR,
  );
  assert.deepEqual(
    functional.map((r) => r.name),
    ["gopeak"],
  );
  assert.deepEqual(
    descriptionOnly.map((r) => r.name),
    ["asset-bank"],
  );
  assert.equal(counts.launch, 1);
  assert.equal(counts.env, 1);
  assert.equal(counts.envAllTrims, true);
  assert.equal(counts.net, 0);
  assert.equal(counts.descriptionsUpdated, 2, "both descriptions moved (gopeak's too)");
  assert.equal(counts.descriptionOnly, 1);

  const text = renderResolveReport({
    diff,
    preserved: [],
    active: BALLOON_ACTIVE,
    sidecar: BALLOON_SIDECAR,
  }).join("\n");
  assert.match(
    text,
    /SUMMARY: 1 launch change, 1 env-trim, 0 url\/header\/type changes, 2 description/,
  );
  assert.match(text, /FUNCTIONAL CHANGES \(1\)/);
  assert.match(text, /env: removed GODOT_PATH.*shim --map/, "env-trim shows the reason");
  assert.match(text, /\(\+ description updated/, "gopeak's description move is noted, not dumped");
  assert.match(text, /DESCRIPTION-ONLY \(1\): asset-bank/);
  assert.doesNotMatch(text, /DOCS_BALLOON_9f2a/, "the description balloon is never dumped inline");
  assert.doesNotMatch(
    text,
    /FUNC_BALLOON_1919/,
    "nor the functional server's ballooned description",
  );
});

// The wrong-engine case: .mcp.json is COMPOSED per engine, so an active file composed for ANOTHER
// engine keeps that engine's servers — indistinguishable from a hand-added one until classified.
const SHIPPED = {
  declaredEngine: "unity",
  baseNames: ["memory", "context7"],
  engineFragmentNames: {
    godot: ["pd-godot-engineering", "gopeak"],
    unity: ["unity"],
    web: [],
  },
};

test("classifyPreservedServer: a non-selected engine's server is a wrong-engine leftover", () => {
  assert.deepEqual(classifyPreservedServer("gopeak", SHIPPED), {
    kind: "other-engine",
    engine: "godot",
  });
});

test("classifyPreservedServer: base / declared-engine names mean the harness dropped it", () => {
  assert.deepEqual(classifyPreservedServer("memory", SHIPPED), { kind: "harness-removed" });
  assert.deepEqual(classifyPreservedServer("unity", SHIPPED), { kind: "harness-removed" });
});

test("classifyPreservedServer: a name in no shipped fragment stays unknown", () => {
  assert.deepEqual(classifyPreservedServer("my-custom", SHIPPED), { kind: "unknown" });
});

test("classifyPreservedServer: no declared engine → unknown, never a guessed engine", () => {
  const blind = { ...SHIPPED, declaredEngine: null };
  assert.deepEqual(classifyPreservedServer("gopeak", blind), { kind: "unknown" });
  assert.deepEqual(classifyPreservedServer("memory", blind), { kind: "unknown" });
  assert.deepEqual(
    classifyPreservedServer("gopeak"),
    { kind: "unknown" },
    "no shipped data at all",
  );
});

test("classifyPreservedServer: shared by the declared engine AND another is NOT wrong-engine", () => {
  const shared = {
    declaredEngine: "unity",
    baseNames: [],
    engineFragmentNames: { godot: ["shared-tool"], unity: ["shared-tool"] },
  };
  assert.deepEqual(classifyPreservedServer("shared-tool", shared), { kind: "harness-removed" });
});

const PD = (...parts) => join(ROOT, ".playdreams", ...parts);

test("readShippedNames: enumerates engine fragments from disk (no hardcoded engine names)", () => {
  const fs = fakeFs(
    {
      [PD("config.json")]: JSON.stringify({ engine: "unity" }),
      [PD("mcp-base.json")]: JSON.stringify({ mcpServers: { memory: {} } }),
      [PD("engines", "godot", "mcp.json")]: JSON.stringify({ mcpServers: { gopeak: {} } }),
      [PD("engines", "unity", "mcp.json")]: JSON.stringify({ mcpServers: { unity: {} } }),
    },
    { [PD("engines")]: ["godot", "unity"] },
  );
  const shipped = readShippedNames({ root: ROOT, fsLike: fs });
  assert.equal(shipped.declaredEngine, "unity");
  assert.deepEqual(shipped.baseNames, ["memory"]);
  assert.deepEqual(shipped.engineFragmentNames, { godot: ["gopeak"], unity: ["unity"] });
});

test("readShippedNames: malformed / missing fragments degrade to no names, never throw", () => {
  const fs = fakeFs(
    {
      [PD("config.json")]: "{ this is not json",
      [PD("engines", "godot", "mcp.json")]: "}}} broken",
    },
    { [PD("engines")]: ["godot", "unity"] },
  );
  const shipped = readShippedNames({ root: ROOT, fsLike: fs });
  assert.equal(shipped.declaredEngine, null, "unparseable config → no declared engine");
  assert.deepEqual(shipped.baseNames, []);
  assert.deepEqual(
    shipped.engineFragmentNames,
    { godot: [], unity: [] },
    "missing frag → no names",
  );
});

test("readShippedNames: no engines dir at all → empty sets, no throw", () => {
  const shipped = readShippedNames({ root: ROOT, fsLike: fakeFs({}) });
  assert.deepEqual(shipped, { declaredEngine: null, baseNames: [], engineFragmentNames: {} });
});

test("report: the three preserved buckets are distinguished, wrong-engine first", () => {
  const active = {
    mcpServers: { memory: {}, gopeak: { command: "node" }, "my-custom": { command: "node" } },
  };
  const sidecar = { mcpServers: { unity: { type: "http", url: "https://x" } } };
  const diff = diffServers(active, sidecar);
  const { preserved } = resolve(active, sidecar);
  const text = renderResolveReport({ diff, preserved, active, sidecar, shipped: SHIPPED }).join(
    "\n",
  );
  assert.match(text, /PRESERVED \(3\)/);
  assert.match(
    text,
    /gopeak {2}\(belongs to the godot engine fragment, not the declared engine \(unity\).*safe to remove\)/,
  );
  assert.match(text, /memory {2}\(shipped by this engine's composition but absent from the update/);
  assert.match(text, /my-custom {2}\(no shipped fragment defines it — possibly user-added/);
  const order = ["gopeak", "memory", "my-custom"].map((n) => text.indexOf(`    ${n}  (`));
  assert.ok(order[0] < order[1] && order[1] < order[2], "wrong-engine leads, unknown last");
});

test("report: with no shipped data every preserved server keeps the old user-added wording", () => {
  const active = { mcpServers: { ...STALE.mcpServers, gopeak2: { command: "node" } } };
  const diff = diffServers(active, FRESH);
  const { preserved } = resolve(active, FRESH);
  const text = renderResolveReport({ diff, preserved, active, sidecar: FRESH }).join("\n");
  assert.match(text, /gopeak2 {2}\(no shipped fragment defines it — possibly user-added/);
  assert.doesNotMatch(text, /wrong-engine/);
});

test("runResolve: a wrong-engine leftover is flagged in the report but still merged by --apply", () => {
  const active = {
    mcpServers: { memory: { command: "old" }, gopeak: { command: "node", args: ["gopeak"] } },
  };
  const sidecar = { mcpServers: { memory: { command: "node" }, unity: { type: "http" } } };
  const seed = () =>
    fakeFs(
      {
        [ACTIVE]: JSON.stringify(active),
        [SIDECAR]: JSON.stringify(sidecar),
        [PD("config.json")]: JSON.stringify({ engine: "unity" }),
        [PD("mcp-base.json")]: JSON.stringify({ mcpServers: { memory: {} } }),
        [PD("engines", "godot", "mcp.json")]: JSON.stringify({ mcpServers: { gopeak: {} } }),
        [PD("engines", "unity", "mcp.json")]: JSON.stringify({ mcpServers: { unity: {} } }),
      },
      { [PD("engines")]: ["godot", "unity"] },
    );

  const cap = capture();
  runResolve({ root: ROOT, argv: [], out: cap.out, fsLike: seed() });
  assert.match(cap.text(), /gopeak {2}\(belongs to the godot engine fragment/);

  // Reporting only — the merge semantics are untouched: --apply still carries gopeak forward.
  const fs = seed();
  runResolve({ root: ROOT, argv: ["--apply"], out: capture().out, fsLike: fs });
  const written = JSON.parse(fs.writes[0].data);
  assert.deepEqual(Object.keys(written.mcpServers).sort(), ["gopeak", "memory", "unity"]);
});
