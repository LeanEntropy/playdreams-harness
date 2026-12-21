import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  BLOCKED_BY_TRACK,
  CLAIM_TTL_MS,
  classifyPath,
  ownershipDecision,
  readClaims,
  readTrack,
  releaseClaim,
  resolveWriters,
  TRACKS,
  trackForAgent,
  writeClaim,
  writeTrack,
} from "./ownership.mjs";
import { ACTIVE_TRACK, CIVI_DIR, GROWTH_LOG } from "./paths.mjs";

// Representative Jen-owned set (Stage-4 visual track).
const JEN_PATHS = [
  "scenes/ui/main_menu.tscn",
  "scenes/ui/hud/health_bar.tscn",
  "scripts/ui/menu_controller.gd",
  "scripts/ui/hud/health_bar.gd",
  "themes/dark.tres",
  "scenes/ui/themes/buttons.tres",
  "ui/panel.theme.tres",
  ".playdreams/var/jen/context.md",
  ".playdreams/var/jen/art-direction.json",
  "art/sprites/player.png",
  "art/tilesets/grass.png",
  "assets/audio/jump.wav",
  "art-direction.json",
  "config/art-direction.json",
];

// Representative dev-worker-owned set (Stage-4 gameplay track).
const DEV_PATHS = [
  "scripts/player.gd",
  "scripts/systems/spawner.gd",
  "scripts/entities/enemy.gd",
  "scenes/player.tscn",
  "scenes/levels/level_01.tscn",
  "autoloads/game_state.gd",
  "tests/test_player.gd",
  "tests/unit/test_spawner.gd",
  "project.godot",
];

test("classifyPath labels every Jen path as 'jen'", () => {
  for (const p of JEN_PATHS) {
    assert.equal(classifyPath(p), "jen", `expected jen for ${p}`);
  }
});

test("classifyPath labels every dev path as 'dev'", () => {
  for (const p of DEV_PATHS) {
    assert.equal(classifyPath(p), "dev", `expected dev for ${p}`);
  }
});

test("classifyPath normalizes backslashes", () => {
  assert.equal(classifyPath("scenes\\ui\\main_menu.tscn"), "jen");
  assert.equal(classifyPath("scripts\\player.gd"), "dev");
});

test("a scene needing both gameplay + UI is 'shared' (needs Dev->Jen sequencing)", () => {
  // README.md at root, a top-level data file, the architect's tech design: none owned by a track.
  assert.equal(classifyPath("README.md"), "shared");
  assert.equal(classifyPath("docs/technical-design.md"), "shared");
  assert.equal(classifyPath("data/levels.json"), "shared");
});

test("the Jen set and the dev set are DISJOINT (no path classified as both)", () => {
  // Models the 'two parallel features write disjoint sets' lock-free check.
  const jenClasses = new Set(JEN_PATHS.map(classifyPath));
  const devClasses = new Set(DEV_PATHS.map(classifyPath));
  // Each set is internally uniform.
  assert.deepEqual([...jenClasses], ["jen"]);
  assert.deepEqual([...devClasses], ["dev"]);
  // And no Jen path lands in dev / no dev path lands in jen.
  const jenAsSet = new Set(JEN_PATHS);
  for (const p of DEV_PATHS) {
    assert.ok(!jenAsSet.has(p), `dev path ${p} must not be in jen set`);
    assert.notEqual(classifyPath(p), "jen");
  }
  for (const p of JEN_PATHS) {
    assert.notEqual(classifyPath(p), "dev");
  }
});

// --- Dani (Growth track — store listing text + store images) ---

// Representative Dani-owned set (Stage-4 growth track).
const DANI_PATHS = [
  "fastlane/metadata/android/en-US/title.txt",
  "fastlane/screenshots/en-US/iphone69/01.png",
  "store-bundle/play-new/images/icon.png",
  "art/marketing/feature-src.png",
  "docs/marketing/press.md",
  ".playdreams/var/dani/shot-list.json",
  ".playdreams/var/dani/listing-notes.md",
];

test("classifyPath labels every Dani path as 'dani'", () => {
  for (const p of DANI_PATHS) {
    assert.equal(classifyPath(p), "dani", `expected dani for ${p}`);
  }
});

test("classifyPath: Dani store paths still classify under a gameDir prefix", () => {
  // fastlane/ lives at the repo root, but the gameDir strip is harmless — the
  // classifier must land on 'dani' even if a path arrives with the Game/ prefix.
  assert.equal(classifyPath("Game/fastlane/metadata/android/en-US/title.txt", "Game"), "dani");
});

test("classifyPath: art/marketing/ is Dani's carve-out inside Jen's art/ (order is load-bearing)", () => {
  assert.equal(classifyPath("art/marketing/feature-src.png"), "dani"); // Dani's
  assert.equal(classifyPath("art/sprites/tile.png"), "jen"); // the rest of art/ stays Jen's
  // gameDir form of the carve-out both ways
  assert.equal(classifyPath("Game/art/marketing/hero.png", "Game"), "dani");
  assert.equal(classifyPath("Game/art/sprites/tile.png", "Game"), "jen");
});

test("ownershipDecision: the Dani (Growth) partition — store assets in, code + art out", () => {
  // Jen must not write store assets — the block carries the Dani owner string.
  const jenBlock = ownershipDecision("jen", "fastlane/screenshots/en-US/iphone69/a.png");
  assert.equal(jenBlock.block, true);
  assert.match(jenBlock.reason, /Dani/);
  // Dani must not write game code (dev) or Jen's art.
  assert.equal(ownershipDecision("dani", "scripts/board.gd").block, true); // dev
  assert.equal(ownershipDecision("dani", "art/sprites/x.png").block, true); // jen
  // Civi must not write Dani's marketing docs.
  assert.equal(ownershipDecision("civi", "docs/marketing/press.md").block, true);
  // Dani owns her store tree + working data.
  assert.equal(ownershipDecision("dani", "fastlane/metadata/android/en-US/title.txt").block, false);
  assert.equal(ownershipDecision("dani", ".playdreams/var/dani/shot-list.json").block, false);
  // fail-open unchanged: orchestrator / unknown never blocks over a Dani path.
  assert.equal(
    ownershipDecision("orchestrator", "fastlane/metadata/android/en-US/title.txt").block,
    false,
  );
  assert.equal(
    ownershipDecision("nonsense", "fastlane/metadata/android/en-US/title.txt").block,
    false,
  );
});

test("classifyPath: a game nested under gameDir classifies like the root layout", () => {
  // With gameDir "Game", the same paths prefixed with Game/ must classify identically.
  assert.equal(classifyPath("Game/scripts/player.gd", "Game"), "dev");
  assert.equal(classifyPath("Game/scenes/levels/level_01.tscn", "Game"), "dev");
  assert.equal(classifyPath("Game/project.godot", "Game"), "dev");
  assert.equal(classifyPath("Game/scenes/ui/menu.tscn", "Game"), "jen");
  assert.equal(classifyPath("Game/scripts/ui/hud.gd", "Game"), "jen");
  assert.equal(classifyPath("Game/art/sprites/player.png", "Game"), "jen");
  assert.equal(classifyPath("Game/themes/dark.tres", "Game"), "jen");
  // Backslash form (Windows) strips too.
  assert.equal(classifyPath("Game\\scripts\\player.gd", "Game"), "dev");
});

test("classifyPath: harness paths are NOT stripped by gameDir (still Jen-owned)", () => {
  // .playdreams/var/jen/* is a harness path at the repo root — never under Game/.
  assert.equal(classifyPath(".playdreams/var/jen/art-direction.json", "Game"), "jen");
  assert.equal(classifyPath(".playdreams/var/jen/context.md", "Game"), "jen");
});

test("classifyPath: without gameDir strip, nested game code silently misclassifies as 'shared'", () => {
  // This is the regression the gameDir param prevents: a bare Game/ prefix falls
  // through every rule to "shared", breaking the Jen/dev single-writer partition.
  assert.equal(classifyPath("Game/scripts/player.gd"), "shared"); // default gameDir "." — no strip
  assert.equal(classifyPath("Game/scripts/player.gd", "Game"), "dev"); // strip fixes it
});

test("ownershipDecision: gameDir threads through to the classifier", () => {
  assert.equal(ownershipDecision("jen", "Game/scripts/player.gd", "Game").block, true); // Jen must not write nested gameplay
  assert.equal(ownershipDecision("dev", "Game/scenes/ui/menu.tscn", "Game").block, true); // dev must not write nested UI
  assert.equal(ownershipDecision("dev", "Game/scripts/player.gd", "Game").block, false); // dev owns nested gameplay
});

test("ownershipDecision: an adopted persona may not write the OTHER track's files", () => {
  // Jen (UI/art) must not write gameplay/system code.
  assert.equal(ownershipDecision("jen", "scripts/player.gd").block, true);
  assert.equal(ownershipDecision("jen", "scenes/ui/menu.tscn").block, false); // own track
  assert.equal(ownershipDecision("jen", "README.md").block, false); // shared
  // Civi (design docs) writes neither code nor UI/art.
  assert.equal(ownershipDecision("civi", "scripts/player.gd").block, true);
  assert.equal(ownershipDecision("civi", "scenes/ui/menu.tscn").block, true);
  assert.equal(ownershipDecision("civi", "docs/GDD.md").block, false); // Civi's own GDD
  // Dev implementer must not write UI/theme/art.
  assert.equal(ownershipDecision("dev", "scenes/ui/menu.tscn").block, true);
  assert.equal(ownershipDecision("dev", "scripts/player.gd").block, false);
});

test("ownershipDecision: orchestrator / unknown track never blocks (fail open)", () => {
  assert.equal(ownershipDecision("orchestrator", "scripts/player.gd").block, false);
  assert.equal(ownershipDecision("orchestrator", "scenes/ui/menu.tscn").block, false);
  assert.equal(ownershipDecision(null, "scripts/player.gd").block, false);
  assert.equal(ownershipDecision("nonsense", "scenes/ui/menu.tscn").block, false);
});

test("ownershipDecision: a block carries an actionable reason", () => {
  const d = ownershipDecision("jen", "scripts/player.gd");
  assert.match(d.reason, /nextSteps/);
  assert.match(d.reason, /scripts\/player\.gd/);
});

// --- Civi (design state) + Dani's growth artifacts ---

test("economy-model.json is Civi-classed (read-only to everyone else)", () => {
  assert.equal(classifyPath(".playdreams/var/state/economy-model.json"), "civi");
});

test("growth artifacts are Dani-classed (authored + measured + generated)", () => {
  assert.equal(classifyPath(".playdreams/var/dani/growth-model.json"), "dani");
  assert.equal(classifyPath(".playdreams/var/dani/growth-observations.json"), "dani");
  assert.equal(classifyPath(".playdreams/var/dani/results/growth-review.json"), "dani");
  assert.equal(classifyPath(GROWTH_LOG), "dani");
});

test("Dani's growth log is hers alone (the Dani-side analogue of Civi's design log)", () => {
  assert.equal(ownershipDecision("dani", GROWTH_LOG).block, false);
  for (const track of ["jen", "civi", "dev"]) {
    assert.equal(ownershipDecision(track, GROWTH_LOG).block, true, `${track} must not write it`);
  }
});

test("Dani may not write Civi's economy model; nobody but Civi may either", () => {
  assert.equal(ownershipDecision("dani", ".playdreams/var/state/economy-model.json").block, true);
  assert.equal(ownershipDecision("jen", ".playdreams/var/state/economy-model.json").block, true);
  assert.equal(ownershipDecision("dev", ".playdreams/var/state/economy-model.json").block, true);
  assert.equal(ownershipDecision("civi", ".playdreams/var/state/economy-model.json").block, false);
});

test("writeTrack/readTrack roundtrip; missing marker reads as 'orchestrator'", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = makeTempDir("own-");
  try {
    assert.equal(readTrack(dir), "orchestrator"); // no marker yet
    writeTrack("jen", dir);
    assert.equal(readTrack(dir), "jen");
    writeTrack("orchestrator", dir);
    assert.equal(readTrack(dir), "orchestrator");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart writes the track to the project root it was given, not to its cwd", () => {
  // writeTrack does mkdirSync(recursive), so a caller that leans on the cwd-relative default
  // from a hook plants a stray `.playdreams/var/state/` tree wherever the process is standing.
  // The SessionStart dispatcher therefore passes its project root EXPLICITLY. (readTrack and
  // writeTrack stay cwd-relative as a PAIR — the whole PreToolUse gate family is cwd-rooted;
  // see the note on readTrack.)
  const root = makeTempDir("ph-track-root-");
  const elsewhere = makeTempDir("ph-track-cwd-");
  const original = process.cwd();
  try {
    process.chdir(elsewhere);
    writeTrack("jen", root);
    assert.equal(readTrack(root), "jen");
    assert.ok(existsSync(join(root, ACTIVE_TRACK)), "the marker lands under the root given");
    assert.ok(
      !existsSync(join(elsewhere, ".playdreams")),
      "an explicit root must never write into the cwd",
    );
  } finally {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

// ── I037/I053: WHO is writing — dispatched personas vs the session-global marker ──

test("classifyPath: Civi's own var/civi/ dir (the design log) is civi-owned", () => {
  assert.equal(classifyPath(`${CIVI_DIR}/design-log.md`), "civi");
  assert.equal(ownershipDecision("civi", `${CIVI_DIR}/design-log.md`).block, false);
  for (const t of ["jen", "dev", "dani"])
    assert.equal(ownershipDecision(t, `${CIVI_DIR}/design-log.md`).block, true, `${t} must not`);
});

test("classifyPath: feature contracts, _unowned.json and feature docs are civi-owned", () => {
  assert.equal(classifyPath("docs/features/F-STREAK.contract.json"), "civi");
  assert.equal(classifyPath("docs/features/_unowned.json"), "civi");
  assert.equal(classifyPath("docs/features/F-STREAK.md"), "civi");
  assert.equal(classifyPath("docs/features/sub/F-X.contract.json"), "shared");
  for (const t of ["jen", "dev", "dani"])
    assert.equal(ownershipDecision(t, "docs/features/_unowned.json").block, true, `${t} must not`);
});

// Civi's single-write design docs (doctrine "Single-writer ownership"): enforced at the repo root
// AND under a gameDir prefix. docs/technical-design.md stays shared: its writer, the architect, is a
// system role with no track, so no path rule can name it.
const CIVI_DOCS = [
  "docs/GDD.md",
  "docs/features/F-STREAK.md",
  "docs/balancing.csv",
  ".playdreams/var/state/game-pillars.json",
  "docs/features/F-STREAK.contract.json",
  "docs/features/_unowned.json",
];

test("Civi's single-write docs: Civi allowed, every other writer denied (root and gameDir)", () => {
  for (const [gameDir, prefix] of [
    [".", ""],
    ["Game", "Game/"],
  ])
    for (const doc of CIVI_DOCS) {
      const p = doc.startsWith(".playdreams/") ? doc : prefix + doc;
      assert.equal(classifyPath(p, gameDir), "civi", `${p} (gameDir ${gameDir})`);
      assert.equal(ownershipDecision("civi", p, gameDir).block, false, `civi may write ${p}`);
      for (const t of ["jen", "dev", "dani"])
        assert.equal(ownershipDecision(t, p, gameDir).block, true, `${t} must not write ${p}`);
    }
  assert.equal(classifyPath("Game/game-pillars.json", "Game"), "civi");
});

test("Civi's doc rules are exact: near-miss paths stay shared", () => {
  for (const p of [
    "docs/GDD-draft.md",
    "docs/old/GDD.md",
    "docs/features/sub/F-X.md",
    "docs/balancing.csv.bak",
    "docs/technical-design.md",
  ])
    assert.equal(classifyPath(p), "shared", p);
  assert.equal(classifyPath("Game/docs/technical-design.md", "Game"), "shared");
});

test("a candidate LIST needs UNANIMITY among personas to allow", () => {
  // Two persona candidates that DISAGREE (marker 'civi' from an inline adoption + a live 'jen'
  // dispatch claim) refuse the write instead of excusing it on the owning candidate — the guard
  // must not switch itself off when two personas are active. See the REGRESSION test above.
  const amb = ownershipDecision(["civi", "jen"], ".playdreams/var/jen/art-direction.json");
  assert.equal(amb.block, true);
  assert.equal(amb.ambiguous, true);
  // A path NEITHER candidate owns blocks on both, and is NOT flagged ambiguous.
  const d = ownershipDecision(["civi", "jen"], "scripts/player.gd");
  assert.equal(d.block, true);
  assert.equal(d.ambiguous, false);
  assert.deepEqual(d.tracks, ["civi", "jen"]);
  // Candidates that AGREE the path is theirs allow it (jen + a second jen claim).
  assert.equal(
    ownershipDecision(["jen", "jen"], ".playdreams/var/jen/art-direction.json").block,
    false,
  );
  // A single-track argument keeps behaving exactly as before.
  assert.equal(ownershipDecision("civi", ".playdreams/var/jen/art-direction.json").block, true);
  assert.equal(
    ownershipDecision([], "scripts/player.gd").block,
    false,
    "no candidates => fail open",
  );
});

test("REGRESSION: two live personas that DISAGREE about a path do NOT excuse the write", () => {
  // The severe defect: inline Civi holds the session marker while a concurrent Jen dispatch
  // holds a live claim. Civi writes a JEN-owned file. Under "block only when EVERY candidate
  // blocks", the jen candidate excused it — so the guard disabled itself precisely when two
  // personas were active, the situation it exists for.
  const d = ownershipDecision(["civi", "jen"], "art/ui.png");
  assert.equal(d.block, true);
  assert.equal(d.ambiguous, true);
  assert.deepEqual(d.tracks, ["civi"], "the refusal names the candidate that must not write it");
  assert.match(d.reason, /--release-track/);
  assert.match(d.reason, /orchestrator/);
  // Same shape for a Civi-owned path with an inline Jen + a dispatched Civi.
  assert.equal(ownershipDecision(["jen", "civi"], `${CIVI_DIR}/design-log.md`).block, true);
});

test("an UNCONSTRAINED candidate (orchestrator/unknown) still fails open beside a live claim", () => {
  // The fail-open contract the guard is built on: the orchestrator legitimately writes across
  // tracks, so when it may be the writer nothing is refused — a live Jen claim must not start
  // blocking the orchestrator's own gameplay edits.
  assert.equal(ownershipDecision(["orchestrator", "jen"], "scripts/player.gd").block, false);
  assert.equal(ownershipDecision(["orchestrator", "jen"], "art/ui.png").block, false);
  assert.equal(ownershipDecision(["nonsense", "civi"], "scenes/ui/menu.tscn").block, false);
});

test("the refusal names the marker as the source and gives the claim remedy, not the flip", () => {
  const { reason } = ownershipDecision("civi", ".playdreams/var/jen/art-direction.json");
  assert.match(reason, /active-track\.json/);
  assert.match(reason, /--claim-track/);
  assert.match(reason, /Never flip-write-restore/);
});

test("track claims: write, read, expire, release — one file per claimant, no shared value", () => {
  const root = makeTempDir("own-claim-");
  try {
    assert.deepEqual(readClaims(root), []);
    const a = writeClaim("jen", { root, id: "aaa" });
    writeClaim("dani", { root, id: "bbb" });
    assert.equal(a.track, "jen");
    assert.deepEqual(
      readClaims(root)
        .map((c) => c.track)
        .sort(),
      ["dani", "jen"],
    );
    // Two concurrent claimants coexist — neither had to overwrite the other's value.
    assert.equal(releaseClaim("bbb", { root }), true);
    assert.deepEqual(
      readClaims(root).map((c) => c.id),
      ["aaa"],
    );
    // A claim older than the TTL stops widening anything.
    assert.deepEqual(readClaims(root, { now: Date.now() + CLAIM_TTL_MS + 1000 }), []);
    // An unknown track is refused rather than silently claimed.
    assert.throws(() => writeClaim("wizard", { root }), /unknown track/);
    // An id that tries to escape the claims dir releases nothing.
    assert.equal(releaseClaim("../../etc", { root }), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveWriters: claims union the marker; a runtime identity overrides both", () => {
  const root = makeTempDir("own-resolve-");
  try {
    writeTrack("civi", root);
    assert.deepEqual(resolveWriters({}, { root }), { tracks: ["civi"], source: "marker" });
    writeClaim("jen", { root, id: "j1" });
    const r = resolveWriters({}, { root });
    assert.equal(r.source, "claims+marker");
    assert.deepEqual(r.tracks.sort(), ["civi", "jen"]);
    // A runtime-supplied persona identity is exact attribution — the marker no longer applies.
    assert.deepEqual(resolveWriters({ agent_type: "jen" }, { root }), {
      tracks: ["jen"],
      source: "runtime",
    });
    // A runtime identity that is NOT a persona fails open rather than borrowing the marker.
    assert.deepEqual(resolveWriters({ agent_type: "general-purpose" }, { root }), {
      tracks: [],
      source: "runtime-nonpersona",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── REGRESSION (2026-08-13 second review, finding #3) ─────────────────────────
// Three lists describe "the tracks a writer can be": TRACKS (claimable), BLOCKED_BY_TRACK
// (constrained), trackForAgent (resolvable from a runtime identity). They disagreed — `dev` was in
// the first two and missing from the third — so a runtime payload naming `dev` resolved to
// runtime-nonpersona, produced NO candidates, and failed OPEN: a dev-track writer could modify
// Jen-owned paths. A decidable rule belongs in code (doctrine #8), so the agreement is asserted
// here rather than maintained by hand.
test("the three track lists cannot drift apart (TRACKS / BLOCKED_BY_TRACK / trackForAgent)", () => {
  assert.deepEqual(
    Object.keys(BLOCKED_BY_TRACK).sort(),
    [...TRACKS].sort(),
    "every claimable track must be constrained, and every constrained track claimable",
  );
  for (const t of TRACKS) {
    assert.equal(trackForAgent(t), t, `trackForAgent does not resolve the '${t}' track`);
    assert.equal(
      trackForAgent(t.toUpperCase()),
      t,
      `trackForAgent is not case-insensitive for ${t}`,
    );
  }
  // Non-tracks still fail open — the widening must not go the other way.
  for (const a of ["orchestrator", "general-purpose", "wizard", "", null, undefined])
    assert.equal(trackForAgent(a), null, `'${a}' must not resolve to a track`);
});

test("REGRESSION: a runtime 'dev' identity is judged, not failed open", () => {
  const root = makeTempDir("own-dev-");
  try {
    writeTrack("orchestrator", root);
    assert.deepEqual(resolveWriters({ agent_type: "dev" }, { root }), {
      tracks: ["dev"],
      source: "runtime",
    });
    // ...and that identity is actually constrained: the dev track may not write Jen-owned art/.
    const d = ownershipDecision(["dev"], "art/sprites/player.png");
    assert.equal(d.block, true);
    assert.equal(d.cls, "jen");
    assert.equal(ownershipDecision(["dev"], "scripts/game.gd").block, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveWriters ignores tool_input.subagent_type (that is the DISPATCHEE, not the writer)", () => {
  const root = makeTempDir("own-ti-");
  try {
    writeTrack("civi", root);
    const r = resolveWriters({ tool_input: { subagent_type: "jen" } }, { root });
    assert.deepEqual(r.tracks, ["civi"]);
    assert.equal(r.source, "marker");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("character sheets and inspiration records are Jen's (single writer)", () => {
  assert.equal(classifyPath(".playdreams/var/jen/character-sheet-hero.json"), "jen");
  assert.equal(classifyPath(".playdreams/var/jen/inspiration/world-map.json"), "jen");
});
