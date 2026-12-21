// The update and install summaries' named-file lines: every file --resolve settled for the user
// (resolvedLines) and install's settled-without-sidecar counts with their files (settledLines).
// Its own module so the pinned lib/update-summary.mjs keeps its frozen export surface (U11).
const norm = (p) => String(p).replaceAll("\\", "/");

// The resolver's verdict (and, for KEEP_LOCAL/MERGED, its confidence) as the summary names it.
const VERDICT_LABEL = {
  ADOPT: "adopted",
  KEEP_LOCAL: "kept yours",
  MERGED: "merged",
  NOOP: "no-op",
  OVERLAY: "overlay",
  HAND_RESOLVED: "hand-resolved",
};
const CONFIDENCE_LABEL = { subsumed: "already merged", "keys-added": "keys added" };
const labelOf = ({ verdict, confidence }) =>
  CONFIDENCE_LABEL[confidence] ??
  VERDICT_LABEL[
    String(verdict ?? "")
      .toUpperCase()
      .replaceAll("-", "_")
  ] ??
  String(verdict ?? "").toLowerCase();
const sortedPaths = (list) => [...list].map(norm).sort((a, b) => a.localeCompare(b));

// Every file --resolve settled for the user, named: a header plus `  <path>  (<label>)`, sorted.
// Printed apart from the REVIEW block, so "resolved for you" never reads as "needs you".
export function resolvedLines(rows = []) {
  if (!rows?.length) return [];
  const named = rows
    .map((r) => ({ file: norm(r.file), label: labelOf(r) }))
    .sort((a, b) => a.file.localeCompare(b.file));
  return [
    `[update] auto-resolved for you (${named.length}):`,
    ...named.map((r) => `  ${r.file}  (${r.label})`),
  ];
}

// install's settled-without-sidecar counts, each followed by the files it counts, sorted.
export function settledLines({
  keptLocal = [],
  mergedClean = [],
  alreadyMerged = [],
  overlaid = [],
  mergeUnparsable = [],
} = {}) {
  const out = [];
  for (const r of mergeUnparsable)
    out.push(
      `[install] ${norm(r.file)}: merged result does not parse (${r.error}); kept yours, sidecar left for review`,
    );
  if (keptLocal.length)
    out.push(
      `[install] kept ${keptLocal.length} customized file(s) upstream did not change since your base (no sidecar)`,
      ...sortedPaths(keptLocal).map((p) => `  ${p}`),
    );
  if (alreadyMerged.length)
    out.push(
      `[install] kept ${alreadyMerged.length} file(s) that already contain every upstream change since your base (already merged, no sidecar)`,
      ...sortedPaths(alreadyMerged).map((p) => `  ${p}`),
    );
  if (overlaid.length)
    out.push(
      `[install] moved your edits to ${overlaid.length} persona(s) into .playdreams/var/<id>/persona.md (overlay); agent.md took upstream's`,
      ...sortedPaths(overlaid).map((p) => `  ${p}`),
    );
  if (mergedClean.length)
    out.push(
      `[install] merged ${mergedClean.length} file(s) cleanly against the recorded base`,
      ...sortedPaths(mergedClean).map((p) => `  ${p}`),
    );
  return out;
}
