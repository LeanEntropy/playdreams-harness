/**
 * Resource Action Handlers
 *
 * Handles create_resource tool — generates .tres resource files.
 */

import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

import {
  serializeResource,
  generateTheme,
  generateStyleBoxFlat,
  generateAudioBusLayout,
  generateGradientTexture,
} from "../_deps/scene-builder";
import type {
  ThemeConfig,
  StyleBoxFlatConfig,
  AudioBusConfig,
  GradientTextureConfig,
} from "../_deps/scene-builder/resource-generator";

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

export function actionSuccess(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function actionError(error: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error }, null, 2) }],
    isError: true,
  };
}

/**
 * Handle create_resource tool — generate a .tres resource file.
 */
export async function handleCreateResource(args: unknown): Promise<ToolResult> {
  try {
    const typedArgs = args as Record<string, unknown>;
    const projectPath = typedArgs.project_path as string;
    const resourcePath = typedArgs.resource_path as string;
    const resourceType = typedArgs.resource_type as string;
    const config = typedArgs.config as Record<string, unknown>;

    if (!projectPath) return actionError("Missing required parameter: project_path");
    if (!resourcePath) return actionError("Missing required parameter: resource_path");
    if (!resourceType) return actionError("Missing required parameter: resource_type");
    if (!config) return actionError("Missing required parameter: config");

    let doc;
    switch (resourceType) {
      case "Theme":
        doc = generateTheme(config as unknown as ThemeConfig);
        break;
      case "StyleBoxFlat":
        doc = generateStyleBoxFlat(config as unknown as StyleBoxFlatConfig);
        break;
      case "AudioBusLayout":
        doc = generateAudioBusLayout(
          (config as unknown as { buses: AudioBusConfig[] }).buses,
        );
        break;
      case "GradientTexture2D":
        doc = generateGradientTexture(
          config as unknown as GradientTextureConfig,
        );
        break;
      default:
        return actionError(
          `Unsupported resource type: ${resourceType}. Supported: Theme, StyleBoxFlat, AudioBusLayout, GradientTexture2D`,
        );
    }

    const content = serializeResource(doc);
    const fullPath = path.join(projectPath, resourcePath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf-8");

    return actionSuccess({
      success: true,
      filesModified: [resourcePath],
      message: `Created ${resourceType} resource at ${resourcePath}`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return actionError(message);
  }
}
