import assert from "node:assert/strict";
import { test } from "node:test";
import { initState } from "../scripts/scope-state.mjs";
import { DEFAULT_CHECKS, decide, writeClass } from "./reference-production-gate.mjs";

const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path } });
// A reference ledger with intake stamped `validated` (the sequence precondition every class owes),
// so the legacy expectations still turn on the absence list rather than the intake step.
const refState =
  (extra = {}) =>
  () => ({
    mode: "reference",
    referenceIntake: { status: "validated" },
    engine: { engineGate: "resolved", engine: "godot" },
    ...extra,
  });
const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
const COMPLETE = {
  schemaVersion: 1,
  dimension: "2d",
  sweepFps: 30,
  extraction: "clip1-native-30fps",
  screens: [{ id: "gameplay", citation: cite }],
  gaps: [
    {
      id: "tray-capacity",
      question: "how many slots?",
      limitKind: "coverage",
      remedy: "film the holding row at its limit",
      disposition: "supplied",
    },
  ],
  families: [
    {
      id: "tile-face",
      coverageArgument: {
        rule: "a tile must be uncovered to be tapped",
        dischargingEvent: "a cleared level",
        citation: cite,
      },
    },
  ],
};
const withGap = (patch) => {
  const d = structuredClone(COMPLETE);
  Object.assign(d.gaps[0], patch);
  return d;
};
// A passing design stub, so the legacy rows test the ABSENCE sequence in isolation — the real design
// checkpoint (design-provenance) is exercised by its own test and the D4 test below. Without it these
// rows would consult the worktree's own docs/ through the real DEFAULT_CHECKS.design.
const PASS_DESIGN = { ...DEFAULT_CHECKS, design: () => ({ status: "pass", checked: 1, of: 1 }) };
const go = (fp, list) =>
  decide(
    write(fp),
    refState(),
    () => list,
    () => "godot",
    PASS_DESIGN,
  );

test("ALLOWS when the list is complete and every coverage gap is supplied", () => {
  assert.equal(go("Game/scripts/board.gd", COMPLETE).block, false);
});

// The finding: `requested` used to unlock production. Asking for a clip and then
// building anyway is the original failure with an extra step.
test("`requested` does NOT unlock production — asking is not answering", () => {
  const d = go("Game/scripts/board.gd", withGap({ disposition: "requested" }));
  assert.equal(d.block, true);
  assert.match(d.reason, /ASKING IS NOT ANSWERING/);
  assert.match(d.reason, /disposition: supplied/);
});

test("`open` blocks, and so does an unrecorded disposition", () => {
  assert.equal(go("Game/scripts/b.gd", withGap({ disposition: "open" })).block, true);
});

test("a decline unlocks ONLY with a recorded scope reduction", () => {
  for (const disposition of ["declined-by-user", "no-further-footage-possible"]) {
    const bare = go("Game/scripts/b.gd", withGap({ disposition, scopeReduction: undefined }));
    assert.equal(bare.block, true, `${disposition} alone must not unlock production`);
    assert.match(bare.reason, /scopeReduction/);
    const scoped = go(
      "Game/scripts/b.gd",
      withGap({
        disposition,
        scopeReduction: "dropping the full-tray loss state and its HUD warning",
      }),
    );
    assert.equal(scoped.block, false, `${disposition} + scopeReduction must unlock production`);
  }
});

test("a coverage gap marked not-load-bearing needs its reason", () => {
  assert.equal(
    go("Game/scripts/b.gd", withGap({ disposition: "open", loadBearing: false })).block,
    true,
    "loadBearing:false with no reason is a schema problem, still blocking",
  );
  assert.equal(
    go(
      "Game/scripts/b.gd",
      withGap({ disposition: "open", loadBearing: false, notLoadBearingBecause: "cosmetic only" }),
    ).block,
    false,
  );
});

// The second half of the finding: the old gate fired only on the FIRST NEW file, so
// an applied template could be modified extensively without it ever firing.
test("gates EXISTING game code, art writes and design documents — not just a new file", () => {
  const open = withGap({ disposition: "open" });
  for (const fp of [
    "Game/scripts/board.gd", // existing or new — no fileExists check any more
    "Game/scenes/Main.tscn",
    "art/tiles/face_01.png",
    "assets/sprites/hud.webp",
    "docs/game-brief.md",
    "docs/GDD.md",
  ])
    assert.equal(go(fp, open).block, true, fp);
});

test("never gates tests, harness internals, or unrelated files", () => {
  const open = withGap({ disposition: "open" });
  for (const fp of [
    "tests/test_board.gd",
    "test/test_board.gd",
    ".playdreams/scripts/x.mjs",
    ".playdreams/var/reference/absence-list.json",
    "README.md",
    "package.json",
    "art/notes.txt",
  ])
    assert.equal(go(fp, open).block, false, fp);
});

test("never fires outside the reference lane", () => {
  const open = withGap({ disposition: "open" });
  for (const mode of [undefined, "new", "existing", "prototype"])
    assert.equal(
      decide(
        write("Game/scripts/b.gd"),
        () => ({ mode }),
        () => open,
      ).block,
      false,
      String(mode),
    );
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      () => null,
      () => open,
    ).block,
    false,
    "no state",
  );
});

test("a missing absence list blocks", () => {
  const d = go("Game/scripts/b.gd", null);
  assert.equal(d.block, true);
  assert.match(d.reason, /production may not start without one/);
});

test("writeClass names the class so the refusal can say what it refused", () => {
  assert.equal(writeClass("Game/scripts/b.gd", { engine: "godot" }), "game code");
  assert.equal(writeClass("art/x.png", { engine: "godot" }), "art");
  assert.equal(writeClass("docs/GDD.md", { engine: "godot" }), "design document");
  assert.equal(writeClass("README.md", { engine: "godot" }), null);
  assert.equal(writeClass("", { engine: "godot" }), null);
  // Every engine source artifact is game code (terra I3), from the adapter's sourceExt: a .cs is game
  // code on both Unity and Godot (Godot Mono), a .gd is game code on Godot but not Unity.
  assert.equal(writeClass("Game/Assets/Board.cs", { engine: "unity" }), "game code");
  assert.equal(writeClass("Game/Assets/Board.cs", { engine: "godot" }), "game code");
  assert.equal(writeClass("Game/Assets/Board.gd", { engine: "unity" }), null);
});

// ── terra R2: the protected source set covers every STRUCTURAL engine artifact ────────────────────
// The materiality table (ENGINE_ARTIFACTS) declares each engine's serialized scenes and object/data
// resources editable; the gate must classify all of them as `game code`, or a `.scn`/`.res`/
// `.gdshaderinc` (Godot) or a `.html`/`.json`/`.css` (web) bypasses intake/evidence/design. Derived
// from scene ∪ object plus the runtime sources — one derivation, one table-driven test per extension.
const PROTECTED_BY_ENGINE = {
  godot: [
    "Game/scripts/main.gd",
    "Game/native/Board.cs",
    "Game/scenes/main.tscn",
    "Game/levels/level.scn", // the bypassed scene alt-format
    "Game/data/tiles.tres",
    "Game/data/level.res", // the bypassed binary resource
    "Game/shaders/water.gdshader",
    "Game/shaders/common.gdshaderinc", // the bypassed shader include
  ],
  unity: [
    "Game/Assets/Board.cs",
    "Game/Assets/Scenes/Main.unity",
    "Game/Assets/Prefabs/Car.prefab",
    "Game/Assets/Data/level.asset",
  ],
  web: [
    "Game/src/main.ts",
    "Game/src/game.js",
    "Game/index.html", // the bypassed DOM scene
    "Game/scenes/main.json", // the bypassed serialised scene descriptor
    "Game/styles.css", // the bypassed style source
  ],
};
for (const [engine, files] of Object.entries(PROTECTED_BY_ENGINE))
  test(`${engine}: every editable engine artifact classifies as game code (terra R2)`, () => {
    for (const fp of files)
      assert.equal(
        writeClass(fp, { engine, gameDir: "Game" }),
        "game code",
        `${fp} must be a gated ${engine} source write`,
      );
  });

// The counterpart: generic data/config formats (`.json`, `.csv`) are NOT gated by bare extension on
// engines where they are not the scene format — else a repo `package.json` / `tsconfig.json` would be
// falsely gated. (Web's `.json` IS a scene format and is covered above.)
test("godot/unity: a bare .json/.csv config is not gated by extension (no package.json over-block)", () => {
  for (const engine of ["godot", "unity"])
    for (const fp of [
      "package.json",
      "tsconfig.json",
      "Game/data/levels.json",
      "Game/data/waves.csv",
    ])
      assert.equal(writeClass(fp, { engine, gameDir: "Game" }), null, `${fp} (${engine})`);
});

// ── keyed on the shape the route's OWN init writes, and fail-closed on every undecidable state ──
test("fires on the ledger the route's REAL init writes (project.mode); never on an ordinary project", () => {
  const open = withGap({ disposition: "open" });
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      () => initState({ name: "R", mode: "reference", lane: "production" }),
      () => open,
      () => "godot",
    ).block,
    true,
  );
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      () => initState({ name: "K" }),
      () => open,
      () => "godot",
    ).block,
    false,
  );
});

test("unity: .cs/.unity/.prefab are game code; a .gd is not; unknown engine is UNVERIFIABLE and blocks", () => {
  const open = withGap({ disposition: "open" });
  for (const fp of [
    "Game/Assets/Scripts/Board.cs",
    "Game/Assets/Scenes/Main.unity",
    "Game/Assets/Prefabs/Car.prefab",
  ])
    assert.equal(
      decide(
        write(fp),
        refState(),
        () => open,
        () => "unity",
      ).block,
      true,
      fp,
    );
  assert.equal(
    decide(
      write("Game/Assets/Scripts/Board.gd"),
      refState(),
      () => open,
      () => "unity",
    ).block,
    false,
  );
  const u = decide(
    write("Game/scripts/b.gd"),
    refState(),
    () => open,
    () => null,
  );
  assert.equal(u.block, true);
  assert.match(u.reason, /UNVERIFIABLE.*select-engine/s);
});

test("D4 sequence: a design document owes intake + absence list ONLY; code and art also owe the design stage", () => {
  const eng = { engineGate: "resolved", engine: "godot" };
  const validated = () => ({
    mode: "reference",
    referenceIntake: { status: "validated" },
    engine: eng,
  });
  const unstamped = () => ({
    mode: "reference",
    referenceIntake: { status: "in-progress" },
    engine: eng,
  });
  // Real absence (over the COMPLETE / withGap doc the readList supplies); only the DESIGN check is
  // stubbed, so each row turns on exactly the stage it names.
  const failing = {
    ...DEFAULT_CHECKS,
    design: () => ({
      status: "fail",
      detail: "docs/game-brief.md:3 — mechanics claim carries no provenance tag",
    }),
  };
  const unv = {
    ...DEFAULT_CHECKS,
    design: () => ({ status: "unverifiable", reason: "no design document" }),
  };
  const passing = { ...DEFAULT_CHECKS, design: () => ({ status: "pass", checked: 1, of: 1 }) };
  // before the sequence precondition: the brief is blocked and the message names the unmet stage
  const early = decide(
    write("docs/game-brief.md"),
    unstamped,
    () => COMPLETE,
    () => "godot",
    passing,
  );
  assert.equal(early.block, true);
  assert.match(early.reason, /unmet stage intake/);
  const gap = decide(
    write("docs/game-brief.md"),
    validated,
    () => withGap({ disposition: "open" }),
    () => "godot",
    passing,
  );
  assert.equal(gap.block, true);
  assert.match(gap.reason, /unmet stage evidence/);
  // after it: the brief is writable whatever the design verdict says — an invalid brief stays editable
  for (const checks of [failing, unv, passing])
    assert.equal(
      decide(
        write("docs/game-brief.md"),
        validated,
        () => COMPLETE,
        () => "godot",
        checks,
      ).block,
      false,
      "the first brief and every repair are writable once intake + absence list are complete",
    );
  // code and art wait for the design stage
  const code = decide(
    write("Game/scripts/b.gd"),
    validated,
    () => COMPLETE,
    () => "godot",
    failing,
  );
  assert.equal(code.block, true);
  assert.match(code.reason, /unmet stage design.*docs\/game-brief\.md:3/s);
  assert.equal(
    decide(
      write("Game/art/x.png"),
      validated,
      () => COMPLETE,
      () => "godot",
      unv,
    ).block,
    true,
    "no design document => no implementation",
  );
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      validated,
      () => COMPLETE,
      () => "godot",
      passing,
    ).block,
    false,
  );
});

test("EVERY throwing dependency on a reference project blocks as unverifiable; none may fall open", () => {
  const boom = () => {
    throw new Error("EIO");
  };
  const complete = COMPLETE;
  const cases = {
    getState: [boom, () => complete, () => "godot", DEFAULT_CHECKS],
    engineOf: [refState(), () => complete, boom, DEFAULT_CHECKS],
    "checks.absence": [
      refState(),
      () => complete,
      () => "godot",
      { ...DEFAULT_CHECKS, absence: boom },
    ],
    "checks.design": [
      refState(),
      () => complete,
      () => "godot",
      { ...DEFAULT_CHECKS, design: boom },
    ],
    readList: [refState(), boom, () => "godot", DEFAULT_CHECKS],
  };
  for (const [name, [g, r, e, c]] of Object.entries(cases)) {
    const d = decide(write("Game/scripts/b.gd"), g, r, e, c);
    assert.equal(d.block, true, name);
    assert.match(d.reason, /UNVERIFIABLE.*EIO/s, name);
  }
  assert.equal(
    decide(write("Game/scripts/b.gd"), () => null, boom, boom, DEFAULT_CHECKS).block,
    false,
    "no ledger file => no obligations",
  );
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      () => ({ project: { mode: "scratch" } }),
      boom,
      boom,
      DEFAULT_CHECKS,
    ).block,
    false,
    "ordinary project keeps today's behaviour",
  );
});

// ── terra C2: a corrupt reference ledger must BLOCK, not fall open ────────────────────────────
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { loadStateStrict } from "../scripts/scope-state.mjs";

test("a PRESENT-but-corrupt scope ledger blocks as unverifiable (loadState's null let it fall open)", () => {
  const root = makeTempDir("rpg-corrupt-");
  const p = join(root, ".playdreams/var/state/scope-state.json");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(p, "{ mode: reference, oops not json");
  const d = decide(
    write("Game/scripts/b.gd"),
    () => loadStateStrict(p),
    () => COMPLETE,
    () => "godot",
  );
  assert.equal(d.block, true, "a ledger we cannot read is not 'no ledger' — refuse");
  assert.match(d.reason, /UNVERIFIABLE.*could not be read/s);
  // an ABSENT ledger still allows (an ordinary repo)
  rmSync(p, { force: true });
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      () => loadStateStrict(p),
      () => COMPLETE,
      () => "godot",
    ).block,
    false,
  );
  rmSync(root, { recursive: true, force: true });
});

// ── terra C1: the engine gate must be RESOLVED; the pre-seeded Godot default must not fall open ──
test("a reference project whose engine gate is not resolved BLOCKS as unverifiable (no pre-seeded Godot)", () => {
  // Everything else is satisfied (validated intake, complete absence, passing design) — only the
  // engine gate is unresolved. Before C1 this fell through and wrote as Godot.
  const pending = () => ({
    mode: "reference",
    referenceIntake: { status: "validated" },
    engine: { engineGate: "pending", engine: "godot" },
  });
  const d = decide(
    write("Game/scripts/b.gd"),
    pending,
    () => COMPLETE,
    () => "godot",
    DEFAULT_CHECKS,
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /UNVERIFIABLE.*engine gate.*not "resolved"/s);
  // resolved => the gate proceeds (design stub passes) and the write is allowed
  const resolved = () => ({
    mode: "reference",
    referenceIntake: { status: "validated" },
    engine: { engineGate: "resolved", engine: "godot" },
  });
  const okChecks = { ...DEFAULT_CHECKS, design: () => ({ status: "pass", checked: 1, of: 1 }) };
  assert.equal(
    decide(
      write("Game/scripts/b.gd"),
      resolved,
      () => COMPLETE,
      () => "godot",
      okChecks,
    ).block,
    false,
  );
});

// ── Arc 2 Task 2.1: Unity production-gate regression pins (freeze the Task 1.3 behaviour) ─────────
// A Unity reference project's gate must decide the same way it does today: source artifacts gated
// through the evidence + design stages, art under the Unity canonical root (Assets/art) gated, and an
// allow only when intake + absence + design are all satisfied.
test("unity production gate: source gated, art under Assets/art gated, allowed only when satisfied (Task 1.3 pin)", () => {
  const unityState = refState({ engine: { engineGate: "resolved", engine: "unity" } });
  const unityGo = (fp, list, checks = PASS_DESIGN) =>
    decide(
      write(fp),
      unityState,
      () => list,
      () => "unity",
      checks,
    );
  // ALLOW: complete list, every coverage gap supplied, design passes
  assert.equal(unityGo("Game/Assets/Scripts/Board.cs", COMPLETE).block, false);
  // an OPEN coverage gap blocks a Unity source write (evidence stage unmet)
  assert.equal(
    unityGo("Game/Assets/Scripts/Board.cs", withGap({ disposition: "open" })).block,
    true,
  );
  // art lands under the Unity canonical root (Assets/art) and is classified + gated as art
  assert.equal(writeClass("Game/Assets/art/tile.png", { engine: "unity", gameDir: "Game" }), "art");
  assert.equal(unityGo("Game/Assets/art/tile.png", withGap({ disposition: "open" })).block, true);
  // code still owes the design stage on Unity — a failing design blocks with the stage named
  const failing = {
    ...DEFAULT_CHECKS,
    design: () => ({ status: "fail", detail: "docs/game-brief.md:3 — no tag" }),
  };
  const d = unityGo("Game/Assets/Scripts/Board.cs", COMPLETE, failing);
  assert.equal(d.block, true);
  assert.match(d.reason, /unmet stage design/);
});

// ── terra I3: engine SOURCE artifacts (.gdshader/.tres/...) must not bypass the gate ─────────────
test("a .gdshader (and other source artifacts) classify as game code, not bypass the sequence", () => {
  // writeClass: every godot source ext is game code; a .png under an asset folder is art.
  assert.equal(writeClass("Game/shaders/board.gdshader", { engine: "godot" }), "game code");
  assert.equal(writeClass("Game/data/level.tres", { engine: "godot" }), "game code");
  assert.equal(writeClass("Game/scenes/hud.tscn", { engine: "godot" }), "game code");
  assert.equal(writeClass("Game/art/tile.png", { engine: "godot", gameDir: "Game" }), "art");
  assert.equal(writeClass("Game/graphics/tile.png", { engine: "godot", gameDir: "Game" }), null); // outside any asset root
  assert.equal(writeClass("Game/enemy.cs", { engine: "unity" }), "game code"); // .cs on unity
  // the gate blocks a shader write on an unmet design stage instead of letting it through
  const failing = {
    ...DEFAULT_CHECKS,
    design: () => ({ status: "fail", detail: "docs/game-brief.md:3 — no tag" }),
  };
  const d = decide(
    write("Game/shaders/board.gdshader"),
    refState(),
    () => COMPLETE,
    () => "godot",
    failing,
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /unmet stage design/);
});
