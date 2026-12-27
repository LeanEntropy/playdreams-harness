import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { applyPlan, mergeThreeWay, planSidecars, renderPlan } from "./resolve-sidecars.mjs";
import { mergeJsonThreeWay } from "./resolve-sidecars-json.mjs";

// Field report B2 (example-game): "applied 0; 9 left for you" when only 3-4 were real conflicts.
// Each fixture reproduces one of the false-residue cases on a real temp tree with real git
// merge-file, plus a real conflict that must still be reported.

const MAP = ".playdreams/engine-maps/godot.json";
const SETTINGS = ".claude/settings.json";
const ROUTER = ".playdreams/scripts/model-router.mjs";
const j = (v, indent = 2) => `${JSON.stringify(v, null, indent)}\n`;

function tree(files) {
  const root = makeTempDir("pd-sidecar-json-");
  const all = {
    ".playdreams/template-manifest.json": j({ templateVersion: "2.0" }),
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

// Serves `git show BASEREV:<path>` from a base map; everything else is not a repo.
const fakeGit = (bases) => (args) => {
  if (args[0] === "log") return "BASEREV\n";
  if (args[0] === "show") {
    const path = args[1].slice(args[1].indexOf(":") + 1);
    if (path === ".playdreams/template-manifest.json") return j({ templateVersion: "1.0" });
    if (bases[path] != null) return bases[path];
  }
  throw new Error(`no such object ${args.join(" ")}`);
};

function plan(root, bases, report = null) {
  const stockHashes = Object.fromEntries(
    Object.entries(bases).map(([rel, text]) => [rel, [hashContent(text)]]),
  );
  return planSidecars({
    root,
    gitRunner: fakeGit(bases),
    stockHashes,
    currentVersion: "2.0",
    report,
  });
}

// --- case 1: engine-map, upstream's only change already in ours ---

const mapDoc = (engineVersion, fonts, extra = {}) => ({
  engine: "godot",
  engineVersion,
  fonts,
  ...extra,
  nodes: { text: "Label", button: "Button" },
});
const MAP_BASE = j(mapDoc("4.6", {}));
const MAP_OURS = j(mapDoc("4.7", { title: "res://fonts/title.ttf" }, { defaultFont: "body" }));
const MAP_THEIRS = j(mapDoc("4.7", {}));

test("case 1 fixture really conflicts as a LINE merge (the field symptom)", () => {
  const m = mergeThreeWay({ ours: MAP_OURS, base: MAP_BASE, theirs: MAP_THEIRS });
  assert.equal(m.clean, false);
  assert.ok(m.conflicts > 0);
});

test("case 1: engine-map whose upstream change is already ours -> MERGED (unchanged), auto, sidecar dropped", () => {
  const root = tree({ [MAP]: MAP_OURS, [`${MAP}.harness-new`]: MAP_THEIRS });
  const p = plan(root, { [MAP]: MAP_BASE });
  const e = p.entries.find((x) => x.file === MAP);
  assert.equal(e.verdict, "MERGED");
  assert.equal(e.auto, true);
  assert.match(e.evidence, /already in your file/);
  assert.equal(e.merged, MAP_OURS, "your bytes, verbatim");
  assert.ok(!p.residue.includes(MAP));
  applyPlan({ root, plan: p });
  assert.equal(readFileSync(join(root, MAP), "utf8"), MAP_OURS);
  assert.equal(existsSync(join(root, `${MAP}.harness-new`)), false);
});

test("JSON key-path merge lands disjoint key changes, in your file's indent", () => {
  const base = j({ a: 1, b: 1, c: 1 }, 4);
  const ours = j({ a: 2, b: 1, c: 1 }, 4);
  const theirs = j({ a: 1, b: 2, c: 1 }, 4);
  assert.equal(mergeThreeWay({ ours, base, theirs }).clean, false, "adjacent lines conflict");
  const r = mergeJsonThreeWay({ rel: MAP, ours, base, theirs });
  assert.equal(r.clean, true);
  assert.equal(r.content, j({ a: 2, b: 2, c: 1 }, 4));
});

// --- a real conflict is still reported, by key path ---

test("real conflict: both sides changed engineVersion differently -> MERGE naming the key path", () => {
  const ours = j(mapDoc("4.8", { title: "res://fonts/title.ttf" }));
  const root = tree({ [MAP]: ours, [`${MAP}.harness-new`]: MAP_THEIRS });
  const p = plan(root, { [MAP]: MAP_BASE });
  const e = p.entries.find((x) => x.file === MAP);
  assert.equal(e.verdict, "MERGE");
  assert.equal(e.auto, false);
  assert.deepEqual(e.conflictPaths, ["engineVersion"]);
  assert.ok(p.residue.includes(MAP));
  const detail = p.residueDetail.find((r) => r.file === MAP);
  assert.match(detail.why, /engineVersion/);
  const text = renderPlan(p, { apply: false }).join("\n");
  assert.match(text, /RESIDUE \(1\) needing your judgment — why each is left:/);
  assert.match(
    text,
    new RegExp(`- ${MAP.replaceAll(".", "\\.")}: conflicting key path.*engineVersion`),
  );
});

test("a non-JSON text conflict names the line of each conflicting hunk", () => {
  const rel = ".playdreams/scripts/custom.mjs";
  const root = tree({ [rel]: "a\nMINE\nc\n", [`${rel}.harness-new`]: "a\nUPSTREAM\nc\n" });
  const e = plan(root, { [rel]: "a\nb\nc\n" }).entries.find((x) => x.file === rel);
  assert.equal(e.verdict, "MERGE");
  assert.match(e.evidence, /1 conflicting hunk\(s\).*at line 2/);
});

// --- case 2: settings.json, hook wiring already merged by the updater ---

const hook = (file, extra = {}) => ({
  type: "command",
  command: `node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/${file}"`,
  ...extra,
});
const settingsDoc = ({ env, allow, pre, stop }) => ({
  ...(env ? { env } : {}),
  permissions: { allow },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: pre }],
    Stop: [{ hooks: stop }],
  },
});
const SET_BASE = j(
  settingsDoc({ allow: ["Bash(git:*)"], pre: [hook("a.mjs")], stop: [hook("s.mjs")] }),
);
const SET_THEIRS = j(
  settingsDoc({
    allow: ["Bash(git:*)", "Bash(node:*)"],
    pre: [hook("a.mjs", { timeout: 5 }), hook("b.mjs")],
    stop: [hook("s.mjs"), hook("t.mjs")],
  }),
);
// The updater's merged copy: a different path spelling, the user's env, an extra permission and
// a user hook — every stock entry is there.
const userHook = { type: "command", command: "node tools/mine.mjs" };
const spelled = (h) => ({
  ...h,
  command: h.command.replace("$CLAUDE_PROJECT_DIR", ["$", "{CLAUDE_PROJECT_DIR}"].join("")),
});
const SET_OURS = j(
  settingsDoc({
    env: { MY_FLAG: "1" },
    allow: ["Bash(node:*)", "Bash(git:*)", "Bash(npm:*)"],
    pre: [userHook, spelled(hook("a.mjs", { timeout: 5 })), hook("b.mjs")],
    stop: [hook("s.mjs"), hook("t.mjs")],
  }),
);
const SEED_REPORT = { customizedSeeds: [SETTINGS] };

test("case 2 fixture really conflicts as a LINE merge (the field symptom)", () => {
  assert.equal(mergeThreeWay({ ours: SET_OURS, base: SET_BASE, theirs: SET_THEIRS }).clean, false);
});

test("case 2: settings.json containing every stock hook/matcher/permission -> MERGED (unchanged), auto", () => {
  const root = tree({ [SETTINGS]: SET_OURS, [`${SETTINGS}.harness-new`]: SET_THEIRS });
  const p = plan(root, { [SETTINGS]: SET_BASE }, SEED_REPORT);
  const e = p.entries.find((x) => x.file === SETTINGS);
  assert.equal(e.verdict, "MERGED");
  assert.equal(e.auto, true);
  assert.equal(e.merged, SET_OURS);
  assert.equal(p.residue.length, 0);
});

test("case 2 without any base: structural subsumption still drops the sidecar", () => {
  const root = tree({ [SETTINGS]: SET_OURS, [`${SETTINGS}.harness-new`]: SET_THEIRS });
  const p = plan(root, {}, SEED_REPORT);
  const e = p.entries.find((x) => x.file === SETTINGS);
  assert.equal(e.verdict, "MERGED");
  assert.equal(e.auto, true);
  assert.match(e.evidence, /no merge base, but every upstream hook/);
});

test("settings.json missing a stock hook entry stays MERGE and names the missing entry", () => {
  const ours = j(
    settingsDoc({
      allow: ["Bash(git:*)", "Bash(node:*)"],
      pre: [userHook, hook("a.mjs", { timeout: 5 }), hook("b.mjs")],
      stop: [hook("s.mjs")],
    }),
  );
  const root = tree({ [SETTINGS]: ours, [`${SETTINGS}.harness-new`]: SET_THEIRS });
  for (const bases of [{ [SETTINGS]: SET_BASE }, {}]) {
    const e = plan(root, bases, SEED_REPORT).entries.find((x) => x.file === SETTINGS);
    assert.equal(e.verdict, "MERGE");
    assert.equal(e.auto, false);
    if (bases[SETTINGS]) assert.match(e.evidence, /hooks\.Stop\[matcher=""\] t\.mjs/);
  }
});

// --- case 3: KEEP_LOCAL with upstream unchanged; ADOPT only where a file may be adopted ---

test("case 3: model-router KEEP_LOCAL (upstream unchanged) -> auto, out of the residue, file untouched", () => {
  const stock = "export const route = 'stock';\n";
  const mine = "export const route = 'mine';\n";
  const root = tree({ [ROUTER]: mine, [`${ROUTER}.harness-new`]: stock });
  const p = plan(root, { [ROUTER]: stock });
  const e = p.entries.find((x) => x.file === ROUTER);
  assert.equal(e.verdict, "KEEP_LOCAL");
  assert.equal(e.auto, true);
  assert.equal(e.neverAuto, undefined);
  assert.ok(!p.residue.includes(ROUTER));
  applyPlan({ root, plan: p });
  assert.equal(readFileSync(join(root, ROUTER), "utf8"), mine);
  assert.equal(existsSync(join(root, `${ROUTER}.harness-new`)), false);
});

test("case 3 guard: an ADOPT lands for the router, a normal harness file, and never for .env*", () => {
  const LOCAL = ".env.local";
  const root = tree({
    [ROUTER]: "export const route = 'v1';\n",
    [`${ROUTER}.harness-new`]: "export const route = 'v2';\n",
    [LOCAL]: "A=1\n",
    [`${LOCAL}.harness-new`]: "A=2\n",
  });
  const p = plan(root, { [ROUTER]: "export const route = 'v1';\n", [LOCAL]: "A=1\n" });
  const by = Object.fromEntries(p.entries.map((e) => [e.file, e]));
  assert.equal(by[ROUTER].verdict, "ADOPT");
  assert.equal(by[ROUTER].auto, true);
  assert.equal(by[LOCAL].auto, false);
  assert.match(p.residueDetail.find((r) => r.file === LOCAL).why, /never resolved automatically/);
});
