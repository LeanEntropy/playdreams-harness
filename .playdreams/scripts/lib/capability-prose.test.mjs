import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { copyGuardOf, copyRefusals, loadVocabulary, proseRefusals } from "./capability-prose.mjs";

const REPO = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../../..");
const VOCAB = new Set(
  (
    "use result during the transform stage rig based skeletal animation for generated characters " +
    "bakes sprite sheets from poses at eight directions gpu particles for ui feedback x flag a b " +
    "load pose cache bone weights player skeleton anim tree input replace old new name uses method " +
    "and when it returns true false none a an every frame each one builds draws the atlas from a " +
    "baked set of directional views so the studio can preview them without leaving page"
  ).split(" "),
);
const refuse = (text) => proseRefusals(text, { vocabulary: VOCAB });
const hasKind = (reasons, kind) => reasons.some((r) => r.startsWith(`${kind}:`));
const assertKind = (text, kind) => {
  const reasons = refuse(text);
  assert.ok(hasKind(reasons, kind), `${JSON.stringify(text)} → ${JSON.stringify(reasons)}`);
};

describe("proseRefusals — refused, each with its named reason", () => {
  it('result = input.replace("old", "new")', () => {
    const text = 'result = input.replace("old", "new")';
    assertKind(text, "character");
    const reasons = refuse(text);
    assert.ok(reasons.some((r) => r.includes("'='")));
    assert.ok(reasons.some((r) => r.includes(`'"'`)));
    assertKind(text, "call-syntax");
  });
  it("the same assignment inside a sentence", () => {
    const text = 'Use result = input.replace("old", "new") during the transform stage.';
    assertKind(text, "character");
    assertKind(text, "call-syntax");
  });
  it("skeletonRig → camel-case", () => assertKind("Uses a skeletonRig", "camel-case"));
  it("AnimTree → camel-case", () => assertKind("Uses an AnimTree", "camel-case"));
  it("bone_weights → snake-case", () => assertKind("Reads bone_weights", "snake-case"));
  it("pose.cache → dotted-name", () => assertKind("Reads pose.cache each frame", "dotted-name"));
  it("player2 → letters-digits", () => assertKind("Moves player2", "letters-digits"));
  it("v1 → letters-digits", () => assertKind("Uses v1 animation", "letters-digits"));
  it("load(rig) → call-syntax", () => assertKind("Calls load(rig) when ready", "call-syntax"));
  it("() → empty-parens", () => assertKind("Calls load () when ready", "empty-parens"));
  it("a:b → inner-colon", () => assertKind("Uses a:b keys", "inner-colon"));
  it("x --flag → double-hyphen and edge-hyphen", () => {
    assertKind("Run x --flag", "double-hyphen");
    assertKind("Run x --flag", "edge-hyphen");
  });
  it("a token ending in a hyphen", () => assertKind("Uses rig- animation", "edge-hyphen"));
  it("a token starting with a colon", () => assertKind("Uses :rig animation", "edge-colon"));
  it("a quote", () => assertKind('Uses the "rig" animation', "character"));
  it("a slash", () => assertKind("Uses rig/animation", "character"));
  it("a backslash", () => assertKind("Uses rig\\animation", "character"));
  it("braces", () => assertKind("Uses {rig} animation", "character"));
  it("=>", () => assertKind("Maps pose => frame", "character"));
  it("a dollar-brace placeholder", () => {
    assertKind(["Builds $", "{name} frames"].join(""), "character");
  });
  it("a template backtick", () => assertKind("Builds `frame` sheets", "character"));
  it("a semicolon, a hash and a newline", () => {
    assertKind("Bakes poses; draws frames", "character");
    assertKind("Bakes #poses", "character");
    assertKind("Bakes poses\nDraws frames", "character");
  });
  it("three invented words in a row → vocabulary", () => {
    assertKind("Uses the florbix quandle zemtrap method", "vocabulary");
  });
  it("two invented words in a row pass the vocabulary cap", () => {
    assert.deepEqual(refuse("Uses the florbix quandle method"), []);
  });
  it("an invented part inside a hyphenated join counts part by part", () => {
    assertKind("Uses florbix quandle-zemtrap method", "vocabulary");
  });
  it("a missing vocabulary refuses as unavailable", () => {
    const reasons = proseRefusals("Bakes sprite sheets", { vocabulary: new Set() });
    assert.ok(hasKind(reasons, "vocabulary"));
  });
});

describe("proseRefusals — accepted", () => {
  const accepted = [
    "Rig-based skeletal animation for generated characters",
    "Bakes 2D sprite sheets from 3D poses at 60fps (eight directions).",
    "GPU particles for UI feedback",
  ];
  for (const text of accepted) {
    it(text, () => assert.deepEqual(refuse(text), []));
  }
  it("the accepted examples pass against the shipped vocabulary", () => {
    const vocabulary = loadVocabulary(REPO);
    for (const text of accepted) assert.deepEqual(proseRefusals(text, { vocabulary }), [], text);
  });
  it("a sentence colon and an apostrophe are prose", () => {
    assert.deepEqual(refuse("Two modes: the studio's preview and the atlas."), []);
  });
});

describe("loadVocabulary", () => {
  it("reads one lower-case word per line through fsLike", () => {
    const fsLike = { readFileSync: () => "rig\r\nAnimation\n\n" };
    assert.deepEqual([...loadVocabulary("/p", { fsLike })], ["rig", "animation"]);
  });
  it("throws when the file is missing or empty", () => {
    const missing = {
      readFileSync: () => {
        throw new Error("ENOENT");
      },
    };
    assert.throws(() => loadVocabulary("/p", { fsLike: missing }));
    assert.throws(() => loadVocabulary("/p", { fsLike: { readFileSync: () => "\n" } }));
  });
  it("the shipped vocabulary file exists", () => {
    assert.ok(nodeFs.existsSync(nodePath.join(REPO, ".playdreams/capability-vocabulary.txt")));
  });
});

describe("copy guard", () => {
  const member = [
    "def bake(rig):",
    "    # walk every bone in the rig and bake one frame per direction for the atlas",
    "    return (True, False, None)",
  ].join("\r\n");
  const guard = copyGuardOf([member, "short line"]);

  it("collects line hashes of 20+ char lines and 8-word runs as 8-hex", () => {
    assert.ok(guard.lines.size >= 2);
    assert.ok(guard.runs.size > 0);
    for (const h of [...guard.lines, ...guard.runs]) assert.match(h, /^[0-9a-f]{8}$/);
  });
  it("refuses an approach ending in a member line with whitespace and case changed", () => {
    const text = "Bakes each pose into the atlas and then it RETURN  (true,false,  none)";
    assert.ok(hasKind(copyRefusals(text, guard), "copy"));
  });
  it("refuses an 8-word run copied from a member comment", () => {
    const text = "The studio will walk every bone in the rig and bake one frame quickly.";
    const reasons = copyRefusals(text, guard);
    assert.ok(
      reasons.some((r) => r.startsWith("copy:") && r.includes("8-word")),
      reasons,
    );
  });
  it("a 7-word overlap passes", () => {
    const text = "The studio will walk every bone in the rig and then stops.";
    assert.deepEqual(copyRefusals(text, guard), []);
  });
  it("accepts a guard read back from JSON arrays", () => {
    const fromFile = { lines: [...guard.lines], runs: [...guard.runs] };
    assert.ok(hasKind(copyRefusals("then return (True, False, None)", fromFile), "copy"));
  });
  it("a missing guard refuses", () => {
    assert.ok(hasKind(copyRefusals("Bakes poses", null), "copy"));
  });
});
