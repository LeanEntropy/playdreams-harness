/**
 * Scene manipulation action handlers for the MCP server.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import {
  createEmptyScene,
  parseSceneDocument,
  serializeSceneDocument,
  addNode,
  removeNode,
  setNodeProperty,
  attachScript,
  addConnection,
  addInstance,
} from "../_deps/scene-builder";
import type { SceneDocument } from "../_deps/scene-builder";

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

export function actionSuccess(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function actionError(error: string): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ error }, null, 2) }], isError: true };
}

function getArg(args: unknown, key: string): string | undefined {
  return (args as Record<string, unknown>)?.[key] as string | undefined;
}

function requireArg(args: unknown, key: string): string {
  const val = getArg(args, key);
  if (!val) throw new Error(`Missing required parameter: ${key}`);
  return val;
}

async function writeScene(fullPath: string, doc: SceneDocument): Promise<void> {
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, serializeSceneDocument(doc), "utf-8");
}

async function readAndParse(fullPath: string): Promise<SceneDocument> {
  const content = await readFile(fullPath, "utf-8");
  return parseSceneDocument(content);
}

export async function handleCreateScene(args: unknown): Promise<ToolResult> {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const rootName = requireArg(args, "root_name");
    const rootType = requireArg(args, "root_type");
    const scriptPath = getArg(args, "script_path");
    const uid = getArg(args, "uid");
    const children = (args as Record<string, unknown>)?.children as
      Array<{ name: string; type: string; parent?: string; properties?: Record<string, string> }> | undefined;

    let doc = createEmptyScene(rootName, rootType);
    if (uid) doc.header.uid = uid;
    if (scriptPath) doc = attachScript(doc, rootName, scriptPath);
    if (children) {
      for (const child of children) {
        doc = addNode(doc, {
          name: child.name,
          type: child.type,
          parent: child.parent ?? ".",
          properties: child.properties,
        });
      }
    }

    const fullPath = join(projectPath, scenePath);
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Created scene ${scenePath}` });
  } catch (e) {
    return actionError((e as Error).message);
  }
}

export async function handleAddNodeToScene(args: unknown): Promise<ToolResult> {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const nodeName = requireArg(args, "node_name");
    const nodeType = requireArg(args, "node_type");
    const parent = getArg(args, "parent") ?? ".";
    const scriptPath = getArg(args, "script_path");
    const properties = (args as Record<string, unknown>)?.properties as Record<string, string> | undefined;

    const fullPath = join(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = addNode(doc, { name: nodeName, type: nodeType, parent, properties });
    if (scriptPath) {
      const nodePath = parent === "." ? nodeName : `${parent}/${nodeName}`;
      doc = attachScript(doc, nodePath, scriptPath);
    }

    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Added ${nodeName} to ${scenePath}` });
  } catch (e) {
    return actionError((e as Error).message);
  }
}

export async function handleConnectSignal(args: unknown): Promise<ToolResult> {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const signal = requireArg(args, "signal");
    const from = requireArg(args, "from_node");
    const to = requireArg(args, "to_node");
    const method = requireArg(args, "method");

    const fullPath = join(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = addConnection(doc, { signal, from, to, method });

    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Connected signal ${signal}` });
  } catch (e) {
    return actionError((e as Error).message);
  }
}

export async function handleInstanceScene(args: unknown): Promise<ToolResult> {
  try {
    const projectPath = requireArg(args, "project_path");
    const targetScenePath = requireArg(args, "target_scene_path");
    const instanceScenePath = requireArg(args, "instance_scene_path");
    const nodeName = requireArg(args, "node_name");
    const parent = getArg(args, "parent");
    const properties = (args as Record<string, unknown>)?.properties as Record<string, string> | undefined;

    const fullPath = join(projectPath, targetScenePath);
    let doc = await readAndParse(fullPath);
    doc = addInstance(doc, { name: nodeName, parent, scenePath: instanceScenePath, properties });

    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [targetScenePath], message: `Instanced ${instanceScenePath} as ${nodeName}` });
  } catch (e) {
    return actionError((e as Error).message);
  }
}

export async function handleRemoveNodeFromScene(args: unknown): Promise<ToolResult> {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const nodePath = requireArg(args, "node_path");

    const fullPath = join(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = removeNode(doc, nodePath);

    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Removed node ${nodePath}` });
  } catch (e) {
    return actionError((e as Error).message);
  }
}

export async function handleSetNodeProperty(args: unknown): Promise<ToolResult> {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const nodePath = requireArg(args, "node_path");
    const property = requireArg(args, "property");
    const value = requireArg(args, "value");

    const fullPath = join(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = setNodeProperty(doc, nodePath, property, value);

    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Set ${property} on ${nodePath}` });
  } catch (e) {
    return actionError((e as Error).message);
  }
}
