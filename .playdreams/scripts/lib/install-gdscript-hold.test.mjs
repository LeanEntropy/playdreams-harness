// @policy-exempt: unit test of the G11 install holds over an in-memory tree; it reads only the manifest groups
// M6.4 (G11): the three files that retire the validate_gdscript tool (doctrine, pinned catalogue,
// Godot bundle) land only when the write-time hook that replaces it is live. Unit level, through
// install() over an in-memory tree that carries the REAL manifest groups.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hashContent, install, SEED_HASHES_PATH, STOCK_HASHES_PATH } from "../install-into.mjs";
import { flushStagedWrites } from "./install-held-group.mjs";

const REPO = join(import.meta.dirname, "..", "..", "..");
const GROUPS = JSON.parse(
  nodeFs.readFileSync(join(REPO, ".playdreams/template-manifest.json"), "utf8"),
).managed.groups;
const G11 = GROUPS.filter((g) => g.id.startsWith("gdscript-"));

const DOC = ".playdreams/harness-doctrine.md";
const CAT = ".playdreams/scripts/playdreams-mcp/pinned-catalogue.json";
const BUNDLE = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";
const HOOK = ".playdreams/hooks/validate-gdscript.mjs";
const RULES = ".playdreams/scripts/lib/gdscript-rules.mjs";
const DIFF = ".playdreams/scripts/lib/line-diff.mjs";
const BRIDGE = ".playdreams/scripts/lib/bridge-script-tools.mjs";
const BOOT = ".playdreams/scripts/lib/gdscript-boot-transition.mjs";
const WRITE = ".playdreams/hooks/pretool-write-checks.mjs";
const DISPATCH = ".playdreams/hooks/pretool-dispatch.mjs";
const MCP = ".playdreams/hooks/pretool-mcp-checks.mjs";
const LEADS = [DOC, CAT, BUNDLE];
const MEMBERS = [HOOK, RULES, DIFF, BRIDGE, BOOT, WRITE, DISPATCH];

test("the manifest carries three G11 groups with one member list", () => {
  assert.deepEqual(G11.map((g) => g.lead).sort(), [...LEADS].sort());
  for (const g of G11) {
    assert.equal(g.rule, "lead-needs-members");
    assert.deepEqual([...g.members].sort(), [...MEMBERS].sort());
    assert.match(g.why, /write-time hook/);
  }
  assert.ok(!G11.some((g) => g.members.includes(".claude/settings.json")));
});

// v1 = the pre-M6 release, v2 = this tree. The new pretool-mcp-checks imports decideBridgeScript,
// which the old hook lacks (holdIncompatible holds it beside a kept old hook).
const V1 = {
  [DOC]: "# doctrine\n`validate_gdscript` runs after writing any `.gd`.\n",
  [CAT]: '{"tools":[{"name":"godot_validate_gdscript"}]}\n',
  [BUNDLE]: "export const ALL_TOOLS = ['validate_gdscript'];\n",
  [HOOK]: "export function decide() { return { block: false }; }\n",
  [RULES]: "export function checkGdscript() {}\n",
  [DIFF]: "export function mapUnchangedLines() {}\n",
  [BRIDGE]: "export function bridgeScriptTool() {}\n",
  [BOOT]: "export function detectBootSceneTransition() {}\n",
  [WRITE]: 'import { decide } from "./validate-gdscript.mjs";\nexport const w = 1;\n',
  [DISPATCH]: "export const d = 1;\n",
  [MCP]: "export const m = 1;\n",
};
const V2 = {
  [DOC]: "# doctrine\nthe write-time hook checks every `.gd` write.\n",
  [CAT]: '{"tools":[]}\n',
  [BUNDLE]: "export const ALL_TOOLS = [];\n",
  [HOOK]:
    "export function decide() { return { block: false }; }\nexport function decideBridgeScript() {}\nexport function bridgeScriptKind() {}\n",
  [RULES]: "export function checkGdscript() { return 2; }\n",
  [DIFF]: "export function mapUnchangedLines() { return 2; }\n",
  [BRIDGE]: "export function bridgeScriptTool() { return 2; }\n",
  [BOOT]: "export function detectBootSceneTransition() { return 2; }\n",
  [WRITE]: 'import { decide } from "./validate-gdscript.mjs";\nexport const w = 2;\n',
  [DISPATCH]: "export const d = 2;\n",
  [MCP]:
    'import { decideBridgeScript, bridgeScriptKind } from "./validate-gdscript.mjs";\nexport const m = 2;\n',
};
const ALL = Object.keys(V2);

function treeFs(target) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: ALL, directories: [], groups: G11 },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify(
      Object.fromEntries(ALL.map((f) => [f, [hashContent(V1[f]), hashContent(V2[f])]])),
    ),
    ...V2,
    ...Object.fromEntries(Object.entries({ ...V1, ...target }).map(([k, v]) => [`target/${k}`, v])),
  };
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  return {
    _f: files,
    readFileSync: (p) => {
      if (norm(p) in files) return files[norm(p)];
      throw new Error(`ENOENT ${norm(p)}`);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
    rmSync: (p) => {
      delete files[norm(p)];
    },
  };
}

const run = (fsLike) => {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    const r = install({ fsLike, sourceRoot: ".", targetRoot: "target", engine: "godot" });
    return { r, out: lines.join("\n") };
  } finally {
    console.log = log;
  }
};
const at = (fsLike, rel) => fsLike._f[`target/${rel}`];

test("a stock project: every lead lands with the hook; nothing is held", () => {
  const fsLike = treeFs({});
  const { r } = run(fsLike);
  for (const f of ALL) assert.equal(at(fsLike, f), V2[f], f);
  assert.deepEqual(r.heldWithDependency, []);
});

for (const member of MEMBERS)
  test(`a customized ${member.split("/").pop()} holds all three leads`, () => {
    const mine = `${V1[member]}// mine\n`;
    const fsLike = treeFs({ [member]: mine });
    const { r, out } = run(fsLike);
    assert.equal(at(fsLike, member), mine, "the customized member is kept");
    for (const lead of LEADS) {
      assert.equal(at(fsLike, lead), V1[lead], `${lead} stays at the project's version`);
      assert.equal(at(fsLike, `${lead}.harness-new`), V2[lead], `${lead} sidecar`);
    }
    const leadHolds = r.heldWithDependency.filter((h) => LEADS.includes(h.file));
    assert.equal(leadHolds.length, 3);
    for (const h of leadHolds) assert.deepEqual(h.dependsOn, [member]);
    assert.ok(out.includes(`${member}.harness-new`), out);
    assert.match(out, /HELD GROUP gdscript-/);
  });

test("a kept old hook: the new pretool-mcp-checks is held beside it; adopting lands everything", () => {
  const mine = `${V1[HOOK]}// mine\n`;
  const fsLike = treeFs({ [HOOK]: mine });
  const { r } = run(fsLike);
  assert.equal(at(fsLike, MCP), V1[MCP], "never loaded against the old hook");
  assert.equal(at(fsLike, `${MCP}.harness-new`), V2[MCP]);
  assert.ok(r.heldWithDependency.some((h) => h.file === MCP && h.dependsOn.includes(HOOK)));
  fsLike._f[`target/${HOOK}`] = at(fsLike, `${HOOK}.harness-new`);
  const { r: r2 } = run(fsLike);
  for (const f of ALL) assert.equal(at(fsLike, f), V2[f], f);
  assert.deepEqual(r2.heldWithDependency, []);
});

test("a customized pretool-mcp-checks holds no lead", () => {
  const fsLike = treeFs({ [MCP]: `${V1[MCP]}// mine\n` });
  const { r } = run(fsLike);
  for (const lead of LEADS) assert.equal(at(fsLike, lead), V2[lead], lead);
  assert.equal(at(fsLike, `${MCP}.harness-new`), V2[MCP], "the usual sidecar");
  assert.deepEqual(r.heldWithDependency, []);
});

test("a customized catalogue with stock hooks: the bundle and doctrine land", () => {
  const mine = '{"tools":[{"name":"godot_validate_gdscript"}],"mine":true}\n';
  const fsLike = treeFs({ [CAT]: mine });
  const { r } = run(fsLike);
  assert.equal(at(fsLike, CAT), mine);
  assert.equal(at(fsLike, BUNDLE), V2[BUNDLE], "the bundle lands: the tool is not served");
  assert.equal(at(fsLike, DOC), V2[DOC]);
  assert.equal(at(fsLike, HOOK), V2[HOOK], "the hook is live");
  assert.deepEqual(r.heldWithDependency, []);
});

// A member kept against its recorded base (upstream unchanged: keptLocal) gets no sidecar from the
// classifier, yet the held lead's fix names <member>.harness-new: flushStagedWrites writes it.
test("flushStagedWrites: a keptLocal member of a held lead gets its stock sidecar", () => {
  const written = {};
  const fsLike = {
    readFileSync: () => {
      throw new Error("ENOENT");
    },
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      written[p.replaceAll("\\", "/")] = c;
    },
  };
  const report = {
    customized: [],
    customizedManaged: [],
    unknownManaged: [],
    current: [],
    unchanged: [],
    keptLocal: [DISPATCH],
    copied: [],
    refreshed: [],
    mergedClean: [],
  };
  const staged = [{ rel: DOC, relN: DOC, destRel: DOC, dst: `t/${DOC}`, data: V2[DOC] }];
  flushStagedWrites({
    staged,
    report,
    fsLike,
    targetRoot: "t",
    destOf: (r) => r,
    dryRun: false,
    writeSidecars: true,
    base: { wrote: () => {} },
    groups: G11.filter((g) => g.lead === DOC),
    keptLocalSources: new Map([[DISPATCH, V2[DISPATCH]]]),
    log: () => {},
  });
  assert.equal(written[`t/${DOC}.harness-new`], V2[DOC]);
  assert.equal(written[`t/${DISPATCH}.harness-new`], V2[DISPATCH]);
  assert.equal(written[`t/${DOC}`], undefined, "the lead is held");
});
