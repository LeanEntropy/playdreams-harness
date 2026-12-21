// The `godot` group: the Godot Game Engineering tools, run in-process from the bundle that the
// release build (build-godot-dispatch.mjs, harness repo only) makes from dispatch.ts. The bundle is
// imported lazily, on the first load() (the server calls it only while the godot group is
// enabled), so a web or art project never loads it. Nothing here loads tsx or a .ts source.
//
// Only names pinned in pinned-catalogue.json are listed: the pin carries the annotations, and
// mcp-action-gate classifies every pinned writer, so a tool the gate has never seen is never
// callable here. A withheld Godot tree (engine-files rule) or a broken bundle degrades to "godot
// tools absent"; it never throws into the server.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fromUnified, toUnified, UNIFIED_GROUPS } from "../lib/pd-tool-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const GODOT_SERVER = UNIFIED_GROUPS.godot;
export const DEFAULT_BUNDLE = join(
  HERE,
  "../../mcp-servers/godot-game-engineering/dist/dispatch.mjs",
);
export const CATALOGUE_PATH = join(HERE, "pinned-catalogue.json");

/** The pinned catalogue's godot_* entries. */
export function godotCatalogue(path = CATALOGUE_PATH) {
  const { tools = [] } = JSON.parse(readFileSync(path, "utf8"));
  return tools.filter((t) => fromUnified(t.name)?.group === "godot");
}

function toTool(def, pin, mod) {
  const tool = {
    name: pin.name,
    description: def.description ?? "",
    inputSchema: def.inputSchema ?? { type: "object", properties: {} },
    handler: (args) => mod.callTool(def.name, args),
  };
  if (pin.annotations) tool.annotations = { ...pin.annotations };
  if (pin._meta) tool._meta = { ...pin._meta };
  return tool;
}

/**
 * createGodotBridge({ bundlePath, catalogue }) → { load(), status() }. load() resolves to the
 * registry tools (once; later calls reuse the result), or [] when the Godot tools are absent.
 */
export function createGodotBridge({ bundlePath = DEFAULT_BUNDLE, catalogue } = {}) {
  let state = "idle";
  let reason = null;
  let pending = null;

  async function importTools() {
    if (!existsSync(bundlePath)) {
      state = "absent";
      reason = "the Godot server tree is not installed in this project";
      return [];
    }
    try {
      const pins = new Map((catalogue ?? godotCatalogue()).map((t) => [t.name, t]));
      const mod = await import(pathToFileURL(bundlePath).href);
      if (!Array.isArray(mod.ALL_TOOLS) || typeof mod.callTool !== "function")
        throw new Error("the bundle exports no ALL_TOOLS/callTool");
      const tools = [];
      for (const def of mod.ALL_TOOLS) {
        const pin = pins.get(toUnified(GODOT_SERVER, def?.name));
        if (pin) tools.push(toTool(def, pin, mod));
      }
      state = "loaded";
      return tools;
    } catch (e) {
      state = "absent";
      reason = `the Godot bundle did not load: ${e?.message ?? e}`;
      return [];
    }
  }

  return {
    load() {
      pending ??= importTools();
      return pending;
    },
    status: () => ({ state, reason }),
  };
}
