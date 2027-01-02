/**
 * Scene Builder
 *
 * Write-side counterpart to the read-only scene-parser in code-intelligence.
 * Provides full round-trip .tscn parsing, mutation, and serialization,
 * plus project.godot manipulation and .tres resource generation.
 */

// Types
export type {
  SceneDocument,
  SceneHeader,
  ExtResourceEntry,
  SubResourceEntry,
  SceneNode,
  SceneConnection,
  ProjectGodotDocument,
  ProjectGodotSection,
  InputAction,
  InputEventKeyDescriptor,
  InputEventMouseDescriptor,
  InputEventDescriptor,
  ResourceDocument,
  ActionResult,
} from "./types";

export { KNOWN_NODE_TYPES } from "./types";

// ID generation
export {
  generateResourceId,
  generateSubResourceId,
  collectExistingIds,
} from "./id-generator";

// .tscn parsing and serialization
export { parseSceneDocument } from "./parser";
export { serializeSceneDocument, createEmptyScene } from "./serializer";

// Scene mutations
export {
  addNode,
  removeNode,
  setNodeProperty,
  removeNodeProperty,
  attachScript,
  addConnection,
  removeConnection,
  addInstance,
  addExtResource,
  addSubResource,
  getNodePath,
  findNodeByPath,
} from "./mutations";

// project.godot
export {
  parseProjectGodot,
  serializeProjectGodot,
  setProjectSetting,
  removeProjectSetting,
  registerAutoload,
  removeAutoload,
  addInputAction,
  setCollisionLayerName,
} from "./project-godot";

// .tres resource generation
export {
  serializeResource,
  generateTheme,
  generateStyleBoxFlat,
  generateAudioBusLayout,
  generateGradientTexture,
} from "./resource-generator";
