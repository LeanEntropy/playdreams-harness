// Which 3D Character Studio tools the playdreams server lists. Decided from the PROJECT, not from
// config.json, and off by default so projects that never use Characters pay no tool-list tokens:
//   - the char_ group: the project's character data root (art/characters) holds at least one
//     character (a folder with character.json). The Characters tab creates that data the first
//     time the user adds a model; the tab itself works through its HTTP routes regardless.
//   - char_sketchfab_*: SKETCHFAB_API_KEY is set in the project's own .env/.env.local (never the
//     publisher file, the OS environment or any config), independent of the char_ group.
// The facts ride on the registry's config under a Symbol, so they never serialize. They are read
// when the server starts (and when config.json changes): new tools appear after an MCP restart.
import nodeFs from "node:fs";
import { join } from "node:path";
import { resolveEnv } from "../lib/env-layers.mjs";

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
  return facts.characters === true;
}
