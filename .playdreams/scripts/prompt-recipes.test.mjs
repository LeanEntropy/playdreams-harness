import assert from "node:assert/strict";
import { test } from "node:test";
import { FLAT_KEY_COLOR } from "./jen-config.mjs";
import {
  ASSET_TYPES,
  promptFamily,
  RECIPES,
  REF_ROLES,
  recipeClauseString,
  recipeFor,
  refPreamble,
  styleDescriptor,
  validateAssetType,
} from "./prompt-recipes.mjs";

test("promptFamily maps backend -> dialect family", () => {
  assert.equal(promptFamily({ backend: "openai" }), "gpt-image-2");
  assert.equal(promptFamily({ backend: "runcomfy" }), "flux");
  assert.equal(promptFamily({ backend: "comfyui-local" }), "sdxl");
  assert.equal(promptFamily({ backend: "???" }), "generic");
  assert.equal(promptFamily({}), "generic");
});

test("every canonical asset-type has a gpt-image-2 recipe (and vice versa)", () => {
  assert.deepEqual([...ASSET_TYPES].sort(), Object.keys(RECIPES["gpt-image-2"]).sort());
});

test("recipes are structural only — never palette/style/readability", () => {
  const banned = ["palette", "style", "readability"];
  for (const recipe of Object.values(RECIPES["gpt-image-2"]))
    for (const k of Object.keys(recipe))
      assert.ok(!banned.includes(k), `recipe must not own category "${k}"`);
});

test("validateAssetType: no-op on falsy, throws (with valid list) on a typo", () => {
  assert.doesNotThrow(() => validateAssetType(undefined));
  assert.doesNotThrow(() => validateAssetType("sprite"));
  assert.throws(() => validateAssetType("sprites"), /unknown --asset-type "sprites".*sprite/s);
});

test("recipeFor: recipe for gpt-image-2 and flux, null for a recipe-less family, null when no assetType", () => {
  assert.equal(recipeFor("gpt-image-2", "icon").framing.length > 0, true);
  assert.equal(recipeFor("flux", "icon").framing.length > 0, true);
  assert.equal(recipeFor("sdxl", "icon"), null);
  assert.equal(recipeFor("gpt-image-2", undefined), null);
});

test("recipeFor+native: the background clause is DROPPED (prompt outranks the flag)", () => {
  // Every asset type ships a background clause; on native alpha each one is a regression risk.
  for (const assetType of ASSET_TYPES) {
    const plain = recipeFor("gpt-image-2", assetType);
    const clear = recipeFor("gpt-image-2", assetType, { alphaStrategy: "native" });
    assert.equal("background" in clear, false, `${assetType} must lose its background clause`);
    // Only the background clause goes — framing/lighting/constraints are untouched.
    for (const k of ["framing", "lighting", "constraints"])
      assert.equal(clear[k], plain[k], `${assetType}.${k} must survive`);
  }
});

test("recipeFor+flat-key: the background clause is KEPT, naming the key color", () => {
  for (const family of ["flux", "nano-banana", "gpt-image-2"]) {
    const r = recipeFor(family, "sprite", { alphaStrategy: "flat-key", flatKeyColor: "#00FF00" });
    assert.equal(r.background, "solid #00FF00 background");
    assert.match(recipeClauseString(r), /solid #00FF00 background/);
  }
});

test("recipeFor+flat-key: no flatKeyColor passed falls back to the shared constant", () => {
  assert.equal(
    recipeFor("flux", "sprite", { alphaStrategy: "flat-key" }).background,
    `solid ${FLAT_KEY_COLOR} background`,
  );
});

test("recipeFor with no alpha strategy is unchanged for every family (no silent prompt drift)", () => {
  for (const family of ["gpt-image-2", "flux", "nano-banana"])
    for (const assetType of ASSET_TYPES)
      assert.deepEqual(recipeFor(family, assetType, {}), RECIPES[family][assetType]);
});

test("recipeFor keys on the STRATEGY, never the family — same strategy, same clause everywhere", () => {
  // gpt-image-2 used to be hardcoded as "native" here, so an openai request on a non-native model
  // silently lost its background clause and named no key colour for the keyer to strip.
  for (const assetType of ASSET_TYPES)
    for (const strategy of ["none", "native", "flat-key"]) {
      const opts = { alphaStrategy: strategy, flatKeyColor: "#00FF00" };
      const ref = recipeFor("gpt-image-2", assetType, opts);
      for (const family of ["flux", "nano-banana"])
        assert.deepEqual(
          recipeFor(family, assetType, opts),
          ref,
          `${family}/${assetType}/${strategy}`,
        );
    }
});

test("recipeClauseString joins ordered non-empty clauses; '' for null", () => {
  assert.equal(recipeClauseString(null), "");
  assert.equal(recipeClauseString({ framing: "a", lighting: "b", constraints: "c" }), "a, b, c");
});

test("styleDescriptor: '' when empty, builds from artStyle+visualVibe, caps at 12 words", () => {
  assert.equal(styleDescriptor({}), "");
  assert.equal(
    styleDescriptor({ artStyle: "flat vector", visualVibe: "cozy" }),
    "style: flat vector, cozy",
  );
  const long = styleDescriptor({
    artStyle: "one two three four five six seven eight",
    visualVibe: "nine ten eleven twelve thirteen",
  });
  assert.equal(long.replace("style: ", "").split(/\s+/).length, 12);
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

test("doc recipe block stays in sync with RECIPES['gpt-image-2'] (drift guard)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const docPath = join(here, "../agent-extensions/_prompting-gpt-image-2.md");
  const doc = readFileSync(docPath, "utf8");
  const block = doc
    .split("<!-- RECIPES:gpt-image-2:start -->")[1]
    ?.split("<!-- RECIPES:gpt-image-2:end -->")[0];
  assert.ok(block, "marked recipe block not found in _prompting-gpt-image-2.md");
  for (const [type, recipe] of Object.entries(RECIPES["gpt-image-2"])) {
    assert.ok(block.includes(type), `recipe block missing asset-type "${type}"`);
    for (const clause of Object.values(recipe))
      assert.ok(block.includes(clause), `recipe block missing clause "${clause}"`);
  }
});

test("flux shares the gpt-image-2 natural-language recipe set (same object, DRY)", () => {
  assert.equal(RECIPES["flux"], RECIPES["gpt-image-2"]);
  assert.ok(RECIPES["flux"].icon.framing.length > 0);
  assert.deepEqual(Object.keys(RECIPES["flux"]).sort(), [...ASSET_TYPES].sort());
});

test("doc recipe block stays in sync with RECIPES['flux'] (drift guard)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const doc = readFileSync(join(here, "../agent-extensions/_prompting-flux.md"), "utf8");
  const block = doc.split("<!-- RECIPES:flux:start -->")[1]?.split("<!-- RECIPES:flux:end -->")[0];
  assert.ok(block, "marked recipe block not found in _prompting-flux.md");
  for (const [type, recipe] of Object.entries(RECIPES["flux"])) {
    assert.ok(block.includes(type), `recipe block missing asset-type "${type}"`);
    for (const clause of Object.values(recipe))
      assert.ok(block.includes(clause), `recipe block missing clause "${clause}"`);
  }
});

test("promptFamily maps google -> nano-banana; nano-banana shares the NL recipe set", () => {
  assert.equal(promptFamily({ backend: "google" }), "nano-banana");
  assert.equal(RECIPES["nano-banana"], RECIPES["gpt-image-2"]);
});

test("refPreamble: '' for none; numbered role list otherwise", () => {
  assert.equal(refPreamble([]), "");
  assert.equal(refPreamble(undefined), "");
  assert.equal(
    refPreamble([{ role: "pose" }, { role: "style" }]),
    "Using the reference images (image 1: pose, image 2: style), ",
  );
});

test("REF_ROLES is the validated reference role vocabulary", () => {
  assert.deepEqual(REF_ROLES, ["pose", "style", "background", "character", "object"]);
});

test("doc recipe block stays in sync with RECIPES['nano-banana'] (drift guard)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const doc = readFileSync(join(here, "../agent-extensions/_prompting-nano-banana.md"), "utf8");
  const block = doc
    .split("<!-- RECIPES:nano-banana:start -->")[1]
    ?.split("<!-- RECIPES:nano-banana:end -->")[0];
  assert.ok(block, "marked recipe block not found in _prompting-nano-banana.md");
  for (const [type, recipe] of Object.entries(RECIPES["nano-banana"])) {
    assert.ok(block.includes(type), `recipe block missing asset-type "${type}"`);
    for (const clause of Object.values(recipe))
      assert.ok(block.includes(clause), `recipe block missing clause "${clause}"`);
  }
});
