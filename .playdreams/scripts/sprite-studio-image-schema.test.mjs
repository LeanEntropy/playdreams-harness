import assert from "node:assert/strict";
import { test } from "node:test";
import { DISPLAY_NAME_MAX as NAMING_DISPLAY_NAME_MAX } from "./sprite-studio-image-naming.mjs";
import {
  DISPLAY_NAME_MAX,
  MAX_TAGS,
  newImageRecord,
  normalizeTags,
} from "./sprite-studio-image-schema.mjs";

const BASE = {
  imageId: "i-012",
  slug: "goblin-scout",
  sha256: "a".repeat(64),
  w: 1024,
  h: 1024,
  displayName: "Goblin Scout, side view",
  source: "generated",
  billing: { status: "charged", usd: 0.042, basis: "measured" },
  now: "2026-09-10T10:00:00.000Z",
};

test("a new record carries the frozen halves, the mutable halves and deleting:false", () => {
  const r = newImageRecord(BASE);
  assert.equal(r.imageId, "i-012");
  assert.equal(r.rev, 1);
  assert.equal(r.slug, "goblin-scout");
  assert.equal(r.file, "images/i-012-goblin-scout.png");
  assert.deepEqual(r.tags, []);
  assert.equal(r.deleting, false);
  assert.equal(r.createdAt, r.updatedAt);
});

test("tags are validated, deduplicated and SORTED, so equality and search are stable", () => {
  assert.deepEqual(normalizeTags(["side-view", "goblin", "goblin"]), ["goblin", "side-view"]);
  assert.deepEqual(normalizeTags(undefined), []);
  for (const bad of ["goblin", ["Goblin"], ["-lead"], ["x".repeat(33)], [""], [7]])
    assert.throws(
      () => normalizeTags(bad),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(bad)} must be refused`,
    );
  // The CAP counts what ARRIVED, before deduplication: thirteen tags is a client working from a
  // contract this store does not implement, whether or not they collapse to one.
  assert.throws(
    () => normalizeTags(Array.from({ length: 13 }, () => "same")),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal(MAX_TAGS, 12);
  assert.equal(normalizeTags(Array.from({ length: 12 }, (_, i) => `t${i}`)).length, 12);
});

test("an image whose description folded to nothing is NAMED BY ITS ID, never left empty", () => {
  const r = newImageRecord({ ...BASE, slug: "", displayName: "" });
  assert.equal(r.displayName, "i-012");
  assert.equal(r.file, "images/i-012.png");
});

test("the record refuses a shape it cannot describe", () => {
  for (const over of [{ source: "borrowed" }, { w: 0 }, { h: -1 }, { sha256: "nope" }])
    assert.throws(
      () => newImageRecord({ ...BASE, ...over }),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(over)} must be refused`,
    );
  for (const over of [{ imageId: "i-12" }, { slug: "../x" }])
    assert.throws(
      () => newImageRecord({ ...BASE, ...over }),
      (e) => e.code === "BAD_ID",
      `${JSON.stringify(over)} must be refused`,
    );
});

// --- added by this task, beyond the brief -------------------------------------------------

test("the displayName cap is the naming module's, not a second copy of 120", () => {
  assert.equal(DISPLAY_NAME_MAX, NAMING_DISPLAY_NAME_MAX);
  assert.throws(
    () => newImageRecord({ ...BASE, displayName: "x".repeat(DISPLAY_NAME_MAX + 1) }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal(
    newImageRecord({ ...BASE, displayName: "x".repeat(DISPLAY_NAME_MAX) }).displayName.length,
    DISPLAY_NAME_MAX,
  );
});

test("a displayName that is not a string is REFUSED, not silently replaced by the id", () => {
  // Blank/absent means "no description" and falls back to the id. A number, an object or an
  // array is a client sending a shape this store does not accept, and swallowing it would
  // store `i-012` as though someone had named it that.
  for (const bad of [42, {}, ["a"], true])
    assert.throws(
      () => newImageRecord({ ...BASE, displayName: bad }),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(bad)} must be refused`,
    );
  for (const blank of [undefined, null, "", "   "])
    assert.equal(newImageRecord({ ...BASE, displayName: blank }).displayName, "i-012");
});

test("w and h refuse a non-integer, and the sha digest refuses upper-case hex", () => {
  for (const over of [{ w: 1.5 }, { h: Number.NaN }, { w: "1024" }, { sha256: "A".repeat(64) }])
    assert.throws(
      () => newImageRecord({ ...BASE, ...over }),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(over)} must be refused`,
    );
});

test("identity is asserted BEFORE the descriptive fields, so a bad id reports BAD_ID", () => {
  // A record that is wrong in two ways reports the identity error. Which error surfaces is a
  // contract: BAD_ID and BAD_FIELD map to different responses, and "the id is unusable" is
  // the finding that matters when both are true.
  assert.throws(
    () => newImageRecord({ ...BASE, imageId: "i-12", w: 0 }),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => newImageRecord({ ...BASE, slug: "../x", sha256: "nope", source: "borrowed" }),
    (e) => e.code === "BAD_ID",
  );
});

// --- fix round 1 ---------------------------------------------------------------------------

test("a record with no timestamp is REFUSED, not written with an absent createdAt", () => {
  // The other half of the gap disclosed in round 1: an omitted `now` produced a record whose
  // createdAt and updatedAt were undefined and which JSON.stringify would drop entirely.
  // Malformed-and-stored is strictly worse than rejected.
  for (const bad of [
    undefined,
    null,
    "",
    "   ",
    0,
    1757500800000,
    new Date(),
    "yesterday",
    "2026-09-10",
  ])
    assert.throws(
      () => newImageRecord({ ...BASE, now: bad }),
      (e) => e.code === "BAD_FIELD",
      `now=${JSON.stringify(bad)} must be refused`,
    );
  // The exact shape every caller in the subsystem already produces: new Date().toISOString().
  const iso = new Date().toISOString();
  const r = newImageRecord({ ...BASE, now: iso });
  assert.equal(r.createdAt, iso);
  assert.equal(r.updatedAt, iso);
  assert.doesNotThrow(() => newImageRecord({ ...BASE, now: "2026-09-10T10:00:00Z" }));
});

test("billing and generation must be shaped, because an unaccountable record is unauditable", () => {
  // billing is what ties an image to the ledger operation that paid for it. A record that
  // reached disk with billing undefined would be spend nobody can reconcile.
  for (const bad of [undefined, null, "charged", 0.042, ["charged"]])
    assert.throws(
      () => newImageRecord({ ...BASE, billing: bad }),
      (e) => e.code === "BAD_FIELD",
      `billing=${JSON.stringify(bad)} must be refused`,
    );
  // generation is null for an upload and an object for a generation — never anything else.
  assert.equal(newImageRecord({ ...BASE, source: "uploaded", generation: null }).generation, null);
  assert.equal(newImageRecord({ ...BASE }).generation, null);
  for (const bad of ["gpt-image-1", 7, ["a"]])
    assert.throws(
      () => newImageRecord({ ...BASE, generation: bad }),
      (e) => e.code === "BAD_FIELD",
      `generation=${JSON.stringify(bad)} must be refused`,
    );
  assert.deepEqual(newImageRecord({ ...BASE, generation: { backend: "x" } }).generation, {
    backend: "x",
  });
});

// --- fix round 2 ---------------------------------------------------------------------------

const cp2 = (...codes) => String.fromCharCode(...codes);
const CONTROLISH = (c) => {
  const n = c.codePointAt(0);
  return n <= 0x1f || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
};
const FORMATISH = /[\p{Cf}\p{Cs}]/u;

test("a CALLER-SUPPLIED displayName is stripped by the same rule as a derived one", () => {
  // The derived path (describeSource -> displayNameFrom) was closed in round 1. This is the
  // door a client actually uses; Task 38 makes the field wire-patchable and Task 36 builds a
  // Content-Disposition from it. Both paths now converge on one rule in one place.
  assert.equal(
    newImageRecord({ ...BASE, displayName: `Goblin${cp2(0x0d, 0x0a)}X-Injected: 1` }).displayName,
    "GoblinX-Injected: 1",
  );
  assert.equal(newImageRecord({ ...BASE, displayName: `a${cp2(0x00)}b` }).displayName, "ab");
  assert.equal(
    newImageRecord({ ...BASE, displayName: `${cp2(0x202e)}Goblin` }).displayName,
    "Goblin",
  );
  assert.equal(newImageRecord({ ...BASE, displayName: `a${cp2(0xd800)}b` }).displayName, "ab");
  // A name that is ONLY unsafe characters says nothing, so it becomes the id — the same answer
  // the blank case already had, not a stored empty string.
  assert.equal(
    newImageRecord({ ...BASE, displayName: cp2(0x0d, 0x0a, 0x00) }).displayName,
    "i-012",
  );
  assert.equal(newImageRecord({ ...BASE, displayName: cp2(0x202a, 0x202c) }).displayName, "i-012");
  // Legitimate text is untouched, quotes and semicolons included.
  const kept = 'He said "hi"; café — 50%';
  assert.equal(newImageRecord({ ...BASE, displayName: kept }).displayName, kept);
});

test("an exhaustive codepoint sweep leaves no unsafe character in a stored displayName", () => {
  // The equivalent of the sweep already run on the derived path, through the caller door.
  let leaks = 0;
  let seen = 0;
  for (let n = 0; n <= 0x10ffff; n++) {
    if (n >= 0xd800 && n <= 0xdfff) continue; // handled by the lone-surrogate case above
    const ch = String.fromCodePoint(n);
    const stored = newImageRecord({ ...BASE, displayName: `a${ch}b` }).displayName;
    seen++;
    if ([...stored].some(CONTROLISH) || FORMATISH.test(stored)) leaks++;
  }
  assert.equal(leaks, 0, `${leaks} unsafe characters survived out of ${seen} codepoints`);
  assert.ok(seen > 1_000_000, `expected the full range, swept ${seen}`);
});

test("an over-length displayName is still REFUSED, never silently truncated", () => {
  assert.throws(
    () => newImageRecord({ ...BASE, displayName: "x".repeat(121) }),
    (e) => e.code === "BAD_FIELD",
  );
  // Stripping happens first, so a 121-character value that is 120 after stripping is legal.
  const withControl = `${"x".repeat(120)}${cp2(0x00)}`;
  assert.equal(newImageRecord({ ...BASE, displayName: withControl }).displayName.length, 120);
});

test("a calendar date that does not exist is refused, not rolled over", () => {
  for (const bad of [
    "2026-02-30T10:00:00Z",
    "2026-09-31T10:00:00Z",
    "2026-02-29T10:00:00Z",
    "2026-04-31T00:00:00.000Z",
  ])
    assert.throws(
      () => newImageRecord({ ...BASE, now: bad }),
      (e) => e.code === "BAD_FIELD",
      `${bad} must not roll over into a different day`,
    );
  // A real leap day is fine.
  assert.doesNotThrow(() => newImageRecord({ ...BASE, now: "2028-02-29T10:00:00Z" }));
});

test("the not-a-real-instant branch is reachable on its own", () => {
  // Shapes the regex ACCEPTS but Date.parse refuses outright — this is what pins the
  // Number.isNaN half of the check rather than leaving it shadowed by the round-trip.
  for (const bad of ["2026-13-01T10:00:00Z", "2026-00-10T10:00:00Z", "0000-00-00T00:00:00Z"]) {
    assert.match(bad, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/);
    assert.equal(Number.isNaN(Date.parse(bad)), true, `${bad} must be unparseable`);
    assert.throws(
      () => newImageRecord({ ...BASE, now: bad }),
      (e) => e.code === "BAD_FIELD",
      `${bad} must be refused as a StoreError, never a RangeError`,
    );
  }
});
