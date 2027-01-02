import assert from "node:assert/strict";
import { test } from "node:test";
import * as ids from "./sprite-studio-ids.mjs";
import { assertImageId, assertSlug, isImageId } from "./sprite-studio-ids.mjs";
import { displayNameFrom, imageLeaf, slugFrom } from "./sprite-studio-image-naming.mjs";

test("the slug source is label, then prompt, then assetType — and nothing is invented", () => {
  assert.equal(
    slugFrom({ label: "Goblin Scout, side view", prompt: "x" }),
    "goblin-scout-side-view",
  );
  assert.equal(slugFrom({ label: "   ", prompt: "A squat green goblin" }), "a-squat-green-goblin");
  assert.equal(slugFrom({ assetType: "character" }), "character");
  assert.equal(slugFrom({}), "");
  // A description that folds to nothing yields a BARE id, never transliterated guesswork.
  assert.equal(slugFrom({ label: "\u5996\u7cbe\u306e\u65a5\u5019" }), "");
  assert.equal(
    imageLeaf("i-012", slugFrom({ label: "\u5996\u7cbe\u306e\u65a5\u5019" })),
    "i-012.png",
  );
});

test("the output alphabet is an allowlist, so every hostile class collapses into it", () => {
  const hostile = [
    ["../../etc/passwd", "etc-passwd"],
    // NOTE: a stripped character is REMOVED, not turned into a separator — describeSource
    // takes it out before the fold sees it. The output alphabet is unchanged either way.
    ["a\u0000b", "ab"],
    ["\u202Egnp.exe", "gnp-exe"],
    ["\u0421yrillic \u0430pple", "yrillic-pple"],
    ["caf\u00e9", "cafe"],
    ["  trailing dot.  ", "trailing-dot"],
    ["C:\u005CWindows\u005CSystem32", "c-windows-system32"],
  ];
  for (const [input, expected] of hostile) assert.equal(slugFrom({ label: input }), expected);
});

test("the slug is capped at 48 characters and never ends in a hyphen", () => {
  const slug = slugFrom({ label: "ab ".repeat(40) });
  assert.ok(slug.length <= 48, `expected <= 48, got ${slug.length}`);
  assert.doesNotMatch(slug, /-$/);
  assert.equal(assertSlug(slug), slug);
});

test("a reserved device name is refused as a slug even though the leaf could never equal one", () => {
  assert.throws(
    () => assertSlug("con"),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => assertSlug("-leading"),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => assertSlug("Upper"),
    (e) => e.code === "BAD_ID",
  );
});

test("an image id is CANONICAL: i-12 and i-0012 are not spellings of i-012", () => {
  assert.equal(isImageId("i-012"), true);
  assert.equal(isImageId("i-1024"), true);
  for (const near of ["i-12", "i-0012", "i-000", "I-012", "r-012", "i-012a", "i-", "012"])
    assert.equal(isImageId(near), false, `${near} must not read as an image id`);
  assert.throws(
    () => assertImageId("i-12"),
    (e) => e.code === "BAD_ID",
  );
});

test("the leaf puts the id first, so two identical descriptions never collide", () => {
  assert.equal(imageLeaf("i-011", "goblin"), "i-011-goblin.png");
  assert.equal(imageLeaf("i-012", "goblin"), "i-012-goblin.png");
  assert.equal(imageLeaf("i-012", ""), "i-012.png");
  assert.throws(
    () => imageLeaf("i-012", "../evil"),
    (e) => e.code === "BAD_ID",
  );
});

test("displayName follows the same source order and caps at 120", () => {
  assert.equal(displayNameFrom({ label: "Goblin Scout, side view" }), "Goblin Scout, side view");
  assert.equal(displayNameFrom({ prompt: "p".repeat(400) }).length, 120);
  // A LABEL is the only source describeSource does not already head-truncate, so it is the
  // one that proves displayNameFrom's own cap rather than the prompt head's.
  assert.equal(displayNameFrom({ label: "L".repeat(400) }).length, 120);
  assert.equal(displayNameFrom({}), "");
});

// --- added by this task, beyond the brief -------------------------------------------------

test("a null or absent source is a description of nothing, not a crash", () => {
  // slugFrom/displayNameFrom are called with whatever a request body carried. `null` is a
  // JSON value a client can send; it must fold to "" like every other empty description
  // rather than raising a TypeError that no error-code boundary would classify.
  assert.equal(slugFrom(null), "");
  assert.equal(slugFrom(undefined), "");
  assert.equal(displayNameFrom(null), "");
  assert.equal(displayNameFrom(undefined), "");
});

test("a non-string label, prompt or assetType is ignored rather than stringified", () => {
  // "[object Object]" is a description nobody wrote. Falling through to the next source is
  // the same posture as an empty one.
  assert.equal(
    slugFrom({ label: { toString: () => "evil" }, prompt: "fallback text" }),
    "fallback-text",
  );
  assert.equal(slugFrom({ label: 42 }), "");
  assert.equal(displayNameFrom({ prompt: ["a"], assetType: "prop" }), "prop");
});

test("a label that folds onto a reserved device name yields a BARE id, not a BAD_ID", () => {
  // BRIEF DEFECT. slugFrom asserts its own output, and assertSlug refuses a reserved name —
  // so "CON", "Aux" or "com1" as a label made image creation fail outright, and a slug that
  // somehow reached the store would make imageFile throw forever. These are ordinary words.
  for (const label of ["CON", "con", " Aux ", "prn", "NUL", "com1", "lpt9"]) {
    assert.equal(slugFrom({ label }), "", `${JSON.stringify(label)} must fold to the empty tail`);
    assert.equal(imageLeaf("i-012", slugFrom({ label })), "i-012.png");
  }
  // Only an EXACT match folds away — a reserved name is not a forbidden substring.
  assert.equal(slugFrom({ label: "con artist" }), "con-artist");
  assert.equal(slugFrom({ label: "falcon" }), "falcon");
  assert.equal(slugFrom({ label: "com10" }), "com10");
});

// --- fix round 1 ---------------------------------------------------------------------------

test("IMAGE_ID_RE is NOT exported: the only public canonical test is isImageId", () => {
  // The regex DISAGREES with isImageId on i-0012, i-000 and i-0000. While it had no non-test
  // consumer that was a naming problem; a later task in this arc (the media route) is about
  // to become a consumer, and Tasks 16
  // and 24 both shipped the same defect: an exported vocabulary that looked authoritative
  // getting consumed instead of the real gate. Deleting the keyword is the fix.
  assert.equal(ids.IMAGE_ID_RE, undefined, "IMAGE_ID_RE must not be part of the module surface");
  assert.equal(typeof ids.isImageId, "function");
  assert.equal(typeof ids.assertImageId, "function");
  for (const near of ["i-0012", "i-000", "i-0000"]) assert.equal(ids.isImageId(near), false);
});

const cp = (...codes) => String.fromCharCode(...codes);
const CR = 0x0d;
const LF = 0x0a;
const NUL = 0x00;
const DEL = 0x7f;
const C1 = 0x9f;
const LINE_SEP = 0x2028;
const PARA_SEP = 0x2029;
const RLO = 0x202e;
const LRM = 0x200e;
const RLM = 0x200f;
const BOM = 0xfeff;
const LRE = 0x202a;
const PDF = 0x202c;
const LONE_HIGH_SURROGATE = 0xd800;
const isControlish = (c) => {
  const n = c.codePointAt(0);
  return n <= 0x1f || (n >= 0x7f && n <= 0x9f) || n === LINE_SEP || n === PARA_SEP;
};

test("describeSource strips every control and format character, so no name carries CR/LF/NUL", () => {
  // displayName is the vocabulary Task 36 feeds into Content-Disposition. A header-injection
  // sink one task downstream is closed HERE, where the vocabulary is defined, not left for a
  // different agent reading a different brief to remember.
  const injected = `name${cp(CR, LF)}Content-Length: 0`;
  assert.equal(displayNameFrom({ label: injected }), "nameContent-Length: 0");
  assert.equal(displayNameFrom({ label: `a${cp(NUL)}b` }), "ab");
  assert.equal(displayNameFrom({ label: `a${cp(DEL)}b${cp(C1)}c` }), "abc");
  assert.equal(displayNameFrom({ label: `a${cp(LINE_SEP)}b${cp(PARA_SEP)}c` }), "abc");
  assert.equal(displayNameFrom({ label: `${cp(RLO)}gnp.exe` }), "gnp.exe");
  assert.equal(displayNameFrom({ label: `a${cp(LRM)}b${cp(RLM)}c${cp(BOM)}d` }), "abcd");
  // A description made ONLY of control characters is a description of nothing: it falls
  // through to the next source rather than becoming an empty-but-present name.
  assert.equal(displayNameFrom({ label: cp(CR, LF, NUL), prompt: "real prompt" }), "real prompt");
  assert.equal(displayNameFrom({ label: cp(LRE, PDF) }), "");
  // A lone surrogate is a control-class code point too, and it cannot reach a stored name.
  assert.equal(displayNameFrom({ label: `a${cp(LONE_HIGH_SURROGATE)}b` }), "ab");
  // Stripping is invisible to the slug, whose allowlist already ate all of these.
  assert.equal(slugFrom({ label: injected }), "namecontent-length-0");
});

test("a header-bound name can still contain quotes, semicolons and non-ASCII", () => {
  // Stated so a consumer does not mistake "no control characters" for "safe to interpolate".
  // Quotes and semicolons are legitimate text and are NOT stripped; RFC 6266 encoding is still
  // the consumer's job. What the vocabulary guarantees is narrower and exact: no value can
  // contain a character that terminates a header line or a C string.
  const n = displayNameFrom({ label: 'He said "hi"; caf\u00e9 \u2014 50%; a=b' });
  assert.equal(n, 'He said "hi"; caf\u00e9 \u2014 50%; a=b');
  assert.ok(
    [...n].every((c) => !isControlish(c)),
    "no control character may survive",
  );
});

test("truncation never splits a surrogate pair", () => {
  const emoji = "\u{1F5E1}";
  const name = displayNameFrom({ label: "a".repeat(119) + emoji });
  assert.ok(name.length <= 120, `expected <= 120, got ${name.length}`);
  assert.doesNotMatch(name, /[\uD800-\uDBFF]$/, "a lone high surrogate must never be left behind");
  assert.equal(name, "a".repeat(119));
  // The same cut inside describeSource's prompt head.
  const viaPrompt = displayNameFrom({ prompt: `${"b".repeat(119)}${emoji}tail` });
  assert.doesNotMatch(viaPrompt, /[\uD800-\uDBFF]$/);
  assert.equal(viaPrompt, "b".repeat(119));
  // A pair that fits is kept whole.
  assert.equal(displayNameFrom({ label: "a".repeat(118) + emoji }), "a".repeat(118) + emoji);
});
