// @policy-test
// A project loads its own engine's rules and never the other engine's (Phase 2 package 2.3). The
// text checked is what Claude Code loads: harness-doctrine.md with its imports inlined, plus both
// plan skills, in a fresh install of each engine. Then the file's life: a failed write and a retry,
// an edited common manual and its later resolution, an engine change, a leftover, a hand edit.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { classifyProtected } from "../hooks/guard-generated.mjs";
import { eject } from "./eject.mjs";
import { switchEngine } from "./engine-switch.mjs";
import { installFresh, SOURCE } from "./engine-track-fixture.mjs";
import { install } from "./install-into.mjs";
import { pointerProblems } from "./lib/doctrine-pointers.mjs";
import { COMMON_MANUAL, ENGINE_MANUAL, engineManualSource } from "./lib/engine-manual.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { build, checkDrift, prune } from "./projection-build.mjs";

const SKILLS = ["write-plan", "execute-plan"].map((s) => `.claude/skills/${s}/SKILL.md`);
const IMPORT = "@../.claude/engine-manual.md";
// Names only the other engine has. The template scan (match-template.mjs) is NOT here: the scan
// gate stops the first new file on both engines, and the catalog has a Unity template.
const GODOT_ONLY =
  /godot-import|run-smoke|run-capture|\bGUT\b|\.gd\b|\.tscn\b|GDScript|boot-smoke|capture-screenshot|Sprite2D|JavaScriptBridge/;
const UNITY_ONLY = /unity-validate|tests-run|unity-playmode-smoke|unity-capture|\.cs\b|\.unity\b/;
// The lines that name both engines on purpose.
const COMPARES = [/a new `\.gd`\/`\.cs`\/scene targets/];

const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n");
const has = (root, rel) => fs.existsSync(path.join(root, rel));
/** The common manual with its whole-line imports inlined, comments dropped, as a session loads it. */
function loaded(root, rel = COMMON_MANUAL) {
  const dir = path.posix.dirname(rel);
  return read(root, rel)
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => {
      const m = /^@(\S+)\s*$/.exec(l);
      return m ? loaded(root, path.posix.join(dir, m[1])) : l;
    })
    .join("\n");
}
const foreign = (text, re) =>
  text.split("\n").filter((l) => re.test(l) && !COMPARES.some((c) => c.test(l)));

// It holds the manuals, the skills and the documents they point to as this checkout ships them.
const SRC = smallSource();
const at = {};
before(() => {
  for (const e of ["godot", "unity", "web"]) at[e] = installFresh(e, SRC);
});
after(() => {
  for (const d of Object.values(at)) fs.rmSync(d, { recursive: true, force: true });
});

for (const [engine, re] of [
  ["unity", GODOT_ONLY],
  ["godot", UNITY_ONLY],
])
  test(`${engine}: the loaded manual and both plan skills name no other engine's tool`, () => {
    assert.ok(read(at[engine], COMMON_MANUAL).split("\n").includes(IMPORT), "the import line");
    assert.deepEqual(foreign(loaded(at[engine]), re), []);
    for (const s of SKILLS) assert.deepEqual(foreign(read(at[engine], s), re), [], s);
  });

test("each engine's manual names its own checks, and both skills name the file", () => {
  const checks = {
    godot: ["godot-import.mjs", "GUT", "boot-smoke", "capture-screenshot"],
    unity: ["unity-validate", "tests-run", "unity-playmode-smoke", "unity-capture"],
  };
  for (const [engine, names] of Object.entries(checks)) {
    const manual = read(at[engine], ENGINE_MANUAL);
    for (const n of names) assert.ok(manual.includes(n), `${engine}: ${n}`);
    for (const label of ["Compile check", "Tests", "Start check", "Capture"])
      assert.ok(manual.includes(`**${label}:**`), `${engine}: ${label}`);
    for (const s of SKILLS) assert.ok(read(at[engine], s).includes(ENGINE_MANUAL), s);
    assert.deepEqual(checkDrift(at[engine]), [], engine);
    assert.deepEqual(pointerProblems(at[engine]), [], engine);
  }
});

test("the common manual names the file in a sentence, for tools that do not follow imports", () => {
  const prose = read(SOURCE, COMMON_MANUAL)
    .split("\n")
    .filter((l) => l !== IMPORT)
    .join("\n");
  assert.match(prose, /`\.claude\/engine-manual\.md`/);
});

test("web: no engine manual, and nothing in it imports one", () => {
  assert.ok(!has(at.web, ENGINE_MANUAL));
  assert.ok(!read(at.web, "CLAUDE.md").includes("engine-manual"));
  assert.deepEqual(checkDrift(at.web), []);
});

test("the harness repo holds both parts, under two headings", () => {
  const { root } = tree();
  build({ root });
  const text = read(root, ENGINE_MANUAL);
  assert.deepEqual(text.match(/^## .+$/gm), ["## Godot engine manual", "## Unity engine manual"]);
  for (const e of ["godot", "unity"])
    assert.match(read(SOURCE, engineManualSource(e)), /^## \w+ engine manual\n/);
  assert.ok(!classifyProtected(engineManualSource("godot")), "the source stays editable");
  assert.match(classifyProtected(ENGINE_MANUAL) ?? "", /GENERATED/);
});

/** A tree with both engine parts and no recorded engine: enough for the projector. */
function tree() {
  const root = makeTempDir("engine-manual-");
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put(engineManualSource("godot"), "## Godot engine manual\n");
  put(engineManualSource("unity"), "## Unity engine manual\n");
  return { root, put };
}

test("another engine rewrites the file; an engine without a part removes it", () => {
  const { root } = tree();
  prune(root, ["godot"]);
  assert.match(read(root, ENGINE_MANUAL), /## Godot/);
  for (const [to, re] of [
    ["unity", /## Unity/],
    ["godot", /## Godot/],
  ]) {
    assert.deepEqual(checkDrift(root, [to]), [`differs: ${ENGINE_MANUAL}`]);
    prune(root, [to]);
    const text = read(root, ENGINE_MANUAL);
    assert.match(text, re);
    assert.equal(text.match(/^## /gm).length, 1);
  }
  assert.deepEqual(checkDrift(root, ["web"]), [`stale: ${ENGINE_MANUAL}`]);
  prune(root, ["web"]);
  assert.ok(!has(root, ENGINE_MANUAL));
});

test("a file of the user's own at that path is never pruned", () => {
  const { root, put } = tree();
  put(ENGINE_MANUAL, "# my notes\n");
  prune(root, ["web"]);
  assert.equal(read(root, ENGINE_MANUAL), "# my notes\n");
});

test("the turn-end check reports a missing or hand-edited file until it is rebuilt", () => {
  const { root, put } = tree();
  assert.deepEqual(checkDrift(root), [`missing: ${ENGINE_MANUAL}`]);
  build({ root });
  assert.deepEqual(checkDrift(root), []);
  put(ENGINE_MANUAL, "edited\n");
  assert.deepEqual(checkDrift(root), [`differs: ${ENGINE_MANUAL}`]);
  build({ root });
  assert.deepEqual(checkDrift(root), []);
});

/** Capture console.log while fn runs -> the lines. */
function logged(fn) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    fn();
  } finally {
    console.log = log;
  }
  return lines;
}
const OLD_MANUAL = "# PlayDreams Harness — Operating Doctrine\n\nOur studio's own rule.\n";
/** Turn an install back into one from before the split: none of the files the split added. */
function beforeSplit(root, engine) {
  const added = [".playdreams/scripts/lib/engine-manual.mjs", engineManualSource(engine)];
  for (const rel of [...added, ENGINE_MANUAL, COMMON_MANUAL])
    fs.rmSync(path.join(root, rel), { force: true });
}
const update = (root, engine, fsLike = fs) =>
  install({ fsLike, sourceRoot: SRC, targetRoot: root, engine, gitTracked: () => [] });

test("update: the engine file is written before the manual that imports it", () => {
  const root = at.unity;
  beforeSplit(root, "unity");
  const order = [];
  const spy = {
    ...fs,
    writeFileSync: (p, ...rest) => {
      order.push(path.relative(root, String(p)).replaceAll("\\", "/"));
      return fs.writeFileSync(p, ...rest);
    },
  };
  logged(() => update(root, "unity", spy));
  const [engineAt, manualAt] = [ENGINE_MANUAL, COMMON_MANUAL].map((r) => order.indexOf(r));
  assert.ok(engineAt >= 0 && engineAt < manualAt, `${engineAt} < ${manualAt}`);
  assert.deepEqual(foreign(loaded(root), GODOT_ONLY), []);
});

test("update: a failed write is reported, stays reported at turn end, and a retry clears it", () => {
  const root = at.unity;
  beforeSplit(root, "unity");
  const broken = {
    ...fs,
    writeFileSync: (p, ...rest) => {
      if (path.basename(String(p)) === "engine-manual.md") throw new Error("disk full");
      return fs.writeFileSync(p, ...rest);
    },
  };
  const lines = logged(() => update(root, "unity", broken)).join("\n");
  assert.match(lines, /engine-manual\.md was not written \(disk full\).*projection-build\.mjs/);
  assert.deepEqual(checkDrift(root), [`missing: ${ENGINE_MANUAL}`]);
  assert.match(pointerProblems(root).join("\n"), /engine-manual\.md: missing/);
  build({ root });
  assert.deepEqual(checkDrift(root), []);
  assert.deepEqual(pointerProblems(root), []);
});

test("update: an edited manual keeps its full text; adopting the new one turns the import on", () => {
  const root = at.godot;
  fs.rmSync(path.join(root, ".playdreams/install-base"), { recursive: true, force: true });
  beforeSplit(root, "godot");
  fs.writeFileSync(path.join(root, COMMON_MANUAL), OLD_MANUAL);
  logged(() => update(root, "godot"));
  assert.equal(read(root, COMMON_MANUAL), OLD_MANUAL, "no rule is lost: the old text stays");
  const waiting = `${COMMON_MANUAL}.harness-new`;
  assert.ok(read(root, waiting).split("\n").includes(IMPORT));
  build({ root });
  assert.deepEqual(checkDrift(root), []);
  assert.ok(has(root, ENGINE_MANUAL), "the plan skills name the file, so it exists already");
  fs.renameSync(path.join(root, waiting), path.join(root, COMMON_MANUAL));
  assert.match(loaded(root), /## Godot engine manual/);
  assert.deepEqual(pointerProblems(root), []);
});

test("a real switch godot -> unity -> godot leaves only the new engine's rules", async () => {
  const root = installFresh("godot", SRC);
  try {
    for (const [engine, re, other] of [
      ["unity", /^## Unity engine manual$/m, GODOT_ONLY],
      ["godot", /^## Godot engine manual$/m, UNITY_ONLY],
    ]) {
      const r = await switchEngine({
        root,
        engine,
        sourceFlag: SRC,
        allowUnsigned: true,
        noTools: true,
        gitRunner: () => "",
      });
      assert.equal(r.ok, true, r.lines.join("\n"));
      assert.match(loaded(root), re);
      assert.deepEqual(foreign(loaded(root), other), [], engine);
      assert.deepEqual(checkDrift(root), [], engine);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("harness removal: the file goes with .claude/ and is not listed as the user's own", () => {
  const plan = eject({ root: at.unity, noGitCheck: true });
  assert.ok(plan.remove.includes(".claude"), plan.remove.join(", "));
  assert.ok(!plan.likelyYours.includes(ENGINE_MANUAL));
});
