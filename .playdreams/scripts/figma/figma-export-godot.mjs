/**
 * Emit a Godot 4.6 .tscn from a canonical Figma UI tree. The engine-agnostic
 * front-half (fetch a Figma frame + flatten to the canonical tree) lives in
 * ./figma-canonical.mjs and is re-exported here so existing importers keep
 * working. Figma is the source of truth; Godot is the target.
 */

import "../lib/script-run.mjs";
import {
  buildCanonicalTree,
  FIGMA_API,
  fetchFrame,
  fetchImageRefs,
  imageRefsInTree,
  parseFigmaTarget,
} from "./figma-canonical.mjs";
import { hexToGodotColor, sanitizeNodeName, sanitizeTscnString } from "./figma-sanitize.mjs";

// Re-export the canonical layer so existing importers (and tests) keep working.
export {
  buildCanonicalTree,
  FIGMA_API,
  fetchFrame,
  fetchImageRefs,
  imageRefsInTree,
  parseFigmaTarget,
};

// --------------------------- tscn emitter ---------------------------------

/**
 * Assign each canonical entry a unique sanitized node name and the Godot scene
 * `parent="…"` path beneath a synthetic root Control. Entries whose parentId is
 * unknown (top level) parent to "."; nested entries get the dotted child path.
 */
function buildNodePaths(tree) {
  const usedByParent = new Map(); // parentPath -> Set of names
  const idToName = new Map();
  const idToPath = new Map(); // node's OWN path (used as a parent for children)
  const parentPathOf = new Map();
  const ids = new Set(tree.map((e) => e.id));

  const uniqueName = (parentPath, rawName) => {
    let set = usedByParent.get(parentPath);
    if (!set) {
      set = new Set();
      usedByParent.set(parentPath, set);
    }
    const base = sanitizeNodeName(rawName) || "n";
    let cand = base;
    let i = 1;
    while (set.has(cand)) {
      i += 1;
      cand = `${base}_${i}`;
    }
    set.add(cand);
    return cand;
  };

  for (const entry of tree) {
    // Top level (no known parent in this slice) sits directly under the root ".".
    const parentPath =
      entry.parentId && ids.has(entry.parentId) ? idToPath.get(entry.parentId) || "." : ".";
    const name = uniqueName(parentPath, entry.name);
    idToName.set(entry.id, name);
    parentPathOf.set(entry.id, parentPath);
    const ownPath = parentPath === "." ? name : `${parentPath}/${name}`;
    idToPath.set(entry.id, ownPath);
  }

  return { idToName, parentPathOf };
}

/**
 * Serialize a canonical tree into a Godot 4.6 `.tscn` string.
 *
 * @param {Array<object>} tree Canonical nodes (from buildCanonicalTree).
 * @param {{ sceneName?: string, assetDir?: string }} [opts]
 *   `assetDir` is the res://-relative dir for image fills (default "art/figma").
 * @returns {string} The `.tscn` file contents.
 */
export function emitTscn(tree, opts = {}) {
  const sceneName = opts.sceneName || "Screen";
  const assetDir = (opts.assetDir || "art/figma").replace(/^\/+|\/+$/g, "");
  const screenSlug = sanitizeNodeName(sceneName).toLowerCase() || "screen";

  const { idToName, parentPathOf } = buildNodePaths(tree);

  const extResources = [];
  const extByPath = new Map();
  const registerTexture = (resPath) => {
    if (extByPath.has(resPath)) {
      return extByPath.get(resPath);
    }
    const rid = `t_${extByPath.size + 1}`;
    extByPath.set(resPath, rid);
    extResources.push(`[ext_resource type="Texture2D" path="${resPath}" id="${rid}"]`);
    return rid;
  };

  const nodeLines = [];
  // Synthetic root Control, named after the scene.
  const rootName = sanitizeNodeName(sceneName) || "Screen";
  nodeLines.push(`[node name="${sanitizeTscnString(rootName)}" type="Control"]`);
  nodeLines.push("layout_mode = 3");
  nodeLines.push("anchors_preset = 15");
  nodeLines.push("");

  const pushLayout = (rect, rotation) => {
    nodeLines.push("layout_mode = 0");
    nodeLines.push(`offset_left = ${rect.x}`);
    nodeLines.push(`offset_top = ${rect.y}`);
    nodeLines.push(`offset_right = ${rect.x + rect.w}`);
    nodeLines.push(`offset_bottom = ${rect.y + rect.h}`);
    if (rotation) {
      nodeLines.push(`rotation = ${(-rotation * Math.PI) / 180.0}`);
      nodeLines.push(`pivot_offset = Vector2(${rect.w / 2}, ${rect.h / 2})`);
    }
  };

  const emitNodeHeader = (name, type, parentPath) => {
    if (parentPath === "") {
      nodeLines.push(`[node name="${sanitizeTscnString(name)}" type="${type}"]`);
    } else {
      nodeLines.push(
        `[node name="${sanitizeTscnString(name)}" type="${type}" parent="${parentPath}"]`,
      );
    }
  };

  for (const entry of tree) {
    const name = idToName.get(entry.id);
    const parentPath = parentPathOf.get(entry.id);
    const rect = entry.rect;
    const rotation = entry.rotation || 0;

    if (entry.kind === "text") {
      emitNodeHeader(name, "Label", parentPath);
      pushLayout(rect, rotation);
      nodeLines.push(`text = "${sanitizeTscnString(entry.text || "")}"`);
      // Horizontal alignment
      const ta = entry.textAlignHorizontal || "LEFT";
      if (ta === "CENTER" || ta === "JUSTIFIED") {
        nodeLines.push("horizontal_alignment = 1");
      } else if (ta === "RIGHT") {
        nodeLines.push("horizontal_alignment = 2");
      }
      const va = entry.textAlignVertical || "TOP";
      if (va === "CENTER") {
        nodeLines.push("vertical_alignment = 1");
      } else if (va === "BOTTOM") {
        nodeLines.push("vertical_alignment = 2");
      }
      if (entry.fontSize) {
        const fontSize = Math.trunc(Number(entry.fontSize)) || 0;
        nodeLines.push(`theme_override_font_sizes/font_size = ${fontSize}`);
      }
      if (entry.fill) {
        nodeLines.push(`theme_override_colors/font_color = ${hexToGodotColor(entry.fill)}`);
      }
      if (entry.visible === false) {
        nodeLines.push("visible = false");
      }
      nodeLines.push("");
      continue;
    }

    if (entry.kind === "image" && entry.imageRef) {
      // imageRef is untrusted (the canonical JSON is hand-editable). A real Figma
      // ref is a hex hash, so sanitizing is invisible in normal use; it only closes
      // the .tscn breakout path.
      const safeRef = sanitizeNodeName(entry.imageRef);
      const resPath = `res://${assetDir}/${screenSlug}/${safeRef}.png`;
      const rid = registerTexture(resPath);
      emitNodeHeader(name, "TextureRect", parentPath);
      pushLayout(rect, rotation);
      nodeLines.push(`texture = ExtResource("${rid}")`);
      nodeLines.push("expand_mode = 1");
      nodeLines.push("stretch_mode = 1");
      if (entry.visible === false) {
        nodeLines.push("visible = false");
      }
      nodeLines.push("");
      continue;
    }

    // rect / frame / group / control: ColorRect if solid fill, else Control.
    if (entry.fill) {
      emitNodeHeader(name, "ColorRect", parentPath);
      pushLayout(rect, rotation);
      nodeLines.push(`color = ${hexToGodotColor(entry.fill)}`);
    } else {
      emitNodeHeader(name, "Control", parentPath);
      pushLayout(rect, rotation);
    }
    if (entry.clipsContent) {
      nodeLines.push("clip_contents = true");
    }
    if (entry.visible === false) {
      nodeLines.push("visible = false");
    }
    nodeLines.push("");
  }

  const loadSteps = extResources.length + 1;
  const lines = [`[gd_scene load_steps=${loadSteps} format=3]`, ""];
  if (extResources.length > 0) {
    lines.push(...extResources, "");
  }
  lines.push(...nodeLines);
  return lines.join("\n").replace(/\n+$/, "\n");
}

// --------------------------- CLI verbs ------------------------------------
// READ:   node figma-export-godot.mjs read <url|key> [--frame <name>] [--screen <slug>]
// EXPORT: node figma-export-godot.mjs export <screen> [--engine godot]
//
// READ fetches a frame, flattens it, and writes .playdreams/figma/<screen>.canonical.json.
// EXPORT reads that file, downloads image fills, and writes res://screens/<screen>.tscn.
// Jen reads the live canonical JSON so hand-edits survive.

async function _writeJson(path, obj) {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function _screenSlugFromName(name) {
  return sanitizeNodeName(name).toLowerCase() || "screen";
}

async function _cliRead(args, root = ".") {
  const { join } = await import("node:path");
  const { loadJenConfig } = await import("../jen-config.mjs");
  const cfg = loadJenConfig(root);
  if (!cfg.figma?.enabled) {
    throw new Error("Figma is disabled — set JEN_FIGMA_ENABLED=true in .env (and FIGMA_PAT)");
  }
  const pat = cfg._resolved?.figmaPat;
  if (!pat) {
    throw new Error("FIGMA_PAT not set (config figma.patEnv); a paid Dev/Full seat is required");
  }
  const urlOrKey = args._[0];
  if (!urlOrKey) {
    throw new Error("usage: read <url|key> [--frame <name>] [--screen <slug>]");
  }
  const { fileKey, nodeId } = parseFigmaTarget(urlOrKey);
  if (!nodeId) {
    throw new Error("a node-id is required (pass a Figma frame URL containing ?node-id=…)");
  }
  const document = await fetchFrame({ fileKey, nodeId, pat });
  const origin = document.absoluteBoundingBox || { x: 0, y: 0 };
  const tree = buildCanonicalTree(document, origin);
  const screen = args.screen || _screenSlugFromName(args.frame || document.name || "screen");
  const outPath = join(root, ".playdreams", "figma", `${screen}.canonical.json`);
  await _writeJson(outPath, { screen, fileKey, nodeId, source: urlOrKey, tree });
  console.log(`[figma] wrote ${outPath} (${tree.length} nodes)`);
}

async function _cliExport(args, root = ".") {
  const { join } = await import("node:path");
  const { readFile, mkdir, writeFile } = await import("node:fs/promises");
  const { loadJenConfig } = await import("../jen-config.mjs");
  const cfg = loadJenConfig(root);
  const pat = cfg._resolved?.figmaPat;
  const assetDir = cfg.figma?.assetDir || "art/figma";
  const screen = args._[0];
  if (!screen) {
    throw new Error("usage: export <screen> [--engine godot]");
  }
  const engine = args.engine || "godot";
  if (engine !== "godot") {
    throw new Error(`engine "${engine}" is out of scope for this skill version (godot only)`);
  }
  const canonicalPath = join(root, ".playdreams", "figma", `${screen}.canonical.json`);
  const { tree, fileKey } = JSON.parse(await readFile(canonicalPath, "utf8"));

  // Download image fills (best effort; missing refs are skipped, not fatal).
  const refs = imageRefsInTree(tree);
  const slug = _screenSlugFromName(screen);
  if (refs.length > 0 && pat) {
    const imageUrls = await fetchImageRefs({ fileKey, pat });
    const imgDir = join(root, assetDir, slug);
    await mkdir(imgDir, { recursive: true });
    for (const ref of refs) {
      const url = imageUrls[ref];
      if (!url) {
        console.log(`[figma] [skip] no CDN url for imageRef ${ref}`);
        continue;
      }
      const resp = await globalThis.fetch(url);
      if (!resp.ok) {
        console.log(`[figma] [skip] ${resp.status} downloading ${ref}`);
        continue;
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      await writeFile(join(imgDir, `${ref}.png`), buf);
    }
  }

  const tscn = emitTscn(tree, { sceneName: screen, assetDir });
  const outDir = join(root, "screens");
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, `${slug}.tscn`);
  await writeFile(outPath, tscn, "utf8");
  console.log(`[figma] wrote ${outPath}`);
  console.log("[figma] now run the harness `validate` skill (godot --headless) to check the scene");
}

function _parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        out[key] = true;
      } else {
        out[key] = next;
        i++;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

// CLI guard — safe to run as `node figma-export-godot.mjs <verb> …` (node -e safe)
import { pathToFileURL } from "node:url";

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [verb, ...rest] = process.argv.slice(2);
  const args = _parseArgs(rest);
  const run = verb === "read" ? _cliRead : verb === "export" ? _cliExport : null;
  if (!run) {
    console.error("usage: figma-export-godot.mjs <read|export> …");
    process.exit(2);
  }
  run(args).catch((err) => {
    console.error(`[figma] ${err.message}`);
    process.exit(1);
  });
}
