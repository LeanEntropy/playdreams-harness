// Manifest file groups (agent base/role-layer plan U4, Task 3.4): when a group's lead is kept at the
// project's version, every staged member is held back with it; no group, no change.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashContent, install, SEED_HASHES_PATH, STOCK_HASHES_PATH } from "../install-into.mjs";
import { groupHolds, groupLines, holdGroupLeads } from "./install-file-groups.mjs";

const GROUP = {
  id: "personas",
  lead: ".playdreams/scripts/projection-build.mjs",
  members: [".playdreams/personas/civi/agent.md", ".playdreams/personas/jen/agent.md"],
  why: "role-layer personas need the role-layer projector",
};
const staged = (...rels) => rels.map((relN) => ({ relN }));

test("a kept lead holds every staged member, naming the lead", () => {
  const held = groupHolds({
    groups: [GROUP],
    kept: new Set([GROUP.lead]),
    staged: staged(GROUP.members[1], ".playdreams/scripts/other.mjs"),
  });
  assert.deepEqual([...held.keys()], [GROUP.members[1]]);
  const h = held.get(GROUP.members[1]);
  assert.deepEqual(h.dependsOn, [GROUP.lead]);
  assert.equal(h.group, "personas");
  assert.match(h.missing.join(), /role-layer projector/);
});

test("a lead that is written (not kept) holds nothing; no groups, no change", () => {
  assert.equal(
    groupHolds({ groups: [GROUP], kept: new Set(), staged: staged(...GROUP.members) }).size,
    0,
  );
  assert.equal(
    groupHolds({ groups: undefined, kept: new Set([GROUP.lead]), staged: staged(...GROUP.members) })
      .size,
    0,
  );
});

test("a member with * matches one path segment (a persona added later is held too)", () => {
  const glob = { ...GROUP, members: [".playdreams/personas/*/agent.md"] };
  const held = groupHolds({
    groups: [glob],
    kept: new Set([GROUP.lead]),
    staged: staged(
      ".playdreams/personas/deploy/agent.md",
      ".playdreams/personas/deploy/ETHOS.md",
      ".playdreams/personas/a/b/agent.md",
    ),
  });
  assert.deepEqual([...held.keys()], [".playdreams/personas/deploy/agent.md"]);
});

test("one summary line per held group names the lead, the members and the fix", () => {
  const held = groupHolds({
    groups: [GROUP],
    kept: new Set([GROUP.lead]),
    staged: staged(...GROUP.members),
  });
  const lines = groupLines(held, "[install]");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[install\] HELD GROUP personas: 2 file\(s\) stay at your version/);
  assert.match(lines[0], /projection-build\.mjs\.harness-new/);
});

// End to end through install(): a customized projector holds the persona files; adopting its
// sidecar and rerunning lands them.
const LEAD = GROUP.lead;
const MEMBER = GROUP.members[0];
const LEAD_V1 = "// projector v1\n";
const LEAD_V2 = "// projector v2\n";
const MEMBER_V1 = "---\nname: civi\nrole: game-designer\n---\nold\n";
const MEMBER_V2 = "---\nname: civi\nlayer: role\n---\nnew\n";

function mockFs(target, groups = [GROUP]) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [LEAD, MEMBER], directories: [], groups },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify({
      [LEAD]: [hashContent(LEAD_V1), hashContent(LEAD_V2)],
      [MEMBER]: [hashContent(MEMBER_V1), hashContent(MEMBER_V2)],
    }),
    [LEAD]: LEAD_V2,
    [MEMBER]: MEMBER_V2,
    ...Object.fromEntries(Object.entries(target).map(([k, v]) => [`target/${k}`, v])),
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

test("install: a customized lead keeps the old persona files; adopting it lands the group", () => {
  const fsLike = mockFs({ [LEAD]: `${LEAD_V1}// mine\n`, [MEMBER]: MEMBER_V1 });
  const r1 = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.equal(fsLike._f[`target/${MEMBER}`], MEMBER_V1, "the persona stays at its old version");
  assert.equal(fsLike._f[`target/${MEMBER}.harness-new`], MEMBER_V2, "its new one is a sidecar");
  assert.deepEqual(
    r1.heldWithDependency.map((h) => [h.file, h.group]),
    [[MEMBER, "personas"]],
  );
  fsLike._f[`target/${LEAD}`] = fsLike._f[`target/${LEAD}.harness-new`];
  const r2 = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.equal(fsLike._f[`target/${MEMBER}`], MEMBER_V2, "the group lands with its lead");
  assert.deepEqual(r2.heldWithDependency, []);
});

test("install: without a group the persona file lands beside a customized lead", () => {
  const fsLike = mockFs({ [LEAD]: `${LEAD_V1}// mine\n`, [MEMBER]: MEMBER_V1 }, []);
  install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.equal(fsLike._f[`target/${MEMBER}`], MEMBER_V2);
});

// lead-needs-members (MCP & tokens plan M5.2, rule E9): the short doctrine lands only with every
// file it points to active at stock; otherwise the project keeps its full doctrine.
const DOC_GROUP = {
  id: "doctrine",
  rule: "lead-needs-members",
  lead: ".playdreams/harness-doctrine.md",
  members: [".playdreams/agent-extensions/_gotchas.md", ".playdreams/agent-extensions/_refs.md"],
  why: "the short doctrine points to these files",
};
const [DOC, GOT, REFS] = [DOC_GROUP.lead, ...DOC_GROUP.members];

test("lead-needs-members: the lead lands when every member is staged or already stock", () => {
  const base = { groups: [DOC_GROUP], kept: new Set() };
  assert.equal(groupHolds({ ...base, staged: staged(DOC, GOT, REFS) }).size, 0);
  assert.equal(groupHolds({ ...base, staged: staged(DOC, GOT), active: [REFS] }).size, 0);
});

test("lead-needs-members: a kept or absent member holds the lead, never the members", () => {
  const held = groupHolds({ groups: [DOC_GROUP], kept: new Set([GOT]), staged: staged(DOC, REFS) });
  assert.deepEqual([...held.keys()], [DOC]);
  assert.deepEqual(held.get(DOC).dependsOn, [GOT]);
  assert.equal(held.get(DOC).rule, "lead-needs-members");
  const absent = groupHolds({ groups: [DOC_GROUP], kept: new Set(), staged: staged(DOC, GOT) });
  assert.deepEqual(absent.get(DOC).dependsOn, [REFS]);
  const line = groupLines(held, "[install]");
  assert.equal(line.length, 1);
  assert.match(
    line[0],
    /HELD GROUP doctrine: \.playdreams\/harness-doctrine\.md stays at your version/,
  );
  assert.match(line[0], /_gotchas\.md\.harness-new/);
});

test("lead-needs-members: a member outside the install's file set (a profile) is not required", () => {
  const held = groupHolds({
    groups: [DOC_GROUP],
    kept: new Set(),
    staged: staged(DOC, GOT),
    inScope: new Set([DOC, GOT]),
  });
  assert.equal(held.size, 0);
  const inside = groupHolds({
    groups: [DOC_GROUP],
    kept: new Set([GOT]),
    staged: staged(DOC),
    inScope: new Set([DOC, GOT]),
  });
  assert.deepEqual(inside.get(DOC).dependsOn, [GOT]);
});

test("lead-needs-members: a kept lead holds nothing (the members still land)", () => {
  const held = groupHolds({ groups: [DOC_GROUP], kept: new Set([DOC]), staged: staged(GOT, REFS) });
  assert.equal(held.size, 0);
});

test("holdGroupLeads: a held lead's sidecar never auto-lands before its members", () => {
  const h = [{ file: DOC, dependsOn: [GOT], rule: "lead-needs-members", group: "doctrine" }];
  const rows = () => [
    { file: DOC, verdict: "ADOPT", auto: true },
    { file: GOT, verdict: "MERGE", auto: false },
  ];
  const held = rows();
  holdGroupLeads(held, h);
  assert.equal(held[0].auto, false);
  assert.match(held[0].evidence, /_gotchas\.md\.harness-new/);
  const both = rows();
  Object.assign(both[1], { verdict: "ADOPT", auto: true });
  holdGroupLeads(both, h);
  assert.equal(both[0].auto, true);
});

const DOC_FULL = "# doctrine\nfull: every rule\n";
const DOC_SHORT = "# doctrine\nshort: see _gotchas.md\n";
const GOT_V = "## Game directory\n";
function docFs(target) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [DOC, GOT, REFS], directories: [], groups: [DOC_GROUP] },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify({
      [DOC]: [hashContent(DOC_FULL), hashContent(DOC_SHORT)],
      [GOT]: [hashContent(GOT_V)],
      [REFS]: [hashContent(GOT_V)],
    }),
    [DOC]: DOC_SHORT,
    [GOT]: GOT_V,
    [REFS]: GOT_V,
    ...Object.fromEntries(Object.entries(target).map(([k, v]) => [`target/${k}`, v])),
  };
  const fsLike = mockFs({});
  Object.assign(fsLike._f, files);
  for (const k of Object.keys(fsLike._f)) if (!(k in files)) delete fsLike._f[k];
  return fsLike;
}

test("install: the short doctrine and its files land together on a plain update", () => {
  const fsLike = docFs({ [DOC]: DOC_FULL });
  const r = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.equal(fsLike._f[`target/${DOC}`], DOC_SHORT);
  assert.equal(fsLike._f[`target/${GOT}`], GOT_V);
  assert.deepEqual(r.heldWithDependency, []);
});

test("install: a project's own file at a destination holds the full doctrine; adopting it lands", () => {
  const fsLike = docFs({ [DOC]: DOC_FULL, [GOT]: "# my own gotchas\n" });
  const r1 = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.equal(fsLike._f[`target/${DOC}`], DOC_FULL, "the full doctrine stays");
  assert.equal(fsLike._f[`target/${DOC}.harness-new`], DOC_SHORT);
  assert.equal(fsLike._f[`target/${GOT}.harness-new`], GOT_V);
  assert.equal(fsLike._f[`target/${REFS}`], GOT_V, "the other members land");
  assert.deepEqual(
    r1.heldWithDependency.map((h) => [h.file, h.dependsOn]),
    [[DOC, [GOT]]],
  );
  fsLike._f[`target/${GOT}`] = fsLike._f[`target/${GOT}.harness-new`];
  const r2 = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.equal(fsLike._f[`target/${DOC}`], DOC_SHORT, "the doctrine lands with its member");
  assert.deepEqual(r2.heldWithDependency, []);
});

// M6.4 (G11): a lead in two lead-needs-members groups (the doctrine leads `doctrine` and
// `gdscript-doctrine`) gets ONE held entry naming every unmet member of both groups.
const HOOK = ".playdreams/hooks/validate-gdscript.mjs";
const GD_GROUP = {
  id: "gdscript-doctrine",
  rule: "lead-needs-members",
  lead: DOC,
  members: [HOOK],
  why: "the GDScript checks moved from the validate tool into the write-time hook",
};

test("lead-needs-members: a lead in two groups gets one merged entry", () => {
  const held = groupHolds({
    groups: [DOC_GROUP, GD_GROUP],
    kept: new Set([GOT, HOOK]),
    staged: staged(DOC, REFS),
  });
  assert.deepEqual([...held.keys()], [DOC]);
  const h = held.get(DOC);
  assert.deepEqual(h.dependsOn, [GOT, HOOK]);
  assert.deepEqual(h.groups, ["doctrine", "gdscript-doctrine"]);
  assert.equal(h.group, "doctrine+gdscript-doctrine");
  assert.equal(h.missing.length, 2);
  assert.equal(h.rule, "lead-needs-members");
  const lines = groupLines(held, "[install]");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /HELD GROUP doctrine\+gdscript-doctrine/);
  assert.match(lines[0], /_gotchas\.md\.harness-new/);
  assert.match(lines[0], /validate-gdscript\.mjs\.harness-new/);
  assert.match(lines[0], /write-time hook/);
});

test("lead-needs-members: only the group with an unmet member holds a shared lead", () => {
  const held = groupHolds({
    groups: [DOC_GROUP, GD_GROUP],
    kept: new Set([HOOK]),
    staged: staged(DOC, GOT, REFS),
  });
  const h = held.get(DOC);
  assert.deepEqual(h.dependsOn, [HOOK]);
  assert.deepEqual(h.groups, ["gdscript-doctrine"]);
  assert.equal(h.group, "gdscript-doctrine");
});

test("holdGroupLeads: a merged entry waits on every member of both groups", () => {
  const h = [
    {
      file: DOC,
      dependsOn: [GOT, HOOK],
      rule: "lead-needs-members",
      group: "doctrine+gdscript-doctrine",
    },
  ];
  const rows = [
    { file: DOC, verdict: "ADOPT", auto: true },
    { file: GOT, verdict: "ADOPT", auto: true },
    { file: HOOK, verdict: "MERGE", auto: false },
  ];
  holdGroupLeads(rows, h);
  assert.equal(rows[0].auto, false);
  assert.match(rows[0].evidence, /validate-gdscript\.mjs\.harness-new/);
  assert.doesNotMatch(rows[0].evidence, /_gotchas/);
});
