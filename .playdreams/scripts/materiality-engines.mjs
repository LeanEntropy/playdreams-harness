// materiality-engines — the per-engine artifact table and the one-visual-asset-root rule,
// split out of materiality.mjs so the engine adapter and the route can read the SAME table
// without importing the whole materiality CLI. materiality.mjs re-exports every symbol here,
// so its existing importers are unchanged.
//
// ONE VISUAL-ASSET ROOT, AND IT IS `art/` (director, 2026-08-15). `assets/`, `sprites/`,
// `textures/`, `images/` may not exist as siblings — if wanted at all they are subdirectories
// (`art/textures/`). `art` and not `assets` because Unity's project root is mandatorily
// `Assets/`, so an `assets/` convention yields `Assets/assets/`; `art/` composes cleanly on
// Godot (`<gameDir>/art`), Unity (`Assets/art`) and Web (`<gameDir>/art`) alike.
import { statSync } from "node:fs";
import { join, relative } from "node:path";
import { norm } from "./name-match.mjs";

// The per-engine artifact mapping. One concept table, three engines — the rule is engine
// agnostic and only its spellings differ.
//
//   screen / popup / HUD  godot .tscn        unity .prefab/.unity   web serialised scene or DOM
//   gameplay object       godot .tscn/.tres  unity .prefab/.asset   web sprite + object descriptor
//   texture / icon        an image file on every engine
//   level                 an EDITABLE DATA RESOURCE — .tres/.json/.csv | .asset/data | JSON
//
// `assetRoot` is an OPTIONAL per-engine override of the one visual-asset root name (`art`);
// no engine sets it today — it exists for Task 3.1, and every reader falls back to ASSET_ROOT.
export const ENGINE_ARTIFACTS = {
  godot: {
    scene: [".tscn", ".scn"],
    object: [".tscn", ".scn", ".tres", ".res"],
    image: [".png", ".jpg", ".jpeg", ".webp", ".svg", ".exr", ".ktx", ".bmp", ".tga"],
    level: [".tres", ".res", ".json", ".csv"],
    markers: ["project.godot"],
    // Where the ONE visual-asset root must live. Godot can only import under res://, which is
    // the engine project root — an `art/` beside it is unreachable by the engine.
    assetParent: (gameRoot) => gameRoot,
  },
  unity: {
    scene: [".prefab", ".unity"],
    object: [".prefab", ".asset"],
    image: [".png", ".jpg", ".jpeg", ".webp", ".svg", ".exr", ".psd", ".tga", ".bmp"],
    level: [".asset", ".json", ".csv"],
    markers: ["ProjectSettings/ProjectVersion.txt", "Assets"],
    assetParent: (gameRoot) => join(gameRoot, "Assets"),
  },
  web: {
    // A web "scene" is a serialised scene or a DOM description — the emitted overlay bundle,
    // not a runtime-only builder function.
    scene: [".json", ".html"],
    object: [".json"],
    image: [".png", ".jpg", ".jpeg", ".webp", ".svg", ".avif", ".gif"],
    level: [".json"],
    markers: ["package.json"],
    assetParent: (gameRoot) => gameRoot,
  },
};

// The one permitted visual-asset root, and the names that must never appear beside it.
export const ASSET_ROOT = "art";
export const RIVAL_ASSET_ROOTS = ["assets", "sprites", "textures", "images", "img", "gfx"];

// The canonical visual-asset root PATH for a spec under a game root: the engine-resolved
// parent joined with the spec's root name (its `assetRoot` override, else `art`).
export function canonicalAssetRoot(spec, gameRoot) {
  return join(spec.assetParent(gameRoot), spec.assetRoot ?? ASSET_ROOT);
}

// ── the visual-asset root ────────────────────────────────────────────────────
// Exactly ONE root, named `art` (or the spec's override), in the engine-resolved place. Two
// roots, a wrongly named root, a root outside the engine project, and NO root at all are each
// a violation.
export function assetRootVerdict({ root, gameRoot, spec, wantsImages }) {
  const rootName = spec.assetRoot ?? ASSET_ROOT;
  // When the spec pins a non-default root name, that name is canonical, not a rival.
  const rivals = spec.assetRoot
    ? RIVAL_ASSET_ROOTS.filter((n) => n !== rootName)
    : RIVAL_ASSET_ROOTS;
  const canonical = canonicalAssetRoot(spec, gameRoot);
  const isDir = (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const parents = [...new Set([root, gameRoot, spec.assetParent(gameRoot)])];
  // Keyed case-insensitively: one directory found twice under two spellings is not two roots.
  const hits = new Map();
  for (const p of parents)
    for (const name of [rootName, ...rivals]) {
      const dir = join(p, name);
      // Unity's `Assets/` IS the project root, not a visual-asset root — it is where the one
      // `art/` must live, and flagging it would make the rule unsatisfiable on Unity. Compared
      // case-INSENSITIVELY: on Windows `join(gameRoot,"assets")` resolves to `Game/Assets`, so a
      // case-sensitive compare let Unity's own project root read as a rival visual-asset root.
      if (dir.toLowerCase() === spec.assetParent(gameRoot).toLowerCase()) continue;
      if (isDir(dir))
        hits.set(dir.toLowerCase(), relative(root, dir).replaceAll("\\", "/") || name);
    }
  const found = [...hits.values()];
  const rel = (p) => relative(root, p).replaceAll("\\", "/");

  if (found.length > 1)
    return {
      status: "violated",
      expected: [rel(canonical)],
      found,
      missing: [],
      why: `${found.length} visual-asset roots exist (${found.join(", ")}) — the rule is ONE, and it is \`${rootName}/\`. Merge the others into it as SUBDIRECTORIES (art/textures/, art/ui/) and delete them.`,
    };
  if (!found.length)
    return {
      status: wantsImages ? "violated" : "unknown",
      expected: [rel(canonical)],
      found: [],
      missing: [rel(canonical)],
      why: `no visual-asset root exists. The design calls for textures and icons, so an absent \`${rootName}/\` is a violation, not an exemption — create ${rel(canonical)}.`,
    };
  const only = found[0];
  if (norm(only.split("/").pop()) !== norm(rootName))
    return {
      status: "violated",
      expected: [rel(canonical)],
      found,
      missing: [],
      why: `the visual-asset root is \`${only}\` — rename it to \`${rel(canonical)}\`. \`art\` and not \`assets\` because Unity's project root is mandatorily \`Assets/\`, so an assets convention yields \`Assets/assets/\`.`,
    };
  if (rel(canonical) !== only)
    return {
      status: "violated",
      expected: [rel(canonical)],
      found,
      missing: [],
      why: `the visual-asset root \`${only}\` sits OUTSIDE the engine project — the engine cannot import it (Godot loads only under res:// = ${rel(gameRoot)}). Move it to \`${rel(canonical)}\`.`,
    };
  return {
    status: "satisfied",
    expected: [rel(canonical)],
    found,
    missing: [],
    why: `one visual-asset root, \`${only}\`, in the engine project`,
  };
}
