// Which files a harness release holds, and the safe way to reach one (lib/update-release.mjs checks them).
import nodeFs from "node:fs";
import path from "node:path";
import { DEV_MARKER, OVERLAY_DIR, OVERLAY_MARKER } from "./private-overlay.mjs";

export const TEMPLATE = ".playdreams/template-manifest.json";
export const fail = (code, reason) => ({ ok: false, code, reason });

export function relativeFile(rel) {
  if (typeof rel !== "string" || /[:\0]/.test(rel)) throw new Error("Invalid release path");
  const name = rel.replaceAll("\\", "/");
  if (name.split("/").some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part)))
    throw new Error("Invalid release path");
  return name;
}

// Neither a file nor any of its ancestors may redirect a read out of the checkout.
export function location(fs, root, rel, directory = false) {
  const parts = relativeFile(rel).split("/");
  let p = root;
  for (const [i, part] of parts.entries()) {
    p = path.join(p, part);
    if (!fs.lstatSync) continue;
    const stat = fs.lstatSync(p);
    const expectDir = directory || i < parts.length - 1;
    if (expectDir ? !stat.isDirectory() : !stat.isFile())
      throw new Error("Unexpected release file type");
  }
  return p;
}

// Include every engine/profile before filtering for this project. The installer
// walks whole directories and can also read a dev checkout's mirrored overlay.
// Use physical paths here so the staged tree retains the same overlay semantics.
export function releaseFiles(root, { fs = nodeFs, isExcludedPath, read, version } = {}) {
  const bytes = read ?? ((rel) => fs.readFileSync(location(fs, root, rel)));
  const manifest = JSON.parse(bytes(TEMPLATE));
  if (version != null && version !== manifest.templateVersion)
    throw fail("HASH_MISMATCH", "Template version differs from the release manifest.");
  const files = new Set([TEMPLATE]);
  const exists = (rel) => fs.existsSync(path.join(root, rel));
  const marker = DEV_MARKER.join("/");
  const overlay = OVERLAY_DIR.join("/");
  const index = `${overlay}/${OVERLAY_MARKER}`;
  const layers = [""];
  const plans = [manifest.managed ?? {}];
  if (exists(marker) && exists(index)) {
    files.add(marker);
    files.add(index);
    plans.push(JSON.parse(bytes(index)).managed ?? {});
    layers.push(`${overlay}/`);
  }
  const excludes = manifest.managed?.excludeDirectories ?? [];
  const excluded = (rel) => isExcludedPath(rel, { excludes });
  function walk(prefix, dir) {
    if (!exists(prefix + dir)) return;
    const at = location(fs, root, prefix + dir, true);
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(prefix, rel);
      } else if (!excluded(rel)) files.add(prefix + rel);
    }
  }
  for (const plan of plans) {
    for (const d of plan.directories ?? []) {
      const dir = relativeFile(d.replace(/\/+$/, ""));
      for (const prefix of layers) walk(prefix, dir);
    }
    for (const f of plan.files ?? []) {
      const rel = relativeFile(f);
      if (excluded(rel)) continue;
      const prefix = layers.find((p) => exists(p + rel));
      files.add((prefix ?? "") + rel);
    }
  }
  // Direct imports, sidecars, classification inputs and the external package seed
  // can be used even if accidentally omitted from managed.files.
  for (const rel of [
    ".playdreams/scripts/install-into.mjs",
    ".playdreams/scripts/engine-track.mjs",
    ".playdreams/scripts/mcp-build.mjs",
    ".playdreams/scripts/smoke-import.mjs",
    ".playdreams/scripts/resolve-sidecars.mjs",
    ".playdreams/scripts/model-router.mjs",
    ".playdreams/mcp-external/package.json",
    ".playdreams/seed-hashes.json",
    ".playdreams/stock-hashes.json",
  ])
    if (exists(rel)) files.add(rel);
  return [...files].sort();
}
