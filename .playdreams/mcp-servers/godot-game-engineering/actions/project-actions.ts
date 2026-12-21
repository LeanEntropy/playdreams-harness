/**
 * Project Action Handlers
 *
 * Handles project.godot manipulation tools:
 * set_project_setting, register_autoload, add_input_action, set_collision_layers.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  parseProjectGodot,
  serializeProjectGodot,
  setProjectSetting,
  registerAutoload,
  addInputAction,
  setCollisionLayerName,
} from "../_deps/scene-builder";
import type {
  InputAction,
  InputEventKeyDescriptor,
  InputEventMouseDescriptor,
} from "../_deps/scene-builder";
import { actionSuccess, actionError } from "./resource-actions";

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

async function readAndParseProject(projectPath: string) {
  const filePath = path.join(projectPath, "project.godot");
  const content = await readFile(filePath, "utf-8");
  return { filePath, doc: parseProjectGodot(content) };
}

async function serializeAndWrite(filePath: string, doc: ReturnType<typeof parseProjectGodot>) {
  await writeFile(filePath, serializeProjectGodot(doc), "utf-8");
}

export async function handleSetProjectSetting(args: unknown): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path) return actionError("Missing required parameter: project_path");
    if (!a.section) return actionError("Missing required parameter: section");
    if (!a.key) return actionError("Missing required parameter: key");
    if (a.value === undefined) return actionError("Missing required parameter: value");

    const { filePath, doc } = await readAndParseProject(a.project_path as string);
    const updated = setProjectSetting(doc, a.section as string, a.key as string, a.value as string);
    await serializeAndWrite(filePath, updated);

    return actionSuccess({
      success: true,
      filesModified: ["project.godot"],
      message: `Set [${a.section}] ${a.key}`,
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

export async function handleRegisterAutoload(args: unknown): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path) return actionError("Missing required parameter: project_path");
    if (!a.name) return actionError("Missing required parameter: name");
    if (!a.script_path) return actionError("Missing required parameter: script_path");

    const { filePath, doc } = await readAndParseProject(a.project_path as string);
    const enabled = a.enabled !== false;
    const updated = registerAutoload(doc, a.name as string, a.script_path as string, enabled);
    await serializeAndWrite(filePath, updated);

    return actionSuccess({
      success: true,
      filesModified: ["project.godot"],
      message: `Registered autoload "${a.name}" -> ${a.script_path}`,
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

export async function handleAddInputAction(args: unknown): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path) return actionError("Missing required parameter: project_path");
    if (!a.action_name) return actionError("Missing required parameter: action_name");
    if (!a.keys) return actionError("Missing required parameter: keys");

    const keys = a.keys as Array<{ key: string; physical?: boolean }>;
    const mouseButtons = (a.mouse_buttons ?? []) as Array<{ button_index: number }>;

    const events: (InputEventKeyDescriptor | InputEventMouseDescriptor)[] = [
      ...keys.map((k): InputEventKeyDescriptor => ({ key: k.key, physical: k.physical ?? true })),
      ...mouseButtons.map((m): InputEventMouseDescriptor => ({ buttonIndex: m.button_index })),
    ];

    const action: InputAction = {
      name: a.action_name as string,
      deadzone: (a.deadzone as number) ?? 0.5,
      events,
    };

    const { filePath, doc } = await readAndParseProject(a.project_path as string);
    const updated = addInputAction(doc, action);
    await serializeAndWrite(filePath, updated);

    return actionSuccess({
      success: true,
      filesModified: ["project.godot"],
      message: `Added input action "${a.action_name}" with ${events.length} event(s)`,
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

export async function handleSetCollisionLayers(args: unknown): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path) return actionError("Missing required parameter: project_path");
    if (!a.dimension) return actionError("Missing required parameter: dimension");
    if (!a.layers) return actionError("Missing required parameter: layers");

    const dimension = a.dimension as "2d" | "3d";
    const layers = a.layers as Record<string, string>;
    const { filePath, doc } = await readAndParseProject(a.project_path as string);

    let current = doc;
    for (const [num, name] of Object.entries(layers)) {
      current = setCollisionLayerName(current, dimension, Number(num), name);
    }
    await serializeAndWrite(filePath, current);

    return actionSuccess({
      success: true,
      filesModified: ["project.godot"],
      message: `Set ${Object.keys(layers).length} collision layer name(s) for ${dimension}`,
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}
