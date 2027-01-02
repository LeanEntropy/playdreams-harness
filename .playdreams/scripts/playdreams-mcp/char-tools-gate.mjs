// Which 3D Character Studio tools the playdreams server lists. Decided from the PROJECT, not from
// config.json, and off by default so projects that never use Characters pay no tool-list tokens:
//   - the char_ group: the project's character data root (art/characters) holds at least one
//     character (a folder with character.json). The Characters tab creates that data the first
//     time the user adds a model; the tab itself works through its HTTP routes regardless.
//   - char_sketchfab_*: SKETCHFAB_API_KEY is set in the project's own .env/.env.local (never the
//     publisher file, the OS environment or any config), independent of the char_ group.
//   - char_extensions, char_extension_preview (Unity and Godot only), and char_draft's kind `extension`: a studio extension folder is installed for
//     the project's engine (lib/studio-extension-folders.mjs), on top of the char_ group's rule.
// The facts ride on the registry's config under a Symbol, so they never serialize. They are read
// when the server starts (and when config.json changes): new tools appear after an MCP restart.
import nodeFs from "node:fs";
import { join } from "node:path";
import { resolveEnv } from "../lib/env-layers.mjs";
import { hasExtensions } from "../lib/studio-extension-folders.mjs";

export const PROJECT_FACTS = Symbol.for("playdreams.projectFacts");
export const SKETCHFAB_KEY = "SKETCHFAB_API_KEY";
const SKETCHFAB_PREFIX = "char_sketchfab_";
const OWN_LAYER = /^(main-)?project(-local)?$/;

/** True when `root`/art/characters holds a folder with a character.json. Never throws. */
export function hasCharacters(root, { fs = nodeFs } = {}) {
  if (!root) return false;
  const dir = join(root, "art", "characters");
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .some((e) => e.isDirectory() && fs.existsSync(join(dir, e.name, "character.json")));
  } catch {
    return false;
  }
}

/** True when the Sketchfab key is set (non-blank) in the project's own .env layers. Never throws. */
export function hasSketchfabKey(root, { osEnv = process.env, fs = nodeFs } = {}) {
  if (!root) return false;
  try {
    const r = resolveEnv({ root, osEnv, fs, warn: () => {} });
    return OWN_LAYER.test(r.sources[SKETCHFAB_KEY] ?? "");
  } catch {
    return false;
  }
}

export function projectFacts(root, opts = {}) {
  return Object.freeze({
    characters: hasCharacters(root, opts),
    sketchfab: hasSketchfabKey(root, opts),
    ...(hasExtensions(root, opts.engine, opts) ? { extensions: true } : {}),
  });
}

/** `config` with the project facts attached (a copy; the facts key is a Symbol). */
export function withProjectFacts(config, facts) {
  return { ...(config ?? {}), [PROJECT_FACTS]: facts };
}

export const factsOf = (config) => config?.[PROJECT_FACTS] ?? {};

/** The per-tool part of the rule; the group rule (tool-registry.mjs) still applies on top. */
export function charToolListed(name, config) {
  const facts = factsOf(config);
  if (String(name).startsWith(SKETCHFAB_PREFIX)) return facts.sketchfab === true;
  if (String(name).startsWith("char_extension") && facts.extensions !== true) return false;
  if (name === "char_extension_preview" && !["unity", "godot"].includes(config?.engine))
    return false;
  return facts.characters === true;
}

/** `def` as listed: char_draft offers its kind `extension` only in a project with an extension. */
export function charToolShape(def, config) {
  if (def.name !== "char_draft" || factsOf(config).extensions === true) return def;
  const { kind, payload } = def.inputSchema.properties;
  const { extension: _e, values: _v, ...fields } = payload.properties;
  const properties = {
    ...def.inputSchema.properties,
    kind: { ...kind, enum: kind.enum.filter((k) => k !== "extension") },
    payload: { ...payload, properties: fields },
  };
  return { ...def, inputSchema: { ...def.inputSchema, properties } };
}
