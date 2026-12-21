// The OWNER's settings in the project's own `.env` / `.env.local` (and, from a git worktree, the main
// checkout's pair): budget-type values the owner sets in both directions (spend limits, the default
// fix budget, the template-scan skip). Read from those FILES only, never from:
//   - the process environment: an agent can set a variable for its own command (`X=1 node …`), so a
//     process value may only TIGHTEN (spend-limits.mjs) and is otherwise ignored;
//   - the publisher file or a fallback root: neither is the project owner's own per-project file.
// The agent cannot write these files (self-unlock-guard) nor read them (block-secret-reads); the
// owner edits them in their editor or on the Studio Keys page. First non-blank value wins, in the
// resolver's layer order (lib/env-layers.mjs): .env, .env.local, the main checkout's .env, .env.local.
// Never throws: an unreadable file is skipped.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { parseEnvText } from "./env-layers.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";

const blank = (v) => v === undefined || v === null || String(v).trim() === "";

function layerFiles(root, fs) {
  const dirs = [nodePath.resolve(root)];
  let main = null;
  try {
    main = mainCheckoutRootFs(root, fs, () => {});
  } catch {}
  if (main) dirs.push(nodePath.resolve(main));
  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    const id = process.platform === "win32" ? d.toLowerCase() : d;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(nodePath.join(d, ".env"), nodePath.join(d, ".env.local"));
  }
  return out;
}

/**
 * ownerEnv(root, keys) -> { [key]: { value, file } } for every key in `keys` that one of the owner's
 * env files sets (non-blank). `file` is ".env" or ".env.local" (the main checkout's: "main .env").
 */
export function ownerEnv(root, keys, { fs = nodeFs } = {}) {
  const out = {};
  if (!root) return out;
  const want = new Set(keys);
  const files = layerFiles(root, fs);
  files.forEach((path, i) => {
    let vars;
    try {
      vars = parseEnvText(fs.readFileSync(path, "utf8"));
    } catch {
      return;
    }
    const name = `${i >= 2 ? "main " : ""}${nodePath.basename(path)}`;
    for (const [k, v] of Object.entries(vars))
      if (want.has(k) && !(k in out) && !blank(v)) out[k] = { value: String(v).trim(), file: name };
  });
  return out;
}

/** The values alone: { [key]: string }. */
export const ownerEnvValues = (root, keys, opts) =>
  Object.fromEntries(Object.entries(ownerEnv(root, keys, opts)).map(([k, v]) => [k, v.value]));
