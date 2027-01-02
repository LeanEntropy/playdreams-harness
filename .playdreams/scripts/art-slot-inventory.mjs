import "./lib/script-run.mjs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// art-slot-inventory — read a build's ART SLOTS out of its own source.
//
// WHY THIS EXISTS AND NOT A HAND-WRITTEN DOCUMENT. art-grade.mjs is pure: it compares
// a frozen derivation against a "target document" describing the build. Nothing
// stopped that target document from being written by hand, and a hand-written target
// is a claim about the build, not a measurement of it — the grade would move whenever
// the prose did. This scanner derives the target from the source files, so a slot can
// only appear in the grade if it exists in the engine project.
//
// THE ANTI-GAMING RULE, which is the whole point: an `## @art-slot` annotation MUST
// sit immediately above a real assignable declaration.
//   accepts=image (default) -> an `@export var <name>: Texture2D` or
//                              `@export var <name>: Array[Texture2D]`
//   accepts=placement       -> a `func` or `var`, for a piece the derivation measured
//                              as having NO art of its own
// An annotation with nothing under it is an ERROR, not a slot. That is what stops the
// inventory from being talked up: to claim a slot you have to have written one.

export class SlotInventoryError extends Error {}

const TEXTURE_DECL = /^@export\s+var\s+([A-Za-z_]\w*)\s*:\s*(Array\[Texture2D\]|Texture2D)(?!\w)/;
const ANCHOR_DECL = /^(func|var|@export\s+var|const|static\s+func)\s/;

// Parse `key=value` pairs, honouring double quotes so a value may contain spaces or
// slashes — "blocked / covered" is a state name, not three tokens.
export function parseAnnotationArgs(text) {
  const out = {};
  const re = /([A-Za-z][\w-]*)\s*=\s*("([^"]*)"|[^\s]+)/g;
  for (const m of text.matchAll(re)) out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  for (const flag of ["nineslice", "optional"]) {
    if (new RegExp(`(^|\\s)${flag}(\\s|$)`).test(text)) out[flag] = true;
  }
  return out;
}

function parsePivot(raw) {
  if (raw === undefined) return undefined;
  const [x, y] = String(raw).split(",").map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

// The first line after the annotation block that is neither blank nor a comment.
function nextDeclaration(lines, from) {
  for (let i = from; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "" || t.startsWith("#")) continue;
    return { line: t, index: i };
  }
  return null;
}

// Pure over one file's text. Returns { slots, states }.
export function scanSource(text, file = "<memory>") {
  const lines = text.split(/\r?\n/);
  const slots = [];
  const states = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const slotAt = t.indexOf("@art-slot");
    const stateAt = t.indexOf("@art-state");
    if (!t.startsWith("#")) continue;

    if (stateAt !== -1) {
      const a = parseAnnotationArgs(t.slice(stateAt + "@art-state".length));
      if (!a.entity || !a.name || !a.mechanism)
        throw new SlotInventoryError(
          `${file}:${i + 1}: @art-state needs entity, name and mechanism`,
        );
      // A mechanism is only credible if the file actually does it. Cheap, but it is a
      // check rather than a promise: "tint" has to touch modulate, "show/hide" has to
      // touch visible.
      const needs =
        a.mechanism === "tint" ? "modulate" : /show\/hide/.test(a.mechanism) ? "visible" : null;
      if (needs && !text.includes(needs))
        throw new SlotInventoryError(
          `${file}:${i + 1}: state "${a.name}" claims mechanism "${a.mechanism}" but the file never touches \`${needs}\``,
        );
      states.push({ entity: a.entity, name: a.name, mechanism: a.mechanism });
      continue;
    }
    if (slotAt === -1) continue;

    const a = parseAnnotationArgs(t.slice(slotAt + "@art-slot".length));
    if (!a.entity || !a.piece)
      throw new SlotInventoryError(`${file}:${i + 1}: @art-slot needs entity and piece`);
    const accepts = a.accepts ?? "image";
    const decl = nextDeclaration(lines, i + 1);
    if (!decl)
      throw new SlotInventoryError(
        `${file}:${i + 1}: @art-slot "${a.piece}" has no declaration under it — an annotation is not a slot`,
      );
    if (accepts === "image") {
      const m = TEXTURE_DECL.exec(decl.line);
      if (!m)
        throw new SlotInventoryError(
          `${file}:${decl.index + 1}: @art-slot "${a.piece}" declares accepts=image but the line under it is not ` +
            `an \`@export var … : Texture2D\` — got: ${decl.line}`,
        );
      slots.push({
        id: a.piece,
        entity: a.entity,
        accepts: "image",
        property: m[1],
        isArray: m[2].startsWith("Array"),
        layer: a.layer === undefined ? 0 : Number(a.layer),
        pivot: parsePivot(a.pivot),
        nineSlice: a.nineslice === true,
        optional: a.optional === true,
        variantCount: a.variants === undefined ? 1 : Number(a.variants),
        source: `${file}:${decl.index + 1}`,
      });
      continue;
    }
    if (!ANCHOR_DECL.test(decl.line))
      throw new SlotInventoryError(
        `${file}:${decl.index + 1}: @art-slot "${a.piece}" (accepts=${accepts}) must sit above a declaration — got: ${decl.line}`,
      );
    slots.push({
      id: a.piece,
      entity: a.entity,
      accepts,
      property: null,
      isArray: false,
      layer: a.layer === undefined ? 0 : Number(a.layer),
      pivot: parsePivot(a.pivot),
      nineSlice: false,
      optional: a.optional === true,
      variantCount: 1,
      source: `${file}:${decl.index + 1}`,
    });
  }
  return { slots, states };
}

export function listGdFiles(root, readDir = readdirSync, stat = statSync) {
  const out = [];
  const walk = (dir) => {
    for (const name of readDir(dir)) {
      if (name === ".godot" || name === ".git" || name === "addons") continue;
      const full = join(dir, name);
      if (stat(full).isDirectory()) walk(full);
      else if (name.endsWith(".gd")) out.push(full);
    }
  };
  walk(root);
  return out.sort();
}

// Fold per-file scans into the entity/slot shape art-grade.mjs consumes. Layering is
// the pieces of an entity ordered by their declared layer — it is not a separate claim
// that could disagree with the slots.
export function buildTargetDoc(scans, { realAssets = [], assetMap = {} } = {}) {
  const byEntity = new Map();
  const seen = new Map();
  for (const { slots, states } of scans) {
    for (const s of slots) {
      if (seen.has(s.id))
        throw new SlotInventoryError(
          `piece "${s.id}" is declared twice — ${seen.get(s.id)} and ${s.source}. One piece, one slot.`,
        );
      seen.set(s.id, s.source);
      if (!byEntity.has(s.entity)) byEntity.set(s.entity, { id: s.entity, slots: [], states: [] });
      byEntity.get(s.entity).slots.push(s);
    }
    for (const st of states) {
      if (!byEntity.has(st.entity))
        byEntity.set(st.entity, { id: st.entity, slots: [], states: [] });
      byEntity.get(st.entity).states.push({ name: st.name, mechanism: st.mechanism });
    }
  }
  const entities = [...byEntity.values()].map((e) => {
    const ordered = [...e.slots].sort((a, b) => a.layer - b.layer);
    return {
      id: e.id,
      layering: ordered.map((s) => s.id),
      states: e.states,
      slots: ordered.map((s) => ({
        id: s.id,
        accepts: s.accepts,
        pivot: s.pivot,
        nineSlice: s.nineSlice,
        variantCount: s.variantCount,
        property: s.property,
        source: s.source,
        assetIds: realAssets.filter((a) => assetMap[a.id] === s.id).map((a) => a.id),
      })),
    };
  });
  const unmapped = realAssets.filter((a) => !assetMap[a.id]).map((a) => a.id);
  const danglingMap = Object.entries(assetMap)
    .filter(([, piece]) => !seen.has(piece))
    .map(([asset, piece]) => `${asset} -> ${piece}`);
  return { schemaVersion: 1, entities, realAssets, unmapped, danglingMap };
}

export function inventory(
  projectRoot,
  { realAssets = [], assetMap = {}, read = readFileSync } = {},
) {
  const files = listGdFiles(projectRoot);
  const scans = files.map((f) =>
    scanSource(read(f, "utf8"), f.replace(projectRoot, "").replace(/\\/g, "/")),
  );
  return buildTargetDoc(scans, { realAssets, assetMap });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const arg = (f) => {
    const i = argv.indexOf(f);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      console.error(`${f} needs a value`);
      process.exit(1);
    }
    return v;
  };
  const project = arg("--project");
  const mapPath = arg("--asset-map");
  if (!project) {
    console.error(
      "usage: art-slot-inventory.mjs --project <godot-project-dir> [--asset-map <json>] [--out <json>]",
    );
    process.exit(1);
  }
  let realAssets = [];
  let assetMap = {};
  if (mapPath) {
    const doc = JSON.parse(readFileSync(mapPath, "utf8"));
    realAssets = doc.realAssets ?? [];
    assetMap = Object.fromEntries(Object.entries(doc.map ?? {}).map(([k, v]) => [k, v.piece ?? v]));
  }
  try {
    const doc = inventory(project, { realAssets, assetMap });
    const out = arg("--out");
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    if (out) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(out, text);
      console.log(
        `[V] ${doc.entities.length} entities, ${doc.entities.reduce((a, e) => a + e.slots.length, 0)} slots -> ${out}`,
      );
    } else {
      process.stdout.write(text);
    }
    if (doc.danglingMap.length) {
      console.error(
        `[X] asset map points at pieces that do not exist: ${doc.danglingMap.join(", ")}`,
      );
      process.exit(1);
    }
  } catch (e) {
    console.error(`[X] ${e.message}`);
    process.exit(1);
  }
}
