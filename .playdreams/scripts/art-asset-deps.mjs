// The dependencies of one art asset inside one checkout: the files that change how it imports or
// previews. One module serves both the preview key / presentation revision and the import copy.
//
//   assetDeps(checkoutRoot, rel, { fsLike, members }) -> [{ rel, sha256 }]  sorted by rel
//     - engine sidecars  <file>.import (Godot), <file>.meta (Unity)
//     - same-stem sheet metadata  <stem>.json / .atlas / .tres / .plist
//     - set members  (`members` = the registry record's file.members paths; the asset itself and
//       absent members are skipped)
//   Only regular files that resolve inside checkoutRoot count: a `..` path, an absolute path or a
//   symlink out of the checkout is never a dependency.
//   presentationRev(sha256, deps) -> sha256(image sha256 + sorted "rel:sha256" lines)
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathKey } from "./art-registry.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const SIDECAR_EXTS = [".import", ".meta"];
export const SHEET_EXTS = [".json", ".atlas", ".tres", ".plist"];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Forward-slash rel inside the checkout, or null for anything that escapes it. */
function cleanRel(rel) {
  if (typeof rel !== "string" || rel === "") return null;
  const r = rel.replaceAll("\\", "/");
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(r) || r.startsWith("/")) return null;
  const parts = r.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.length === 0 || parts.includes("..")) return null;
  return parts.join("/");
}

function inside(root, abs) {
  const r = relative(root, abs);
  return r !== "" && !escapesDir(r);
}

/** sha256 of rel when it is a regular file really inside root, else null. */
function hashInside(root, realRoot, rel, fsLike) {
  const abs = join(root, rel);
  try {
    if (!fsLike.statSync(abs).isFile()) return null;
    if (realRoot && fsLike.realpathSync && !inside(realRoot, fsLike.realpathSync(abs))) return null;
    return sha256(fsLike.readFileSync(abs));
  } catch {
    return null;
  }
}

export function assetDeps(checkoutRoot, rel, { fsLike = nodeFs, members = [] } = {}) {
  const own = cleanRel(rel);
  if (!own) throw new Error(`assetDeps: ${rel} is outside the checkout`);
  const root = resolve(checkoutRoot);
  let realRoot = null;
  try {
    realRoot = fsLike.realpathSync ? fsLike.realpathSync(root) : null;
  } catch {}
  const slash = own.lastIndexOf("/");
  const base = own.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const stem = own.slice(0, slash + 1) + (dot > 0 ? base.slice(0, dot) : base);
  const candidates = [
    ...SIDECAR_EXTS.map((e) => own + e),
    ...SHEET_EXTS.map((e) => stem + e).filter((r) => pathKey(r) !== pathKey(own)),
    ...(Array.isArray(members) ? members : []).map(cleanRel).filter(Boolean),
  ];
  const seen = new Set([pathKey(own)]);
  const out = [];
  for (const dep of candidates) {
    const key = pathKey(dep);
    if (seen.has(key)) continue;
    seen.add(key);
    const h = hashInside(root, realRoot, dep, fsLike);
    if (h) out.push({ rel: dep, sha256: h });
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

export function presentationRev(imageSha256, deps = []) {
  const lines = (deps ?? [])
    .map((d) => `${String(d.rel).replaceAll("\\", "/")}:${d.sha256}`)
    .sort();
  return sha256([String(imageSha256), ...lines].join("\n"));
}
