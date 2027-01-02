// builder-isolation — the speed bump, tested for what it actually claims.
//
// The last group is deliberately a list of things this hook does NOT stop. They are tests so the
// limitation is a recorded, executable fact rather than a sentence in a header nobody re-reads:
// if someone later "fixes" one of them, the test tells them the boundary they are actually
// standing on is still command spelling.
import assert from "node:assert/strict";
import test from "node:test";
import { decide, pathUnderRoot, referenceRoots } from "./builder-isolation.mjs";

const ROOT = process.platform === "win32" ? "C:\\games\\reference-game" : "/games/reference-game";
const ENV = { PLAYDREAMS_REFERENCE_ROOTS: ROOT };
const read = (p) => ({ tool_name: "Read", tool_input: { file_path: p } });
const bash = (c) => ({ tool_name: "Bash", tool_input: { command: c } });

test("unconfigured is INERT — no declared root, nothing to protect, nothing blocked", () => {
  assert.equal(decide(read(`${ROOT}/scripts/board.gd`), {}).block, false);
  assert.deepEqual(referenceRoots({}), []);
});

test("a relative root is ignored — only an absolute declaration protects anything", () => {
  assert.deepEqual(referenceRoots({ PLAYDREAMS_REFERENCE_ROOTS: "../reference-game" }), []);
});

test("a read of the reference tree is blocked, and the reason names the root and the research rung", () => {
  const d = decide(read(`${ROOT}/scripts/board.gd`), ENV);
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(builder isolation\)/);
  assert.match(d.reason, /research/);
  assert.match(d.reason, /stops accidents, not determined access/);
});

test("the root itself, a Grep path, a Write and a case-different spelling are all blocked", () => {
  assert.equal(decide(read(ROOT), ENV).block, true);
  assert.equal(
    decide({ tool_name: "Grep", tool_input: { path: `${ROOT}/docs` } }, ENV).block,
    true,
  );
  assert.equal(
    decide({ tool_name: "Write", tool_input: { file_path: `${ROOT}/x.gd` } }, ENV).block,
    true,
  );
  assert.equal(decide(read(ROOT.toUpperCase()), ENV).block, true);
});

test("a sibling path with the root as a prefix is NOT the root", () => {
  assert.equal(
    pathUnderRoot(`${ROOT}-clone/x.gd`, [ROOT.replaceAll("\\", "/").toLowerCase()]),
    null,
  );
  assert.equal(decide(read(`${ROOT}-clone/x.gd`), ENV).block, false);
});

test("a shell command naming the root — absolute or by a traversed leaf — is blocked", () => {
  assert.equal(decide(bash(`cat ${ROOT}/project.godot`), ENV).block, true);
  assert.equal(decide(bash("cd ../reference-game/scripts && ls"), ENV).block, true);
  assert.equal(decide(bash("git -C ../reference-game/ log"), ENV).block, true);
});

test("the leaf as a bare word is NOT a traversal — prose and unrelated tokens stay allowed", () => {
  assert.equal(
    decide(bash('git commit -m "compare against reference-game later"'), ENV).block,
    false,
  );
  assert.equal(decide(bash("echo reference-game"), ENV).block, false);
});

test("the SUPERVISOR session reads the reference — that is the whole point of the split", () => {
  const d = decide(read(`${ROOT}/scripts/board.gd`), { ...ENV, PLAYDREAMS_REFERENCE_ACCESS: "1" });
  assert.equal(d.block, false);
});

// ── what this hook does NOT stop (recorded, not implied) ───────────────────────────────────

test("KNOWN GAPS — a computed path, a child process and an env-assembled string all pass", () => {
  // None of these SPELLS the root, which is the only thing this hook can see. Kept
  // platform-independent on purpose: the gap is the mechanism, not one OS's path syntax.
  const gaps = [
    'node -e "require(\'fs\').readFileSync(process.argv[1])" "$TARGET"',
    "node -e \"const leaf=['reference','game'].join('-')\"",
    'R="$BASE"; cat "$R/project.godot"',
    'git --git-dir="$OTHER/.git" show HEAD:project.godot',
  ];
  for (const g of gaps)
    assert.equal(decide(bash(g), ENV).block, false, `still passes, by design: ${g}`);
});
