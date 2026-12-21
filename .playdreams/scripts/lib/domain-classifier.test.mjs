// The shared classifier: a labelled one-line lesson set gives single-domain precision >= 0.9, and
// engineering-fallback lines classify to no domain.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyDomain, DOMAINS, scoreDomain } from "./domain-classifier.mjs";
import * as advisory from "../../hooks/domain-routing-advisory.mjs";

// [label, claim]; label null = engineering or ambiguous (expected: no single domain).
// biome-ignore format: fixture table
const SET = [
  ["art", "A limited color palette keeps sprites readable at small sizes on phone screens."],
  ["art", "Settle the art direction before the first sprite sheet, or every asset gets redrawn."],
  ["art", "A consistent visual style across the HUD and the board makes the game read as one product."],
  ["art", "Concept art for the hero should be approved before animation work starts."],
  ["art", "An app icon with one bold silhouette survives the tiny store thumbnail."],
  ["art", "A UI theme with two font sizes keeps menus calm on small screens."],
  ["art", "Key art with a single focal character tests better than a busy group scene."],
  ["art", "Texture and shader choices for water should match the palette of the sky."],
  ["design", "Keep the core loop to three verbs, because a fourth verb dilutes the first session."],
  ["design", "A difficulty curve with a breather level after each spike keeps casual players."],
  ["design", "Level design that teaches one mechanic per level avoids a tutorial screen."],
  ["design", "Write the game design document after the prototype proves the fun, not before."],
  ["design", "Progression and balancing tuned together stop the mid-game wall from forming."],
  ["design", "Game pillars named before the GDD keep feature debates short."],
  ["design", "An economy model with one soft currency is easier to balance than two."],
  ["design", "Narrative beats placed after each new mechanic give the player a reason to continue."],
  ["growth", "A store listing whose first screenshot shows the core loop converts better."],
  ["growth", "ASO keywords drawn from competitor listing titles rank faster than invented ones."],
  ["growth", "User acquisition spend should wait until day-one retention is measured."],
  ["growth", "Store screenshots with a short caption outperform bare gameplay captures."],
  ["growth", "A feature graphic with the game title readable at small size lifts store page taps."],
  ["growth", "Marketing copy that names the audience lifts the install rate on the store page."],
  ["growth", "A positioning statement written before the launch campaign keeps the message tight."],
  ["growth", "LTV estimates should come from a measured cohort before any CPI bid is raised."],
  [null, "Call move_and_slide() once per physics frame, after the velocity is final."],
  [null, "Pool projectiles instead of instancing them each shot, because allocation spikes stutter."],
  [null, "Run GUT tests headless in CI so a broken autoload fails the build early."],
  [null, "Cache node references in _ready instead of calling get_node every frame."],
  [null, "Unity Addressables load faster when bundles are grouped by scene."],
  [null, "Merge static geometry in three.js before the first render to cut draw calls."],
  [null, "Use typed arrays for large grids so the garbage collector stays quiet."],
  [null, "Art direction, the core loop and the store listing all depend on one strong hook."],
];

test("single-domain precision >= 0.9 and engineering lines classify to no domain", () => {
  assert.ok(SET.length >= 30);
  let predicted = 0;
  let correct = 0;
  for (const [label, claim] of SET) {
    const r = classifyDomain(claim);
    if (r.domain) {
      predicted++;
      if (r.domain === label) correct++;
    }
    if (label === null) assert.equal(r.domain, null, claim);
  }
  assert.ok(predicted >= 20, `only ${predicted} classified`);
  assert.ok(correct / predicted >= 0.9, `precision ${correct}/${predicted}`);
});

test("a multi-domain text is flagged multi with the firing domains", () => {
  const r = classifyDomain(SET.at(-1)[1]);
  assert.equal(r.domain, null);
  assert.equal(r.multi, true);
  assert.deepEqual(r.domains.sort(), ["art", "design", "growth"]);
  assert.ok(r.evidence.art.includes("art direction"));
});

test("the advisory hook re-exports the same table and scorer", () => {
  assert.equal(advisory.DOMAINS, DOMAINS);
  assert.equal(advisory.scoreDomain, scoreDomain);
});
