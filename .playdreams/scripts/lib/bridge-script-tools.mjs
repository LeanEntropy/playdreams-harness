// Editor-bridge script tools for the GDScript write-time hook (hooks/validate-gdscript.mjs). A
// bridge's script tools write .gd files outside Write/Edit; WHICH tools those are is adapter data
// (`toolPrefix` + `scriptWrites`, lib/editor-bridge.mjs), never a name here. Also synthesizes the
// GDScript lines a create / modify call writes, so the hook can check them as new code.

import * as nodeFs from "node:fs";
import { join } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { shippedBridgesRel, USER_BRIDGES_REL, validAdapter } from "./editor-bridge.mjs";

const scriptToolsByRoot = new Map();

const listJson = (dir) => {
  try {
    return nodeFs
      .readdirSync(dir)
      .map(String)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
};
const readAdapter = (p) => {
  try {
    return validAdapter(JSON.parse(String(nodeFs.readFileSync(p, "utf8")).replace(/^﻿/, "")));
  } catch {
    return null;
  }
};
const addScriptWrites = (byName, a) => {
  let added = 0;
  if (!a || typeof a.toolPrefix !== "string" || !a.toolPrefix.startsWith("mcp__")) return added;
  for (const kind of ["create", "modify"])
    for (const n of Array.isArray(a.scriptWrites?.[kind]) ? a.scriptWrites[kind] : [])
      if (typeof n === "string" && n && !byName.has(`${a.toolPrefix}${n}`)) {
        byName.set(`${a.toolPrefix}${n}`, kind);
        added++;
      }
  return added;
};

/**
 * { byName: tool name -> "create" | "modify", floor: boolean }. The SHIPPED adapters' scriptWrites
 * are a fixed floor; a project adapter (.playdreams/editor-bridges, any id) can only ADD names —
 * it never removes or re-kinds a shipped one. `floor` is false when no shipped adapter declared
 * any script tool (unreadable, missing or malformed): callers then fail closed by tool-name shape.
 */
function bridgeScriptTools(root) {
  let tools = scriptToolsByRoot.get(root);
  if (tools) return tools;
  const byName = new Map();
  let shipped = 0;
  let engines = [];
  try {
    engines = nodeFs
      .readdirSync(join(root, ".playdreams", "engines"))
      .map(String)
      .sort();
  } catch {
    engines = [];
  }
  for (const engine of engines)
    for (const p of listJson(join(root, shippedBridgesRel(engine))))
      shipped += addScriptWrites(byName, readAdapter(p));
  for (const p of listJson(join(root, USER_BRIDGES_REL))) addScriptWrites(byName, readAdapter(p));
  tools = { byName, floor: shipped > 0 };
  scriptToolsByRoot.set(root, tools);
  return tools;
}

// Fail-closed shape for a script-writing bridge tool when no shipped adapter could be read.
const SCRIPT_TOOL_SHAPE = /^mcp__[^_].*?__(?:script[-_](create|modify)|(create|modify)[-_]script)$/;

/**
 * { kind: "create" | "modify", degraded } when `toolName` is an editor bridge's script-writing
 * tool, else null. `degraded`: the shipped floor was unreadable and the name matched by shape.
 */
export function bridgeScriptTool(toolName, root = HARNESS_ROOT) {
  const name = String(toolName ?? "");
  if (!name.startsWith("mcp__")) return null;
  const { byName, floor } = bridgeScriptTools(root);
  const kind = byName.get(name);
  if (kind) return { kind, degraded: false };
  if (floor) return null;
  const m = name.match(SCRIPT_TOOL_SHAPE);
  return m ? { kind: (m[1] ?? m[2]).toLowerCase(), degraded: true } : null;
}

/** "create" | "modify" when `toolName` is an editor bridge's script-writing tool, else null. */
export const bridgeScriptKind = (toolName, root = HARNESS_ROOT) =>
  bridgeScriptTool(toolName, root)?.kind ?? null;

const asList = (v) =>
  Array.isArray(v)
    ? v.map((p) => (typeof p === "string" ? p : (p?.name ?? ""))).join(", ")
    : String(v ?? "");

/** The GDScript lines a bridge create / modify call synthesizes (all new code). */
export function bridgeScriptLines(kind, input) {
  const out = [];
  if (kind === "create") {
    if (input.className) out.push(`class_name ${input.className}`);
    if (input.extends) out.push(`extends ${input.extends}`);
    if (typeof input.content === "string") out.push(input.content);
    return out;
  }
  for (const m of Array.isArray(input.modifications) ? input.modifications : []) {
    const type = String(m?.type ?? "").toLowerCase();
    if (/signal/.test(type)) out.push(`signal ${m.name ?? ""}(${asList(m.params)})`);
    else if (/var|prop/.test(type)) {
      const t = m.varType ? `: ${m.varType}` : "";
      const v = m.defaultValue != null && m.defaultValue !== "" ? ` = ${m.defaultValue}` : "";
      out.push(`var ${m.name ?? ""}${t}${v}`);
    } else if (/func|method/.test(type) || m?.body != null) {
      const r = m.returnType ? ` -> ${m.returnType}` : "";
      out.push(`func ${m.name ?? ""}(${asList(m.params)})${r}:`);
    }
    if (typeof m?.body === "string") out.push(m.body);
  }
  return out;
}
