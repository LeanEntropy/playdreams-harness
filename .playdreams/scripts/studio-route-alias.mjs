// Art Studio's URL rename (2026-11-17): the studio moved from /sprite-studio to /art-studio. The
// old prefixes stay served so agents, old bookmarks and in-flight page fetches keep working:
// sprite-studio-mount.mjs redirects an old SHELL PAGE (GET/HEAD) to its new URL and rewrites
// every other old target — API, media, shell assets, near-misses — to the new prefix in place.
//
// A leaf with no imports: companion-private-path.mjs (the always-on router's deny list) reads
// LEGACY_PREFIXES from here, and it may not pull in the studio's module graph.
//
// The rewrite swaps ONE path segment for ONE path segment (`sprite-studio` -> `art-studio`) and
// leaves the rest of the raw target byte-for-byte, so dot-segments and encodings normalise to
// the same place on either spelling. Matching is exact and case-sensitive on the raw target;
// any other spelling is left alone and lands on the mount's gated 404, as before.
export const RENAMES = Object.freeze([
  Object.freeze({ from: "/api/sprite-studio/", to: "/api/art-studio/" }),
  Object.freeze({ from: "/media/sprite-studio/", to: "/media/art-studio/" }),
  Object.freeze({ from: "/sprite-studio", to: "/art-studio" }),
]);
export const LEGACY_PREFIXES = Object.freeze(RENAMES.map((r) => r.from));

/**
 * The new-prefix spelling of an old raw request target, or null when it is not an old one.
 * Returns { url, path }: `url` keeps the query (and any fragment), `path` is without them.
 */
export function legacyTarget(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  for (const { from, to } of RENAMES) {
    if (!rawUrl.startsWith(from)) continue;
    const rest = rawUrl.slice(from.length);
    // The bare page prefix needs a separator after it: `/sprite-studios` is not ours.
    if (!from.endsWith("/") && rest !== "" && !"/?#".includes(rest[0])) return null;
    const url = to + rest;
    return { url, path: url.split("#")[0].split("?")[0] };
  }
  return null;
}
