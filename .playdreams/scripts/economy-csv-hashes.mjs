// The export hash of each economy input CSV (I229). economy-review used to call a CSV "edited" when
// its mtime was newer than the model JSON, but a git checkout rewrites files in any order: a stale
// exported CSV landing after a directly edited JSON read as a designer edit, and --apply reverted the
// model. Now every export (and every --apply that absorbs a CSV) records a content hash per table in
// docs/economy/csv/.export-hashes.json, committed with the bundle so a checkout keeps the two in
// step, and a CSV is an edit only when its content differs from that hash. Line endings and a BOM
// are ignored (autocrlf checkouts rewrite them). A table with no recorded hash (a bundle exported
// before this) falls back to the old mtime rule.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { ECONOMY_CSV_DIR } from "./paths.mjs";

export const EXPORT_HASHES = `${ECONOMY_CSV_DIR}/.export-hashes.json`;

const BOM = String.fromCharCode(0xfeff);
export const csvHash = (text) =>
  createHash("sha256")
    .update(
      String(text)
        .replace(new RegExp(`^${BOM}`), "")
        .replace(/\r\n?/g, "\n"),
    )
    .digest("hex");

/** { <table>: sha256 } from the last export, or null when none was recorded. */
export function readExportHashes(root, fsLike = nodeFs) {
  try {
    const h = JSON.parse(fsLike.readFileSync(join(root, EXPORT_HASHES), "utf8"));
    return h && typeof h === "object" && !Array.isArray(h) ? h : null;
  } catch {
    return null;
  }
}

/** Merge `updates` ({ table: sha256 }) into the recorded hashes. */
export function recordExportHashes(root, updates, fsLike = nodeFs) {
  if (!Object.keys(updates).length) return;
  const next = { ...(readExportHashes(root, fsLike) ?? {}), ...updates };
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  fsLike.writeFileSync(join(root, EXPORT_HASHES), `${JSON.stringify(sorted, null, 2)}\n`);
}

/** Is the CSV `text` for `table` a designer edit? Hash rule, or the mtime rule with no hash. */
export function csvEdited({ table, text, hashes, csvMtime, modelMtime }) {
  const h = hashes?.[table];
  return typeof h === "string" ? csvHash(text) !== h : csvMtime > modelMtime;
}
