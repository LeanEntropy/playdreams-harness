/**
 * Scene Parser
 * Extracts signal connections and structure from .tscn files.
 * Ported from Orca Engine's enhanced_godot_parser.py patterns.
 */

import { createHash } from "node:crypto";
import type { SceneIndex, SceneSignalConnection } from "./types";

// Regex patterns for .tscn parsing
const PATTERNS = {
  // External resources (scripts, scenes, etc.)
  extResource: /\[ext_resource[^\]]*path="([^"]+)"[^\]]*type="([^"]+)"[^\]]*id="([^"]+)"/g,

  // Node definitions
  nodeHeader: /\[node\s+name="([^"]+)"(?:\s+type="([^"]+)")?(?:\s+parent="([^"]*)")?/g,

  // Script attachment
  scriptAttach: /script\s*=\s*ExtResource\s*\(\s*"([^"]+)"\s*\)/,

  // Scene instances
  sceneInstance: /instance\s*=\s*ExtResource\s*\(\s*"([^"]+)"\s*\)/,

  // Signal connections (at end of file)
  connection: /\[connection\s+signal="([^"]+)"\s+from="([^"]*)"\s+to="([^"]*)"\s+method="([^"]+)"\]/g,
};

/**
 * Parse a .tscn scene file and extract metadata.
 */
export function parseScene(
  content: string,
  filePath: string,
  lastModified: number,
): SceneIndex {
  const checksum = createHash("md5").update(content).digest("hex");

  // Build external resource map
  const extResources: Map<string, { path: string; type: string }> = new Map();
  let resMatch: RegExpExecArray | null;
  const resPattern = new RegExp(PATTERNS.extResource.source, "gm");

  while ((resMatch = resPattern.exec(content)) !== null) {
    let path = resMatch[1];
    if (path.startsWith("res://")) {
      path = path.slice(6);
    }
    extResources.set(resMatch[3], { path, type: resMatch[2] });
  }

  // Find root node
  let rootType = "Node";
  let rootName = "Root";
  const nodePattern = new RegExp(PATTERNS.nodeHeader.source, "gm");
  const firstNodeMatch = nodePattern.exec(content);

  if (firstNodeMatch) {
    rootName = firstNodeMatch[1];
    rootType = firstNodeMatch[2] || "Node";
  }

  // Find attached script (on root node)
  let attachedScript: string | undefined;
  const scriptMatch = content.match(PATTERNS.scriptAttach);
  if (scriptMatch) {
    const resourceId = scriptMatch[1];
    const resource = extResources.get(resourceId);
    if (resource && resource.type === "Script") {
      attachedScript = resource.path;
    }
  }

  // Extract signal connections
  const signalConnections: SceneSignalConnection[] = [];
  let connMatch: RegExpExecArray | null;
  const connPattern = new RegExp(PATTERNS.connection.source, "gm");

  while ((connMatch = connPattern.exec(content)) !== null) {
    signalConnections.push({
      signal: connMatch[1],
      from: connMatch[2] || ".",
      to: connMatch[3] || ".",
      method: connMatch[4],
    });
  }

  // Find instanced scenes
  const instancedScenes: string[] = [];
  for (const [, resource] of extResources) {
    if (resource.type === "PackedScene") {
      instancedScenes.push(resource.path);
    }
  }

  return {
    path: filePath,
    rootType,
    rootName,
    attachedScript,
    signalConnections,
    instancedScenes,
    checksum,
    lastModified,
  };
}
