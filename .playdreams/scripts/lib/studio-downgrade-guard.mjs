// A release whose installer does not protect .playdreams/studio-plugins/ (v1.211.0 and older)
// overwrites every file there with its own copy, with no sidecar. The updater runs the installer of
// the release it installs, so going back to such a release would lose an edited studio file. This
// check runs in the updater the project has now, before that installer: it names the edited files and
// stops with nothing written. It reads only; a dry run says the same.
//
//   editedStudioFiles({ root, sourceRoot, fsLike }) -> [rel]
//   studioDowngradeStop({ root, sourceRoot, scopes, fsLike }) -> lines ([] = go on)
//     scopes = the incoming installer's MANAGED_HASH_SCOPES (absent on a release before scopes)
import nodeFs from "node:fs";
import nodePath from "node:path";
import { STOCK_HASHES_PATH } from "../install-into.mjs";
import { hashManaged } from "./managed-hash.mjs";
import { SIDECAR_SUFFIX } from "./sidecar-write.mjs";

export const STUDIO_DIR = ".playdreams/studio-plugins/";

function walk(fsLike, root, rel, out = []) {
  const abs = nodePath.join(root, rel);
  if (!fsLike.existsSync(abs)) return out;
  for (const e of fsLike.readdirSync(abs, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(fsLike, root, child, out);
    else if (e.isFile() && !e.name.endsWith(SIDECAR_SUFFIX)) out.push(child);
  }
  return out;
}

/**
 * The studio files holding the project's own work: bytes that no release shipped, by the project's
 * stock hashes. A file those hashes do not know is the project's own; it counts only when the source
 * ships that path with other bytes, because only then is it overwritten. Without a source: every
 * edited file that the hashes know.
 */
export function editedStudioFiles({ root, sourceRoot, fsLike = nodeFs }) {
  let stock = {};
  try {
    stock = JSON.parse(fsLike.readFileSync(nodePath.join(root, STOCK_HASHES_PATH), "utf8")) ?? {};
  } catch {
    /* no hashes: every file that differs from the source counts */
  }
  const hashAt = (dir, rel) => hashManaged(rel, fsLike.readFileSync(nodePath.join(dir, rel)));
  return walk(fsLike, root, STUDIO_DIR.slice(0, -1))
    .filter((rel) => {
      const mine = hashAt(root, rel);
      const known = Array.isArray(stock[rel]);
      if (known && stock[rel].includes(mine)) return false;
      const shipped = sourceRoot && fsLike.existsSync(nodePath.join(sourceRoot, rel));
      return shipped ? hashAt(sourceRoot, rel) !== mine : known;
    })
    .sort();
}

export function studioDowngradeStop({ root, sourceRoot, scopes, fsLike = nodeFs }) {
  if ((scopes ?? []).some((s) => STUDIO_DIR.startsWith(s))) return [];
  const edited = editedStudioFiles({ root, sourceRoot, fsLike });
  if (!edited.length) return [];
  return [
    `[update] STOPPED: nothing was changed. This release does not protect ${STUDIO_DIR}, so it would overwrite ${edited.length} file(s) you edited there:`,
    ...edited.map((rel) => `    ${rel}`),
    "  Copy your edits to a folder outside .playdreams/, then restore the stock files: delete the files above",
    "  and run the updater from the version you have now with --force. Then run this again.",
  ];
}
