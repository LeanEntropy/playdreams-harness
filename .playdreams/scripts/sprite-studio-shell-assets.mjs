// The shell's frozen asset allowlist and its stylesheet order, split out of sprite-studio-shell.mjs
// (which keeps the routing and the exemption) so the shell stays under the line cap as pages land.
// The terms are unchanged: every servable file's absolute path is computed HERE at module load from
// a name this file spells itself; the request is only ever a lookup key into ASSET_FILES.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// A leaf name, and only a leaf name: no separator, no dot-dot, no upper case, one known extension.
const LEAF = /^[a-z][a-z0-9-]*\.(css|js)$/;
const TYPES = { css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8" };
// The source of truth is directory -> names. The content type is DERIVED from the extension
// rather than typed a second time next to each name, so the two can never disagree.
const ASSET_DIRS = {
  "companion-assets": ["companion.css"],
  "sprite-studio-assets": [
    "sprite-studio.css",
    "sprite-studio-workspace.css",
    "sprite-studio-dark.css",
    "sprite-studio-generate.css",
    "sprite-studio-gallery.css",
    "sprite-studio-model.css",
    "sprite-studio-images.css",
    "sprite-studio-settings.css",
    "sprite-studio-open.css",
    "clip-viewer.css",
    "clip-viewer.js",
    "theme.js",
    "ss-common.js",
    "session-keeper.js",
    "studio.js",
    "list-view.js",
    "list-toolbar.js",
    "sprites-filter.js",
    "sprites-list.js",
    "picker-generate.js",
    "generate-frames.js",
    "open-picker.js",
    "sheet-edit.js",
    "sprite-view.js",
    "sprite-view-clip.js",
    "sprite-adopt.js",
    "sprite-studio-sprite.css",
    "picker-view.js",
    "picker-state.js",
    "picker-page.js",
    "picker-play.js",
    "picker-actions.js",
    "picker-clean.js",
    "picker-seam.js",
    "picker-window.js",
    "seam-core.js",
    "gallery.js",
    "gallery-view.js",
    "gallery-versions.js",
    "gallery-versions-view.js",
    "gallery-target.js",
    "gallery-target-view.js",
    "gallery-import.js",
    "gallery-video.js",
    "gallery-model.js",
    "model-runtime.js",
    "model-viewer-core.js",
    "model-viewer-policy.js",
    "model-materials.js",
    "gallery-model-view.js",
    "model-keys.js",
    "settings-viewer.js",
    "model-thumb-upload.js",
    "gallery-model-queue.js",
    "gallery-refs.js",
    "gallery-delete-view.js",
    "gallery-drawer-actions.js",
    "gallery-drawer-media.js",
    "gallery-scan-actions.js",
    "gallery-record-actions.js",
    "gallery-star.js",
    "gallery-source.js",
    "gallery-source-view.js",
    "gallery-star-view.js",
    "project-assets.js",
    "project-assets-bridge.js",
    "images.js",
    "images-view.js",
    "images-create.js",
    "settings.js",
    "settings-video.js",
    "settings-folders.js",
    "settings-screenshots.js",
    "settings-owner.js",
    "settings-pd-signin.js",
    "settings-view.js",
    "keys.js",
    "keys-view.js",
    "keys-row-view.js",
    "keys-detect-view.js",
    "keys-move.js",
    "keys-edit.js",
    "studio-call.js",
    "studio-chat.js",
    "studio-chat-model.js",
    "studio-chat-text.js",
    "studio-chat-view.js",
    "studio-chat-rows.js",
    "studio-chat-http.js",
    "studio-chat-secret.js",
    "studio-thread.js",
    "studio-delivery.js",
    "studio-chat-target.js",
    "studio-chat.css",
    "studio-chat-log.css",
    "studio-lightbox.js",
    "studio-lightbox.css",
    "studio-reducer.js",
    "studio-panes.js",
    "studio-dividers.js",
    "studio-ui.js",
    "studio-approval.js",
    "studio-capture.js",
    "studio-capture-core.js",
  ],
};

/** Every route loads the same stylesheets, in this order. */
export const STYLES = Object.freeze([
  "companion.css",
  "sprite-studio.css",
  "sprite-studio-workspace.css",
  "sprite-studio-dark.css",
  "sprite-studio-generate.css",
  "sprite-studio-gallery.css",
  "sprite-studio-model.css",
  "sprite-studio-images.css",
  "sprite-studio-settings.css",
  "sprite-studio-open.css",
  "clip-viewer.css",
  "sprite-studio-sprite.css",
  "studio-chat.css",
  "studio-chat-log.css",
  "studio-lightbox.css",
]);

function buildAllowlist() {
  const list = Object.create(null);
  const files = new Map();
  for (const [dir, names] of Object.entries(ASSET_DIRS))
    for (const name of names) {
      if (!LEAF.test(name)) throw new Error("sprite-studio: an asset name is not a bare leaf");
      list[name] = Object.freeze([dir, TYPES[name.slice(name.lastIndexOf(".") + 1)]]);
      files.set(name, join(HERE, dir, name));
    }
  return { list: Object.freeze(list), files };
}

const built = buildAllowlist();
/** Frozen, null-prototype: leaf name -> [directory, content type]. */
export const SHELL_ASSETS = built.list;
/** name -> absolute path, fixed at module load, or undefined for a name outside the allowlist. */
export const assetFile = (name) => built.files.get(name);

// ---------------------------------------------------------------------------------------------
// Extra asset maps: the generic seam for files that do not live in ASSET_DIRS (the 3D viewer's
// downloaded runtime, a dev-only plugin's files). A feature registers ONE frozen map of exact URL
// suffixes under its own prefix segment; the URL is `${ASSET_PREFIX}<prefix>/<suffix>`. The
// request stays a lookup key: a suffix outside the map is a 404 and is never resolved as a path.
//
//   registerAssetMap(prefix, { files, root, gate?, imports? }) -> unregister()
//     prefix   /^[a-z][a-z0-9-]*$/, unique.
//     files    { [suffix]: relPath | true }  suffix = "/"-joined segments of [A-Za-z0-9._-] (no
//              "." or ".." segment) with an extension in EXTRA_TYPES; true = same relative path.
//     root     (ctx) -> absolute directory the relative paths live under (e.g. a cache folder).
//     gate     async (suffix, abs, ctx) -> boolean: false = 404 (not downloaded, failed a check).
//     imports  { [specifier]: suffix | "dir/" }: merged into the page's one import map.
//   extraAsset(rest, ctx) -> Promise<{ abs, type } | null>   rest = the URL after ASSET_PREFIX
//   extraAssetListed(rest) -> boolean                        lookup only (tests, link checks)
//   importMap(urlPrefix) -> { imports } | null                  for renderShell
export const EXTRA_TYPES = Object.freeze({
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  png: "image/png",
});
const PREFIX_RE = /^[a-z][a-z0-9-]*$/;
const SEG_RE = /^[A-Za-z0-9._-]+$/;
const extraMaps = new Map(); // prefix -> { files: Map(suffix -> { rel, type }), root, gate, imports }

function suffixOk(s) {
  if (typeof s !== "string" || !s || s.length > 300) return false;
  const segs = s.split("/");
  if (!segs.every((x) => SEG_RE.test(x) && x !== "." && x !== "..")) return false;
  return Object.hasOwn(EXTRA_TYPES, s.slice(s.lastIndexOf(".") + 1));
}

export function registerAssetMap(prefix, { files, root, gate = null, imports = {} } = {}) {
  if (!PREFIX_RE.test(String(prefix))) throw new Error("asset map: bad prefix");
  if (Object.hasOwn(ASSET_DIRS, prefix) || extraMaps.has(prefix))
    throw new Error(`asset map: prefix "${prefix}" is taken`);
  if (typeof root !== "function") throw new Error("asset map: root must be a function");
  const map = new Map();
  for (const [suffix, rel] of Object.entries(files ?? {})) {
    const r = rel === true ? suffix : rel;
    if (!suffixOk(suffix) || !suffixOk(r)) throw new Error(`asset map: bad entry "${suffix}"`);
    map.set(
      suffix,
      Object.freeze({ rel: r, type: EXTRA_TYPES[suffix.slice(suffix.lastIndexOf(".") + 1)] }),
    );
  }
  const imp = Object.create(null);
  for (const [spec, target] of Object.entries(imports ?? {})) {
    const dir = target.endsWith("/");
    if (
      dir
        ? !target
            .slice(0, -1)
            .split("/")
            .every((x) => SEG_RE.test(x))
        : !map.has(target)
    )
      throw new Error(`asset map: import "${spec}" points outside the map`);
    imp[spec] = target;
  }
  extraMaps.set(prefix, Object.freeze({ files: map, root, gate, imports: Object.freeze(imp) }));
  return () => extraMaps.delete(prefix);
}

/** Whether `rest` names a registered extra asset (lookup only: no root, no gate). */
export function extraAssetListed(rest) {
  const i = String(rest).indexOf("/");
  return i > 0 && extraMaps.get(rest.slice(0, i))?.files.has(rest.slice(i + 1)) === true;
}

export async function extraAsset(rest, ctx) {
  const i = String(rest).indexOf("/");
  const m = i > 0 ? extraMaps.get(rest.slice(0, i)) : undefined;
  const entry = m?.files.get(rest.slice(i + 1));
  if (!entry) return null;
  const base = m.root(ctx);
  if (typeof base !== "string" || !base) return null;
  const abs = join(base, ...entry.rel.split("/"));
  if (m.gate && !(await m.gate(rest.slice(i + 1), abs, ctx))) return null;
  return { abs, type: entry.type };
}

export function importMap(urlPrefix) {
  const imports = {};
  for (const [prefix, m] of extraMaps)
    for (const [spec, target] of Object.entries(m.imports))
      imports[spec] = `${urlPrefix}${prefix}/${target}`;
  return Object.keys(imports).length ? { imports } : null;
}
