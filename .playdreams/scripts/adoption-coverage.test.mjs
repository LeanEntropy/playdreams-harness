// @policy-test
// ADOPTION COVERAGE. A skill nobody is told about is never used. Every adopted skill/tool must be
// named by its owner's persona AND its routing doc, and every decidable adoption rule must stay
// wired into the code path that enforces it. Dropping either reference fails here.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const P = ".playdreams";
// The composed personas (base fragments included), drift-checked against the canonical role layer.
const JEN = ".agents/skills/jen/role.md";
const DANI = ".agents/skills/dani/role.md";
const ART = `${P}/agent-extensions/_art-direction.md`;
const GEN = `${P}/agent-extensions/_image-generation.md`;
const V2F = `${P}/agent-extensions/_video-to-frames.md`;
const QUESTION_SITES = [
  ".agents/skills/civi/role.md",
  JEN,
  DANI,
  `${P}/skills/brainstorm/SKILL.md`,
  `${P}/skills/gds-create-game-brief/SKILL.md`,
  `${P}/skills/write-plan/SKILL.md`,
  ".playdreams/commands/new-game.md",
  ".playdreams/commands/setup-game.md",
];

// name -> files that must mention it (owner persona first, then the routing doc).
export const ADOPTED = {
  inspiration: [
    JEN,
    ART,
    `${P}/skills/ui-concept-generation/SKILL.md`,
    `${P}/skills/vfx-plan-generation/SKILL.md`,
  ],
  "jen-inspiration-check.mjs": [JEN, ART],
  "jen-wildcard.mjs": [JEN, `${P}/skills/inspiration/SKILL.md`],
  "character-identity": [JEN, ART],
  "jen-character-sheet.mjs": [JEN],
  "blender-assets": [JEN, ART],
  "text-overlay": [JEN, DANI, GEN, `${P}/skills/store-image-production/SKILL.md`],
  "jen-asset-qa.mjs": [JEN, `${P}/skills/art-investigate/SKILL.md`],
  "jen-frames-check.mjs": [JEN, V2F, `${P}/skills/video-to-frames-import/SKILL.md`],
  "unity-art-import.mjs": [JEN, GEN, `${P}/engines/unity/agent-extensions/_unity-art-import.md`],
  "mobile-ui-audit": [JEN, ART, `${P}/agent-extensions/_mobile-ui.md`],
  "mobile-ui-check.mjs": [
    JEN,
    `${P}/agent-extensions/_mobile-ui.md`,
    `${P}/skills/mobile-ui-audit/SKILL.md`,
    `${P}/skills/ui-concept-generation/SKILL.md`,
  ],
  "_mobile-ui-patterns.md": [JEN, `${P}/agent-extensions/_mobile-ui.md`],
  "_mobile-ui-resources.md": [JEN, `${P}/agent-extensions/_mobile-ui.md`],
  // Extension-routed: the jen/civi/dani personas sit at their frozen size ceilings
  // (persona-size.test.mjs), so the doc each persona already reads for this work names the tool.
  "gdk-reference-screens.mjs": [
    ART,
    `${P}/skills/ui-concept-generation/SKILL.md`,
    `${P}/agent-extensions/_game-design-knowledge.md`,
  ],
  "pattern-check.mjs": [
    ART,
    `${P}/skills/ui-concept-generation/SKILL.md`,
    `${P}/agent-extensions/_competitor-study.md`,
  ],
  "_competitor-study.md": [
    ART,
    `${P}/agent-extensions/_game-design-knowledge.md`,
    `${P}/agent-extensions/_growth-research.md`,
  ],
  "ui-done-check.mjs": [
    `${P}/skills/mobile-ui-audit/SKILL.md`,
    `${P}/skills/ui-concept-generation/SKILL.md`,
  ],
  // The questioning style: every place that asks the user for a decision points at the one definition.
  "_questioning.md": QUESTION_SITES,
};

// file -> the import that makes the rule structural.
export const ENFORCED = {
  [`${P}/scripts/scope-state-cli.mjs`]: "./gate-a-inspiration.mjs",
  [`${P}/scripts/jen-generate-cli.mjs`]: "./jen-generate-guards.mjs",
  [`${P}/scripts/jen-frames-atlas.mjs`]: "./jen-frames-seam.mjs",
  [`${P}/scripts/install-into.mjs`]: "./unity-art-import.mjs",
  [`${P}/scripts/jen-inspiration-check.mjs`]: "./pattern-check.mjs",
};

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

test("every adopted skill and tool is named by its owner and its routing doc", () => {
  const missing = [];
  for (const [name, files] of Object.entries(ADOPTED))
    for (const f of files) if (!read(f).includes(name)) missing.push(`${f} does not name ${name}`);
  assert.deepEqual(missing, []);
});

test("the questioning style is defined once and no question site still batches", () => {
  const def = read(`${P}/agent-extensions/_questioning.md`);
  for (const rule of [
    "ONE question per message",
    "recommended answer",
    "Settle the facts yourself",
  ])
    assert.ok(def.includes(rule), `_questioning.md lost: ${rule}`);
  const batching = QUESTION_SITES.filter((f) => /ONE consolidated round/i.test(read(f)));
  assert.deepEqual(batching, []);
});

test("every adopted skill exists as a canonical skill", () => {
  for (const s of [
    "inspiration",
    "character-identity",
    "blender-assets",
    "text-overlay",
    "mobile-ui-audit",
  ])
    assert.ok(existsSync(join(ROOT, P, "skills", s, "SKILL.md")), s);
});

test("every decidable adoption rule stays wired into its enforcing code path", () => {
  const unwired = Object.entries(ENFORCED)
    .filter(([f, mod]) => !read(f).includes(`from "${mod}"`))
    .map(([f, mod]) => `${f} no longer imports ${mod}`);
  assert.deepEqual(unwired, []);
});

// Vendored snapshots are read-only; they are reached through the harness docs that route to them.
const VENDORED = {
  [`${P}/agent-extensions/blender-skills`]: [`${P}/skills/blender-assets/SKILL.md`],
  [`${P}/agent-extensions/blender-image-to-3d`]: [`${P}/skills/blender-assets/SKILL.md`],
  [`${P}/engines/unity/agent-extensions/unity-skills`]: [
    "coding-standards.md",
    "_unity-performance-patterns.md",
    "_unity-shader-guide.md",
    "_unity-ui.md",
    "_unity-art-import.md",
  ].map((f) => `${P}/engines/unity/agent-extensions/${f}`),
};

test("every vendored skill family is routed from a harness doc", () => {
  const unrouted = [];
  for (const [dir, docs] of Object.entries(VENDORED)) {
    const text = docs.map(read).join(" ");
    const skills = readdirSync(join(ROOT, dir), { withFileTypes: true }).filter((e) =>
      e.isDirectory(),
    );
    assert.ok(skills.length > 0, dir);
    const family = dir.endsWith("blender-skills")
      ? ["blender-skills/"]
      : dir.endsWith("blender-image-to-3d")
        ? ["blender-image-to-3d"]
        : skills.map((e) => e.name);
    for (const name of family) if (!text.includes(name)) unrouted.push(`${dir}: ${name}`);
  }
  assert.deepEqual(unrouted, []);
});
