// .playdreams/scripts/companion-router-differential.test.mjs
//
// THE STRUCTURAL TEST. This subsystem has two normalisers: `normalizeTarget` normalises a
// request target to DECIDE whether it is private, and `path.resolve` normalises it to FETCH
// the bytes. Four of the five spellings that reached the Sprite Studio store were not clever
// tricks — they were points where those two computations DISAGREED, and a disagreement is a
// bypass by construction.
//
// The router cannot simply call `resolve`: it demuxes many projects and never learns any
// request's root, and `resolve` consumes segments OF THE ROOT when `..` underflows. So the
// guarantee it offers instead is totality — for every target it does not deny, the two agree
// for every root R:
//
//     resolve(R, relOf(T)) === resolve(R, normalizeTarget(T).join("/"))
//
// SCOPE, precisely: that is a WIN32-semantic claim, so this file resolves with `path.win32` on
// every host (the host's own `resolve` made it fail on Linux, where `..\\c` is one file name), and
// the "/posix/style/root" entry below is checked with win32 semantics too rather than exercising
// POSIX. The two do diverge, because `hasRootDesignator` uses `win32.parse` deliberately: a
// POSIX runner refuses targets POSIX would treat as ordinary names (`C:foo`, `\x`). That
// divergence is OVER-DENY only — more refused, never less — so it costs the ability to serve
// a file with one of those names and reaches nothing; a 19,208-target POSIX store-reach
// sweep found 0 bypasses. Stated narrowly on purpose: an invariant that overstates its own
// scope is what a future reader relies on and a future platform breaks.
//
// This test is that sentence, executed. A future change that makes the decider diverge from
// the fetcher — a new clamp, a dropped segment, a spelling folded on one side only — fails
// here rather than in a review.

import assert from "node:assert/strict";
import { win32 } from "node:path";
import { test } from "node:test";
import { hasRootDesignator, isPrivatePath, normalizeTarget } from "./companion-private-path.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

// Roots chosen to stress the underflow arithmetic: different depths, and one whose basename
// collides with a private prefix (this worktree's own name did exactly that and masked the
// finding in a first probe, by making underflow look like it was already denied).
const ROOTS = [
  "C:/a/b/c/mygame",
  "C:/mygame",
  "C:/",
  "C:/deep/nest/of/several/levels/proj",
  "C:/a/b/sprite-studio",
  // Rooted-form root. This is still resolved with win32 semantics, so it
  // varies the SHAPE of the root, not the platform — see the scope note in the header.
  "/posix/style/root",
];

const { resolve } = win32;
const relOf = (url) => decodeURIComponent(url.split("?")[0].split("#")[0]).replace(/^\/+/, "");

const CORPUS = [
  // ordinary
  "/",
  "/docs/companion/index.html",
  "/art/hero.png",
  "/api/reply",
  "/art/photo:2026.png",
  "/art/BACKUP~1.PNG",
  "/docs/companion/../companion/index.html",
  "/a/b/c/../../d",
  "/./a/./b",
  "/a//b///c",
  // private surfaces
  "/sprite-studio",
  "/sprite-studio/images",
  "/api/sprite-studio/library",
  "/media/sprite-studio/g/reference/1.png",
  `/${STORE_REL}/session-token`,
  // every spelling class this task has closed
  "/.playdreams/var/jen/SPRITE~1/session-token",
  "/PLAYDR~1/var/jen/sprite-studio/session-token",
  "/.playdreams/var/jen/sprite-studio::$INDEX_ALLOCATION/session-token",
  "/.playdreams/var/jen/sprite-studio./session-token",
  "/C:.playdreams/var/jen/sprite-studio/session-token",
  "/C:/windows/win.ini",
  String.raw`/\\?\C:\x`,
  String.raw`/\\server\share\x`,
  // Rooted-relative: `resolve` sends `\foo` to the DRIVE root, not to ours.
  String.raw`/\foo`,
  String.raw`/\.playdreams\var\jen\sprite-studio\session-token`,
  "/../mygame/.playdreams/var/jen/sprite-studio/session-token",
  "/../../uf/mygame/x",
  "/%2e%2e/mygame/x",
  "/%252e%252e/mygame/x",
  "/..\\mygame/x",
  "//../mygame/x",
  "/docs/../../mygame/x",
  // malformed / hostile
  "/%E0%A4%A",
  "/x%00.txt",
  "*",
  "",
  "http://evil.example/x",
];

// Machine-generated combinations, so the corpus is not only what I thought to type.
const PIECES = ["a", "..", ".", "", "b", "%2e%2e", "..\\c", "C:d", "sprite-studio", ".playdreams"];
for (const p of PIECES)
  for (const q of PIECES) {
    CORPUS.push(`/${p}/${q}`);
    CORPUS.push(`/${p}/${q}/x`);
  }

test("the decider and the fetcher agree on every target the decider allows", () => {
  let allowed = 0;
  let denied = 0;
  for (const url of CORPUS) {
    const segs = normalizeTarget(url);
    if (segs === null) {
      denied += 1;
      continue;
    }
    allowed += 1;
    for (const root of ROOTS) {
      const asFetched = resolve(root, relOf(url));
      const asDecided = resolve(root, segs.join("/"));
      assert.equal(
        asFetched,
        asDecided,
        `divergence for ${JSON.stringify(url)} under ${root}\n  fetcher: ${asFetched}\n  decider: ${asDecided}`,
      );
    }
  }
  // Guard against the test passing by denying everything — that would satisfy the invariant
  // vacuously and take the Companion offline.
  assert.ok(allowed > 40, `expected many allowed targets, got ${allowed}`);
  assert.ok(denied > 5, `expected some denied targets, got ${denied}`);
});

// The invariant above says nothing about WHICH targets are denied, only that the allowed
// ones agree. This pins the two reasons a target is refused rather than normalised, so
// "deny everything" cannot creep in as a way to keep the invariant green.
test("a target is refused only for a root designator or an underflowing traversal", () => {
  assert.equal(normalizeTarget("/../x"), null); // underflow
  assert.equal(normalizeTarget("/a/../../x"), null); // underflow after a real pop
  assert.equal(normalizeTarget("/C:x"), null); // designator
  assert.equal(normalizeTarget("/\\\\?\\C:\\x"), null); // device designator
  // ...while an in-bounds traversal is normalised, not refused.
  assert.deepEqual(normalizeTarget("/a/../b"), ["b"]);
  assert.deepEqual(normalizeTarget("/a/b/../c"), ["a", "c"]);
  assert.deepEqual(normalizeTarget("/docs/companion/index.html"), [
    "docs",
    "companion",
    "index.html",
  ]);
  assert.deepEqual(normalizeTarget("/"), []);
});

// Underflow is denied, and denial is what isPrivatePath reports for it.
test("every underflowing spelling is denied, including its compositions", () => {
  for (const url of [
    "/../mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/../../uf/mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/%2e%2e/mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/%252e%252e/mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/..\\mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/./../mygame/.playdreams/var/jen/sprite-studio/session-token",
    "//../mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/docs/../../mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/../../../../../../uf/mygame/.playdreams/var/jen/sprite-studio/session-token",
    "/../mygame/.playdreams/var/jen/SPRITE~1/session-token",
    "/../mygame/PLAYDR~1/var/jen/sprite-studio/session-token",
    "/../mygame/.playdreams/var/jen/sprite-studio::$INDEX_ALLOCATION/session-token",
    "/../mygame/PLAYDR~1/var/jen/SPRITE~1::$INDEX_ALLOCATION/session-token",
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// The two near-misses: forms the router used to wave through because only safePath knew
// about them. A single-layer path through a defence whose whole virtue is being two-sided.
test("device, UNC and lowercase-drive designators are denied at the router too", () => {
  for (const url of [
    "/\\\\?\\C:\\.playdreams\\var\\jen\\sprite-studio\\session-token",
    "/\\\\.\\C:\\.playdreams\\var\\jen\\sprite-studio\\session-token",
    "/\\\\server\\share\\.playdreams\\var\\jen\\sprite-studio\\session-token",
    "/c:.playdreams/var/jen/sprite-studio/session-token",
    "/c:/windows/win.ini",
    "/C:.playdreams/var/jen/sprite-studio/session-token",
    // Rooted-relative, found while pinning the predicate: `resolve(root, "\\x")` goes to the
    // DRIVE root rather than the served root, so the decider and the fetcher would disagree
    // about where it lands. Denied as a designator.
    String.raw`/\.playdreams\var\jen\sprite-studio\session-token`,
    String.raw`/\foo`,
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// Every designator form the one-clause predicate must recognise. These are what make it
// safe to have removed the three redundant clauses: if `win32.parse` ever stopped covering
// one of them, this fails rather than a bypass appearing.
test("hasRootDesignator recognises every root-designator form, in either case", () => {
  for (const rel of [
    "C:foo", // drive-relative — the dangerous one: isAbsolute() is false
    "c:foo", // ...in lower case, denied by intent and not by a case-sensitive comparison
    "C:/foo",
    "c:/foo",
    String.raw`C:\foo`,
    String.raw`\\?\C:\foo`, // device
    String.raw`\\.\C:\foo`,
    String.raw`\\server\share\foo`, // UNC
    "/foo", // POSIX absolute
    String.raw`\foo`, // rooted-relative: resolve() sends this to the DRIVE root, not ours
  ])
    assert.equal(hasRootDesignator(rel), true, rel);

  for (const rel of [
    "foo",
    "foo/bar",
    "a/C:b",
    "photo:2026.png",
    "..",
    String.raw`..\a`,
    "foo:bar/baz",
  ])
    assert.equal(hasRootDesignator(rel), false, rel);

  assert.equal(hasRootDesignator(""), false);
  assert.equal(hasRootDesignator(null), false);
});
