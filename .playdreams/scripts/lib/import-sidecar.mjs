// Repairs the `.import` sidecars that jen-import-presets.mjs used to write: they carried the SOURCE
// path in [remap] `path=`, a field Godot reserves for its own imported file. Godot's headless
// import never finishes on one, and jen-fetch-web wrote one per fetched asset, so projects already
// hold them. Standalone on purpose: the shared import warmup (lib/godot-import.mjs) runs it in
// installs that carry no art tools.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// The exact shape the old writer produced. Godot's own sidecars always carry a uid and [deps].
const OLD_SHAPE =
  /^\[remap\]\n\nimporter="[^"]*"\ntype="[^"]*"\npath="([^"]*)"\n\n\[params\]\n([\s\S]*)$/;
const PATH_LINE = /^path="[^"]*"\r?\n/m;
// sha256 (first 16) of every params block the old writer could emit, one per distinct preset. Only
// a block still identical to one of these is ours to replace; an edited one is the user's.
const OLD_PARAMS = new Set([
  "ca535c20a92c03b6",
  "c08c314f7720cf5b",
  "36d3acb568d48e4e",
  "66a395d12c0f13f6",
  "6d8de162a26dae25",
  "0a24169e8b82b890",
  "c8d2b671296be0cf",
  "6999f5ba4556ccd1",
  "c1903b2ef136fb6d",
  "102a2c0227274742",
  "074abc93fd96aae1",
  "29271ed56dee5bdd",
  "c76b835d3b8748e3",
]);

/**
 * What an old sidecar needs: "rewrite" (untouched old output), "strip" (the old header over params
 * someone edited: only the bad line may go) or null (not ours; never touched).
 */
export function brokenSidecar(text, sidecar) {
  const m = OLD_SHAPE.exec(text.replaceAll("\r\n", "\n"));
  if (!m || path.posix.basename(m[1]) !== path.basename(sidecar, ".import")) return null;
  const hash = createHash("sha256").update(m[2]).digest("hex").slice(0, 16);
  return OLD_PARAMS.has(hash) ? "rewrite" : "strip";
}

/** The broken sidecars under `gameDir`: [{ rel, kind }]. Hidden folders are skipped, as in Godot. */
export function findBrokenSidecars(gameDir) {
  const found = [];
  const walk = (rel) => {
    let entries = [];
    try {
      entries = readdirSync(path.join(gameDir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && !e.name.startsWith(".")) walk(at);
      if (!e.isFile() || !e.name.endsWith(".import")) continue;
      try {
        const kind = brokenSidecar(readFileSync(path.join(gameDir, at), "utf8"), at);
        if (kind) found.push({ rel: at, kind });
      } catch {
        /* unreadable: Godot reports it */
      }
    }
  };
  walk("");
  return found;
}

/**
 * Fix `found`; returns the paths fixed. `render(assetRel)` gives untouched old output its corrected
 * preset; without it (no art tools installed), and for edited params, only the bad line goes.
 */
export function repairSidecars(gameDir, { render, found = findBrokenSidecars(gameDir) } = {}) {
  const fixed = [];
  for (const { rel, kind } of found) {
    const file = path.join(gameDir, rel);
    try {
      const fresh = kind === "rewrite" ? render?.(rel.slice(0, -".import".length)) : undefined;
      writeFileSync(file, fresh ?? readFileSync(file, "utf8").replace(PATH_LINE, ""));
      fixed.push(rel);
    } catch (e) {
      console.error(`[import] could not repair ${rel}: ${e.code ?? e.message}`);
    }
  }
  return fixed;
}

// Pure: the `.import` sidecars in a file list.
export const importSidecars = (files) => files.filter((f) => f.endsWith(".import"));

// Pure (I033): sidecars present `after` that were not there `before` and lie outside every
// `expect` path (a res:// or project-relative file or directory prefix).
export function unexpectedImports(before, after, expect = []) {
  const was = new Set(before);
  const prefixes = expect.map((e) =>
    String(e)
      .replace(/^res:\/\//, "")
      .replaceAll("\\", "/")
      .replace(/^\.\//, "")
      .replace(/\/$/, ""),
  );
  return after.filter(
    (f) =>
      !was.has(f) &&
      !prefixes.some((p) => p && (f === p || f.startsWith(`${p}/`) || f.startsWith(`${p}.`))),
  );
}
