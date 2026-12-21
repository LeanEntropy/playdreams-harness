// .playdreams/scripts/companion-router-store.test.mjs
//
// The store half of the router deny list: the Sprite Studio store is not a route but a
// directory of ordinary files, and companion-serve would serve it. Split from
// companion-router-private.test.mjs because the Windows spelling surface (8.3 aliases) is
// most of the case load and none of it is about route prefixes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrivatePath } from "./companion-router.mjs";
import { safePath } from "./companion-serve.mjs";
import { COMPANION_DIR } from "./paths.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

// The reason this task exists. companion-serve's static handler serves ANY ordinary file
// below the repository root; the store is a directory below that root and holds the session
// token, every reference PNG and the ledger. Without this rule the whole auth system Tasks
// 16-25 built is readable over the public tunnel as plain files, no token required.
test("the Sprite Studio store is denied — companion-serve would otherwise serve it", () => {
  const token = `/${STORE_REL}/session-token`;
  // Prove the hole is real rather than asserting it: safePath happily resolves the token.
  assert.ok(safePath(process.cwd(), token), "companion-serve safePath admits the store token");
  for (const url of [
    token,
    `/${STORE_REL}`,
    `/${STORE_REL}/library.json`,
    `/${STORE_REL}/goblin/references/r0001.png`,
    `/docs/../${STORE_REL}/session-token`,
    "/.playdreams/var/jen/sprite%2Dstudio/session-token",
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// The counterweight to the rule above: the store PARENT and its SIBLING are served on
// purpose. A blanket "deny every dot segment" would have been simpler and would have taken
// the entire Companion offline, since COMPANION_DIR is itself under `.playdreams/var`.
test("the Companion own dot-directory and Jen art dir are still proxied", () => {
  for (const url of [
    `/${COMPANION_DIR}/index.html`,
    `/${COMPANION_DIR}/art-round-1.html`,
    "/.playdreams/var/jen/art-direction.json",
    "/.playdreams/var/jen/sprite-studios-elsewhere/x.png",
  ])
    assert.equal(isPrivatePath(url), false, url);
});

// Windows generates an 8.3 short alias for every path component that is not already a valid
// 8.3 name, and the alias opens the same directory. TWO of the store's four components carry
// one in this tree — `.playdreams` -> `PLAYDR~1` and `sprite-studio` -> `SPRITE~1` — and
// EITHER ONE ALONE reaches the session token, so a rule that only aliased the last segment
// would still be bypassable.
test("8.3 short-name aliases of every store segment are denied", () => {
  for (const url of [
    "/.playdreams/var/jen/SPRITE~1/session-token",
    "/.playdreams/var/jen/sprite~1/session-token",
    "/PLAYDR~1/var/jen/sprite-studio/session-token",
    "/PLAYDR~1/var/jen/SPRITE~1/session-token",
    "/PLAYDR~1/VAR/JEN/SPRITE~1/session-token",
    "/.playdreams/var/jen/SPRITE~2/library.json", // a later collision counter
    "/.playdreams/var/jen/SP1A2B~1/session-token", // the hash form, once names clash
    "/PLAYDR~1.ABC/var/jen/sprite-studio/session-token", // an alias carrying an extension
    "/.playdreams/var/jen/SPRITE~1.OLD/session-token",
    "/PLAYDR~1/var/jen/sprite-studio/goblin/references/r0001.png",
    "/docs/../PLAYDR~1/var/jen/SPRITE~1/session-token",
    "/%50LAYDR~1/var/jen/SPRITE~1/session-token", // encoded, then aliased
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// The counterweight to the rule above, and the reason it is positional rather than a blanket
// `~N` deny: `backup~1.png` matches the 8.3 shape exactly and is nobody's alias. A blanket
// rule would 404 ordinary Companion files.
test("a long name that merely contains a tilde is still proxied", () => {
  for (const url of [
    // These four ARE exactly 8.3-shaped. They are proxied only because the rule is
    // positional: none of them has a store segment (or its alias) at position 0, so
    // underStore never reaches them. Make the rule blanket and every one of them 404s.
    "/art/BACKUP~1.PNG",
    "/art/backup~1.png",
    "/docs/companion/NOTES~1.HTM",
    `/${COMPANION_DIR}/ROUND~1.HTM`,
    // These are not 8.3 shapes at all, and must not be denied by a sloppier pattern.
    "/art/my~1file.png",
    "/.playdreams/var/jen/SPRITE~1x/session-token", // trailing char after the counter
    "/.playdreams/var/jen/toolongprefix~1/x", // more than 6 chars before the tilde
    "/.playdreams/var/jen/sprite~/session-token", // no counter digits
  ])
    assert.equal(isPrivatePath(url), false, url);
});

// THE THIRD SPELLING. `sprite-studio::$INDEX_ALLOCATION` opens the directory
// `sprite-studio`: NTFS treats everything from the colon as a stream name and discards it
// when resolving. It reaches the token at every store position, composes with the 8.3 alias,
// and survives URL-encoding and case folding — all six variants below were live bypasses.
// The rule that closes them canonicalises the segment instead of matching a third pattern,
// which is also why the trailing dot and space cases below are covered by the same line.
test("NTFS stream-name and trailing dot/space spellings of the store are denied", () => {
  for (const url of [
    "/.playdreams/var/jen/sprite-studio::$INDEX_ALLOCATION/session-token",
    "/.playdreams::$INDEX_ALLOCATION/var/jen/sprite-studio/session-token",
    "/.playdreams::$INDEX_ALLOCATION/var/jen/sprite-studio::$INDEX_ALLOCATION/session-token",
    "/.playdreams/var/jen/sprite-studio::$DATA/session-token",
    "/.playdreams/var/jen/sprite-studio:stream/session-token",
    "/PLAYDR~1/var/jen/SPRITE~1::$INDEX_ALLOCATION/session-token", // alias + stream
    "/playdr~1/VAR/jen/sprite~1::$index_allocation/session-token", // mixed case
    "/.playdreams/var/jen/sprite-studio%3A%3A$INDEX_ALLOCATION/session-token", // encoded
    "/.playdreams/var/jen/sprite-studio%253A%253A$DATA/session-token", // double-encoded
    "/.playdreams/var/jen/sprite-studio./session-token", // trailing dot
    "/.playdreams/var/jen/sprite-studio /session-token", // trailing space
    "/.playdreams./var/jen/sprite-studio./session-token", // both segments
    "/.playdreams/var/jen/sprite-studio.. ./session-token", // mixed run of dots and spaces
    "/PLAYDR~1./var/jen/SPRITE~1 /session-token", // alias + trailing punctuation
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// The canonicalisation must not be blanket either. A colon is illegal in a Windows filename
// but legal on POSIX, and either way these are ordinary Companion paths: nothing about them
// sits at a store position, so underStore never canonicalises them. Verified out-of-band to
// still resolve through safePath and be served, not merely to be allowed by the router.
test("a legitimate colon-bearing path is still proxied", () => {
  for (const url of [
    "/art/photo:2026.png",
    "/docs/companion/notes:draft.html",
    `/${COMPANION_DIR}/round:1.html`,
    "/art/trailing.dots.../file.png",
    "/.playdreams/var/jen/art-direction.json:backup",
    // A DEEPER segment that looks drive-qualified is an ordinary name, not a designator:
    // `resolve(root, "a/C:b")` keeps `C:b` literal (measured), so only position 0 can
    // re-anchor. Applying the drive rule to every segment would 404 these for nothing.
    "/art/a:b.png",
    "/docs/companion/x:1.html",
    `/${COMPANION_DIR}/c:2.html`,
  ])
    assert.equal(isPrivatePath(url), false, url);
});

// THE FOURTH SPELLING, and the one that broke underStore's stated assumption rather than
// slipping past its comparison. `safePath` does `resolve(root, rel)`, and on win32 a
// drive-qualified `rel` WINS: `C:.playdreams/...` is drive-RELATIVE, resolves against that
// drive's current directory, and — because the root sits on the same drive — lands back
// inside the root, so containment passes and the file is served. The store segments are
// still at positions 0..n-1 of the RESOLVED path; they are just no longer at those positions
// of the REQUESTED one, which is what the positional matcher was reading.
test("a drive-qualified first segment is denied", () => {
  for (const url of [
    "/C:.playdreams/var/jen/sprite-studio/session-token",
    "/c:.playdreams/var/jen/sprite-studio/session-token",
    "/C:.playdreams/var/jen/SPRITE~1/session-token", // + 8.3
    "/C:PLAYDR~1/var/jen/sprite-studio/session-token", // + 8.3 at the drive segment
    "/C:.playdreams/var/jen/sprite-studio::$INDEX_ALLOCATION/session-token", // + stream
    "/C%3A.playdreams/var/jen/sprite-studio/session-token", // %3A-encoded
    "/C%253A.playdreams/var/jen/sprite-studio/session-token", // double-encoded
    "/C%3APLAYDR~1/var/jen/SPRITE~1::$INDEX_ALLOCATION/session-token", // all three composed
    "//C:.playdreams/var/jen/sprite-studio/session-token",
    "/./C:.playdreams/var/jen/sprite-studio/session-token",
    "/docs/../C:.playdreams/var/jen/sprite-studio/session-token",
    "/Z:anything/at/all",
    // Drive-ABSOLUTE, spelling out the real location of the store. This one needs no
    // re-anchoring trick at all: resolve() returns the path verbatim and it IS under root.
    `/C:/projects/studio/playdreams/playdreams-harness/.worktrees/sprite-studio/${STORE_REL}/session-token`,
    // The case the round-2 counterweight asserted was "still proxied". It was — and that was
    // the blind spot: asking whether a drive letter is automatically private, without ever
    // asking whether a drive letter can REACH something that is. It is denied now, which is
    // the correct answer for a target that is not a relative path.
    "/C:/windows/win.ini",
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// Side two of the fix. The router must not be the only thing standing between a re-anchoring
// target and the filesystem: `safePath` backs the Companion's ENTIRE static surface, and a
// target carrying its own root designator was never a relative path to begin with.
test("safePath refuses a target that carries its own root designator", () => {
  const root = process.cwd();
  for (const url of [
    "/C:.playdreams/var/jen/sprite-studio/session-token",
    `/C:${STORE_REL}`,
    "/C:/windows/win.ini",
    "/C%3A.playdreams/var/jen/sprite-studio/session-token",
    "/\\\\server\\share\\x", // UNC
  ])
    assert.equal(safePath(root, url), null, url);
  // ...and it still resolves ordinary relative targets, including the pre-existing cases.
  assert.ok(safePath(root, "/docs/companion/index.html"));
  assert.ok(safePath(root, "/art/hero.png"));
  assert.equal(safePath(root, "/../../etc/passwd"), null);
});
