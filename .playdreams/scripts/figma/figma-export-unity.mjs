/**
 * Figma frame -> Unity UGUI prefab, one GameObject per layer.
 *   node figma-export-unity.mjs read <figma link> [--frame <name>] [--screen <name>]
 *   node figma-export-unity.mjs export <screen> [--force | --beside] [--dry-run]
 * Writes Assets/Editor/Figma/FigmaBuild_<Screen>.cs (plus FigmaUi.cs) and the pictures; running the
 * builder in the editor makes Assets/UI/Figma/<screen>.prefab. Exit 3 = hand edits found.
 */

import "../lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "../lib/game-dir-config.mjs";
import { emitUnityBuilder, UNITY_CAPS } from "./figma-emit-unity.mjs";
import { sanitizeClassName } from "./figma-sanitize.mjs";
import { runCli } from "./figma-workflow.mjs";

const ASSETS = "Assets/UI/Figma";
const HELPER = new URL("./unity/FigmaUi.cs", import.meta.url);

export const UNITY = {
  name: "unity",
  caps: UNITY_CAPS,
  exts: ["png", "jpg", "gif"],
  projectRoot: resolveGameRoot,
  assetDir: (_cfg, slug) => `${ASSETS}/${slug}`,
  emit(plan, { slug, names, project }) {
    const files = new Map([...names].map(([key, name]) => [key, `${ASSETS}/${slug}/${name}`]));
    const editor = join(project, "Assets", "Editor", "Figma");
    const data = emitUnityBuilder(plan, { slug, assetDir: ASSETS, files });
    return [
      { path: join(editor, "FigmaUi.cs"), data: readFileSync(HELPER) },
      { path: join(editor, `FigmaBuild_${sanitizeClassName(slug)}.cs`), data },
    ];
  },
  next: (slug) => [
    `next: in the Unity editor (unity MCP), refresh assets and call FigmaBuild_${sanitizeClassName(slug)}.Build()`,
    `(menu PlayDreams/Figma/Build ${slug}), then run unity-validate and unity-capture`,
    "tip: put your own changes in a prefab variant; it survives every rebuild",
  ],
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await runCli(UNITY, process.argv.slice(2));
