/**
 * project.godot Parser, Serializer, and Mutation Helpers
 *
 * Handles the INI-like format used by Godot's project.godot files.
 * All mutation functions are pure — they return new documents.
 */

import type {
  InputAction,
  InputEventDescriptor,
  InputEventKeyDescriptor,
  InputEventMouseDescriptor,
  ProjectGodotDocument,
  ProjectGodotSection,
} from "./types";

/** Common key names to Godot physical keycodes. */
const KEYCODE_MAP: Record<string, number> = {
  a: 65, b: 66, c: 67, d: 68, e: 69, f: 70, g: 71, h: 72, i: 73, j: 74,
  k: 75, l: 76, m: 77, n: 78, o: 79, p: 80, q: 81, r: 82, s: 83, t: 84,
  u: 85, v: 86, w: 87, x: 88, y: 89, z: 90,
  "0": 48, "1": 49, "2": 50, "3": 51, "4": 52,
  "5": 53, "6": 54, "7": 55, "8": 56, "9": 57,
  space: 32, enter: 4194309, escape: 4194305, tab: 4194306, backspace: 4194308,
  left: 4194319, right: 4194321, up: 4194320, down: 4194322,
  shift: 4194325, ctrl: 4194326, alt: 4194328,
  f1: 4194332, f2: 4194333, f3: 4194334, f4: 4194335, f5: 4194336,
  f6: 4194337, f7: 4194338, f8: 4194339, f9: 4194340, f10: 4194341,
  f11: 4194342, f12: 4194343,
};

/** Parse a project.godot file into a structured document. */
export function parseProjectGodot(content: string): ProjectGodotDocument {
  const lines = content.split(/\r?\n/);
  const doc: ProjectGodotDocument = {
    configVersion: 5,
    sections: {},
    headerComments: [],
  };

  let currentSection: ProjectGodotSection | null = null;
  let multiLineKey: string | null = null;
  let multiLineValue = "";
  let braceDepth = 0;

  for (const line of lines) {
    // Accumulating a multi-line value
    if (multiLineKey !== null && currentSection) {
      multiLineValue += `\n${line}`;
      braceDepth += countChar(line, "{") - countChar(line, "}");
      if (braceDepth <= 0) {
        currentSection.entries[multiLineKey] = multiLineValue.trim();
        multiLineKey = null;
        multiLineValue = "";
        braceDepth = 0;
      }
      continue;
    }

    const trimmed = line.trim();

    // Blank lines
    if (trimmed === "") continue;

    // Comments
    if (trimmed.startsWith(";")) {
      if (currentSection) {
        currentSection.comments.push(trimmed);
      } else {
        doc.headerComments.push(trimmed);
      }
      continue;
    }

    // config_version (top-level, before any section)
    if (!currentSection && trimmed.startsWith("config_version=")) {
      doc.configVersion = Number.parseInt(trimmed.split("=")[1], 10);
      continue;
    }

    // Section header
    const sectionMatch = trimmed.match(/^\[(\S+)\]$/);
    if (sectionMatch) {
      const name = sectionMatch[1];
      currentSection = { name, entries: {}, comments: [] };
      doc.sections[name] = currentSection;
      continue;
    }

    // Key=value entry
    if (currentSection) {
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx);
        const value = trimmed.slice(eqIdx + 1);

        // Detect multi-line value starting with {
        const openBraces = countChar(value, "{");
        const closeBraces = countChar(value, "}");
        if (openBraces > closeBraces) {
          multiLineKey = key;
          multiLineValue = value;
          braceDepth = openBraces - closeBraces;
        } else {
          currentSection.entries[key] = value;
        }
      }
    }
  }

  return doc;
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** Serialize a ProjectGodotDocument back to the project.godot text format. */
export function serializeProjectGodot(doc: ProjectGodotDocument): string {
  const parts: string[] = [];

  // Header comments
  for (const c of doc.headerComments) {
    parts.push(c);
  }
  if (doc.headerComments.length > 0) parts.push("");

  // config_version
  parts.push(`config_version=${doc.configVersion}`);
  parts.push("");

  // Sections
  const sectionNames = Object.keys(doc.sections);
  for (const name of sectionNames) {
    const section = doc.sections[name];
    // Section comments before header
    for (const c of section.comments) {
      parts.push(c);
    }
    parts.push(`[${name}]`);
    parts.push("");

    for (const [key, value] of Object.entries(section.entries)) {
      parts.push(`${key}=${value}`);
    }
    parts.push("");
  }

  return parts.join("\n");
}

function cloneDoc(doc: ProjectGodotDocument): ProjectGodotDocument {
  return {
    configVersion: doc.configVersion,
    headerComments: [...doc.headerComments],
    sections: Object.fromEntries(
      Object.entries(doc.sections).map(([k, s]) => [
        k,
        { name: s.name, entries: { ...s.entries }, comments: [...s.comments] },
      ]),
    ),
  };
}

function ensureSection(
  doc: ProjectGodotDocument,
  name: string,
): ProjectGodotSection {
  if (!doc.sections[name]) {
    doc.sections[name] = { name, entries: {}, comments: [] };
  }
  return doc.sections[name];
}

/** Set a key-value pair in a section. Creates the section if it doesn't exist. */
export function setProjectSetting(
  doc: ProjectGodotDocument,
  section: string,
  key: string,
  value: string,
): ProjectGodotDocument {
  const next = cloneDoc(doc);
  const sec = ensureSection(next, section);
  sec.entries[key] = value;
  return next;
}

/** Remove a key from a section. */
export function removeProjectSetting(
  doc: ProjectGodotDocument,
  section: string,
  key: string,
): ProjectGodotDocument {
  const next = cloneDoc(doc);
  const sec = next.sections[section];
  if (sec) {
    const { [key]: _, ...rest } = sec.entries;
    sec.entries = rest;
  }
  return next;
}

/** Register an autoload singleton. */
export function registerAutoload(
  doc: ProjectGodotDocument,
  name: string,
  scriptPath: string,
  enabled = true,
): ProjectGodotDocument {
  const prefix = enabled ? "*" : "";
  return setProjectSetting(doc, "autoload", name, `"${prefix}${scriptPath}"`);
}

/** Remove an autoload singleton. */
export function removeAutoload(
  doc: ProjectGodotDocument,
  name: string,
): ProjectGodotDocument {
  return removeProjectSetting(doc, "autoload", name);
}

function serializeKeyEvent(desc: InputEventKeyDescriptor): string {
  const keycode = KEYCODE_MAP[desc.key.toLowerCase()];
  if (keycode === undefined) {
    throw new Error(`Unknown key name: "${desc.key}"`);
  }
  const physical = desc.physical !== false;
  const physicalKeycode = physical ? keycode : 0;
  const regularKeycode = physical ? 0 : keycode;
  return (
    `Object(InputEventKey,"resource_local_to_scene":false,` +
    `"resource_name":"","device":-1,` +
    `"window_id":0,"alt_pressed":false,"shift_pressed":false,` +
    `"ctrl_pressed":false,"meta_pressed":false,` +
    `"pressed":false,"keycode":${regularKeycode},` +
    `"physical_keycode":${physicalKeycode},` +
    `"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)`
  );
}

function serializeMouseEvent(desc: InputEventMouseDescriptor): string {
  return (
    `Object(InputEventMouseButton,"resource_local_to_scene":false,` +
    `"resource_name":"","device":-1,` +
    `"window_id":0,"alt_pressed":false,"shift_pressed":false,` +
    `"ctrl_pressed":false,"meta_pressed":false,` +
    `"button_mask":0,"position":Vector2(0,0),` +
    `"global_position":Vector2(0,0),` +
    `"factor":1.0,"button_index":${desc.buttonIndex},` +
    `"canceled":false,"pressed":false,"double_click":false,"script":null)`
  );
}

/** Add an input action to the [input] section. */
export function addInputAction(
  doc: ProjectGodotDocument,
  action: InputAction,
): ProjectGodotDocument {
  const deadzone = action.deadzone ?? 0.5;
  const eventStrs = action.events.map((e) => {
    if ("key" in e) return serializeKeyEvent(e);
    if ("buttonIndex" in e) return serializeMouseEvent(e);
    throw new Error("Unknown input event descriptor type");
  });

  const value =
    `{\n"deadzone": ${deadzone},\n"events": [${eventStrs.join(", ")}]\n}`;
  return setProjectSetting(doc, "input", action.name, value);
}

/** Set a collision layer name in [layer_names]. */
export function setCollisionLayerName(
  doc: ProjectGodotDocument,
  dimension: "2d" | "3d",
  layerNumber: number,
  name: string,
): ProjectGodotDocument {
  const key = `${dimension}_physics/layer_${layerNumber}`;
  return setProjectSetting(doc, "layer_names", key, `"${name}"`);
}

export { KEYCODE_MAP };
