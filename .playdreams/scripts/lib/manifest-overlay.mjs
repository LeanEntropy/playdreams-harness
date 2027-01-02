// The optional PRIVATE manifest overlay: the `overlay.json` of the dev checkout's private overlay
// (lib/private-overlay.mjs; never active in a game project), same shape as template-manifest.json's managed.{directories,files}. It
// lists add-on files a harness checkout may or may not carry; their bytes live in the overlay's
// mirror, which install-into reads through withOverlayFs. Merged when present, ignored when absent
// or unreadable, so the shipped manifest never names a file the public tree lacks.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { findPrivateOverlay, OVERLAY_MARKER } from "./private-overlay.mjs";

function readOverlay(root, fsLike) {
  try {
    const dir = findPrivateOverlay(root, { fsLike });
    return dir ? JSON.parse(fsLike.readFileSync(nodePath.join(dir, OVERLAY_MARKER), "utf8")) : null;
  } catch {
    return null;
  }
}

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

/** The overlay's { directories, files } under `root`; empty lists when absent or unreadable. */
export function readManifestOverlay(root, { fsLike = nodeFs } = {}) {
  const o = readOverlay(root, fsLike);
  return { directories: strings(o?.managed?.directories), files: strings(o?.managed?.files) };
}

/**
 * Install-surface prefixes the overlay's add-ons generate in a project (its `projected` list, e.g. a
 * projected skill dir). Tests that pin a fresh install's surfaces leave these out, so the pin holds
 * with or without the overlay. [] when absent.
 */
export function overlayProjected(root, { fsLike = nodeFs } = {}) {
  return strings(readOverlay(root, fsLike)?.projected);
}

/** A copy of `manifest` whose managed.directories/files include the overlay's (de-duplicated). */
export function withManifestOverlay(manifest, root, opts) {
  const o = readManifestOverlay(root, opts);
  if (!o.directories.length && !o.files.length) return manifest;
  const m = manifest?.managed ?? {};
  const merge = (a = [], b = []) => [...new Set([...a, ...b])];
  return {
    ...manifest,
    managed: {
      ...m,
      directories: merge(m.directories, o.directories),
      files: merge(m.files, o.files),
    },
  };
}
