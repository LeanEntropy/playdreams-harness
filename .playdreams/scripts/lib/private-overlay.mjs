// The optional PRIVATE overlay: add-on files only the harness DEV checkout carries (licence-restricted
// knowledge, maintainer-only kits). It lives at ONE fixed path and MIRRORS the checkout's layout:
// `<overlay>/<rel>` stands in for `<root>/<rel>` when `<root>/<rel>` is absent. It activates only in
// a real dev checkout: the root holds the harness template manifest, the dev-repo marker file and the
// overlay's own overlay.json. Nothing is ever scanned, so a game project (or the public tree, where
// that directory does not exist) behaves exactly as if this module did not exist, whatever
// look-alike folders it holds.
//
// overlay.json: { managed: { directories, files }, projected } — the manifest overlay
// (lib/manifest-overlay.mjs).
import nodeFs from "node:fs";
import nodePath from "node:path";

const DEV = "harness-dev"; // the harness repo's dev-only dir; absent from game projects
export const OVERLAY_DIR = [DEV, "private-overlay"];
export const DEV_MARKER = [DEV, "_harness-dev.md"];
export const OVERLAY_MARKER = "overlay.json";
const MANIFEST = [".playdreams", "template-manifest.json"];

/** Absolute path of the dev checkout's private overlay under `root`, or null when it has none. */
export function findPrivateOverlay(root, { fsLike = nodeFs } = {}) {
  try {
    const has = (parts) => fsLike.existsSync(nodePath.join(root, ...parts));
    if (!has(MANIFEST) || !has(DEV_MARKER) || !has([...OVERLAY_DIR, OVERLAY_MARKER])) return null;
    return nodePath.join(root, ...OVERLAY_DIR);
  } catch {
    return null;
  }
}

/** `<overlay>/<rel>` when the checkout's overlay has that path, else null. */
export function overlayPath(root, rel, { fsLike = nodeFs } = {}) {
  const dir = findPrivateOverlay(root, { fsLike });
  if (!dir) return null;
  const p = nodePath.join(dir, ...String(rel).split(/[\\/]/));
  return fsLike.existsSync(p) ? p : null;
}

/**
 * `fsLike` seen through the overlay: a read of a path under `root` that does not exist falls back to
 * the overlay's mirror, and a directory listing under `root` is the union of both. Writes and any
 * path outside `root` (or inside the overlay itself) pass straight through. Returns `fsLike`
 * unchanged when `root` has no overlay.
 */
export function withOverlayFs(fsLike, root, { overlay } = {}) {
  const dir = overlay === undefined ? findPrivateOverlay(root, { fsLike }) : overlay;
  if (!dir) return fsLike;
  const base = nodePath.resolve(root);
  const own = nodePath.resolve(dir);
  const mirror = (p) => {
    const abs = nodePath.resolve(String(p));
    const rel = nodePath.relative(base, abs);
    // escapesDir (lib/win-cmd.mjs) inlined: this module is bundled into the Godot dispatch alone.
    if (rel === ".." || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel))
      return null;
    if (abs === own || abs.startsWith(own + nodePath.sep)) return null;
    return nodePath.join(own, rel);
  };
  const real = (p) => {
    if (fsLike.existsSync(p)) return p;
    const m = mirror(p);
    return m && fsLike.existsSync(m) ? m : p;
  };
  const isDir = (p) => {
    try {
      return fsLike.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const readdirSync = (p, opts) => {
    const m = mirror(p);
    if (!m || !isDir(m)) return fsLike.readdirSync(real(p), opts);
    if (!fsLike.existsSync(p)) return fsLike.readdirSync(m, opts);
    const mine = fsLike.readdirSync(p, opts);
    const name = (e) => (typeof e === "string" ? e : e.name);
    const seen = new Set(mine.map(name));
    return [...mine, ...fsLike.readdirSync(m, opts).filter((e) => !seen.has(name(e)))];
  };
  const overrides = {
    existsSync: (p) => fsLike.existsSync(p) || Boolean(mirror(p) && fsLike.existsSync(mirror(p))),
    readFileSync: (p, ...a) => fsLike.readFileSync(real(p), ...a),
    statSync: (p, ...a) => fsLike.statSync(real(p), ...a),
    lstatSync: (p, ...a) => fsLike.lstatSync(real(p), ...a),
    copyFileSync: (src, ...a) => fsLike.copyFileSync(real(src), ...a),
    readdirSync,
  };
  return new Proxy(fsLike, {
    get(target, key) {
      if (Object.hasOwn(overrides, key)) return overrides[key];
      const v = target[key];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
