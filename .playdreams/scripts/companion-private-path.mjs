// .playdreams/scripts/companion-private-path.mjs
//
// Which request targets must never leave this machine, and the normalisation that decides
// it. Split out of companion-router.mjs after five security fixes landed in it: the router
// proxies, this decides, and `safePath` in companion-serve.mjs shares one predicate with it
// (`hasRootDesignator`) rather than reimplementing the idea a second time.
import { realpathSync } from "node:fs";
import { relative, resolve, win32 } from "node:path";
import { publisherGuard } from "../hooks/lib/publisher-path.mjs";
import { nameIsSecret, win32Name } from "../hooks/lib/secret-names.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { LEGACY_PREFIXES } from "./studio-route-alias.mjs";

// A request target names a path RELATIVE to a root. A target that carries a root designator
// of its own — a Windows drive (`C:foo`, `C:/foo`), a UNC share, or a `\\?\` / `\\.\`
// device path — makes `resolve(root, rel)` re-anchor on the CALLER's designator, so the root
// stops being the base and any containment check measures against a path the caller chose.
//
// ONE PREDICATE, TWO CALLERS. companion-serve's safePath calls this too. That is deliberate:
// the `\\?\` form was previously refused by safePath and waved through by the router — a
// single-layer path through a defence whose whole point is being two-sided — precisely
// because each side had its own idea of what a designator was.
//
// ONE clause, deliberately. `win32.parse` recognises every designator form there is — the
// drive-relative `C:foo` (root `"C:"`, in EITHER case), the drive-absolute `C:/foo`, a UNC
// share, and the `\\?\` / `\\.\` device prefixes — and it also treats a leading slash or
// backslash as a root, which covers the POSIX form too. Earlier drafts also tested the host
// `parse`, `posix.parse` and an explicit `/^[a-z]:/i`; the mutation matrix showed all three
// survive removal, because they are redundant with this one. A clause no test can kill is a
// clause that is not doing anything, so they are gone rather than decorated with a comment.
//
// `win32` explicitly, never the host `parse`: the answer must not change with the platform
// the router happens to run on. On POSIX this costs only the ability to serve a file
// literally named `C:foo` or `\x`, which is not Companion content.
export function hasRootDesignator(rel) {
  if (typeof rel !== "string" || rel === "") return false;
  return win32.parse(rel).root !== "";
}

// THE SECURITY BOUNDARY FOR SPRITE STUDIO.
//
// Binding to 127.0.0.1 proves nothing here. This router IS the public hostname: the tunnel
// terminates in this process, so a request from the open internet arrives with a loopback
// peer address and a `remoteAddress` check waves it through. The exclusion runs FIRST —
// before the subdomain lookup, before any upstream socket is opened, before a body is read.
//
// WHAT ELSE STANDS IN FRONT, ACCURATELY. This is not today the only thing between the open
// internet and the store. The Cloudflare Worker on `*-companion.<zone>/*` demands
// Basic auth on every request and forwards to this origin ONLY for `POST /api/*`; GET and
// HEAD are served from a private R2 snapshot that never contains the store or a dotfile. So
// as deployed, the static-file reach this rule closes was NOT available from the open
// internet. It was available to any process on the box, and to a DNS-rebinding attacker,
// because `createCompanionServer` checks neither Host nor Origin.
//
// The rule is still right, and the reason is worth stating plainly rather than dressing it
// up as an internet-facing hole: a boundary that holds only while a Worker's forwarding
// rules stay exactly as they are today is not a boundary, it is a coincidence. Local
// processes and rebinding are real reach, and the Worker config is not in this repo's
// enforcement path. Deny here, and the guarantee stops depending on an edge config.
//
// It has two rules, and they are different in kind:
//
//   1. THE ROUTE PREFIXES. Every Art Studio route lives under one of three prefixes, the
//      shells included, so a route added later inherits the exclusion instead of needing a
//      matching deny-list edit. This is why Task 25 put all the shells under the ONE studio
//      prefix (`/art-studio`). The three pre-rename `/sprite-studio` prefixes are still
//      served (studio-route-alias.mjs), so they stay denied too.
//
//   2. THE STORE. The store is not a route at all — it is a directory of ordinary files
//      below the repository root, and companion-serve's static handler serves ANY ordinary
//      file below that root: its `safePath` blocks lexical traversal and nothing else. The
//      session token, every reference PNG and the whole ledger sit in there. Without this
//      rule the token gate is bypassable by asking for the token as a static file, and no
//      amount of care in the handlers would matter.
//
//      MANY SPELLINGS REACH ONE DIRECTORY, so this rule matches segment by segment rather
//      than as a string. On Windows every path component that is not already a valid 8.3
//      name carries a generated short alias, and the alias opens the same directory: both
//      `.playdreams` -> `PLAYDR~1` AND `sprite-studio` -> `SPRITE~1` are live in this tree,
//      and either one alone reaches the token. `isShortName` below is why the alias
//      spellings are denied too.
//
// A DENYLIST IS THE WEAKER SHAPE and an allowlist would be preferable, but it is not
// available: the Companion owns the unmatched space by design (it serves the project tree,
// whose contents are not enumerable in advance), so this router cannot answer "which paths
// are public?" — only "which are certainly not". That is why the rules above are written to
// be inherited rather than enumerated, and why every ambiguity below resolves to DENY.
//
// The matching is deliberately more aggressive than the routing it protects. Downstream
// handlers route off the RAW target and never decode (decoding is how Tasks 23 and 24 each
// shipped a traversal); this predicate decodes, normalizes and lowercases, so it recognises
// every spelling that could reach a private file by any downstream path — including ones
// no current handler would accept. Over-denying costs a 404 on a path nobody serves;
// under-denying costs the token.
export const PRIVATE_PREFIXES = [
  "/art-studio",
  "/api/art-studio/",
  "/media/art-studio/",
  ...LEGACY_PREFIXES,
];

// Hand-copied, and pinned. The router cannot import these from the modules that own them:
// sprite-studio-api.mjs and sprite-studio-media.mjs drag in the whole auth/store/upload
// graph, and sprite-studio-shell.mjs builds its asset table at module load — none of which
// belongs inside an always-on machine service whose job includes running while Sprite
// Studio is broken. companion-router-private.test.mjs imports all three and fails if a
// prefix moves at its source, which is what makes this a derivation rather than a copy.

// The store's location IS derived — one small leaf module, no side effects at load — since
// this is the constant whose drift would be silent and catastrophic.

const STORE_SEGS = STORE_REL.replaceAll("\\", "/")
  .split("/")
  .filter(Boolean)
  .map((s) => s.toLowerCase());

// An 8.3 short name is a base of at most 8 characters ending in `~<digits>`, so at most 6
// characters precede the tilde — true of the plain form (`SPRITE~1`) and of the collision
// form Windows switches to once names clash (`SP1A2B~1`, a 2-character prefix plus 4 hex
// digits of hash), and of both with an extension (`BACKUP~1.PNG`). Accepting every string
// of that shape is therefore a SUPERSET of every alias any store segment can have:
// sufficiency here is a property of the 8.3 format, not a guess about which alias a given
// name happens to get.
//
// It is applied POSITIONALLY — only at a position where the store path expects that
// segment — never as a blanket rule over the whole path. A blanket `~N` deny would refuse
// ordinary Companion files: `/art/backup~1.png` matches this shape exactly and is nobody's
// alias. Over-denial stays confined to paths already shaped like the store.
const SHORT_NAME = /^[^/.]{1,6}~\d+(\.[^/.]{1,3})?$/;

// ONE DIRECTORY, MANY SPELLINGS — and the list of spellings is Windows's, not ours. Three
// have now reached this store: the long name, the 8.3 alias, and an NTFS stream suffix
// (`sprite-studio::$INDEX_ALLOCATION` opens the directory `sprite-studio`). Enumerating a
// fourth pattern each time one is found is a losing game, so a segment is CANONICALISED
// before it is compared: drop everything from the first colon, then drop trailing dots and
// spaces. Both are suffixes the filesystem discards when it resolves a name, so removing
// them maps every spelling onto the one name the comparison is about — and it closes the
// trailing-dot/space class at the same time. To be accurate about that class: probing it
// produced ENOENT, so no trailing-dot or trailing-space spelling has been shown to reach
// this store. It is guarded because one line covers it alongside the stream suffix, not
// because it was measured reachable.
//
// A colon is not a filename character on Windows (it separates a drive or a stream), so
// canonicalising costs nothing there. On POSIX a colon IS legal in a filename, which is why
// this runs POSITIONALLY like the alias rule: only a segment sitting where the store path
// expects one is canonicalised, so `/art/photo:2026.png` is untouched. The residue is that
// a POSIX directory named `sprite-studio:backup` sitting inside the store's own parent
// would be denied — over-denial, one directory wide, in the safe direction.
const canonicalSegment = (s) => s.split(":")[0].replace(/[. ]+$/, "");

// Every segment of the store path, at its own position, either spelled out or aliased.
// Depth is what makes this exact: a path can only be inside the store if its first
// STORE_SEGS.length components ARE the store's, so nothing deeper needs inspecting.
function underStore(segs) {
  // Load-bearing: a shorter path would index past the end and `canonicalSegment(undefined)`
  // throws. (Before segments were canonicalised this guard was redundant — the regex simply
  // coerced `undefined` to a non-matching string — which is exactly the kind of accidental
  // correctness worth not depending on.) Removing it is caught by the WIDER router suite,
  // not by this subsystem's own store test file alone.
  if (segs.length < STORE_SEGS.length) return false;
  return STORE_SEGS.every((want, i) => {
    const got = canonicalSegment(segs[i]);
    return got === want || SHORT_NAME.test(got);
  });
}

// SECRET FILES. The names are the ones block-secret-reads protects (hooks/lib/secret-names.mjs), plus
// anything inside `.git`, whose config can hold a remote's credentials.
const isProtected = (segs) =>
  segs.some((s) => win32Name(s).toLowerCase() === ".git") || nameIsSecret(segs.at(-1) ?? "");

/** The router's half: judged by name alone, because it never learns a project's root. */
export const isProtectedTarget = (url) => isProtected(normalizeTarget(url) ?? []);

/**
 * The server's half: the REAL path to read for `abs` (inside `root`), or null when it must not be
 * served or does not exist. The real path is judged too, so a link, a junction or an 8.3 short name
 * cannot rename a protected file, and it is the path returned, so what was judged is what is read.
 */
export function servablePath(root, abs) {
  const split = (p) => p.split(/[\\/]/).filter(Boolean);
  const asked = split(relative(resolve(root), abs));
  // A colon in a Windows name is a stream of some other file; nothing served needs one.
  if (process.platform === "win32" && asked.some((s) => s.includes(":"))) return null;
  try {
    const real = realpathSync.native(abs);
    const rel = relative(realpathSync.native(root), real);
    const segs = split(escapesDir(rel) ? real : rel);
    const inStore = segs.some((_, i) => underStore(segs.slice(i).map((s) => s.toLowerCase())));
    if (isProtected(asked) || isProtected(segs) || inStore) return null;
    const publisher = publisherGuard(root);
    return publisher.matches(abs) || publisher.matches(real) ? null : real;
  } catch {
    return null; // missing, or not provably harmless
  }
}

const MAX_DECODES = 4;

// Decode repeatedly: one round leaves `%252e` as literal `%2e`, and something downstream
// that decodes once more would see the dot-dot this round missed. Bounded, and any
// malformed round denies rather than falling back to the partly-decoded string.
function decodeFully(raw) {
  let s = raw;
  for (let i = 0; i < MAX_DECODES && /%[0-9a-f]{2}/i.test(s); i += 1) {
    const next = decodeURIComponent(s); // throws on a malformed escape -> caller denies
    if (next === s) break;
    s = next;
  }
  return s;
}

// THE TWO NORMALISERS, AND WHY THIS ONE REFUSES RATHER THAN GUESSES.
//
// There are two normalisers in this system and they answer different questions.
// `normalizeTarget` normalises a request target to DECIDE; `path.resolve` normalises it to
// FETCH. Every point where they disagree is a bypass by construction, and four of the five
// spellings that have reached this store were exactly such a disagreement.
//
// This one cannot simply compute the other's answer: `resolve(root, rel)` consumes segments
// of the ROOT when `..` underflows, and this router demuxes many projects and never learns
// any request's root. So it does the next best thing, which is stronger than syncing two
// implementations — it makes its own decision TOTAL:
//
//   for every target T this does not deny,
//     resolve(R, relOf(T)) === resolve(R, normalizeTarget(T).join("/"))   for every root R,
//
// under WIN32 semantics — which is the scope actually measured, and worth stating narrowly
// rather than as "every root". `hasRootDesignator` deliberately uses `win32.parse`, so on a
// POSIX runner this refuses targets POSIX would have treated as ordinary names (`C:foo`,
// `\x`). That divergence is OVER-DENY only — it refuses more than POSIX `resolve` would
// re-anchor, never less — so it costs the ability to serve a file with one of those names
// and reaches nothing. A 19,208-target POSIX store-reach sweep found 0 bypasses.
//
// Anything it cannot promise that for, it denies. The two cases where it could not are the
// two returns below: a root designator (which re-anchors, so R stops being the base at all)
// and an underflowing `..` (where this would CLAMP at the top while `resolve` ASCENDS out
// of the root and can walk back down into the very directory being protected).
//
// The invariant is not a comment — companion-router-differential.test.mjs feeds a corpus of
// targets to BOTH normalisers against several roots and asserts it holds.
export function normalizeTarget(url) {
  if (typeof url !== "string" || !url.startsWith("/")) return null; // not an origin-form path
  let decoded;
  try {
    // Decode BEFORE normalizing so %2f and %2e variants collapse to the same string.
    decoded = decodeFully(url.split("?")[0].split("#")[0]);
  } catch {
    return null; // an unparseable target
  }
  if (decoded.includes("\0")) return null; // a NUL truncates a path downstream

  // Strip leading forward slashes ONLY, exactly as safePath does, so the shared designator
  // predicate below is handed byte-for-byte the same string on both sides. Stripping
  // backslashes too would eat the `\\?\` device prefix and hide it from the check.
  const rel = decoded.replace(/^\/+/, "");
  if (hasRootDesignator(rel)) return null;

  const segs = [];
  for (const seg of rel.replaceAll("\\", "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (segs.length === 0) return null; // UNDERFLOW: resolve() would ascend; refuse instead
      segs.pop();
    } else segs.push(seg);
  }

  // AND AGAIN ON THE RESULT, because normalising can CREATE a designator that the target did
  // not start with: `/./C:d` and `/a/../C:d` both reduce to a first segment of `C:d`. That
  // divergence runs the other way — the decider would re-anchor where `resolve` keeps `C:d`
  // as a literal name — and it is how the invariant above gets violated by an ordinary
  // refactor rather than by an attack. The differential test found this one, not a review.
  if (segs.length > 0 && hasRootDesignator(segs[0])) return null;
  return segs;
}

export function isPrivatePath(url, prefixes = PRIVATE_PREFIXES) {
  const segs = normalizeTarget(url);
  if (segs === null) return true; // fail closed — designator, underflow, or unparseable
  const lower = segs.map((x) => x.toLowerCase());
  if (underStore(lower)) return true;
  const normalized = `/${lower.join("/")}`;
  return prefixes.some((p) => {
    // Compare against the prefix without its trailing slash so the bare form is caught too,
    // then require a separator: `/sprite-studios` must not match `/sprite-studio`.
    const bare = p.replace(/\/$/, "").toLowerCase();
    return normalized === bare || normalized.startsWith(`${bare}/`);
  });
}
