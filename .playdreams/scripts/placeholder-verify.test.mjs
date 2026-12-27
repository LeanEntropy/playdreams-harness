import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { makePck } from "./lib/windows-build-testkit.mjs";
import { declareNoExternalArt, declareSlots } from "./placeholder-attest.mjs";
import { addStamp, emptyLedger } from "./placeholder-ledger.mjs";
import {
  evaluatePlaceholders,
  normalizeTrackClass,
  placeholderVerdict,
} from "./placeholder-verify.mjs";
import { evaluateReleasePolicy } from "./release-policy.mjs";

const D1 = "a".repeat(32);
const D2 = "b".repeat(32);
const SRC_MD5 = "c".repeat(32);

const artifactManifest = (files) => ({ binding: "artifact", source: "pck", pack: null, files });
const CTEX = {
  path: ".godot/imported/sprite.png-aa.ctex",
  size: 10,
  md5: D1,
  sourcePath: "res://art/sprite.png",
};

test("normalizeTrackClass mirrors the store class model; unknown names never downgrade to internal", () => {
  assert.equal(normalizeTrackClass("internal"), "internal");
  assert.equal(normalizeTrackClass("alpha"), "closed");
  assert.equal(normalizeTrackClass("beta"), "open");
  assert.equal(normalizeTrackClass("release"), "production");
  assert.equal(normalizeTrackClass("production"), "production");
  assert.equal(normalizeTrackClass("custom-x"), "closed");
});

// Fixture 1 — absent provenance BLOCKS: no ledger record resolves to unknown, never all-clear.
test("an art digest with NO ledger record is unknown-provenance and BLOCKS production", () => {
  const v = evaluatePlaceholders({
    manifest: artifactManifest([CTEX]),
    ledger: emptyLedger(),
    trackClass: "production",
  });
  assert.equal(v.ok, false);
  assert.equal(v.items[0].reason, "unknown-provenance");
  assert.equal(v.counts.unknown, 1);
  assert.match(v.reason, /BLOCKED/);
  // internal/closed/open pass WITH the warning attached — a gate that blocks playtesting gets disabled
  for (const t of ["internal", "closed", "open"]) {
    const w = evaluatePlaceholders({
      manifest: artifactManifest([CTEX]),
      ledger: emptyLedger(),
      trackClass: t,
    });
    assert.equal(w.ok, true, t);
    assert.equal(w.items.length, 1, `${t} still reports the unknown`);
    assert.match(w.reason, /WARNING/);
  }
});

test("a manifest that could not be derived at all BLOCKS production (absent evidence is not all-clear)", () => {
  const v = evaluatePlaceholders({
    manifest: null,
    ledger: emptyLedger(),
    trackClass: "production",
  });
  assert.equal(v.ok, false);
  assert.equal(v.binding, "none");
  assert.equal(v.items[0].reason, "manifest-unreadable");
  assert.equal(evaluatePlaceholders({ manifest: null, trackClass: "internal" }).ok, true);
});

// Fixture 2 — a metadata edit clears NOTHING: the same digest still blocks; only a DIFFERENT digest
// carrying approved-original clears.
test("a metadata mutation does not clear a provisional digest; a replacement digest with approved-original does", () => {
  const ledger = emptyLedger();
  addStamp(ledger, {
    digest: D1,
    provenance: "greybox",
    sourcePath: "res://art/sprite.png",
    stampedBy: "jen",
  });
  const before = evaluatePlaceholders({
    manifest: artifactManifest([CTEX]),
    ledger,
    trackClass: "production",
  });
  assert.equal(before.ok, false);
  assert.equal(before.items[0].reason, "provisional:greybox");

  // "Metadata edit": mutate every non-provenance field of the ledger record. The verdict is computed
  // from the ARTIFACT's digests, so the same packed digest still blocks.
  const mutated = structuredClone(ledger);
  Object.assign(mutated.entries[0], {
    note: "totally approved I promise",
    stampedAt: "2027-01-01T00:00:00.000Z",
    packedPath: "renamed.ctex",
  });
  const after = evaluatePlaceholders({
    manifest: artifactManifest([CTEX]),
    ledger: mutated,
    trackClass: "production",
  });
  assert.equal(after.ok, false, "same digest, same block — a metadata edit blesses nothing");
  assert.equal(after.items[0].reason, "provisional:greybox");

  // Clearing = NEW BYTES: the manifest now carries a different digest stamped approved-original.
  addStamp(ledger, {
    digest: D2,
    provenance: "approved-original",
    sourcePath: "res://art/sprite.png",
    stampedBy: "jen",
  });
  const replaced = evaluatePlaceholders({
    manifest: artifactManifest([{ ...CTEX, md5: D2 }]),
    ledger,
    trackClass: "production",
  });
  assert.equal(replaced.ok, true, replaced.reason);
  assert.equal(replaced.counts.approved, 1);
});

// Fixture 3 — an import-param / engine change is a RE-STAMP event, distinguishable and actionable,
// not a dead end and not a plain unknown.
test("a new digest whose source already carries approved-original is restamp-needed (with the command)", () => {
  const ledger = emptyLedger();
  addStamp(ledger, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/sprite.png",
    stampedBy: "jen",
  });
  // Same source, new packed bytes (e.g. compress/mode flipped lossless -> VRAM/S3TC).
  const v = evaluatePlaceholders({
    manifest: artifactManifest([
      { ...CTEX, path: ".godot/imported/sprite.png-aa.s3tc.ctex", md5: D2 },
    ]),
    ledger,
    trackClass: "production",
  });
  assert.equal(v.ok, false, "new bytes still need a stamp — re-approval is required");
  assert.equal(v.items[0].reason, "restamp-needed");
  assert.equal(v.items[0].priorDigest, D1);
  assert.match(
    v.items[0].hint,
    /placeholder-ledger\.mjs stamp --source "res:\/\/art\/sprite\.png"/,
  );
  assert.equal(v.counts.restamp, 1);
  assert.equal(v.counts.unknown, 0, "distinguished FROM unknown provenance");
});

// Fixture 4 — the labelled source-bound fallback never satisfies a release track on its own.
test("a binding:source manifest refuses a release track even when every source is approved", () => {
  const ledger = emptyLedger();
  addStamp(ledger, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/sprite.png",
    sourceMd5: SRC_MD5,
    stampedBy: "jen",
  });
  const srcManifest = {
    binding: "source",
    source: "source-tree-scan",
    pack: null,
    files: [{ path: "res://art/sprite.png", size: 5, md5: SRC_MD5 }],
  };
  const v = evaluatePlaceholders({ manifest: srcManifest, ledger, trackClass: "production" });
  assert.equal(v.counts.approved, 1, "the source itself IS approved");
  assert.equal(v.ok, false, "and the release track still refuses source binding");
  assert.match(v.reason, /source-bound/);
  assert.match(v.reason, /cannot|proves only/i);
  // internal passes with the binding surfaced as a warning
  const w = evaluatePlaceholders({ manifest: srcManifest, ledger, trackClass: "internal" });
  assert.equal(w.ok, true);
  assert.match(w.reason, /binding=source/);
});

test("provisional provenance (greybox / asset-bank / footage-extracted) blocks production", () => {
  for (const p of ["greybox", "asset-bank-placeholder", "footage-extracted"]) {
    const ledger = emptyLedger();
    addStamp(ledger, { digest: D1, provenance: p, stampedBy: "jen" });
    const v = evaluatePlaceholders({
      manifest: artifactManifest([CTEX]),
      ledger,
      trackClass: "production",
    });
    assert.equal(v.ok, false, p);
    assert.equal(v.items[0].reason, `provisional:${p}`);
  }
});

test("non-art packed files are never gated AS ART (the zero-art rule is what blocks them)", () => {
  const manifest = artifactManifest([
    { path: "scripts/main.gdc", md5: D1 },
    { path: "data/raw.json", md5: D2 },
  ]);
  const v = evaluatePlaceholders({ manifest, ledger: emptyLedger(), trackClass: "production" });
  assert.equal(v.counts.art, 0, "scripts and data are not art");
  assert.equal(v.counts.unknown, 0, "and are never reported as unknown-provenance art");
  assert.equal(v.ok, false, "but zero recognized art still needs a declaration (finding #9)");
  assert.equal(v.items[0].reason, "zero-art-undeclared");
});

// ── NEGATIVE: a zero-art artifact must not pass vacuously (review finding #9) ───────────────────
test("a zero-art artifact does NOT pass production; only an explicit declaration passes it", () => {
  const manifest = artifactManifest([{ path: "scripts/main.gdc", md5: D1 }]);
  const bare = evaluatePlaceholders({ manifest, ledger: emptyLedger(), trackClass: "production" });
  assert.equal(bare.ok, false, '"0 art assets, all approved-original" is not evidence of anything');
  assert.match(bare.reason, /zero-art-undeclared/);

  const led = emptyLedger();
  declareNoExternalArt(led, {
    reason: "procedurally drawn only — no packed textures, audio or fonts",
    by: "alice",
  });
  const declared = evaluatePlaceholders({ manifest, ledger: led, trackClass: "production" });
  assert.equal(declared.ok, true, declared.reason);
  assert.match(declared.reason, /no-external-art declared by alice/);
});

// ── NEGATIVE: an unclassifiable packed type must block, not vanish (finding #9) ─────────────────
test("an unknown .godot/imported/ type BLOCKS production instead of being ignored", () => {
  const manifest = artifactManifest([
    { path: ".godot/imported/scene.glb-cc.scn", md5: D2 },
    { ...CTEX },
  ]);
  const led = emptyLedger();
  addStamp(led, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/sprite.png",
    stampedBy: "jen",
  });
  const v = evaluatePlaceholders({ manifest, ledger: led, trackClass: "production" });
  assert.equal(v.counts.approved, 1, "the recognized art IS approved");
  assert.equal(v.counts.unknownType, 1);
  assert.equal(v.ok, false, "and the unclassifiable derivative still blocks");
  assert.equal(v.items[0].reason, "unknown-packed-type");
  assert.equal(v.items[0].path, ".godot/imported/scene.glb-cc.scn");
});

// ── NEGATIVE: an approval is bound to its SOURCE, not to bare bytes (finding #4) ────────────────
test("a digest approved for source A does NOT bless the same bytes packed for source B", () => {
  const led = emptyLedger();
  addStamp(led, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/approved-logo.png",
    stampedBy: "jen",
  });
  const reused = artifactManifest([
    { ...CTEX, path: ".godot/imported/hero.png-bb.ctex", sourcePath: "res://art/hero.png" },
  ]);
  const v = evaluatePlaceholders({ manifest: reused, ledger: led, trackClass: "production" });
  assert.equal(v.ok, false, "digest-global approval is exactly the bypass this closes");
  assert.equal(v.items[0].reason, "source-path-mismatch");
  assert.equal(v.items[0].approvedFor, "res://art/approved-logo.png");
  assert.equal(v.counts.approved, 0);
  assert.equal(v.counts.mismatch, 1);
});

// ── NEGATIVE: a broken ledger reads as NO ledger, never as all-clear (finding #4) ───────────────
test("a tampered ledger chain BLOCKS production — a broken chain is not an approval", () => {
  const led = emptyLedger();
  addStamp(led, {
    digest: D1,
    provenance: "greybox",
    sourcePath: "res://art/sprite.png",
    stampedBy: "jen",
  });
  addStamp(led, { digest: D2, provenance: "greybox", stampedBy: "jen" });
  const forged = structuredClone(led);
  forged.entries[0].provenance = "approved-original"; // hand-edited to "approve" the shipped bytes

  const v = evaluatePlaceholders({
    manifest: artifactManifest([CTEX]),
    ledger: forged,
    trackClass: "production",
  });
  assert.equal(v.ok, false, "the forged approval must not clear the entry");
  assert.equal(v.chain, "broken");
  assert.ok(
    v.items.some((i) => i.reason === "ledger-chain-broken"),
    "the break is reported, not swallowed",
  );
  assert.equal(v.counts.approved, 0);
  assert.equal(v.counts.unknown, 1, "a broken chain reads as NO ledger: everything is unknown");
});

test("pre-chain legacy entries do not silently pass production", () => {
  const legacy = {
    version: 1,
    entries: [
      {
        digest: D1,
        provenance: "approved-original",
        sourcePath: "res://art/sprite.png",
        stampedBy: "jen",
      },
    ],
  };
  const v = evaluatePlaceholders({
    manifest: artifactManifest([CTEX]),
    ledger: legacy,
    trackClass: "production",
  });
  assert.equal(v.chain, "legacy-unchained");
  assert.equal(v.counts.approved, 1, "legacy stamps are still READ (reporting stays accurate)");
  assert.equal(v.ok, false, "but an uncorroborated ledger cannot satisfy production on its own");
  assert.ok(v.items.some((i) => i.reason === "ledger-unchained-legacy"));
  assert.equal(
    evaluatePlaceholders({
      manifest: artifactManifest([CTEX]),
      ledger: legacy,
      trackClass: "internal",
    }).ok,
    true,
    "playtest tracks still pass with the warning",
  );
});

// ── NEGATIVE: import provenance (review finding #10) ────────────────────────────────────────────
test("an import-fingerprint mismatch is a RE-STAMP event, not an approval", () => {
  const led = emptyLedger();
  addStamp(led, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/sprite.png",
    importFingerprint: "sha256:aaa",
    stampedBy: "jen",
  });
  const same = evaluatePlaceholders({
    manifest: artifactManifest([{ ...CTEX, importFingerprint: "sha256:aaa" }]),
    ledger: led,
    trackClass: "production",
  });
  assert.equal(same.ok, true, "unchanged import settings stay approved");

  const moved = evaluatePlaceholders({
    manifest: artifactManifest([{ ...CTEX, importFingerprint: "sha256:bbb" }]),
    ledger: led,
    trackClass: "production",
  });
  assert.equal(moved.ok, false, "the same packed digest under different import settings is not");
  assert.equal(moved.items[0].reason, "restamp-needed");
  assert.match(moved.items[0].hint, /stamp --source "res:\/\/art\/sprite\.png"/);
  assert.equal(moved.counts.restamp, 1);
});

// ── NEGATIVE: a declared slot must actually be packaged (finding #9) ────────────────────────────
test("a declared expected slot that is missing from the package BLOCKS", () => {
  const led = emptyLedger();
  addStamp(led, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/sprite.png",
    stampedBy: "jen",
  });
  declareSlots(led, { slots: ["res://art/sprite.png", "res://art/boss.png"], by: "alice" });
  const v = evaluatePlaceholders({
    manifest: artifactManifest([CTEX]),
    ledger: led,
    trackClass: "production",
  });
  assert.equal(v.ok, false, "an approved asset dropped by the export must not go unnoticed");
  const miss = v.items.find((i) => i.reason === "expected-slot-missing");
  assert.equal(miss.sourcePath, "res://art/boss.png");
});

test("placeholderVerdict wrapper: unreadable artifact + no project falls to manifest-null (fail-closed)", () => {
  const v = placeholderVerdict({
    artifactPath: "mem.bin",
    readFileFn: () => Buffer.from("not a pck"),
    trackClass: "production",
    ledger: emptyLedger(),
  });
  assert.equal(v.ok, false);
  assert.ok(v.manifestError, "the unreadable-table reason is surfaced, not swallowed");
});

// End-to-end: the patch refusal must not merely throw inside the reader — the VERDICT must block.
test("a patch pack cannot reach a production pass through placeholderVerdict", () => {
  const v = placeholderVerdict({
    artifactPath: "patch.pck",
    readFileFn: () => {
      throw new Error("patch.pck is a PATCH pack (1 removal tombstone(s))");
    },
    trackClass: "production",
    ledger: emptyLedger(),
  });
  assert.equal(v.ok, false);
  assert.match(v.manifestError, /PATCH pack/, "the refusal reason is surfaced, not swallowed");
  assert.equal(v.binding, "none", "and it never degrades into an artifact-bound pass");
});

// A pack exactly as Godot 4.7+ writes it, holding one imported picture.
const packOf = (version, ledger, trackClass = "production") => {
  const pck = makePck({ ".godot/imported/sprite.png-aa.ctex": "art" }, version);
  return placeholderVerdict({ artifactPath: "g.pck", readFileFn: () => pck, ledger, trackClass });
};

test("a format 4 pack is judged on its own content: approved art passes, unknown art blocks", () => {
  const ledger = emptyLedger();
  const digest = createHash("md5").update("art").digest("hex");
  addStamp(ledger, { digest, provenance: "approved-original", stampedBy: "t" });
  for (const version of [3, 4]) {
    const v = packOf(version, ledger);
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.binding, "artifact");
    assert.equal(packOf(version, emptyLedger()).items[0].reason, "unknown-provenance");
  }
});

test("a pack format newer than the harness reads is NOT CHECKED: never passed, Godot not refused", () => {
  const v = packOf(5, emptyLedger());
  assert.equal(v.ok, false);
  assert.equal(v.notChecked, true);
  assert.equal(v.binding, "unreadable");
  assert.match(v.reason, /NOT CHECKED.*format version 5.*Godot version itself is fine/);
  const test = packOf(5, emptyLedger(), "internal");
  assert.equal(test.ok, true, "a test track is not blocked");
  assert.match(test.reason, /NOT CHECKED/);
  assert.doesNotMatch(test.reason, /passe[sd]/);
});

test("the release policy calls such a pack unverifiable, and still does not let it through", () => {
  const { ok, binding } = packOf(5, emptyLedger());
  const record = { placeholderGate: { ok, binding, evaluatedTrack: "production" } };
  const { missing } = evaluateReleasePolicy({ record, trackClass: "production", stage: "export" });
  const row = missing.find((m) => m.id === "placeholderGate");
  assert.equal(row.status, "unverifiable");
  assert.match(row.reason, /not checked/);
});

test("placeholderVerdict honours an injected manifest + ledger (pure path)", () => {
  const ledger = emptyLedger();
  addStamp(ledger, { digest: D1, provenance: "approved-original", stampedBy: "jen" });
  const v = placeholderVerdict({
    manifest: artifactManifest([{ ...CTEX, md5: D1 }]),
    ledger,
    trackClass: "production",
  });
  assert.equal(v.ok, true, v.reason);
});
