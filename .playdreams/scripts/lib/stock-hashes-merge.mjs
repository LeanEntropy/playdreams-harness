// stock-hashes-merge — the pure check/merge rules over stock-hashes.json maps (path -> sorted
// hashes), and the public form of the files the export rewrites. Split out of gen-stock-hashes.mjs, which re-exports both.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Files whose repo links follow the distribution: user-facing clone and release links, plus the
 * updater's legacy default repo (a public tree must never fall back to the private dev repo). The
 * public export rewrites them; gen-stock-hashes.mjs lists their public form, or an untouched file of
 * a public install would look edited at its next update. */
export const REPO_LINK_FILES =
  /^(?:README\.md|docs\/.+\.md|\.playdreams\/scripts\/update-harness\.mjs)$/;

export const repoBase = (url) =>
  String(url ?? "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");

/** text => text with the links of repo `fromRepo` pointing at `toRepo`; null when there is nothing to
 * change. Bounded, so a longer repo name that merely starts the same is untouched. */
export function repoLinkRewriter(fromRepo, toRepo) {
  const from = repoBase(fromRepo);
  const to = repoBase(toRepo);
  if (!from || !to || from === to) return null;
  const re = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "g");
  return (text) => String(text).replace(re, () => to);
}

export const SOURCE_STAMP = ".playdreams/update-source.json";
// Dev-only, so absent in an export or a project: their committed list already has the public hashes.
const PUBLIC_STAMP = ["harness-dev", "public-export", "update-source.json"].join("/");

/** What the public export makes of this tree's files: { stamp, rewrite }, or null outside the dev repo. */
export function publicForm(root) {
  const read = (rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
  if (!existsSync(join(root, PUBLIC_STAMP))) return null;
  const stamp = read(PUBLIC_STAMP);
  const rewrite = repoLinkRewriter(read(SOURCE_STAMP).repo, stamp.repo);
  return rewrite && { stamp: JSON.stringify(stamp, null, 2), rewrite };
}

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
