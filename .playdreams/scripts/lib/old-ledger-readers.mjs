// old-ledger-readers — the project's own scripts that still name the publish ledger's old place. Read only:
// they belong to the project. A script may build the path from parts, so the name of the ledger or of the
// snapshot folder counts too when the same file names Dani's folder or lies in it.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "./env-child.mjs";

const SCRIPT = /\.(?:[cm]?[jt]s|py|sh|ps1|rb|cmd|bat|ya?ml)$/i;
const NAMES = /publish-ledger\.jsonl|publish-snapshots/;
const OLD_DIR = /var[\\/]+dani|["'`]dani["'`]/;
const NEW_DIR = /var[\\/]+release|["'`]release["'`]/;
const MAX_BYTES = 1024 * 1024;

const shipped = (root) => {
  try {
    const file = join(root, ".playdreams/template-manifest.json");
    return new Set(JSON.parse(readFileSync(file, "utf8")).managed.files);
  } catch {
    return new Set();
  }
};

/** Project scripts (tracked, or new and not ignored) that name the old place. */
export function scriptsNaming(root) {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const ours = shipped(root);
  return r.stdout
    .split("\0")
    .filter((f) => SCRIPT.test(f) && !ours.has(f))
    .filter((f) => {
      try {
        const file = join(root, f);
        if (statSync(file).size > MAX_BYTES) return false;
        const text = readFileSync(file, "utf8");
        return NAMES.test(text) && (OLD_DIR.test(text) || OLD_DIR.test(f)) && !NEW_DIR.test(text);
      } catch {
        return false; // deleted, or not readable
      }
    })
    .sort();
}
