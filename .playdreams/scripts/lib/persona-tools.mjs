// PERSONA TOOL EXPANSION (agent base/role-layer plan D3, D8): a persona's Claude Code `tools:` list,
// expanded from its capability grants in .playdreams/personas/capabilities.json — never hand-typed
// in prose. Inputs are data files read through an injectable fsLike: the grants, the pinned hosted
// catalogue (gdk_*, godot_*, assets_*, templates_* with readOnlyHint) and a committed snapshot of
// the local server's pd/chat/studio/art tools (local-tools.json; a test keeps it equal to the live
// listing). No spawn, no network, deterministic order: named tools, then each grant in order.
//
// Grants: { server, mode: all } emits one `mcp__<server>__*` glob for a non-PlayDreams server, spelled
// as its .mcp.json key (Claude Code keeps `-` and `_` in a server name as they are, so
// framelink-figma is `mcp__framelink-figma__*`); a PlayDreams server (pd-*, any spelling) is refused —
// its tools are only ever granted by their unified names; { groups, mode } emits the unified
// mcp__playdreams__<group>_* names of those groups; { tool } names one unified tool. Read-only
// keeps only readOnlyHint === true.
//
// Project-fact groups: the server lists the char_ tools only in a project with character data
// (playdreams-mcp/char-tools-gate.mjs), so a group grant expands to them only when the inputs' facts
// say so (readToolInputs reads them from the root). A project without characters keeps the
// default tool list and its context budget; a first character makes the projection reproject.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { unifiedPrefixOf } from "./mcp-renamed.mjs";
import { hasExtensions } from "./studio-extension-folders.mjs";

export const CAPABILITIES_REL = ".playdreams/personas/capabilities.json";
export const CATALOGUE_REL = ".playdreams/scripts/playdreams-mcp/pinned-catalogue.json";
export const LOCAL_TOOLS_REL = ".playdreams/scripts/playdreams-mcp/local-tools.json";

const PD = "mcp__playdreams__";
const MODES = ["all", "read-only"];
const SPEC_KEYS = ["tools", "grants", "variants"];
const GRANT_KEYS = {
  server: ["server", "mode"],
  groups: ["groups", "mode"],
  tool: ["tool"],
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const groupOf = (name) => name.slice(0, name.indexOf("_"));

function readJson(fsLike, root, rel) {
  let text;
  try {
    text = fsLike.readFileSync(nodePath.join(root, rel), "utf8");
  } catch (e) {
    throw new Error(`${rel} unreadable (${e?.code ?? "error"})`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${rel} is not valid JSON`);
  }
}

// The char-tools-gate.mjs hasCharacters rule (a folder under art/characters with a character.json),
// restated here so persona expansion loads no env/spawn module (persona-eval import scan).
function hasCharacters(root, fsLike) {
  const dir = nodePath.join(root, "art", "characters");
  try {
    return fsLike
      .readdirSync(dir, { withFileTypes: true })
      .some(
        (e) => e.isDirectory() && fsLike.existsSync(nodePath.join(dir, e.name, "character.json")),
      );
  } catch {
    return false;
  }
}

/** A group a grant expands to only when the named project fact is true. */
export const FACT_GROUPS = Object.freeze({ char: "characters" });
/** The same for one tool, on top of its group's fact (char-tools-gate.mjs charToolListed). */
const FACT_TOOLS = Object.freeze({
  char_extensions: "extensions",
  char_extension_preview: "pictures",
});

function engineAt(root, fsLike) {
  try {
    return readJson(fsLike, root, ".playdreams/config.json").engine;
  } catch {
    return null;
  }
}

/**
 * The expansion inputs `{ capabilities, catalogue, local, facts }`; throws naming a bad file.
 * `facts.characters`: the root holds character data (never throws; false when unreadable).
 * `facts.extensions`: true when a studio extension is installed for the root's engine, else absent.
 * `facts.pictures`: the same, in an engine that draws the studio's pictures (Unity, Godot).
 */
export function readToolInputs({ fsLike = nodeFs, root = "." } = {}) {
  const capabilities = readJson(fsLike, root, CAPABILITIES_REL);
  if (!isObj(capabilities) || !isObj(capabilities.roles))
    throw new Error(`${CAPABILITIES_REL} needs a roles object`);
  const catalogue = readJson(fsLike, root, CATALOGUE_REL).tools;
  const local = readJson(fsLike, root, LOCAL_TOOLS_REL).tools;
  if (!Array.isArray(catalogue)) throw new Error(`${CATALOGUE_REL} needs a tools array`);
  if (!Array.isArray(local)) throw new Error(`${LOCAL_TOOLS_REL} needs a tools array`);
  const engine = engineAt(root, fsLike);
  const extensions = hasExtensions(root, engine, { fs: fsLike });
  return {
    capabilities,
    catalogue,
    local,
    facts: {
      characters: hasCharacters(root, fsLike),
      ...(extensions ? { extensions } : {}),
      ...(extensions && /^(unity|godot)$/.test(engine) ? { pictures: true } : {}),
    },
  };
}

// Every unified tool known: name -> readOnly (true only for an explicit readOnlyHint: true).
function knownTools({ catalogue = [], local = [] }) {
  const out = new Map();
  for (const t of catalogue) out.set(t.name, t.annotations?.readOnlyHint === true);
  for (const t of local) out.set(t.name, t.readOnlyHint === true);
  return out;
}

function grantProblems(g, i, known) {
  const where = `grants[${i}]`;
  if (!isObj(g)) return [`${where}: must be an object`];
  const kind = Object.keys(GRANT_KEYS).find((k) => Object.hasOwn(g, k));
  if (!kind) return [`${where}: needs one of ${Object.keys(GRANT_KEYS).join(", ")}`];
  const out = [];
  for (const k of Object.keys(g))
    if (!GRANT_KEYS[kind].includes(k)) out.push(`${where}: unknown key "${k}"`);
  if (kind !== "tool" && !MODES.includes(g.mode))
    out.push(`${where}: mode must be ${MODES.join(" or ")}`);
  if (kind === "server") {
    if (!isStr(g.server)) out.push(`${where}: server must be a name`);
    if (g.mode === "read-only")
      out.push(`${where}: a server grant is mode all (read-only needs groups)`);
    if (isStr(g.server) && unifiedPrefixOf(g.server))
      out.push(
        `${where}: ${g.server} is a PlayDreams server — grant { groups: ["${unifiedPrefixOf(g.server).slice(0, -1)}"] }`,
      );
  }
  if (kind === "groups") {
    const groups = new Set([...known.keys()].map(groupOf));
    if (!Array.isArray(g.groups) || !g.groups.every(isStr))
      out.push(`${where}: groups must be names`);
    else for (const n of g.groups) if (!groups.has(n)) out.push(`${where}: unknown group "${n}"`);
  }
  if (kind === "tool" && !known.has(g.tool)) out.push(`${where}: unknown tool "${g.tool}"`);
  return out;
}

function specProblems(where, spec, known) {
  if (!isObj(spec)) return [`${where}: must be an object`];
  const out = [];
  for (const k of Object.keys(spec))
    if (!SPEC_KEYS.includes(k)) out.push(`${where}: unknown key "${k}"`);
  if (!Array.isArray(spec.tools) || !spec.tools.every(isStr))
    out.push(`${where}: tools must be a list of names`);
  if (!Array.isArray(spec.grants)) out.push(`${where}: grants must be a list`);
  else
    for (const [i, g] of spec.grants.entries())
      out.push(...grantProblems(g, i, known).map((p) => `${where}.${p}`));
  return out;
}

/** Every problem with a capabilities document (empty = valid). Never throws. */
export function validateCapabilities(doc, inputs = {}) {
  if (!isObj(doc) || !isObj(doc.roles)) return ["capabilities needs a roles object"];
  const known = knownTools(inputs);
  const out = [];
  for (const [id, spec] of Object.entries(doc.roles)) {
    out.push(...specProblems(id, spec, known));
    if (spec?.variants !== undefined) {
      if (!isObj(spec.variants)) out.push(`${id}: variants must be an object`);
      else
        for (const [v, vs] of Object.entries(spec.variants)) {
          if (vs?.variants !== undefined) out.push(`${id}.${v}: a variant has no variants`);
          out.push(...specProblems(`${id}.${v}`, vs, known));
        }
    }
  }
  return out;
}

// Main-session tools a group grant never expands to: the dedicated Jen session's lifecycle is the
// orchestrator's (a dispatched agent never opens or closes it). A { tool } grant can still name one.
// Also session-to-session notes and hand-offs: main sessions only (a dispatched agent uses SendMessage).
export const MAIN_SESSION_ONLY = /^(?:studio_jen_|studio_route$|chat_send$)/;

const factOn = (facts, n) =>
  [FACT_GROUPS[groupOf(n)], FACT_TOOLS[n]].every((fact) => !fact || facts?.[fact] === true);

function expandGrant(g, known, facts) {
  const unifiedOf = (groups, readOnly) =>
    [...known]
      .filter(([n, ro]) => groups.includes(groupOf(n)) && (!readOnly || ro))
      .filter(([n]) => factOn(facts, n))
      .filter(([n]) => !MAIN_SESSION_ONLY.test(n))
      .map(([n]) => n)
      .sort();
  if (Object.hasOwn(g, "tool")) return [`${PD}${g.tool}`];
  const readOnly = g.mode === "read-only";
  if (Object.hasOwn(g, "groups")) return unifiedOf(g.groups, readOnly).map((n) => `${PD}${n}`);
  return [`mcp__${g.server}__*`];
}

/** One spec `{ tools, grants }` -> the ordered, de-duplicated tool list. Throws on a bad spec. */
export function expandTools(spec, inputs = {}) {
  const known = knownTools(inputs);
  const errs = specProblems("spec", { tools: [], grants: [], ...spec }, known);
  if (errs.length) throw new Error(`capability grants: ${errs.join("; ")}`);
  const all = [
    ...(spec.tools ?? []),
    ...(spec.grants ?? []).flatMap((g) => expandGrant(g, known, inputs.facts)),
  ];
  return [...new Set(all)];
}

/** A persona's (or its variant's) tool list from the read inputs. Throws when it has no grants. */
export function resolveTools({ id, variant = null, inputs }) {
  const role = inputs.capabilities.roles?.[id];
  const spec = variant ? role?.variants?.[variant] : role;
  if (!isObj(spec))
    throw new Error(`${CAPABILITIES_REL}: no grants for ${variant ? `${id} (${variant})` : id}`);
  const { variants: _v, ...own } = spec;
  return expandTools(own, inputs);
}
