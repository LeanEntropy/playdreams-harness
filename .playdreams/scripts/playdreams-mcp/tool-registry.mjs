// Tool registry for the playdreams MCP server. A tool's group is its name prefix
// (`<group>_<tool>`); which groups are listed is decided by `.playdreams/config.json`
// (`engine`, `installProfile`) per the plan's MCP tool surface table.
import { charToolListed, charToolShape, factsOf } from "./char-tools-gate.mjs";
import { engineOf, installProfileOf } from "./config.mjs";

const ALL = () => true;
const RULES = {
  pd: ALL,
  chat: ALL,
  studio: ALL,
  art: ALL,
  // Off by default: listed per tool by the project facts (char-tools-gate.mjs), never in lite.
  char: (_engine, profile, facts) =>
    profile !== "lite" && (facts.characters === true || facts.sketchfab === true),
  assets: ALL,
  civcharts: ALL,
  godot: (engine, profile) => engine === "godot" && profile === "full",
  gdk: (_engine, profile) => profile === "full",
  templates: (engine, profile) => (engine === "godot" || engine === "unity") && profile === "full",
};

export const GROUPS = Object.keys(RULES);

/** The group of a unified tool name: the text before the first `_`. */
export const groupOf = (name) => {
  const s = String(name);
  const i = s.indexOf("_");
  return i > 0 ? s.slice(0, i) : s;
};

export function groupEnabled(group, config) {
  const rule = RULES[group];
  return rule ? rule(engineOf(config), installProfileOf(config), factsOf(config)) : false;
}

/** A tool is listed when its group is, and (char_) when the project facts allow it. */
export function toolEnabled(name, config) {
  const group = groupOf(name);
  if (!groupEnabled(group, config)) return false;
  return group === "char" ? charToolListed(name, config) : true;
}

const errorResult = (text) => ({ content: [{ type: "text", text }], isError: true });

function toResult(value) {
  if (value && typeof value === "object" && Array.isArray(value.content)) return value;
  if (typeof value === "string") return { content: [{ type: "text", text: value }] };
  const structured = value ?? {};
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

/**
 * createRegistry({ config, tools }) — a tool is
 * `{ name, description, inputSchema, annotations?, _meta?, handler(args, ctx) }`.
 * A handler may return a CallToolResult, a string, or a plain object (sent as structuredContent).
 * `redact(x)` (lib/env-known-values.mjs, Keys plan G3/G5) filters every result, every error string
 * and the error log line, so no current key value leaves through a tool; the default passes through.
 */
export function createRegistry({ config = {}, tools = [], redact = (x) => x } = {}) {
  const byName = new Map();
  let current = config;
  const enabledNames = () => [...byName.keys()].filter((n) => toolEnabled(n, current)).sort();

  const registry = {
    register(tool) {
      if (!tool?.name || typeof tool.handler !== "function")
        throw new Error("a tool needs a name and a handler");
      if (!GROUPS.includes(groupOf(tool.name))) throw new Error(`unknown group: ${tool.name}`);
      byName.set(tool.name, tool);
    },
    /** Replace every tool of `group`; true when that group is listed (a change to announce). */
    replaceGroup(group, tools) {
      for (const n of [...byName.keys()]) if (groupOf(n) === group) byName.delete(n);
      for (const t of tools) registry.register(t);
      return groupEnabled(group, current);
    },
    has: (name) => byName.has(name) && toolEnabled(name, current),
    list() {
      return enabledNames().map((n) => {
        const { handler: _h, ...def } = byName.get(n);
        return charToolShape(def, current);
      });
    },
    async call(name, args, ctx = {}) {
      if (!registry.has(name)) return redact(errorResult(`Unknown tool: ${name}`));
      try {
        return redact(toResult(await byName.get(name).handler(args ?? {}, ctx)));
      } catch (e) {
        ctx.log?.(redact(`[playdreams] tool ${name} threw: ${e?.message ?? e}`));
        return redact(errorResult(`${name} failed: ${e?.message ?? String(e)}`));
      }
    },
    /** Swap the config; true when the listed tool set changed. */
    setConfig(next) {
      const before = enabledNames().join("\n");
      current = next ?? {};
      return enabledNames().join("\n") !== before;
    },
    config: () => current,
  };
  for (const t of tools) registry.register(t);
  return registry;
}
