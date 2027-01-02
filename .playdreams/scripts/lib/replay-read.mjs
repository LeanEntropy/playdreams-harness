// Guarded source reads for the memory replay (memory-replay.mjs gatherSources). Split out of that
// module for its line cap; behaviour unchanged.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { legacyChain } from "../paths.mjs";
import { escapesDir } from "./win-cmd.mjs";

// Read one candidate, symlink window reduced (terra MEDIUM-5 / re-#3 / re-#3b): no-follow open, fstat to a
// regular file, read from the fd, then RE-CHECK realpath containment + fd-vs-canonical dev/inode (a
// swapped PARENT dir). Windows (ino/dev 0) gets only the realpath re-check. null if unreadable/outside.
function readGuarded(abs, realRoot) {
  let fd;
  try {
    fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile()) return null;
    const content = readFileSync(fd, "utf-8");
    const canonical = realpathSync(abs);
    const rel2 = relative(realRoot, canonical);
    if (escapesDir(rel2)) return null;
    // TOCTOU close: the fd READ must be the canonical in-root path's dev/inode (0n on Windows: no-op).
    const canon = statSync(canonical, { bigint: true });
    if (st.ino !== 0n && canon.ino !== 0n && (st.ino !== canon.ino || st.dev !== canon.dev))
      return null;
    return content;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

// Read a root-relative path, preferring the current layout then the first existing legacy location
// (paths.mjs legacyChain). "" when nothing readable-and-contained exists — never throws.
export function readIf(root, rel) {
  let realRoot;
  try {
    realRoot = realpathSync(root);
  } catch {
    realRoot = resolve(root);
  }
  for (const cand of [rel, ...legacyChain(rel)]) {
    const abs = join(root, cand);
    if (!existsSync(abs)) continue;
    const content = readGuarded(abs, realRoot);
    if (content != null) return content;
  }
  return "";
}
