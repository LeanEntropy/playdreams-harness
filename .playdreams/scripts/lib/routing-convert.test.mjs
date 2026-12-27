// @policy-exempt: installs over a small source tree on disk; it reads one repo file, the router
// An edited model-router.mjs is converted to the `routing` setting or kept: never lost.
// The real install() over a small source tree on disk: the shipped router, a settings file, hashes.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashContent, install } from "../install-into.mjs";
import { CONFIG_REL } from "./routing-config.mjs";
import { KNOWN_ROUTERS, ROUTER_REL, readRouterTable, tableChanges } from "./routing-convert.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SHIPPED = nodeFs.readFileSync(join(REPO, ROUTER_REL), "utf8").replaceAll("\r\n", "\n");
// An older release of the router: it differs from the shipped one outside the table.
const OLD = SHIPPED.replace(/^\/\/ Per-task-type model tiers\..*$/m, "// An older header line.");
const EDITED = OLD.replace('implement: "opus"', 'implement: "fable"');

const put = (root, rel, text) => {
  nodeFs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  nodeFs.writeFileSync(join(root, rel), text);
};
const get = (root, rel) => nodeFs.readFileSync(join(root, rel), "utf8");
const config = (root) => JSON.parse(get(root, CONFIG_REL));
const SETTINGS = { engine: "godot", gameDir: "Game" };

function setup({ router, settings = SETTINGS, known = true } = {}) {
  const dir = makeTempDir("routing-convert-");
  const [src, proj] = [join(dir, "src"), join(dir, "proj")];
  put(src, ROUTER_REL, SHIPPED);
  put(src, CONFIG_REL, JSON.stringify({ engine: "godot" }));
  put(
    src,
    ".playdreams/template-manifest.json",
    JSON.stringify({ templateVersion: "9.9.9", managed: { files: [ROUTER_REL, CONFIG_REL] } }),
  );
  put(src, ".playdreams/stock-hashes.json", "{}");
  put(src, ".playdreams/seed-hashes.json", JSON.stringify({ [ROUTER_REL]: [hashContent(OLD)] }));
  put(proj, ROUTER_REL, router);
  if (settings !== null)
    put(
      proj,
      CONFIG_REL,
      typeof settings === "string" ? settings : `${JSON.stringify(settings, null, 2)}\n`,
    );
  const { skeleton } = readRouterTable(OLD);
  if (known) KNOWN_ROUTERS.set(skeleton, "a");
  else KNOWN_ROUTERS.delete(skeleton);
  const run = (o = {}) => install({ sourceRoot: src, targetRoot: proj, ...o });
  return { src, proj, run };
}
const backupOf = (r) => r.backedUp.find((b) => b.file === ROUTER_REL)?.backup;
const pending = (proj) => nodeFs.existsSync(join(proj, `${ROUTER_REL}.harness-new`));

test("an edited table moves to the settings, the new router lands, nothing is pending; twice", () => {
  const { proj, run } = setup({ router: EDITED });
  put(proj, `${ROUTER_REL}.harness-new`, "the offer an earlier update left");
  const r = run();
  assert.deepEqual(config(proj), { ...SETTINGS, routing: { implement: "fable" } });
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
  assert.equal(pending(proj), false);
  assert.deepEqual(r.routerConversion.moved, { implement: "fable" });
  assert.equal(get(proj, backupOf(r)), EDITED, "the old file is kept whole");
  // The keys the old updaters read to know what an update writes.
  for (const rel of [ROUTER_REL, CONFIG_REL])
    assert.ok([...r.copied, ...r.refreshed].includes(rel), rel);

  const before = get(proj, CONFIG_REL);
  const again = run();
  assert.equal(again.routerConversion, null);
  assert.equal(get(proj, CONFIG_REL), before);
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
  assert.equal(pending(proj), false);
});

test("a stop between the two writes loses nothing: the next run finishes the step", () => {
  const { proj, run } = setup({ router: EDITED });
  const stop = {
    ...nodeFs,
    writeFileSync(to, ...rest) {
      if (join(String(to)) === join(proj, ROUTER_REL)) throw new Error("stopped here");
      return nodeFs.writeFileSync(to, ...rest);
    },
  };
  assert.throws(() => run({ fsLike: stop }), /stopped here/);
  assert.equal(get(proj, ROUTER_REL), EDITED, "the router is still the project's");
  assert.deepEqual(config(proj).routing, { implement: "fable" }, "config.json was written first");
  run();
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
  assert.deepEqual(config(proj).routing, { implement: "fable" });
});

test("a stop while the settings are written leaves both files as they were", () => {
  const { proj, run } = setup({ router: EDITED });
  const before = get(proj, CONFIG_REL);
  const stop = {
    ...nodeFs,
    renameSync() {
      throw new Error("stopped here");
    },
  };
  assert.throws(() => run({ fsLike: stop }), /stopped here/);
  assert.equal(get(proj, CONFIG_REL), before);
  assert.equal(get(proj, ROUTER_REL), EDITED);
});

test("an existing setting wins, and the other changes still move", () => {
  const router = EDITED.replace('research: "sonnet"', 'research: "haiku"');
  const settings = { ...SETTINGS, routing: { implement: "sonnet", note: "mine" } };
  const { proj, run } = setup({ router, settings });
  const r = run();
  assert.deepEqual(config(proj).routing, {
    implement: "sonnet",
    note: "mine",
    research: "haiku",
  });
  assert.deepEqual(r.routerConversion.kept, { implement: { setting: "sonnet", table: "fable" } });
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
});

const UNCONVERTIBLE = {
  "an edit outside the table": { router: `${EDITED}\nexport const mine = 1;\n` },
  "a computed value": { router: OLD.replace('implement: "opus"', "implement: pickModel()") },
  "a spread": { router: OLD.replace('  implement: "opus",', '  implement: "opus",\n  ...mine,') },
  "a task type this version does not know": {
    router: OLD.replace('  implement: "opus",', '  implement: "opus",\n  music: "sonnet",'),
  },
  "a removed entry": { router: OLD.replace(/^ {2}implement: "opus",\n/m, "") },
  "a value that is no model name": {
    router: OLD.replace('implement: "opus"', 'implement: "opus; rm"'),
  },
  "a damaged settings file": { router: EDITED, settings: "{ not json" },
  "a damaged routing section": { router: EDITED, settings: { ...SETTINGS, routing: "fable" } },
  "an existing setting that is no model name": {
    router: EDITED,
    settings: { ...SETTINGS, routing: { implement: 3 } },
  },
  "an unknown original": { router: EDITED, known: false },
};
for (const [name, o] of Object.entries(UNCONVERTIBLE)) {
  test(`not convertible (${name}): the file stays and the new one is offered; twice`, () => {
    assert.notEqual(o.router, OLD, "the fixture edits the router");
    const { proj, run } = setup(o);
    const settings = get(proj, CONFIG_REL);
    for (const round of [1, 2]) {
      const r = run({ engine: "godot" });
      assert.equal(get(proj, ROUTER_REL), o.router, `round ${round}`);
      assert.equal(get(proj, CONFIG_REL), settings, `round ${round}`);
      assert.equal(r.routerConversion.converted, false);
      assert.ok([...r.customizedManaged, ...r.unknownManaged].includes(ROUTER_REL));
      assert.equal(get(proj, `${ROUTER_REL}.harness-new`), SHIPPED);
    }
  });
}

test("--adopt-all converts before it replaces", () => {
  const { proj, run } = setup({ router: EDITED });
  run({ force: true });
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
  // The settings file itself is overwritten by --adopt-all, by request; the choice must survive it.
  assert.deepEqual(config(proj).routing, { implement: "fable" });
});

test("--adopt-all on a table that cannot be converted replaces it only after a backup", () => {
  const router = UNCONVERTIBLE["a computed value"].router;
  const { proj, run } = setup({ router });
  const r = run({ force: true });
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
  assert.equal(get(proj, backupOf(r)), router);

  const blocked = setup({ router });
  put(blocked.proj, ".playdreams/var/update-backup", "a file where the folder must go");
  const b = blocked.run({ force: true });
  assert.equal(get(blocked.proj, ROUTER_REL), router, "no backup, no replacement");
  assert.deepEqual(
    b.backupFailed.map((f) => f.file),
    [ROUTER_REL],
  );
});

test("no backup possible: a convertible router stays, with its choice in the settings", () => {
  const { proj, run } = setup({ router: EDITED });
  put(proj, ".playdreams/var/update-backup", "a file where the folder must go");
  run();
  assert.equal(get(proj, ROUTER_REL), EDITED);
  assert.deepEqual(config(proj).routing, { implement: "fable" });
});

test("a dry run writes nothing and names both files", () => {
  const { proj, run } = setup({ router: EDITED });
  const settings = get(proj, CONFIG_REL);
  const r = run({ dryRun: true });
  assert.equal(get(proj, ROUTER_REL), EDITED);
  assert.equal(get(proj, CONFIG_REL), settings);
  assert.ok(r.copied.includes(ROUTER_REL) && r.refreshed.includes(CONFIG_REL));
  assert.ok(![...r.customizedManaged, ...r.unknownManaged].includes(ROUTER_REL));
});

test("an unedited older router is refreshed without a backup or a setting", () => {
  const { proj, run } = setup({ router: OLD.replaceAll("\n", "\r\n") });
  const r = run();
  assert.equal(r.routerConversion, null);
  assert.equal(get(proj, ROUTER_REL), SHIPPED);
  assert.equal(config(proj).routing, undefined);
  assert.equal(pending(proj), false);
});

test("the settings file keeps its line endings, indent and other keys", () => {
  const settings = '{\r\n    "engine": "godot",\r\n    "mine": [1]\r\n}\r\n';
  const { proj, run } = setup({ router: EDITED, settings });
  run();
  assert.equal(
    get(proj, CONFIG_REL),
    '{\r\n    "engine": "godot",\r\n    "mine": [\r\n        1\r\n    ],\r\n    "routing": {\r\n        "implement": "fable"\r\n    }\r\n}\r\n',
  );
});

test("the router this version ships is a known original", () => {
  KNOWN_ROUTERS.delete(readRouterTable(OLD).skeleton);
  const { skeleton, entries } = readRouterTable(SHIPPED);
  assert.ok(entries?.size, "the shipped table parses");
  assert.ok(
    KNOWN_ROUTERS.has(skeleton),
    `add to KNOWN_ROUTERS in routing-convert.mjs: "${skeleton}": "a" (or a new table letter when TIERS changed)`,
  );
  const known = tableChanges(SHIPPED, SHIPPED.replace(/^\/\/ Per-task-type/m, "// Next"));
  assert.deepEqual(known, { changes: {} }, "its table letter names the table it ships");
});
