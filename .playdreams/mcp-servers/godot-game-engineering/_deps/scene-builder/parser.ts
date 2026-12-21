/**
 * .tscn Scene File Parser
 *
 * Line-by-line state machine that produces a SceneDocument from raw .tscn content.
 * No external dependencies beyond Node.js built-ins.
 */

import type {
  ExtResourceEntry,
  SceneConnection,
  SceneDocument,
  SceneHeader,
  SceneNode,
  SubResourceEntry,
} from "./types";

type ParserState = "idle" | "sub_resource" | "node";

/** Parse a raw attribute string like `name="Foo" type="Bar" parent="."` into a Record. */
function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /(\w+)=(?:"([^"]*?)"|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[2] ?? m[3];
  }
  return attrs;
}

/** Extract the ID from an ExtResource("id") value. */
function extractExtResourceId(value: string): string | undefined {
  const m = value.match(/^ExtResource\(\s*"([^"]+)"\s*\)$/);
  return m?.[1];
}

/** Parse a property line `key = value` and return [key, value] or null. */
function parsePropertyLine(line: string): [string, string] | null {
  const idx = line.indexOf("=");
  if (idx === -1) return null;
  const key = line.slice(0, idx).trimEnd();
  const value = line.slice(idx + 1).trimStart();
  if (!key) return null;
  return [key, value];
}

/**
 * Parse a .tscn file into a SceneDocument.
 *
 * @param content - Raw text content of a .tscn file
 * @returns Fully parsed SceneDocument
 */
export function parseSceneDocument(content: string): SceneDocument {
  const header: SceneHeader = { format: 3, loadSteps: 0 };
  const extResources: ExtResourceEntry[] = [];
  const subResources: SubResourceEntry[] = [];
  const nodes: SceneNode[] = [];
  const connections: SceneConnection[] = [];

  let state: ParserState = "idle";
  let currentSubResource: SubResourceEntry | null = null;
  let currentNode: SceneNode | null = null;

  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();

    // Skip empty lines and comments
    if (line === "" || line.startsWith(";")) continue;

    // Section header line: starts with [
    if (line.startsWith("[")) {
      // Reset current collectors
      currentSubResource = null;
      currentNode = null;

      const bracketEnd = line.lastIndexOf("]");
      const inner = line.slice(1, bracketEnd === -1 ? undefined : bracketEnd);
      const spaceIdx = inner.indexOf(" ");
      const sectionType = spaceIdx === -1 ? inner : inner.slice(0, spaceIdx);
      const attrStr = spaceIdx === -1 ? "" : inner.slice(spaceIdx + 1);
      const attrs = parseAttributes(attrStr);

      switch (sectionType) {
        case "gd_scene": {
          header.format = Number(attrs.format ?? 3);
          header.loadSteps = Number(attrs.load_steps ?? 0);
          if (attrs.uid) header.uid = attrs.uid;
          state = "idle";
          break;
        }
        case "ext_resource": {
          const entry: ExtResourceEntry = {
            id: attrs.id ?? "",
            type: attrs.type ?? "",
            path: attrs.path ?? "",
          };
          if (attrs.uid) entry.uid = attrs.uid;
          extResources.push(entry);
          state = "idle";
          break;
        }
        case "sub_resource": {
          currentSubResource = {
            id: attrs.id ?? "",
            type: attrs.type ?? "",
            properties: {},
          };
          subResources.push(currentSubResource);
          state = "sub_resource";
          break;
        }
        case "node": {
          const node: SceneNode = {
            name: attrs.name ?? "",
            properties: {},
          };
          if (attrs.type) node.type = attrs.type;
          if (attrs.parent) node.parent = attrs.parent;
          if (attrs.instance) {
            const ref = extractExtResourceId(attrs.instance);
            if (ref) node.instanceRef = ref;
          }
          currentNode = node;
          nodes.push(currentNode);
          state = "node";
          break;
        }
        case "connection": {
          const conn: SceneConnection = {
            signal: attrs.signal ?? "",
            from: attrs.from ?? "",
            to: attrs.to ?? "",
            method: attrs.method ?? "",
          };
          if (attrs.flags !== undefined) conn.flags = Number(attrs.flags);
          connections.push(conn);
          state = "idle";
          break;
        }
        default:
          state = "idle";
          break;
      }
      continue;
    }

    // Property line — only meaningful in sub_resource or node states
    if (state === "sub_resource" && currentSubResource) {
      const prop = parsePropertyLine(line);
      if (prop) currentSubResource.properties[prop[0]] = prop[1];
    } else if (state === "node" && currentNode) {
      const prop = parsePropertyLine(line);
      if (prop) currentNode.properties[prop[0]] = prop[1];
    }
  }

  return { header, extResources, subResources, nodes, connections };
}
