/**
 * Figma frame -> Godot 4 scene (.tscn), one node per layer.
 *   node figma-export-godot.mjs read <figma link> [--frame <name>] [--screen <name>]
 *   node figma-export-godot.mjs export <screen> [--force | --beside] [--dry-run]
 * Writes screens/<screen>.tscn and its pictures inside the game folder. Exit 3 = hand edits found.
 */

import "../lib/script-run.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "../lib/game-dir-config.mjs";
import { emitTscn, GODOT_CAPS } from "./figma-emit-godot.mjs";
import { runCli } from "./figma-workflow.mjs";

const SKIP = new Set([".godot", ".git", "node_modules", "addons", "web-build", "android"]);
const plainName = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function fontFiles(dir, base = "") {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) return SKIP.has(e.name) || e.name[0] === "." ? [] : fontFiles(dir, rel);
    return /\.(ttf|otf|woff2?)$/i.test(e.name) ? [rel] : [];
  });
}

/** "Family/Style" -> res:// path of a font file already in the project; misses become notes. */
export function matchFonts(plan, project) {
  const texts = plan.nodes.filter((n) => n.text);
  const files = texts.length && existsSync(project) ? fontFiles(project) : [];
  const fonts = new Map();
  for (const { family, style } of texts.map((n) => n.text)) {
    const key = `${family}/${style}`;
    if (fonts.has(key)) continue;
    const named = files.map((f) => [
      f,
      plainName(
        f
          .split("/")
          .at(-1)
          .replace(/\.\w+$/, ""),
      ),
    ]);
    const want = plainName(family);
    const exact = named.find(([, n]) => n === want + plainName(style));
    const near = exact ?? named.find(([, n]) => n === want || n === `${want}regular`);
    fonts.set(key, near ? `res://${near[0]}` : null);
    if (exact || (near && plainName(style) === "regular")) continue;
    const what = near
      ? `font ${key}: only ${near[0]} is in the project`
      : `font ${key} is not in the project: add its .ttf or .otf and export again (the default font shifts sizes)`;
    plan.notes.push({ id: "", name: "fonts", how: near ? "approximated" : "dropped", what });
  }
  return fonts;
}

function viewportNote(plan, project) {
  const file = join(project, "project.godot");
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  const size = (k, d) =>
    Number(new RegExp(`window/size/viewport_${k}=(\\d+)`).exec(text)?.[1] ?? d);
  const [w, h] = [size("width", 1152), size("height", 648)];
  const { rect } = plan.nodes[0];
  if (w === Math.round(rect.w) && h === Math.round(rect.h)) return;
  const what = `the design is ${rect.w}x${rect.h} but the project viewport is ${w}x${h}`;
  plan.notes.push({ id: "", name: "viewport", how: "approximated", what });
}

export const GODOT = {
  name: "godot",
  caps: GODOT_CAPS,
  exts: ["png", "jpg", "webp"],
  projectRoot: resolveGameRoot,
  assetDir: (cfg, slug) => `${cfg.figma.assetDir.replace(/^\/+|\/+$/g, "")}/${slug}`,
  emit(plan, { slug, names, project, cfg }) {
    const dir = `res://${GODOT.assetDir(cfg, slug)}`;
    const files = new Map([...names].map(([key, name]) => [key, `${dir}/${name}`]));
    const fonts = matchFonts(plan, project);
    viewportNote(plan, project);
    const data = emitTscn(plan, { sceneName: slug, files, fonts });
    return [{ path: join(project, "screens", `${slug}.tscn`), data }];
  },
  next: () => [
    "next: import the pictures (godot --headless --import), then run the validate skill",
    "tip: put your own changes in an inherited scene; it survives every re-export",
  ],
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await runCli(GODOT, process.argv.slice(2));
