// ios-export-files — what export-ios.mjs reads from disk: the plugins of the game, and the exported tree.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export function readGdips(
  gameRoot,
  { existsFn = existsSync, readdirFn = readdirSync, readFileFn = readFileSync } = {},
) {
  const dir = path.join(gameRoot, "ios", "plugins");
  if (!existsFn(dir)) return [];
  const out = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const e of readdirFn(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith(".gdip"))
        out.push({ plugin: e.name.replace(/\.gdip$/, ""), text: readFileFn(p, "utf8") });
    }
  };
  try {
    walk(dir, 0);
  } catch {
    /* an unreadable plugin tree yields no expectations, and the caller reports "derived nothing" */
  }
  return out;
}

export function listTree(root, { readdirFn = readdirSync } = {}, depth = 0) {
  if (depth > 6) return [];
  let entries;
  try {
    entries = readdirFn(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    const p = path.join(root, e.name);
    out.push(p);
    // An .xcframework IS a directory; recording it and not descending keeps the list small.
    if (e.isDirectory() && !/\.(xc)?framework$/.test(e.name))
      out.push(...listTree(p, { readdirFn }, depth + 1));
  }
  return out;
}
