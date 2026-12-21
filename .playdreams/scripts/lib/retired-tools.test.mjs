// M6.6: an update names every active customized agent-facing file that still calls a retired tool,
// except while an upgrade hold (G11) keeps the tool alive. The file itself is never touched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashContent, install, SEED_HASHES_PATH, STOCK_HASHES_PATH } from "../install-into.mjs";
import { mentions, readRetiredTools, retiredToolLines, scanned } from "./retired-tools.mjs";

const TABLE = readRetiredTools();
const SKILL = ".playdreams/skills/my-check/SKILL.md";

test("the shipped table lists the validate tool in every spelling, held by the G11 groups", () => {
  const t = TABLE.find((x) => x.names.includes("validate_gdscript"));
  assert.ok(t);
  for (const n of [
    "godot_validate_gdscript",
    "mcp__playdreams__godot_validate_gdscript",
    "mcp__pd-godot-engineering__validate_gdscript",
  ])
    assert.ok(t.names.includes(n), n);
  assert.deepEqual(t.heldBy, ["gdscript-doctrine", "gdscript-catalogue", "gdscript-bundle"]);
  assert.match(t.replacement, /write-time hook/);
});

test("mentions: any spelling as a whole name, never a longer identifier", () => {
  const t = TABLE[0];
  assert.equal(mentions("call `mcp__playdreams__godot_validate_gdscript` now", t), true);
  assert.equal(mentions("run validate_gdscript(code, path)", t), true);
  assert.equal(mentions("the validate-gdscript.mjs hook", t), false);
  assert.equal(mentions("my_validate_gdscript_helper()", t), false);
});

test("scanned: personas, skills, the doctrine, extensions and CLAUDE.md only", () => {
  for (const p of [
    ".playdreams/personas/civi/agent.md",
    ".playdreams/skills/x/SKILL.md",
    ".playdreams/engines/godot/skills/validate/SKILL.md",
    ".playdreams/harness-doctrine.md",
    ".playdreams/agent-extensions/_x.md",
    ".playdreams/engines/godot/agent-extensions/coding-standards.md",
    "CLAUDE.md",
  ])
    assert.equal(scanned(p), true, p);
  for (const p of [
    ".playdreams/scripts/x.mjs",
    ".claude/skills/x/SKILL.md",
    ".playdreams/skills/x/SKILL.md.harness-new",
    "docs/x.md",
  ])
    assert.equal(scanned(p), false, p);
});

const report = (over = {}) => ({
  customized: [],
  customizedManaged: [],
  unknownManaged: [],
  keptLocal: [],
  mergedClean: [],
  ...over,
});
const reader = (files) => (rel) => files[rel] ?? null;

test("retiredToolLines: a customized skill naming the tool is named once", () => {
  const lines = retiredToolLines({
    report: report({ customizedManaged: [SKILL], keptLocal: [SKILL] }),
    held: new Map(),
    read: reader({ [SKILL]: "After any edit call mcp__playdreams__godot_validate_gdscript.\n" }),
    table: TABLE,
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /my-check\/SKILL\.md/);
  assert.match(lines[0], /validate_gdscript/);
  assert.match(lines[0], /write-time hook/);
});

test("retiredToolLines: nothing under a G11 hold, for a stock project, or from a sidecar", () => {
  const files = { [SKILL]: "call validate_gdscript\n" };
  const held = new Map([
    [".playdreams/harness-doctrine.md", { groups: ["gdscript-doctrine"], dependsOn: ["x"] }],
  ]);
  assert.deepEqual(
    retiredToolLines({
      report: report({ customized: [SKILL] }),
      held,
      read: reader(files),
      table: TABLE,
    }),
    [],
  );
  assert.deepEqual(
    retiredToolLines({ report: report(), held: new Map(), read: reader(files), table: TABLE }),
    [],
  );
  assert.deepEqual(
    retiredToolLines({
      report: report({ customized: [SKILL] }),
      held: new Map(),
      read: reader({ [SKILL]: "clean\n", [`${SKILL}.harness-new`]: "validate_gdscript\n" }),
      table: TABLE,
    }),
    [],
  );
});

// End to end through install(): the customized skill is kept byte-identical and named.
const V1 = "# my check\nRun the compile gate.\n";
const MINE = "# my check\nAfter any edit call `mcp__playdreams__godot_validate_gdscript`.\n";
const V2 = "# my check\nRun the compile gate (the hook checks each write).\n";
function treeFs(target) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [SKILL], directories: [], groups: [] },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify({ [SKILL]: [hashContent(V1), hashContent(V2)] }),
    [SKILL]: V2,
    [`target/${SKILL}`]: target,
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
    install({ fsLike, sourceRoot: ".", targetRoot: "target", engine: "godot" });
  } finally {
    console.log = log;
  }
  return lines.join("\n");
};

test("install: a customized skill calling the tool stays byte-identical and is named", () => {
  const fsLike = treeFs(MINE);
  const out = run(fsLike);
  assert.equal(fsLike._f[`target/${SKILL}`], MINE);
  assert.match(out, /retired tool.*my-check\/SKILL\.md/);
});

test("install: a stock project prints no retired-tool line", () => {
  const out = run(treeFs(V1));
  assert.doesNotMatch(out, /retired tool/);
});
