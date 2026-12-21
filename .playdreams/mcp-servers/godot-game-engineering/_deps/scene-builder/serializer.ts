/**
 * Serializes a SceneDocument back to Godot .tscn text format.
 */
import type {
  ExtResourceEntry,
  SceneConnection,
  SceneDocument,
  SceneHeader,
  SceneNode,
  SubResourceEntry,
} from "./types";

function q(value: string): string {
  return `"${value}"`;
}

function serializeHeader(header: SceneHeader, loadSteps: number): string {
  const parts = ["[gd_scene"];
  if (loadSteps > 0) {
    parts.push(`load_steps=${loadSteps}`);
  }
  parts.push(`format=${header.format}`);
  if (header.uid) {
    parts.push(`uid=${q(header.uid)}`);
  }
  return `${parts.join(" ")}]`;
}

function serializeExtResource(r: ExtResourceEntry): string {
  const parts = ["[ext_resource"];
  parts.push(`type=${q(r.type)}`);
  if (r.uid) {
    parts.push(`uid=${q(r.uid)}`);
  }
  parts.push(`path=${q(r.path)}`);
  parts.push(`id=${q(r.id)}`);
  return `${parts.join(" ")}]`;
}

function serializeSubResource(r: SubResourceEntry): string {
  const lines: string[] = [];
  lines.push(`[sub_resource type=${q(r.type)} id=${q(r.id)}]`);
  for (const [key, value] of Object.entries(r.properties)) {
    lines.push(`${key} = ${value}`);
  }
  return lines.join("\n");
}

function serializeNode(node: SceneNode): string {
  const lines: string[] = [];
  const parts = ["[node"];
  parts.push(`name=${q(node.name)}`);
  if (node.type) {
    parts.push(`type=${q(node.type)}`);
  }
  if (node.parent !== undefined) {
    parts.push(`parent=${q(node.parent)}`);
  }
  if (node.instanceRef) {
    parts.push(`instance=ExtResource(${q(node.instanceRef)})`);
  }
  lines.push(`${parts.join(" ")}]`);
  for (const [key, value] of Object.entries(node.properties)) {
    lines.push(`${key} = ${value}`);
  }
  return lines.join("\n");
}

function serializeConnection(c: SceneConnection): string {
  const parts = ["[connection"];
  parts.push(`signal=${q(c.signal)}`);
  parts.push(`from=${q(c.from)}`);
  parts.push(`to=${q(c.to)}`);
  parts.push(`method=${q(c.method)}`);
  if (c.flags !== undefined) {
    parts.push(`flags=${c.flags}`);
  }
  return `${parts.join(" ")}]`;
}

export function serializeSceneDocument(doc: SceneDocument): string {
  const loadSteps =
    doc.extResources.length + doc.subResources.length || 0;

  const sections: string[] = [];

  // Header
  sections.push(serializeHeader(doc.header, loadSteps));

  // Ext resources
  if (doc.extResources.length > 0) {
    sections.push(doc.extResources.map(serializeExtResource).join("\n"));
  }

  // Sub resources
  if (doc.subResources.length > 0) {
    sections.push(doc.subResources.map(serializeSubResource).join("\n\n"));
  }

  // Nodes
  if (doc.nodes.length > 0) {
    sections.push(doc.nodes.map(serializeNode).join("\n\n"));
  }

  // Connections
  if (doc.connections.length > 0) {
    sections.push(doc.connections.map(serializeConnection).join("\n\n"));
  }

  return `${sections.join("\n\n")}\n`;
}

export function createEmptyScene(
  rootName: string,
  rootType: string,
): SceneDocument {
  return {
    header: { format: 3, loadSteps: 0 },
    extResources: [],
    subResources: [],
    nodes: [{ name: rootName, type: rootType, properties: {} }],
    connections: [],
  };
}
