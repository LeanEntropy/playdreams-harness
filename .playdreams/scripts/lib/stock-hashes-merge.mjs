// stock-hashes-merge — the pure check/merge rules over stock-hashes.json maps (path -> sorted
// hashes). Split out of gen-stock-hashes.mjs, which re-exports both.

// Superset-consistency, NOT equality. A missing hash breaks migration for every project sitting
// on that version (it loses its stale-stock match and gets a false "customized"), so that fails.
// An EXTRA hash in the committed file is harmless — a hash that matches nothing simply never
// fires — and a squash/rebase legitimately drops blobs from git log, so extras never fail.
export function checkStockHashes(committed, regenerated) {
  const problems = [];
  for (const rel of Object.keys(regenerated).sort()) {
    const have = committed?.[rel];
    if (!have) {
      problems.push(`missing key: ${rel}`);
      continue;
    }
    const set = new Set(have);
    const lost = regenerated[rel].filter((h) => !set.has(h));
    if (lost.length) problems.push(`${rel}: ${lost.length} historical hash(es) missing`);
  }
  for (const rel of Object.keys(committed || {}).sort())
    if (!regenerated[rel]) problems.push(`stray key (no longer shipped or out of scope): ${rel}`);
  return problems;
}

// Union the freshly-computed map with whatever stock-hashes.json already ships, so a regen can
// only ADD historical hashes and never drop them. This matters in a CONSUMER repo: its git history
// is shallow/truncated, so buildStockHashMap harvests FEWER historical blobs than the harness repo
// did — a plain overwrite would drop the shipped hashes and make checkStockHashes misclassify
// untouched managed files as "customized" (the harmful direction). The extra-hash direction is the
// harmless one (checkStockHashes already tolerates a committed superset), so union-always is
// fail-safe in ANY repo. Two invariants keep it from breaking a different check:
//   • the KEY SET is `computed`'s alone — the manifest ships complete, so its keys are correct
//     everywhere; a committed key absent from `computed` is a stray and MUST drop out, or the
//     no-strays rule in checkStockHashes breaks.
//   • per surviving key the hashes are union(computed, committed), deduped and sorted the same way
//     buildStockHashMap sorts (default lexicographic on the hex strings).
export function mergeStockHashes(computed, committed) {
  const out = {};
  for (const rel of Object.keys(computed)) {
    const merged = new Set(computed[rel]);
    if (committed?.[rel]) for (const h of committed[rel]) merged.add(h);
    out[rel] = [...merged].sort();
  }
  return out;
}
