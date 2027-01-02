// The files under .playdreams/studio-plugins/ that hold the project's own work. Reads only.
//
//   editedStudioFiles({ root, sourceRoot, fsLike }) -> [rel]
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
