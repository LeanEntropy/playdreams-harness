import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importFingerprintOf } from "./asset-manifest.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  declarationsOf,
  declareNoExternalArt,
  declareSlots,
  planStamp,
  readAuthorization,
  verifyLedgerChain,
} from "./placeholder-attest.mjs";
import {
  addStamp,
  adoptFromManifest,
  emptyLedger,
  latestApprovedForSource,
  ledgerPathFor,
  lookupDigest,
  lookupSourceMd5,
  readLedger,
  stampsForSource,
  writeLedger,
} from "./placeholder-ledger.mjs";

const md5hex = (b) => createHash("md5").update(b).digest("hex");
const FIXED = () => new Date("2026-07-31T00:00:00.000Z");
const D1 = "a".repeat(32);
const D2 = "b".repeat(32);

test("addStamp validates digest shape, provenance enum, and attributability", () => {
  const led = emptyLedger();
  assert.throws(
    () => addStamp(led, { digest: "nope", provenance: "greybox", stampedBy: "jen" }),
    /32 lowercase hex/,
  );
  assert.throws(
    () => addStamp(led, { digest: D1, provenance: "final", stampedBy: "jen" }),
    /provenance/,
  );
  assert.throws(() => addStamp(led, { digest: D1, provenance: "greybox" }), /stampedBy/);
  const e = addStamp(
    led,
    { digest: D1, provenance: "greybox", sourcePath: "res://art/s.png", stampedBy: "jen" },
    { now: FIXED },
  );
  assert.equal(e.stampedAt, "2026-07-31T00:00:00.000Z");
  assert.equal(led.entries.length, 1);
});

test("lookups are append-only last-wins; approved-for-source finds the prior approval", () => {
  const led = emptyLedger();
  addStamp(led, {
    digest: D1,
    provenance: "greybox",
    sourcePath: "res://art/s.png",
    stampedBy: "jen",
  });
  addStamp(led, {
    digest: D1,
    provenance: "approved-original",
    sourcePath: "res://art/s.png",
    sourceMd5: D2,
    stampedBy: "jen",
  });
  assert.equal(lookupDigest(led, D1).provenance, "approved-original", "later stamp wins");
  assert.equal(lookupDigest(led, D2), null);
  assert.equal(lookupSourceMd5(led, D2).digest, D1);
  assert.equal(latestApprovedForSource(led, "res://art/s.png").digest, D1);
  assert.equal(latestApprovedForSource(led, "res://art/other.png"), null);
});

test("write/read round-trip is atomic-shaped; a malformed ledger THROWS (never reads as empty)", () => {
  const root = makeTempDir("ph-ledger-");
  try {
    assert.deepEqual(readLedger(root), emptyLedger(), "missing ledger reads as a fresh one");
    const led = emptyLedger();
    addStamp(led, { digest: D1, provenance: "greybox", stampedBy: "jen" });
    writeLedger(root, led);
    assert.equal(readLedger(root).entries.length, 1);
    writeFileSync(ledgerPathFor(root), '{"version":1}');
    assert.throws(() => readLedger(root), /malformed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stampsForSource: one stamp per export target from .godot/imported, digests from the real bytes", () => {
  const root = makeTempDir("ph-sidecar-");
  try {
    const src = "res://art/sprite.png";
    const hash = md5hex(Buffer.from(src)); // Godot's derivative name hash IS md5(source path)
    const dir = join(root, ".godot", "imported");
    mkdirSync(dir, { recursive: true });
    const lossless = Buffer.from("CTEX-LOSSLESS");
    const s3tc = Buffer.from("CTEX-S3TC");
    writeFileSync(join(dir, `sprite.png-${hash}.ctex`), lossless);
    writeFileSync(join(dir, `sprite.png-${hash}.s3tc.ctex`), s3tc);
    writeFileSync(
      join(dir, `sprite.png-${hash}.md5`),
      `source_md5="${"c".repeat(32)}"\ndest_md5="${md5hex(lossless)}"\n`,
    );
    writeFileSync(join(dir, `other.png-${"0".repeat(32)}.ctex`), Buffer.from("OTHER"));
    // The on-disk .import sidecar sits next to the SOURCE and is fingerprinted into every stamp.
    const importText = '[remap]\n\nimporter="texture"\ncompress/mode=0\n';
    mkdirSync(join(root, "art"), { recursive: true });
    writeFileSync(join(root, "art", "sprite.png.import"), importText);
    const stamps = stampsForSource(root, "art/sprite.png"); // res:// prefix optional
    assert.equal(stamps[0].importFingerprint, importFingerprintOf(importText));
    assert.equal(stamps.length, 2, "one per export target, sidecars excluded");
    const byTarget = Object.fromEntries(stamps.map((s) => [s.target, s]));
    assert.equal(byTarget.ctex.digest, md5hex(lossless));
    assert.equal(byTarget["s3tc.ctex"].digest, md5hex(s3tc));
    assert.equal(byTarget.ctex.sourceMd5, "c".repeat(32));
    assert.equal(byTarget.ctex.sourcePath, src);
    assert.deepEqual(stampsForSource(root, "res://art/absent.png"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("adoptFromManifest stamps every ART digest as approved-original and skips non-art", () => {
  const led = emptyLedger();
  const manifest = {
    binding: "artifact",
    files: [
      { path: ".godot/imported/s.png-aa.ctex", md5: D1, sourcePath: "res://art/s.png" },
      { path: "scripts/main.gdc", md5: D2 },
    ],
  };
  const added = adoptFromManifest(led, manifest, {
    by: "alice",
    now: FIXED,
    authorizationDigest: "sha256:deadbeef",
  });
  assert.equal(added.length, 1, "only the art digest is adopted");
  const rec = lookupDigest(led, D1);
  assert.equal(rec.provenance, "approved-original");
  assert.equal(rec.stampedBy, "alice");
  assert.equal(rec.note, "adopt-current-as-approved");
  assert.equal(rec.authorizationDigest, "sha256:deadbeef", "the bulk adoption is never anonymous");
  assert.equal(lookupDigest(led, D2), null);
});

// ── NEGATIVE: a bare-digest approved-original stamp is the forged-approval bypass (finding #4) ──
test("planStamp REFUSES `stamp --digest <md5> --provenance approved-original` (forged approval)", () => {
  assert.throws(
    () => planStamp({ digest: D1, provenance: "approved-original", by: "anyone" }, {}),
    /requires --source/,
    "an approval minted for arbitrary bytes must not be reachable from the CLI",
  );
  // ...and it is still refused when a source is NAMED but no derivative resolves (no real evidence).
  assert.throws(
    () =>
      planStamp(
        { digest: D1, source: "res://art/s.png", provenance: "approved-original", by: "jen" },
        { gameRoot: "/nope", stampsFor: () => [] },
      ),
    /no imported derivatives/,
  );
});

test("planStamp still allows direct-digest stamps for the PROVISIONAL classes (they grant nothing)", () => {
  for (const p of ["greybox", "footage-extracted", "asset-bank-placeholder"]) {
    const [s] = planStamp({ digest: D1, provenance: p, by: "jen" }, {});
    assert.equal(s.provenance, p);
    assert.equal(s.sourcePath, null);
  }
  assert.throws(() => planStamp({ digest: D1, provenance: "greybox" }, {}), /--by/);
});

// ── NEGATIVE: ledger integrity — an edited record must not read as an approval (finding #4) ─────
test("addStamp chains every entry; editing an earlier entry BREAKS the chain", () => {
  const led = emptyLedger();
  addStamp(led, { digest: D1, provenance: "greybox", stampedBy: "jen" }, { now: FIXED });
  addStamp(led, { digest: D2, provenance: "greybox", stampedBy: "jen" }, { now: FIXED });
  assert.equal(led.entries[0].prevEntryHash, null, "the first entry anchors the chain");
  assert.match(led.entries[1].prevEntryHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(verifyLedgerChain(led).status, "ok");

  const forged = structuredClone(led);
  forged.entries[0].provenance = "approved-original"; // the forgery the review describes
  const v = verifyLedgerChain(forged);
  assert.equal(v.status, "broken");
  assert.equal(v.index, 1, "the link AFTER the edited entry is the one that fails");
});

test("writeLedger seals the tail: editing the LAST entry breaks the chain too", () => {
  const root = makeTempDir("ph-head-");
  try {
    const led = emptyLedger();
    addStamp(led, { digest: D1, provenance: "greybox", stampedBy: "jen" }, { now: FIXED });
    writeLedger(root, led);
    const back = readLedger(root);
    assert.equal(verifyLedgerChain(back).status, "ok");
    back.entries[0].provenance = "approved-original";
    assert.equal(verifyLedgerChain(back).status, "broken", "head no longer matches the last entry");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("entries written before the chain existed report as legacy-unchained, never as ok", () => {
  const led = { version: 1, entries: [{ digest: D1, provenance: "approved-original" }] };
  const v = verifyLedgerChain(led);
  assert.equal(v.status, "legacy-unchained");
  assert.equal(v.legacyCount, 1);
  // A chained append AFTER legacy entries is fine (migration), but an UNCHAINED append after a
  // chained one is a broken chain — that is how a hand-inserted approval reads.
  addStamp(led, { digest: D2, provenance: "greybox", stampedBy: "jen" }, { now: FIXED });
  assert.equal(verifyLedgerChain(led).status, "legacy-unchained");
  led.entries.push({ digest: "e".repeat(32), provenance: "approved-original", stampedBy: "x" });
  assert.equal(verifyLedgerChain(led).status, "broken");
});

// ── NEGATIVE: the dangerous migration needs a real authorization artifact (finding #4) ──────────
test("readAuthorization refuses a missing field or an authorization naming a DIFFERENT artifact", () => {
  const sha = "1".repeat(64);
  const good = JSON.stringify({ artifactSha256: sha, approver: "alice", reason: "legacy import" });
  const read = (text) => () => text;
  assert.throws(
    () => readAuthorization("a.json", { artifactSha256: "2".repeat(64), readFileFn: read(good) }),
    /DIFFERENT build/,
    "an authorization for another artifact must not adopt this one",
  );
  assert.throws(
    () =>
      readAuthorization("a.json", {
        readFileFn: read(JSON.stringify({ artifactSha256: sha, approver: "alice" })),
      }),
    /"reason"/,
  );
  assert.throws(() => readAuthorization("a.json", { readFileFn: read("nope") }), /valid JSON/);
  const auth = readAuthorization("a.json", {
    artifactSha256: `sha256:${sha}`,
    readFileFn: read(good),
  });
  assert.equal(auth.approver, "alice");
  assert.match(auth.digest, /^sha256:[0-9a-f]{64}$/);
});

// ── declarations are attributable, substantive, and chained ─────────────────────────────────────
test("declarations require attribution + a substantive reason and land as chained entries", () => {
  const led = emptyLedger();
  assert.throws(() => declareNoExternalArt(led, { reason: "why not", by: "alice" }), /--reason/);
  assert.throws(() => declareNoExternalArt(led, { reason: "a".repeat(20) }), /--by/);
  assert.throws(() => declareSlots(led, { slots: [], by: "alice" }), /at least one/);

  declareNoExternalArt(led, {
    reason: "fully procedural rendering, no packed textures",
    by: "alice",
    now: FIXED,
  });
  declareSlots(led, { slots: ["art/a.png", "res://art/b.png,art/a.png"], by: "alice", now: FIXED });
  assert.equal(verifyLedgerChain(led).status, "ok", "declarations are inside the chain");
  const d = declarationsOf(led);
  assert.equal(d.artDeclaration.noExternalArt, true);
  assert.equal(d.artDeclaration.by, "alice");
  assert.deepEqual(d.expectedSlots, ["res://art/a.png", "res://art/b.png"], "normalized + deduped");
  assert.deepEqual(d.issues, []);
});

test("a top-level declaration mirror with no chained entry behind it is REPORTED, never honoured", () => {
  const led = emptyLedger();
  led.artDeclaration = { noExternalArt: true, reason: "trust me", by: "nobody", at: "2026-01-01" };
  const d = declarationsOf(led);
  assert.equal(d.artDeclaration, null, "the unchained mirror grants nothing");
  assert.deepEqual(d.issues, ["artDeclaration"]);
});
