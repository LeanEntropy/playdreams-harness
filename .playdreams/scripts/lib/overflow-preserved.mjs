// Which overflow records are ALREADY safe in git? The read-only half of #11, used by the SessionStart
// banner: it hashes the overflow files in-process (no spawn) and compares each with the SHA-256 the
// prune command recorded in .preserved.json after proving the file was committed. A match is safe
// and not announced; a new drop replaces the file, changes the hash, and is announced again.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";

export const PRESERVED_FILE = ".preserved.json";
export const PRUNED_LOG = ".pruned.jsonl";

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function overflowNames(dir, fsLike = nodeFs) {
  try {
    if (!fsLike.existsSync(dir)) return [];
    return fsLike
      .readdirSync(dir)
      .filter((n) => n.endsWith(".md"))
      .sort();
  } catch {
    return [];
  }
}

export function readPreserved(dir, fsLike = nodeFs) {
  try {
    const j = JSON.parse(fsLike.readFileSync(join(dir, PRESERVED_FILE), "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

export function pendingOverflowNames(dir, fsLike = nodeFs) {
  const preserved = readPreserved(dir, fsLike);
  return overflowNames(dir, fsLike).filter((n) => {
    try {
      return preserved[n]?.sha256 !== sha256(fsLike.readFileSync(join(dir, n)));
    } catch {
      return true;
    }
  });
}
