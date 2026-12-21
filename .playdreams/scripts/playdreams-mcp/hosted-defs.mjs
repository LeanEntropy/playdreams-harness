// Registry definitions for one hosted group: the served upstream list, else (nothing listed yet)
// the bundled definitions of a canonical PlayDreams upstream (hosted-bundled-defs.json: name,
// description and input schema of every gdk, assets and templates tool, so a cold install with no
// key and no cache still lists them and the first call reaches the trial), else the group's
// offline fallback tools. Every handler is the forwarder's `call`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPdOrigin } from "../lib/pd-origins.mjs";
import { fallbackDefs } from "./gdk-fallback.mjs";
import { cap } from "./hosted-support.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BUNDLED_DEFS_PATH = join(HERE, "hosted-bundled-defs.json");
export const FORCED_READ_ONLY = new Set(["gdk", "templates"]);
export const CACHED_TOOLS = new Set([
  "templates_list_templates",
  "templates_get_template_manifest",
  "assets_get_asset_bank_info",
]);
export const isCacheable = (name) => name.startsWith("gdk_") || CACHED_TOOLS.has(name);
const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The bundled definitions (unified names), or [] when the file is missing or unreadable. */
export function bundledHosted(path = BUNDLED_DEFS_PATH) {
  try {
    const { tools } = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(tools) ? tools.filter((t) => typeof t?.name === "string") : [];
  } catch {
    return [];
  }
}

/** A group's bundled tools in upstream shape (the `<group>_` prefix dropped). */
export function bundledFor(group, bundled) {
  const prefix = `${group}_`;
  return bundled
    .filter((t) => t.name.startsWith(prefix))
    .map((t) => ({ ...t, name: t.name.slice(prefix.length) }));
}

/** Upstream-shaped tools → registry defs (`<group>_<name>`, capped text, forced read-only). */
export function toDefs(group, tools, call) {
  return tools
    .filter((t) => typeof t?.name === "string" && NAME_RE.test(`${group}_${t.name}`))
    .map((t) => {
      const name = `${group}_${t.name}`;
      const annotations = { ...(t.annotations ?? {}) };
      if (FORCED_READ_ONLY.has(group)) annotations.readOnlyHint = true;
      const def = {
        name,
        description: cap(t.description),
        inputSchema: t.inputSchema ?? { type: "object", properties: {} },
        handler: (args) => call(name, args),
      };
      if (t.title) def.title = cap(t.title);
      if (Object.keys(annotations).length) def.annotations = annotations;
      return def;
    });
}

/** The defs one group serves now (see the header for the order). */
export function groupDefs(st, { fallbacks, bundled, call }) {
  const group = st.u.group;
  if (st.tools.length) return toDefs(group, st.tools, call);
  const cold = isPdOrigin(st.u.url) ? bundledFor(group, bundled) : [];
  return cold.length ? toDefs(group, cold, call) : fallbackDefs(group, fallbacks, call);
}
