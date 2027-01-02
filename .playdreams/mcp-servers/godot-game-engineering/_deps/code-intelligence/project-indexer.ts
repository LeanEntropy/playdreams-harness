/**
 * Project Indexer
 * Orchestrates parsing of all GDScript and scene files in a project.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseGdScriptAST as parseGdScript } from "./tree-sitter-parser";
import { parseScene } from "./scene-parser";
import type {
  AutoloadIndex,
  IndexSummary,
  IndexValidation,
  ProjectIndex,
  SceneIndex,
  ScriptIndex,
  SignalFlow,
} from "./types";

const INDEX_VERSION = "1.0.0";
const INDEX_FILENAME = "project-index.json";

// Directories to skip
const SKIP_DIRS = new Set([
  ".git",
  ".godot",
  "web-build",
  ".playdreams",
  "node_modules",
  ".import",
]);

// Extensions to index
const SCRIPT_EXTENSIONS = new Set([".gd"]);
const SCENE_EXTENSIONS = new Set([".tscn", ".scn"]);

/**
 * Recursively find all files matching extensions.
 */
function findFiles(
  dir: string,
  extensions: Set<string>,
  baseDir: string,
): string[] {
  const files: string[] = [];

  if (!existsSync(dir)) {
    return files;
  }

  const entries = readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        files.push(...findFiles(join(dir, entry.name), extensions, baseDir));
      }
    } else if (entry.isFile()) {
      const ext = entry.name.slice(entry.name.lastIndexOf("."));
      if (extensions.has(ext)) {
        files.push(relative(baseDir, join(dir, entry.name)).replace(/\\/g, "/"));
      }
    }
  }

  return files;
}

/** Get or create a signal flow entry in the map. */
function getOrCreateSignalFlow(
  signalMap: Map<string, SignalFlow>,
  signalName: string,
): SignalFlow {
  let flow = signalMap.get(signalName);
  if (!flow) {
    flow = { signal: signalName, emitters: [], handlers: [] };
    signalMap.set(signalName, flow);
  }
  return flow;
}

/** Build signal flows from parsed scripts and scenes. */
function buildSignalFlows(
  scripts: ScriptIndex[],
  scenes: SceneIndex[],
): SignalFlow[] {
  const signalMap = new Map<string, SignalFlow>();

  for (const script of scripts) {
    // Collect signal definitions (emitters)
    for (const sig of script.signals) {
      getOrCreateSignalFlow(signalMap, sig.name).emitters.push(script.path);
    }

    // Track emit_signal calls
    for (const emission of script.emitsSignals) {
      const flow = getOrCreateSignalFlow(signalMap, emission.signal);
      if (!flow.emitters.includes(script.path)) {
        flow.emitters.push(script.path);
      }
    }

    // Collect handlers from .connect calls
    for (const conn of script.connectsSignals) {
      getOrCreateSignalFlow(signalMap, conn.signal).handlers.push({
        script: script.path,
        method: conn.handler,
      });
    }
  }

  // Collect handlers from scenes (signal connections in .tscn)
  for (const scene of scenes) {
    for (const conn of scene.signalConnections) {
      const targetScript = scene.attachedScript || scene.path;
      getOrCreateSignalFlow(signalMap, conn.signal).handlers.push({
        script: targetScript,
        method: conn.method,
      });
    }
  }

  return Array.from(signalMap.values()).filter(
    (flow) => flow.emitters.length > 0 || flow.handlers.length > 0,
  );
}

/**
 * Parse autoloads from project.godot file.
 * Returns indexed autoloads with their script APIs.
 */
function parseAutoloads(
  projectPath: string,
  scripts: ScriptIndex[],
): AutoloadIndex[] {
  const projectGodotPath = join(projectPath, "project.godot");

  if (!existsSync(projectGodotPath)) {
    console.warn("[CodeIntelligence] project.godot not found");
    return [];
  }

  const content = readFileSync(projectGodotPath, "utf-8");
  const autoloads: AutoloadIndex[] = [];

  // Find [autoload] section
  const autoloadMatch = content.match(/\[autoload\]([\s\S]*?)(?=\n\[|$)/);
  if (!autoloadMatch) {
    return [];
  }

  const autoloadSection = autoloadMatch[1];
  // Parse each line: Name="*res://path/to/script.gd" or Name="res://path/to/script.gd"
  const lineRegex = /^(\w+)="(\*)?res:\/\/([^"]+)"$/gm;
  let match: RegExpExecArray | null;

  while ((match = lineRegex.exec(autoloadSection)) !== null) {
    const name = match[1];
    const enabled = match[2] === "*";
    const relativePath = match[3];
    const resPath = `res://${relativePath}`;

    // Find the corresponding script in our index
    const scriptIndex = scripts.find(
      (s) => s.path === relativePath || s.path === relativePath.replace(/\//g, "\\"),
    );

    autoloads.push({
      name,
      path: resPath,
      enabled,
      methods: scriptIndex?.functions.filter((f) => !f.isPrivate) ?? [],
      signals: scriptIndex?.signals ?? [],
      exports: scriptIndex?.exports ?? [],
    });
  }

  return autoloads;
}

/**
 * Index an entire project.
 */
export function indexProject(projectPath: string, templateId?: string): ProjectIndex {
  console.error(`[CodeIntelligence] Indexing project: ${projectPath}`);

  // Find all files
  const scriptFiles = findFiles(projectPath, SCRIPT_EXTENSIONS, projectPath);
  const sceneFiles = findFiles(projectPath, SCENE_EXTENSIONS, projectPath);

  console.error(`[CodeIntelligence] Found ${scriptFiles.length} scripts, ${sceneFiles.length} scenes`);

  // Parse scripts
  const scripts: ScriptIndex[] = [];
  for (const file of scriptFiles) {
    try {
      const fullPath = join(projectPath, file);
      const content = readFileSync(fullPath, "utf-8");
      const stat = statSync(fullPath);
      scripts.push(parseGdScript(content, file, stat.mtimeMs));
    } catch (err) {
      console.warn(`[CodeIntelligence] Failed to parse ${file}:`, err);
    }
  }

  // Parse scenes
  const scenes: SceneIndex[] = [];
  for (const file of sceneFiles) {
    try {
      const fullPath = join(projectPath, file);
      const content = readFileSync(fullPath, "utf-8");
      const stat = statSync(fullPath);
      scenes.push(parseScene(content, file, stat.mtimeMs));
    } catch (err) {
      console.warn(`[CodeIntelligence] Failed to parse ${file}:`, err);
    }
  }

  // Build signal flows
  const signalFlows = buildSignalFlows(scripts, scenes);

  // Parse autoloads from project.godot
  const autoloads = parseAutoloads(projectPath, scripts);

  // Calculate summary
  const summary: IndexSummary = {
    totalScripts: scripts.length,
    totalScenes: scenes.length,
    totalFunctions: scripts.reduce((acc, s) => acc + s.functions.length, 0),
    totalSignals: scripts.reduce((acc, s) => acc + s.signals.length, 0),
    totalExports: scripts.reduce((acc, s) => acc + s.exports.length, 0),
    totalAutoloads: autoloads.length,
  };

  console.error(`[CodeIntelligence] Index complete:`, summary);
  if (autoloads.length > 0) {
    console.error(`[CodeIntelligence] Autoloads found: ${autoloads.map((a) => a.name).join(", ")}`);
  }

  return {
    version: INDEX_VERSION,
    generatedAt: new Date().toISOString(),
    templateId,
    summary,
    scripts,
    scenes,
    signalFlows,
    autoloads,
  };
}

/**
 * Save project index to file.
 */
export function saveProjectIndex(projectPath: string, index: ProjectIndex): void {
  const indexPath = join(projectPath, INDEX_FILENAME);
  writeFileSync(indexPath, JSON.stringify(index, null, 2), "utf-8");
  console.error(`[CodeIntelligence] Saved index to ${indexPath}`);
}

/**
 * Load project index from file.
 */
export function loadProjectIndex(projectPath: string): ProjectIndex | null {
  const indexPath = join(projectPath, INDEX_FILENAME);

  if (!existsSync(indexPath)) {
    return null;
  }

  try {
    const content = readFileSync(indexPath, "utf-8");
    return JSON.parse(content) as ProjectIndex;
  } catch (err) {
    console.warn(`[CodeIntelligence] Failed to load index:`, err);
    return null;
  }
}

/** Validate a project index. */
export function validateIndex(index: ProjectIndex): IndexValidation {
  const errors: string[] = [];

  if (!index.version) {
    errors.push("Missing version");
  }

  if (!Array.isArray(index.scripts)) {
    errors.push("Missing or invalid scripts array");
  }

  if (!Array.isArray(index.scenes)) {
    errors.push("Missing or invalid scenes array");
  }

  // Autoloads are optional for backwards compatibility
  if (!Array.isArray(index.autoloads)) {
    index.autoloads = [];
  }

  if (!index.summary) {
    errors.push("Missing summary");
  } else if (index.summary.totalScripts !== index.scripts?.length) {
    errors.push("Summary totalScripts doesn't match scripts array length");
  }

  return { valid: errors.length === 0, errors };
}
