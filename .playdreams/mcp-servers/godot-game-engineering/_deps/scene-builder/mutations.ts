/**
 * Scene Document Mutations -- pure functions returning new SceneDocuments.
 */
import type {
  SceneDocument, SceneNode, SceneConnection, ExtResourceEntry,
} from "./types";
import { KNOWN_NODE_TYPES } from "./types";
import { generateResourceId, generateSubResourceId, collectExistingIds } from "./id-generator";

// ---------------------------------------------------------------------------
// Config interfaces
// ---------------------------------------------------------------------------
export interface AddNodeConfig {
  name: string; type: string; parent?: string; properties?: Record<string, string>;
}
export interface AddConnectionConfig {
  signal: string; from: string; to: string; method: string; flags?: number;
}
export interface RemoveConnectionConfig { signal: string; from: string; to: string; }
export interface AddInstanceConfig {
  name: string; parent?: string; scenePath: string; properties?: Record<string, string>;
}
export interface AddExtResourceConfig { type: string; path: string; uid?: string; }
export interface AddSubResourceConfig {
  type: string; hint?: string; properties: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function clone(doc: SceneDocument): SceneDocument { return structuredClone(doc); }

export function getNodePath(node: SceneNode): string {
  if (node.parent === undefined) return ".";
  return node.parent === "." ? node.name : `${node.parent}/${node.name}`;
}

export function findNodeByPath(doc: SceneDocument, path: string): SceneNode | undefined {
  return doc.nodes.find((n) => getNodePath(n) === path);
}

function requireNode(doc: SceneDocument, path: string): void {
  if (!findNodeByPath(doc, path)) throw new Error(`Node not found: "${path}"`);
}

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
  return dp[m][n];
}

function validateNodeType(type: string): void {
  if (KNOWN_NODE_TYPES.has(type)) return;
  let best = "", bestDist = Number.POSITIVE_INFINITY;
  for (const known of Array.from(KNOWN_NODE_TYPES)) {
    const d = levenshtein(type.toLowerCase(), known.toLowerCase());
    if (d < bestDist) { bestDist = d; best = known; }
  }
  const hint = bestDist <= 4 ? ` Did you mean "${best}"?` : "";
  throw new Error(`Unknown node type "${type}".${hint}`);
}

function findInsertIndex(nodes: SceneNode[], parent?: string): number {
  if (parent === undefined) return 0;
  let lastIndex = -1;
  for (let i = 0; i < nodes.length; i++) {
    const np = getNodePath(nodes[i]);
    if (parent === ".") {
      if (np === "." || nodes[i].parent !== undefined) lastIndex = i;
    } else if (np === parent || np.startsWith(parent + "/")) {
      lastIndex = i;
    }
  }
  return lastIndex === -1 ? nodes.length : lastIndex + 1;
}

function updateLoadSteps(doc: SceneDocument): void {
  doc.header.loadSteps = doc.extResources.length + doc.subResources.length + 1;
}

function isExtResourceUsed(nodes: SceneNode[], id: string): boolean {
  const ref = `ExtResource("${id}")`;
  return nodes.some(
    (n) => n.instanceRef === id || Object.values(n.properties).some((v) => v.includes(ref)),
  );
}

function assertNoDuplicateNode(nodes: SceneNode[], name: string, parent?: string): void {
  if (nodes.find((n) => n.name === name && n.parent === parent)) {
    const p = parent ?? "(root)";
    throw new Error("Node \"" + name + "\" already exists under parent \"" + p + "\"");
  }
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------
export function addNode(doc: SceneDocument, config: AddNodeConfig): SceneDocument {
  validateNodeType(config.type);
  const out = clone(doc);
  const { parent } = config;
  if (parent === undefined && out.nodes.some((n) => n.parent === undefined))
    throw new Error("Root node already exists");
  assertNoDuplicateNode(out.nodes, config.name, parent);
  const node: SceneNode = {
    name: config.name, type: config.type, parent,
    properties: config.properties ? { ...config.properties } : {},
  };
  out.nodes.splice(findInsertIndex(out.nodes, parent), 0, node);
  updateLoadSteps(out);
  return out;
}

export function removeNode(doc: SceneDocument, nodePath: string): SceneDocument {
  requireNode(doc, nodePath);
  const out = clone(doc);
  const removePaths = new Set<string>([nodePath]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of out.nodes) {
      const np = getNodePath(n);
      if (!removePaths.has(np) && n.parent !== undefined) {
        const parentPath = n.parent === "." ? "." : n.parent;
        if (removePaths.has(parentPath)) { removePaths.add(np); changed = true; }
      }
    }
  }
  out.nodes = out.nodes.filter((n) => !removePaths.has(getNodePath(n)));
  out.connections = out.connections.filter(
    (c) => !removePaths.has(c.from) && !removePaths.has(c.to),
  );
  out.extResources = out.extResources.filter((r) => isExtResourceUsed(out.nodes, r.id));
  updateLoadSteps(out);
  return out;
}

export function setNodeProperty(
  doc: SceneDocument, nodePath: string, key: string, value: string,
): SceneDocument {
  requireNode(doc, nodePath);
  const out = clone(doc);
  findNodeByPath(out, nodePath)!.properties[key] = value;
  return out;
}

export function removeNodeProperty(
  doc: SceneDocument, nodePath: string, key: string,
): SceneDocument {
  requireNode(doc, nodePath);
  const out = clone(doc);
  delete findNodeByPath(out, nodePath)!.properties[key];
  return out;
}

export function attachScript(
  doc: SceneDocument, nodePath: string, scriptPath: string,
): SceneDocument {
  requireNode(doc, nodePath);
  const { doc: withRes, id } = addExtResource(doc, { type: "Script", path: scriptPath });
  return setNodeProperty(withRes, nodePath, "script", `ExtResource("${id}")`);
}

export function addConnection(doc: SceneDocument, config: AddConnectionConfig): SceneDocument {
  const dup = doc.connections.find(
    (c) => c.signal === config.signal && c.from === config.from
      && c.to === config.to && c.method === config.method,
  );
  if (dup) throw new Error("Identical connection already exists");
  const out = clone(doc);
  const conn: SceneConnection = {
    signal: config.signal, from: config.from, to: config.to, method: config.method,
  };
  if (config.flags !== undefined) conn.flags = config.flags;
  out.connections.push(conn);
  return out;
}

export function removeConnection(doc: SceneDocument, config: RemoveConnectionConfig): SceneDocument {
  const out = clone(doc);
  out.connections = out.connections.filter(
    (c) => !(c.signal === config.signal && c.from === config.from && c.to === config.to),
  );
  return out;
}

export function addInstance(doc: SceneDocument, config: AddInstanceConfig): SceneDocument {
  const { doc: withRes, id } = addExtResource(doc, {
    type: "PackedScene", path: config.scenePath,
  });
  const out = clone(withRes);
  assertNoDuplicateNode(out.nodes, config.name, config.parent);
  const node: SceneNode = {
    name: config.name, parent: config.parent, instanceRef: id,
    properties: config.properties ? { ...config.properties } : {},
  };
  out.nodes.splice(findInsertIndex(out.nodes, config.parent), 0, node);
  updateLoadSteps(out);
  return out;
}

export function addExtResource(
  doc: SceneDocument, config: AddExtResourceConfig,
): { doc: SceneDocument; id: string } {
  const existing = doc.extResources.find((r) => r.path === config.path);
  if (existing) return { doc, id: existing.id };
  const out = clone(doc);
  const ids = collectExistingIds(out.extResources, out.subResources);
  const id = generateResourceId(out.extResources.length + 1, ids);
  const entry: ExtResourceEntry = { id, type: config.type, path: config.path };
  if (config.uid) entry.uid = config.uid;
  out.extResources.push(entry);
  updateLoadSteps(out);
  return { doc: out, id };
}

export function addSubResource(
  doc: SceneDocument, config: AddSubResourceConfig,
): { doc: SceneDocument; id: string } {
  const out = clone(doc);
  const ids = collectExistingIds(out.extResources, out.subResources);
  const id = generateSubResourceId(config.type, config.hint, ids);
  out.subResources.push({ id, type: config.type, properties: { ...config.properties } });
  updateLoadSteps(out);
  return { doc: out, id };
}
