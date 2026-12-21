import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateArtWiring, flatColourFact, judgeBinding, judgeSlot, RUNGS } from "./art-wired.mjs";
import { encodePng } from "./png-codec.mjs";
import { renderGreybox } from "./slot-greybox.mjs";

const imageSlot = (id) => ({ id, screen: "main-board", entity: "tile", accepts: "image" });
const slotsDoc = {
  slots: [imageSlot("tile-body"), imageSlot("tile-face"), imageSlot("tile-shadow")],
};

// Fact shapes as readFacts would produce them.
const real = { flat: false, uniqueColours: 4210, opaque: 1600, width: 40, height: 40 };
const flat = { flat: true, uniqueColours: 3, opaque: 1600, width: 40, height: 40 };

test("THE DEFECT: a build with every slot on placeholder is NOT ready", () => {
  const provenance = {
    slots: {
      "tile-body": { rung: "placeholder", file: "greybox/tile-body.png" },
      "tile-face": { rung: "placeholder", file: "greybox/tile-face.png" },
      "tile-shadow": { rung: "placeholder", file: "greybox/tile-shadow.png" },
    },
  };
  const v = evaluateArtWiring({
    slots: slotsDoc,
    provenance,
    referenceAvailable: ["popup-frame.png", "badge-disc.png"],
  });
  assert.equal(v.ok, false);
  assert.equal(v.wired, 0);
  assert.equal(v.wiredFraction, 0);
  assert.equal(v.byReason.placeholder, 3);
  assert.match(v.reason, /0\/3 image slot\(s\) hold real art/);
  assert.match(v.reason, /2 reference image\(s\) are available in the tree and unwired/);
  assert.match(v.reason, /not ready while a declared art slot still holds greybox/);
});

test("a fully wired build passes and reports the rungs that filled it", () => {
  const provenance = {
    slots: {
      "tile-body": { rung: "extract", file: "art/tile-body.png" },
      "tile-face": { rung: "extract", file: "art/tile-face.png" },
      "tile-shadow": { rung: "procedural", file: "art/tile-shadow.png" },
    },
  };
  const facts = {
    "art/tile-body.png": real,
    "art/tile-face.png": real,
    "art/tile-shadow.png": real,
  };
  const b = (p, r) => ({
    property: p,
    boundBy: "scene",
    from: "s.tscn",
    resourcePaths: [r],
    alsoIn: [],
  });
  const bindings = {
    "tile-body": b("tile_body", "res://art/tile-body.png"),
    "tile-face": b("tile_face", "res://art/tile-face.png"),
    "tile-shadow": b("tile_shadow", "res://art/tile-shadow.png"),
  };
  const v = evaluateArtWiring({ slots: slotsDoc, provenance, facts, bindings });
  assert.equal(v.ok, true);
  assert.equal(v.wired, 3);
  assert.deepEqual(v.byRung, { extract: 2, procedural: 1 });
});

test("THE LIE THIS CLOSES: a greybox wearing an 'extract' stamp is contradicted by its pixels", () => {
  const provenance = { slots: { "tile-body": { rung: "extract", file: "art/tile-body.png" } } };
  const v = evaluateArtWiring({
    slots: { slots: [imageSlot("tile-body")] },
    provenance,
    facts: { "art/tile-body.png": flat },
  });
  assert.equal(v.ok, false);
  assert.equal(v.items[0].reason, "provenance-contradicted");
  assert.match(v.items[0].detail, /greybox wearing a provenance stamp/);
});

test("an UNRECORDED slot blocks — absent provenance never reads as all-clear", () => {
  const v = evaluateArtWiring({ slots: slotsDoc, provenance: { slots: {} } });
  assert.equal(v.ok, false);
  assert.equal(v.byReason.unrecorded, 3);
});

test("a record naming no file corroborates nothing", () => {
  const bad = judgeSlot(imageSlot("x"), { rung: "asset-bank" }, {});
  assert.equal(bad.reason, "unverifiable-record");
});

test("a record whose file is absent blocks (fail-closed on undecodable art)", () => {
  const bad = judgeSlot(imageSlot("x"), { rung: "flux", file: "art/gone.png" }, {});
  assert.equal(bad.reason, "file-missing");
});

test("`research` is on the ladder, distinct from `procedural` and `extract`", () => {
  assert.ok(RUNGS.includes("research"));
  assert.ok(
    RUNGS.indexOf("research") < RUNGS.indexOf("procedural"),
    "research is cheaper than measuring",
  );
});

test("a research-derived asset must CITE what it is based on — an uncited claim is an invention", () => {
  const facts = { "art/dots-2.png": { flat: false, uniqueColours: 40 } };
  const bad = judgeSlot(imageSlot("x"), { rung: "research", file: "art/dots-2.png" }, facts);
  assert.equal(bad.reason, "research-uncited");
  const blank = judgeSlot(
    imageSlot("x"),
    { rung: "research", file: "art/dots-2.png", basis: "  " },
    facts,
  );
  assert.equal(blank.reason, "research-uncited", "whitespace is not a citation");
  const ok = judgeSlot(
    imageSlot("x"),
    {
      rung: "research",
      file: "art/dots-2.png",
      basis:
        "the standard 42-face mahjong set — 9 dots, 9 bamboo, 9 characters, 4 winds, 3 dragons",
    },
    facts,
  );
  assert.equal(ok, null);
});

test("a rung that is not on the cost ladder is refused, not accepted as 'some rung'", () => {
  const bad = judgeSlot(imageSlot("x"), { rung: "vibes", file: "art/x.png" }, {});
  assert.equal(bad.reason, "invalid-rung");
  assert.ok(!RUNGS.includes("vibes"));
});

test("non-image slots are out of scope — a code-drawn piece has no file to wire", () => {
  const v = evaluateArtWiring({
    slots: {
      slots: [
        { id: "score-text", accepts: "text" },
        { id: "glow", accepts: "code-drawn" },
      ],
    },
    provenance: { slots: {} },
    bindings: {},
  });
  assert.equal(v.ok, true);
  assert.equal(v.imageSlots, 0);
});

// ── The pixel corroboration, against a REAL greybox file ─────────────────────

test("flatColourFact flags an actual slot-greybox.mjs emission as flat", () => {
  const png = encodePng(
    renderGreybox({
      id: "tile-body",
      canvas: { w: 40, h: 50 },
      pivot: { x: 0.5, y: 0.5 },
      contentBounds: { x: 4, y: 6, w: 32, h: 38 },
    }),
  );
  const fact = flatColourFact(png);
  assert.equal(fact.flat, true, "the harness's own greybox emitter must read as flat");
  assert.ok(fact.uniqueColours <= 6);
});

test("flatColourFact does NOT flag a photographic-ish image", () => {
  const w = 32;
  const h = 32;
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    data[o] = (i * 7) % 256;
    data[o + 1] = (i * 13) % 256;
    data[o + 2] = (i * 29) % 256;
    data[o + 3] = 255;
  }
  const fact = flatColourFact(encodePng({ width: w, height: h, data }));
  assert.equal(fact.flat, false);
  assert.ok(fact.uniqueColours > 6);
});

test("fully transparent art is flat (zero opaque pixels) — an empty slot is not a wired one", () => {
  const w = 8;
  const h = 8;
  const fact = flatColourFact(encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4) }));
  assert.equal(fact.opaque, 0);
  assert.equal(fact.flat, true);
});

// ── The flat-by-design escape: narrow, attributable, counted ─────────────────
// Measured on this project's own reference set: of 27 extracted PNGs, 3 read as flat and 4 are
// plate-derivation byproducts, overlapping in 2 — so of the 23 USABLE assets exactly ONE (a solid
// transition fill) is legitimately flat. Without an escape the gate would be wrong about real art;
// without the escape being VISIBLE it would be a back door.

test("a genuinely flat asset clears when declared flat-by-design WITH a reason", () => {
  const v = evaluateArtWiring({
    slots: { slots: [imageSlot("overlay-dimmer")] },
    provenance: {
      slots: {
        "overlay-dimmer": {
          rung: "extract",
          file: "art/overlay-transition-fill.png",
          flatByDesign: true,
          note: "a solid transition fill — flat is what this asset IS",
        },
      },
    },
    facts: { "art/overlay-transition-fill.png": flat },
    bindings: {
      "overlay-dimmer": {
        property: "overlay_tex",
        boundBy: "scene",
        from: "s.tscn",
        resourcePaths: ["res://art/overlay-transition-fill.png"],
        alsoIn: [],
      },
    },
  });
  assert.equal(v.ok, true);
  assert.deepEqual(v.flatByDesign, ["overlay-dimmer"]);
  assert.match(v.reason, /1 declared flat-by-design and exempt from the pixel check/);
});

test("flat-by-design with NO note is refused — an unexplained exemption is not an exemption", () => {
  const bad = judgeSlot(
    imageSlot("x"),
    { rung: "extract", file: "art/x.png", flatByDesign: true },
    { "art/x.png": flat },
  );
  assert.equal(bad.reason, "flat-by-design-unexplained");
});

test("the exemption does not leak: a greybox NOT declared flat-by-design is still contradicted", () => {
  const bad = judgeSlot(imageSlot("x"), { rung: "extract", file: "g.png" }, { "g.png": flat });
  assert.equal(bad.reason, "provenance-contradicted");
  assert.match(bad.detail, /declare `"flatByDesign": true`/);
});

// ── The ENGINE-LOAD half: declared is not loaded ─────────────────────────────
// Field evidence: 18 of 74 declared slots in the proof build are unreferenced orphans, so a build
// could pass a manifest-only gate at 74/74 while ~24% of that art cannot change a pixel.

const bound = (property, ...resourcePaths) => ({
  property,
  boundBy: "scene",
  from: "scenes/tile.tscn",
  resourcePaths,
  alsoIn: [],
});
const goodProv = {
  slots: {
    "tile-body": { rung: "extract", file: "art/tile-body.png" },
    "tile-face": { rung: "extract", file: "art/tile-face.png" },
    "tile-shadow": { rung: "extract", file: "art/tile-shadow.png" },
  },
};
const goodFacts = {
  "art/tile-body.png": real,
  "art/tile-face.png": real,
  "art/tile-shadow.png": real,
};

test("a slot nothing assigns is an ORPHAN — its own verdict, not 'placeholder'", () => {
  const v = evaluateArtWiring({
    slots: slotsDoc,
    provenance: goodProv,
    facts: goodFacts,
    bindings: {
      "tile-body": bound("tile_body", "res://art/tile-body.png"),
      "tile-face": bound("tile_face", "res://art/tile-face.png"),
      "tile-shadow": { property: "tile_shadow", boundBy: null, from: null, resourcePaths: [] },
    },
  });
  assert.equal(v.ok, false);
  assert.equal(v.byReason["orphan-slot"], 1);
  assert.equal(v.byReason.placeholder, undefined, "an orphan is NOT a placeholder — different fix");
  assert.match(v.items[0].detail, /CANNOT change a single pixel/);
});

test("a slot no @export var owns is also an orphan", () => {
  const bad = judgeBinding(imageSlot("x"), { rung: "extract" }, { property: null }, {});
  assert.equal(bad.reason, "orphan-slot");
  assert.match(bad.detail, /no `@export var/);
});

test("THE HOLE CLOSED: manifest correct, files real, but the SCENE loads greybox", () => {
  const v = evaluateArtWiring({
    slots: slotsDoc,
    provenance: goodProv, // names only real art
    facts: { ...goodFacts, "art/greybox/tile-face.png": flat },
    bindings: {
      "tile-body": bound("tile_body", "res://art/tile-body.png"),
      "tile-face": bound("tile_face", "res://art/greybox/tile-face.png"), // <- what ships
      "tile-shadow": bound("tile_shadow", "res://art/tile-shadow.png"),
    },
  });
  assert.equal(v.ok, false);
  assert.equal(v.byReason["scene-loads-greybox"], 1);
  assert.match(v.items[0].detail, /The player sees a grey rectangle/);
});

test("everything bound to real art passes, and says the engine was checked", () => {
  const v = evaluateArtWiring({
    slots: slotsDoc,
    provenance: goodProv,
    facts: goodFacts,
    bindings: {
      "tile-body": bound("tile_body", "res://art/tile-body.png"),
      "tile-face": bound("tile_face", "res://art/tile-face.png"),
      "tile-shadow": bound("tile_shadow", "res://art/tile-shadow.png"),
    },
  });
  assert.equal(v.ok, true);
  assert.equal(v.engineBindingChecked, true);
  assert.match(v.reason, /each loaded by a scene or preload default/);
});

test("WITHOUT bindings the gate refuses to certify — a clean manifest is not a visible game", () => {
  const v = evaluateArtWiring({ slots: slotsDoc, provenance: goodProv, facts: goodFacts });
  assert.equal(v.engineBindingChecked, false);
  assert.equal(v.ok, false, "manifest-only must never read as a pass");
  assert.match(v.reason, /ENGINE BINDING NOT CHECKED/);
});

test("an unresolvable binding is reported, not guessed", () => {
  const bad = judgeBinding(
    imageSlot("x"),
    { rung: "extract" },
    { property: "tile_body", boundBy: "scene", from: "s.tscn", resourcePaths: [] },
    {},
  );
  assert.equal(bad.reason, "binding-unresolvable");
  assert.match(bad.detail, /does not guess/);
});

test("flatByDesign also exempts the SCENE-loaded file (a real dimmer is flat either way)", () => {
  const ok = judgeBinding(
    imageSlot("dimmer"),
    { rung: "extract", file: "art/dim.png", flatByDesign: true, note: "solid dimmer" },
    bound("dimmer_tex", "res://art/dim.png"),
    { "art/dim.png": flat },
  );
  assert.equal(ok, null);
});

test("a code-assigned slot is BOUND, not an orphan (real-build false positive)", () => {
  const v = evaluateArtWiring({
    slots: { slots: [imageSlot("button-icon")] },
    provenance: { slots: { "button-icon": { rung: "extract", file: "assets/icon_00.png" } } },
    facts: { "assets/icon_00.png": real, "assets/icon_01.png": real },
    bindings: {
      "button-icon": {
        property: "icon_texture",
        boundBy: "script",
        from: "scripts/hud.gd",
        resourcePaths: ["res://assets/icon_00.png", "res://assets/icon_01.png"],
        alsoIn: [],
        resolvable: true,
      },
    },
  });
  assert.equal(v.ok, true, "a const dictionary of preloads assigned at runtime is a real binding");
});

test("orphan-slot is NOT weakened by the code-assignment fix", () => {
  const v = evaluateArtWiring({
    slots: { slots: [imageSlot("button-badge")] },
    provenance: { slots: { "button-badge": { rung: "extract", file: "assets/badge.png" } } },
    facts: { "assets/badge.png": real },
    bindings: {
      "button-badge": { property: "badge_texture", boundBy: null, from: null, resourcePaths: [] },
    },
  });
  assert.equal(v.ok, false);
  assert.equal(v.byReason["orphan-slot"], 1);
});

test("a code assignment resolving to no literal is UNRESOLVABLE, never guessed bound", () => {
  const bad = judgeBinding(
    imageSlot("x"),
    { rung: "extract", file: "a.png" },
    {
      property: "icon_texture",
      boundBy: "script",
      from: "scripts/hud.gd",
      resourcePaths: [],
      resolvable: false,
    },
    {},
  );
  assert.equal(bad.reason, "binding-unresolvable");
  assert.match(
    bad.detail,
    /not an orphan/,
    "it must not be reported as an orphan — it IS assigned",
  );
  assert.match(bad.detail, /does not guess/);
});

test("EVERY file a code binding resolves to is judged, not just the first", () => {
  const bad = judgeBinding(
    imageSlot("button-icon"),
    { rung: "extract", file: "assets/icon_00.png" },
    {
      property: "icon_texture",
      boundBy: "script",
      from: "scripts/hud.gd",
      resourcePaths: ["res://assets/icon_00.png", "res://assets/greybox.png"],
      resolvable: true,
    },
    { "assets/icon_00.png": real, "assets/greybox.png": flat },
  );
  assert.equal(bad.reason, "scene-loads-greybox");
  assert.match(bad.file, /greybox/);
});
