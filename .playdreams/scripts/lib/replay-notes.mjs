// The visible notes about field-knowledge rows the replay dropped. Split out of memory-replay.mjs
// (its 300-line cap); memory-replay.mjs re-exports it, so every importer keeps its path.
import { skippedFilesNote } from "./field-knowledge-store.mjs";

// The visible lines naming field-knowledge rows dropped at selection (invalid/misfiled) and store files
// skipped for not matching the shipped index, or null when nothing was dropped.
export function fieldExclusionNote(excluded, skipped) {
  const lines = [skippedFilesNote(skipped)];
  if (Array.isArray(excluded) && excluded.length) {
    const ids = excluded.map((x) => x.id).join(", ");
    lines.push(
      `[memory-replay] ${excluded.length} field-knowledge row(s) EXCLUDED (failed validation): ${ids} — run: node .playdreams/scripts/field-knowledge-schema.mjs --check`,
    );
  }
  return lines.filter(Boolean).join("\n") || null;
}
