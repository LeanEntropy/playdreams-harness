#!/usr/bin/env node
// name-match — THE ONE-TO-ONE RULE. Matching a design's names against artifacts on disk is the
// primitive both materiality.mjs and ui-fidelity.mjs are built on, and the shape it was written in
// twice is the shape that manufactures confidence:
//
//   `pool.filter((p) => p.token.includes(want))` — many-to-many, nothing consumed.
//
// Under it ONE measurement satisfies N elements and ONE scene file satisfies N screens. A single
// record `element: "badge"` plus a single node `Badge` satisfied BOTH `Coin badge` and `Lives badge`
// and the report read "decomposed into 2 individually addressable element(s)" — a FALSE STATEMENT
// OF FACT produced with no adversarial intent whatsoever. Generic naming was enough.
//
// So the primitive here is an ASSIGNMENT, not a filter: every pool entry satisfies AT MOST ONE
// want, and a want whose only candidates are already spoken for is a COLLISION naming both sides —
// never a silent second use of the same artifact.
//
// The second half is WHAT is matched. A path-wide substring made a directory named `home/` enough
// for `main.tscn` to satisfy screen "Home". Names are matched on the artifact's BASENAME.

/** Identity for name matching: letters and digits only. `More Lives!`, `more_lives`, `MoreLives`. */
export const norm = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** A file's identity is its OWN name, never the directories above it. `ui/home/main.tscn` -> `main`. */
export const baseToken = (f) =>
  norm(
    String(f)
      .split(/[\\/]/)
      .pop()
      .replace(/\.[^.]+$/, ""),
  );

// A token this short is a substring of almost everything: `norm("")` is `""` and `"anything".includes("")`
// is true, so an empty or two-letter token addresses every artifact and therefore none of them.
// Equality is exempt — an element genuinely called `OK` matches a node genuinely called `OK`.
export const MIN_FUZZY_TOKEN = 3;

/**
 * Is `poolToken` a candidate for `wantToken`, and is it an EXACT one?
 * Substring in either direction, because a node is `RefillButton` while the design says `Button 1`
 * as often as the reverse — but both sides must clear the floor, or the match is vacuous.
 */
export function candidacy(wantToken, poolToken, minToken = MIN_FUZZY_TOKEN) {
  if (!wantToken || !poolToken) return null;
  if (wantToken === poolToken) return "exact";
  if (wantToken.length < minToken || poolToken.length < minToken) return null;
  return wantToken.includes(poolToken) || poolToken.includes(wantToken) ? "fuzzy" : null;
}

/**
 * Assign each want AT MOST ONE pool entry, and each pool entry to AT MOST ONE want.
 *
 * `wants` : [{ key, token, label? }] in the design's own order — order is the tie-break, so the
 *           verdict is deterministic and does not depend on Map iteration.
 * `pool`  : [{ key, token, item }]
 *
 * Exact matches are assigned first across ALL wants, so a fuzzy claim can never steal the entry an
 * exact one needs. Returns:
 *   byKey      Map(want.key -> pool entry)      — the assignment
 *   ownerOf    Map(pool.key -> want.key)        — who consumed what
 *   unmatched  [want]                           — no candidate at all
 *   collisions [{ want, rival, poolKey }]       — every candidate was already consumed
 */
export function assignOneToOne(wants, pool, { minToken = MIN_FUZZY_TOKEN } = {}) {
  const byKey = new Map();
  const ownerOf = new Map();
  const unmatched = [];
  const collisions = [];
  const cands = wants.map((w) => ({
    w,
    c: pool.map((p) => ({ p, how: candidacy(w.token, p.token, minToken) })).filter((x) => x.how),
  }));
  for (const how of ["exact", "fuzzy"])
    for (const { w, c } of cands) {
      if (byKey.has(w.key)) continue;
      const pick = c.find((x) => x.how === how && !ownerOf.has(x.p.key));
      if (!pick) continue;
      byKey.set(w.key, pick.p);
      ownerOf.set(pick.p.key, w.key);
    }
  for (const { w, c } of cands) {
    if (byKey.has(w.key)) continue;
    if (!c.length) {
      unmatched.push(w);
      continue;
    }
    const taken = c[0].p;
    collisions.push({
      want: w,
      rival: wants.find((x) => x.key === ownerOf.get(taken.key)) ?? null,
      poolKey: taken.key,
    });
  }
  return { byKey, ownerOf, unmatched, collisions };
}

/**
 * Match design entries to artifact files by BASENAME, one file per entry.
 *
 * `entries` : [{ id, name, kind? }]  `files` : relative paths, already filtered to the right kind.
 * A directory named for a screen no longer lends its name to every file beneath it, and two
 * entries may not both point at one file — which is what let one `.tscn` stand in for a whole
 * inventory.
 */
export function matchScenes(entries, files) {
  const wants = entries.map((e) => ({ key: `${e.id} ${e.name}`, token: norm(e.name), entry: e }));
  const pool = files.map((f) => ({ key: f, token: baseToken(f), item: f }));
  const r = assignOneToOne(wants, pool);
  const byId = new Map();
  for (const w of wants) {
    const hit = r.byKey.get(w.key);
    if (hit) byId.set(w.entry.id, hit.item);
  }
  return {
    byId,
    unmatched: r.unmatched.map((w) => w.entry),
    collisions: r.collisions.map((c) => ({
      entry: c.want.entry,
      rival: c.rival?.entry ?? null,
      file: c.poolKey,
      why:
        `"${c.want.entry.name}" and "${c.rival?.entry?.name ?? "another entry"}" both resolve to the same file \`${c.poolKey}\` — ` +
        "one artifact cannot be two screens. One file per entry, matched on the file's own name.",
    })),
  };
}
