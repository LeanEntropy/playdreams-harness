// THE STRUCTURAL LEAK CHECK: every token class by name (asset families, ledger features, the
// game dir, the project name), every WRITTEN field, the bounded inventory and its truncation
// (unverifiable, never a pass).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordEvent } from "./lesson-events.mjs";
import {
  assertNoLeak,
  clearLeakCache,
  findLeak,
  leakInventory,
  leakTokens,
} from "./lesson-leak.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { clearIdentityCache } from "./project-identity.mjs";

const NOW = () => "2026-09-03T12:00:00.000Z";

const write = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A project with a name, a game dir, a feature doc and engine files — every token class. */
function project() {
  const root = makeTempDir("pd-lesson-leak-");
  clearLeakCache();
  clearIdentityCache();
  write(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", engine: "godot" }));
  write(
    root,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ project: { name: "Aurora Drift" }, feature: { id: "f-12" } }),
  );
  write(root, "docs/features/near-win-continue.md", "# feature\n");
  write(root, "Game/scenes/tilebag.tscn", "[gd_scene]\n");
  write(root, "Game/scripts/moonwell.gd", "extends Node\n");
  write(root, "Game/art/skybird-logo.svg", "<svg/>\n");
  write(root, "Game/audio/thunderclap.ogg", "");
  write(root, "Game/data/loadouts.json", "{}\n");
  recordEvent(root, { kind: "gate", name: "B_gdd", from: "pending", to: "approved" }, { now: NOW });
  recordEvent(
    root,
    { kind: "feature", name: "f-7", from: "planned", to: "built", attempt: 0 },
    { now: NOW },
  );
  return root;
}

test("the leak check refuses each token class by name — new asset families and ledger features included", () => {
  const root = project();
  const cases = [
    ["Game/scripts is where a new script goes.", "Game/", "gameDir"],
    ["Aurora Drift proved the pattern.", "Aurora Drift", "project"],
    ["Feature f-12 needed three fix attempts.", "f-12", "feature"],
    ["Feature f-7 was built in one go.", "f-7", "feature"],
    ["The near-win-continue doc was wrong.", "near-win-continue", "feature"],
    ["tilebag.tscn had no owner.", "tilebag.tscn", "asset"],
    ["moonwell never ran under the smoke.", "moonwell", "asset"],
    ["The skybird-logo was too small on phones.", "skybird-logo", "asset"],
    ["thunderclap.ogg clipped on Android.", "thunderclap.ogg", "asset"],
    ["loadouts drove every menu.", "loadouts", "asset"],
  ];
  for (const [lesson, token, kind] of cases)
    assert.throws(
      () => assertNoLeak(lesson, root),
      (e) => e.message.includes(`"${token}"`) && e.message.includes(`(${kind})`),
      `${lesson} must be refused naming ${token}`,
    );
  assert.throws(
    () => assertNoLeak("Move it under Game/scripts.", root, { field: "suggestion" }),
    /the suggestion names project content — "Game\/" \(gameDir\)/,
  );
});

test("the leak inventory: new extensions, .json under the game dir only, ledger features, truncation", () => {
  const root = project();
  const tokens = leakTokens(root);
  const has = (token, kind) => tokens.some((t) => t.kind === kind && t.token === token);
  assert.ok(has("tilebag.tscn", "asset"), "a full basename is always a token");
  assert.ok(has("skybird-logo.svg", "asset") && has("thunderclap.ogg", "asset"));
  assert.ok(has("loadouts.json", "asset"), ".json under the game dir is project data");
  assert.ok(has("f-7", "feature"), "a feature the EVENT LEDGER recorded, not only the current one");
  assert.ok(!tokens.some((t) => t.token === "config.json"), "harness config is not an asset");
  const inv = leakInventory(root);
  assert.equal(inv.truncated, false);
  assert.equal(inv.fileCount, 5);
  const cut = leakInventory(root, { budget: 2 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.fileCount, 2);
});

test("a truncated inventory makes the check UNVERIFIABLE, never a pass", () => {
  const root = project();
  clearLeakCache();
  assert.throws(
    () => assertNoLeak("anything at all", root, { budget: 2 }),
    (e) =>
      e.unverifiable === true &&
      /asset inventory truncated at 2 files; raise the cap/.test(e.message),
  );
  clearLeakCache();
  assertNoLeak("An absent input is unverifiable, never a pass.", root); // a full inventory clears it
});

test("the leak check passes text that names no project content, and skips generic stems", () => {
  const root = project();
  const text = "A player never sees the level select when the scene fails to load; say so.";
  assert.doesNotThrow(() => assertNoLeak(text, root));
});

test("a research note's summary is a leak token without its trailing punctuation", () => {
  const root = makeTempDir("leak-research-");
  mkdirSync(join(root, ".playdreams/var/jen/research"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/jen/research/palette-study.md"),
    "question: Which palette size reads best on phones?\nsummary: Sixteen hues kept the hero readable on small screens.\n\nbody\n",
  );
  const tokens = leakInventory(root).tokens.filter((t) => t.kind === "research");
  assert.ok(tokens.some((t) => t.token === "Sixteen hues kept the hero readable on small screens"));
  assert.ok(tokens.some((t) => t.token === "Which palette size reads best on phones"));
  assert.throws(
    () =>
      assertNoLeak(
        "Sixteen hues kept the hero readable on small screens, because extra hues blur.",
        root,
      ),
    /research/,
  );
});

test("a project name is matched across separator and case variants, both directions", () => {
  const variants = [
    "Aurora Drift",
    "Aurora-Drift",
    "Aurora_Drift",
    "AuroraDrift",
    "aurora.drift",
    "AURORA DRIFT",
    "aurora - drift",
    "Aurora​Drift",
  ];
  for (const stored of ["Aurora Drift", "Aurora-Drift", "aurora_drift", "AuroraDrift"]) {
    const tokens = [{ token: stored, kind: "project" }];
    for (const v of variants)
      assert.ok(findLeak(`We saw it in ${v} last week.`, tokens), `${stored} vs ${v}`);
    assert.equal(findLeak("An aurora drifts over the map.", tokens), null, stored);
    assert.equal(findLeak("Auroral drift is a myth.", tokens), null, stored);
  }
});

test("identifier tokens (feature, asset) match separator variants but not prose words", () => {
  const tokens = [
    { token: "near-win-continue", kind: "feature" },
    { token: "skybird-logo", kind: "asset" },
  ];
  for (const v of [
    "near_win_continue",
    "NearWinContinue",
    "near.win.continue",
    "NEAR-WIN-CONTINUE",
  ])
    assert.equal(findLeak(`The ${v} doc was wrong.`, tokens)?.token, "near-win-continue", v);
  assert.equal(findLeak("skybird_logo was small.", tokens)?.token, "skybird-logo");
  assert.equal(findLeak("Offer a near win, then continue.", tokens), null);
  assert.equal(findLeak("A skybird logo on a splash screen.", tokens), null);
});

test("the check refuses a separator-variant project name", () => {
  const root = project();
  for (const v of ["Aurora-Drift", "Aurora_Drift", "AuroraDrift", "aurora.drift"])
    assert.throws(
      () => assertNoLeak(`${v} proved the pattern.`, root),
      /"Aurora Drift" \(project\)/,
      v,
    );
});

test("a research slug is an identifier: separator variants hit, the same words as prose do not", () => {
  const tokens = [{ token: "listing-video", kind: "research" }];
  assert.equal(findLeak("See listing_video for the numbers.", tokens)?.token, "listing-video");
  assert.equal(findLeak("Store listing video under 30 s converts better.", tokens), null);
});

test("a claim holding a research summary verbatim is a leak hit; the finding line is not a token", () => {
  const root = makeTempDir("pd-flags-research-");
  write(
    root,
    ".playdreams/var/dani/research/store-video-length.md",
    "question: How long should the store video be\nsummary: Casual store videos under thirty seconds keep viewers\nfinding: Short store videos convert better for casual titles. [src=1]\n\nbody\n",
  );
  const inv = leakInventory(root);
  const hit = findLeak(
    "We learned that Casual store videos under thirty seconds keep viewers watching.",
    inv.tokens,
  );
  assert.equal(hit?.kind, "research");
  assert.equal(findLeak("Short store videos convert better for casual titles.", inv.tokens), null);
  assert.equal(findLeak("See store-video-length for details.", inv.tokens)?.kind, "research");
});
