// art-scene-binding-unity — the Unity half of the engine-side "does anything actually LOAD this art?"
// question (the Godot analog is art-scene-binding.mjs). A Unity slot is an `@art-slot`-annotated
// `[SerializeField] Sprite` / `public Sprite|Texture2D` field on a MonoBehaviour; it is WIRED only when
// some prefab/scene MonoBehaviour whose `m_Script` guid is THAT script assigns THAT field to a guid
// that resolves to an image. THREE independent facts must agree — the script GUID, the object fileID
// carrying the assignment, and the field name — so a same-named field on a different class can never
// satisfy the slot, and an unassigned `{fileID: 0}` is an orphan, not a binding.
//
// calibrated on the read-only samples under `__fixtures__/unity/` (Task 2.2); not yet run against a
// live editor — Task 2.10. The test YAML is trimmed from the real `scene-excerpt.unity` /
// `prefab-excerpt.prefab`; any serialization shape the samples did not show stays `unsupported`.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_ARTIFACTS } from "./materiality-engines.mjs";

// An @art-slot annotation with nothing assignable under it cannot be talked into existing (the same
// anti-gaming posture as the Godot slot inventory) — it is a HARD error, never a silent skip.
export class SlotInventoryError extends Error {}
// A scene/prefab that is not `%YAML` text (Unity's binary serialization — seen in a real project, see the
// fixture README) cannot be parsed for bindings; it is reported UNSUPPORTED, never skipped as "clean".
export class UnsupportedSerializationError extends Error {}

const SCENE_EXT = ENGINE_ARTIFACTS.unity.scene; // [".prefab", ".unity"]
const IMAGE_EXT = ENGINE_ARTIFACTS.unity.image.map((e) => e.toLowerCase());
const GUID_RE = /^guid:\s*([0-9a-fA-F]{32})/m;
const SLOT_RE = /\/\/\s*@art-slot\s+(.+)$/;
// The declaration an annotation must sit immediately above: `[SerializeField] private Sprite x;` or a
// `public Sprite|Texture2D x;`. Only Sprite/Texture2D are image-bearing; anything else is unassignable.
const FIELD_RE =
  /^\s*(?:\[SerializeField\]\s*)?(?:public|private|protected|internal)\s+(?:Sprite|Texture2D)\s+([A-Za-z_]\w*)\s*;/;
const CLASS_RE = /\bclass\s+([A-Za-z_]\w*)/;
// A document header: `--- !u!<classId> &<fileID>`.
const HEADER_RE = /^---\s+!u!\d+\s+&(-?\d+)/;
const M_SCRIPT_RE = /^\s*m_Script:\s*\{fileID:\s*-?\d+,\s*guid:\s*([0-9a-fA-F]{32})/m;
// A top-level (2-space) component field assigning an object reference: `body: {fileID: N, guid: G}`.
// The guid is optional so `shadow: {fileID: 0}` still parses — then filtered out as unassigned.
const FIELD_ASSIGN_RE =
  /^ {2}([A-Za-z_]\w*):\s*\{fileID:\s*(-?\d+)(?:,\s*guid:\s*([0-9a-fA-F]{32}))?/;

const norm = (p) => String(p).replaceAll("\\", "/");
function rel(root, p) {
  const P = norm(p);
  const R = norm(root).replace(/\/+$/, "");
  return P.startsWith(`${R}/`) ? P.slice(R.length + 1) : P;
}
const isImage = (p) => IMAGE_EXT.some((e) => p.toLowerCase().endsWith(e));

// The default project reader: a shallow tree walk skipping VCS/deps/engine caches, and per-file reads.
// Callers (tests) pass their own `io` instead; the CLI calls with none and gets this.
function walk(root) {
  const skip = new Set([".git", "node_modules", "Library", "Temp", "Logs", "obj", ".vs", ".idea"]);
  const out = [];
  const rec = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (skip.has(name)) continue;
      const full = join(dir, name);
      try {
        if (statSync(full).isDirectory()) rec(full);
        else out.push(full);
      } catch {
        /* unreadable entry — skip */
      }
    }
  };
  rec(root);
  return out;
}

const defaultIo = (root) => ({ read: (p) => readFileSync(p, "utf8"), list: () => walk(root) });

function readText(io, p) {
  let t;
  try {
    t = io.read(p);
  } catch {
    return null;
  }
  return typeof t === "string" ? t : null;
}

// `entity=car piece=car-body` -> { entity, piece }.
function slotAttrs(s) {
  const attrs = {};
  for (const m of s.matchAll(/(\w+)=(\S+)/g)) attrs[m[1]] = m[2];
  return attrs;
}

// Every @art-slot field this project declares. A slot whose script has no `.meta` guid keeps
// `scriptGuid: null` — reported, but it can never match a MonoBehaviour's `m_Script`, so it is never
// bound (an unresolvable slot, not a silent pass).
export function unitySlots(projectRoot, io = defaultIo(projectRoot)) {
  const slots = [];
  for (const cs of io
    .list()
    .map(norm)
    .filter((p) => p.endsWith(".cs"))) {
    const text = readText(io, cs);
    if (text === null) continue;
    const lines = text.split(/\r?\n/);
    const relCs = rel(projectRoot, cs);
    const gm = (readText(io, `${cs}.meta`) ?? "").match(GUID_RE);
    const scriptGuid = gm ? gm[1] : null;
    let className = null;
    for (let i = 0; i < lines.length; i++) {
      const cm = lines[i].match(CLASS_RE);
      if (cm) className = cm[1];
      const sm = lines[i].match(SLOT_RE);
      if (!sm) continue;
      const fm = (lines[i + 1] ?? "").match(FIELD_RE);
      if (!fm)
        throw new SlotInventoryError(
          `@art-slot in ${relCs}:${i + 1} is not immediately above an assignable ` +
            "`[SerializeField]` / `public` Sprite|Texture2D field — an annotation with nothing under " +
            "it cannot be a slot (calibrated on __fixtures__/unity, Task 2.2).",
        );
      const attrs = slotAttrs(sm[1]);
      slots.push({
        id: attrs.piece,
        entity: attrs.entity ?? null,
        accepts: "image",
        property: fm[1],
        className,
        scriptGuid,
        source: `${relCs}:${i + 2}`,
      });
    }
  }
  return slots;
}

// guid -> project-relative asset path, from every `*.meta` (the meta path minus `.meta`).
export function guidMap(projectRoot, io = defaultIo(projectRoot)) {
  const map = new Map();
  for (const p of io
    .list()
    .map(norm)
    .filter((f) => f.endsWith(".meta"))) {
    const text = readText(io, p);
    const m = text?.match(GUID_RE);
    if (m) map.set(m[1], rel(projectRoot, p.replace(/\.meta$/, "")));
  }
  return map;
}

// Split a serialized scene/prefab into its documents. A text that is not `%YAML` is binary
// serialization — UNSUPPORTED (thrown), never an empty, all-clear result.
export function yamlDocuments(text) {
  const s = String(text ?? "");
  if (!s.startsWith("%YAML"))
    throw new UnsupportedSerializationError(
      "not a %YAML text asset — a binary-serialized Unity scene/prefab cannot be parsed for " +
        "bindings; it is UNSUPPORTED and must be reported, never silently skipped.",
    );
  const docs = [];
  let cur = null;
  for (const line of s.split(/\r?\n/)) {
    const h = line.match(HEADER_RE);
    if (h) {
      cur = { fileID: h[1], lines: [] };
      docs.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  return docs;
}

// For a `MonoBehaviour:` document: its `m_Script` guid and every object-reference field assignment
// (guid present, fileID !== 0), excluding `m_Script` itself. Non-MonoBehaviour documents -> null.
export function monoBehaviourBindings(doc) {
  const lines = doc?.lines ?? [];
  if ((lines.find((l) => l.trim().length) ?? "").trim() !== "MonoBehaviour:") return null;
  const sm = lines.join("\n").match(M_SCRIPT_RE);
  const fields = new Map();
  for (const line of lines) {
    const m = line.match(FIELD_ASSIGN_RE);
    if (!m) continue;
    const [, field, fileID, guid] = m;
    if (field === "m_Script" || fileID === "0" || !guid) continue;
    fields.set(field, { fileID, guid });
  }
  return { scriptGuid: sm ? sm[1] : null, fields };
}

// The whole binding, from the project tree: slotId -> { property, boundBy, from, resourcePaths,
// declaredAt }. A slot binds ONLY through its own script's MonoBehaviour (guid + fileID + field), and
// only to a guid that resolves to an image; `from` is `<scene>#<fileID>`; `boundBy` is "scene" | null.
export function bindProjectUnity(projectRoot, io = defaultIo(projectRoot)) {
  const slots = unitySlots(projectRoot, io);
  const gm = guidMap(projectRoot, io);
  const assignments = [];
  const unsupported = [];
  for (const p of io.list().map(norm)) {
    if (!SCENE_EXT.some((e) => p.toLowerCase().endsWith(e))) continue;
    const text = readText(io, p);
    if (text === null) continue;
    let docs;
    try {
      docs = yamlDocuments(text);
    } catch (e) {
      if (e instanceof UnsupportedSerializationError) {
        unsupported.push(rel(projectRoot, p));
        continue;
      }
      throw e;
    }
    const relP = rel(projectRoot, p);
    for (const doc of docs) {
      const mb = monoBehaviourBindings(doc);
      if (!mb?.scriptGuid) continue;
      for (const [field, ref] of mb.fields)
        assignments.push({
          scriptGuid: mb.scriptGuid,
          field,
          guid: ref.guid,
          from: `${relP}#${doc.fileID}`,
        });
    }
  }
  const bindings = {};
  for (const s of slots) {
    let b = {
      property: s.property,
      boundBy: null,
      from: null,
      resourcePaths: [],
      declaredAt: s.source,
    };
    for (const a of assignments) {
      if (a.scriptGuid !== s.scriptGuid || a.field !== s.property) continue;
      const asset = gm.get(a.guid);
      if (!asset || !isImage(asset)) continue;
      b = {
        property: s.property,
        boundBy: "scene",
        from: a.from,
        resourcePaths: [asset],
        declaredAt: s.source,
      };
      break;
    }
    bindings[s.id] = b;
  }
  return { bindings, slotCount: slots.length, unsupported };
}
