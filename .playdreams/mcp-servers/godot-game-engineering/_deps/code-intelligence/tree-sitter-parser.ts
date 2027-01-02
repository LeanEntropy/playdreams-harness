/**
 * Tree-Sitter GDScript Parser (WASM / web-tree-sitter)
 *
 * AST-based parser using a WebAssembly build of the tree-sitter-gdscript
 * grammar to extract structured metadata from GDScript files. Provides deep
 * analysis of scripts including functions, signals, exports, node references,
 * and performance issues.
 *
 * Key exports:
 * - ensureParserReady: Async, idempotent one-time WASM init (call before parsing)
 * - parseGdScriptAST: Parse a script and extract full metadata index (sync)
 * - parseGdScriptWithPerformanceAnalysis: Parse with performance warnings (sync)
 * - detectPerformanceIssues: Analyze per-frame functions for common issues
 * - parseToAST: Get raw tree-sitter AST for advanced use
 *
 * Usage:
 *   await ensureParserReady();
 *   const index = parseGdScriptAST(content, "player.gd", Date.now());
 *
 * Note: This uses web-tree-sitter (WASM) so it needs NO native C/C++ toolchain.
 * The grammar wasm (tree-sitter-gdscript.wasm) and the runtime wasm
 * (web-tree-sitter.wasm) are bundled next to this module. Initialization is
 * async; once `ensureParserReady()` resolves, parsing is fully synchronous.
 */

import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
// Types only at module load: the runtime is imported inside ensureParserReady(), so a missing
// web-tree-sitter costs only the indexer tools, never the module (or the bundle that inlines it).
import type { Node as TsNode, Parser, Tree as TsTree } from "web-tree-sitter";
import type {
  FunctionParam,
  ParsedExport,
  ParsedFunction,
  ParsedSignal,
  PerformanceWarning,
  ScriptIndex,
  ScriptIndexWithPerformance,
  SignalConnection,
  SignalEmission,
} from "./types";

// Module-relative paths to the bundled wasm artifacts.
const RUNTIME_WASM = fileURLToPath(new URL("./web-tree-sitter.wasm", import.meta.url));
const GRAMMAR_WASM = fileURLToPath(new URL("./tree-sitter-gdscript.wasm", import.meta.url));

// Lazy-loaded web-tree-sitter parser instance.
let parserInstance: Parser | null = null;
let treeSitterAvailable: boolean | null = null;
let initPromise: Promise<boolean> | null = null;

/**
 * Initialize the WASM parser exactly once.
 *
 * Idempotent and safe to call concurrently — the underlying init promise is
 * cached. Must be awaited before any synchronous parse call. After it resolves
 * to `true`, `parserInstance` is ready and parsing is synchronous.
 */
export async function ensureParserReady(): Promise<boolean> {
  if (treeSitterAvailable !== null) return treeSitterAvailable;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const { Language, Parser } = await import("web-tree-sitter");
      await Parser.init({
        locateFile: () => RUNTIME_WASM,
      });
      const language = await Language.load(GRAMMAR_WASM);
      const parser = new Parser();
      parser.setLanguage(language);
      parserInstance = parser;
      treeSitterAvailable = true;
    } catch (error) {
      console.warn(
        "[CodeIntelligence] Tree-sitter (WASM) not available:",
        error instanceof Error ? error.message : error
      );
      treeSitterAvailable = false;
    }
    return treeSitterAvailable;
  })();

  return initPromise;
}

/**
 * Synchronous availability check.
 *
 * Returns the cached init result. If `ensureParserReady()` has not yet been
 * awaited this returns `false`; callers should `await ensureParserReady()`
 * first.
 */
export function isTreeSitterAvailable(): boolean {
  return treeSitterAvailable === true;
}

/** Get the parser instance, throwing if not initialized. */
function getParserInstance(): Parser {
  if (!parserInstance) {
    throw new Error(
      "Tree-sitter (WASM) parser is not initialized. Call `await ensureParserReady()` before parsing."
    );
  }
  return parserInstance;
}

/** Parse content into a tree, throwing if parsing fails. */
function parseTree(content: string): TsTree {
  const tree = getParserInstance().parse(content);
  if (!tree) {
    throw new Error("Tree-sitter (WASM) failed to parse content (returned null).");
  }
  return tree;
}

// Functions called every frame - performance issues here multiply quickly
const PER_FRAME_FUNCTIONS = ["_process", "_physics_process"];
// Godot lifecycle methods - not considered "private" despite underscore prefix
const LIFECYCLE_METHODS = [
  "_ready", "_process", "_physics_process", "_input",
  "_unhandled_input", "_enter_tree", "_exit_tree", "_init",
];
// Types that allocate new objects - expensive when done per-frame
const ALLOCATION_PATTERNS = [
  "Vector2", "Vector3", "Array", "Dictionary", "Transform2D", "Transform3D",
  "Color", "Rect2", "AABB", "Basis", "Quaternion", "Plane",
];

// Type aliases for web-tree-sitter node/tree types.
type SyntaxNode = TsNode;
type Tree = TsTree;

function getLineNumber(node: SyntaxNode): number {
  return node.startPosition.row + 1;
}

function getNodeText(node: SyntaxNode): string {
  return node.text;
}

function findChild(node: SyntaxNode, type: string): SyntaxNode | null {
  return node.children.find((child) => child.type === type) ?? null;
}

function findAllDescendants(node: SyntaxNode, type: string): SyntaxNode[] {
  const results: SyntaxNode[] = [];

  function traverse(n: SyntaxNode) {
    if (n.type === type) results.push(n);
    for (const child of n.children) traverse(child);
  }

  traverse(node);
  return results;
}

function parseParameters(paramsNode: SyntaxNode | null): FunctionParam[] {
  if (!paramsNode) return [];

  const validTypes = ["typed_parameter", "default_parameter", "identifier"];
  const paramNodes = paramsNode.children.filter((c) => validTypes.includes(c.type));

  return paramNodes.map((param) => {
    if (param.type === "identifier") {
      return { name: getNodeText(param) };
    }

    const nameNode = findChild(param, "identifier");
    const typeNode = findChild(param, "type");
    const base = {
      name: nameNode ? getNodeText(nameNode) : "",
      type: typeNode ? getNodeText(typeNode) : undefined,
    };

    if (param.type === "default_parameter") {
      const defaultNode = param.children.find(
        (c) => c.type !== "identifier" && c.type !== "type" && c.type !== ":"
      );
      return { ...base, default: defaultNode ? getNodeText(defaultNode) : undefined };
    }

    return base;
  });
}

function extractClassName(tree: Tree): string | undefined {
  const classNameNodes = findAllDescendants(tree.rootNode, "class_name_statement");
  if (classNameNodes.length === 0) return undefined;

  const node = classNameNodes[0];
  const nameNode = findChild(node, "name") ?? findChild(node, "identifier");
  return nameNode ? getNodeText(nameNode) : undefined;
}

function extractExtends(tree: Tree): string | undefined {
  const extendsNodes = findAllDescendants(tree.rootNode, "extends_statement");
  if (extendsNodes.length === 0) return undefined;

  const node = extendsNodes[0];
  const validTypes = ["identifier", "name", "type"];
  const child = node.children.find((c) => validTypes.includes(c.type));

  if (child) return getNodeText(child);

  // Fallback: regex extraction if AST doesn't provide typed child
  // Matches: "extends ClassName" capturing ClassName (identifier starting with letter/underscore)
  const text = getNodeText(node);
  return text.match(/extends\s+([A-Za-z_]\w*)/)?.[1];
}

function extractFunctions(tree: Tree): ParsedFunction[] {
  return findAllDescendants(tree.rootNode, "function_definition")
    .map((func): ParsedFunction | null => {
      const nameNode = findChild(func, "name");
      if (!nameNode) return null;

      const name = getNodeText(nameNode);
      const returnTypeNode = findChild(func, "return_type");

      return {
        name,
        params: parseParameters(findChild(func, "parameters")),
        returnType: returnTypeNode ? getNodeText(returnTypeNode).replace("->", "").trim() : undefined,
        line: getLineNumber(func),
        isPrivate: name.startsWith("_") && !LIFECYCLE_METHODS.includes(name),
        isCallback: name.startsWith("_on_"),
        isLifecycle: LIFECYCLE_METHODS.includes(name),
      };
    })
    .filter((f): f is ParsedFunction => f !== null);
}

function extractSignals(tree: Tree): ParsedSignal[] {
  return findAllDescendants(tree.rootNode, "signal_statement")
    .map((sig): ParsedSignal | null => {
      const nameNode = findChild(sig, "name") ?? findChild(sig, "identifier");
      if (!nameNode) return null;

      const params = parseParameters(findChild(sig, "parameters"));
      return {
        name: getNodeText(nameNode),
        params: params.length > 0 ? params : undefined,
        line: getLineNumber(sig),
      };
    })
    .filter((s): s is ParsedSignal => s !== null);
}

function extractExports(tree: Tree): ParsedExport[] {
  const varStatementTypes = ["variable_statement", "export_variable_statement", "onready_variable_statement"];
  const varStatements = varStatementTypes.flatMap((type) =>
    findAllDescendants(tree.rootNode, type)
  );

  return varStatements
    .map((varNode): ParsedExport | null => {
      const text = getNodeText(varNode);
      if (!text.includes("@export")) return null;

      const nameNode = findChild(varNode, "name") ?? findChild(varNode, "identifier");
      if (!nameNode) return null;

      const typeNode = findChild(varNode, "type");
      const defaultNode = findChild(varNode, "expression");

      return {
        name: getNodeText(nameNode),
        type: typeNode ? getNodeText(typeNode) : "Variant",
        default: defaultNode ? getNodeText(defaultNode) : undefined,
        hint: text.match(/@export\(([^)]+)\)/)?.[1],
        line: getLineNumber(varNode),
      };
    })
    .filter((e): e is ParsedExport => e !== null);
}

function extractSignalEmissions(
  tree: Tree,
  declaredSignals: ParsedSignal[],
): SignalEmission[] {
  const signalNames = new Set(declaredSignals.map((s) => s.name));

  return findAllDescendants(tree.rootNode, "call")
    .map((call) => {
      const text = getNodeText(call);
      const line = getLineNumber(call);

      // Godot 3.x style: emit_signal("signal_name", args...)
      const emitMatch = text.match(/emit_signal\s*\(\s*["']([^"']+)["']/);
      if (emitMatch) return { signal: emitMatch[1], line };

      // Godot 4.x style: signal_name.emit(args...)
      // Only match if signal_name is a declared signal to avoid false positives
      const signalEmitMatch = text.match(/([A-Za-z_]\w*)\.emit\s*\(/);
      if (signalEmitMatch && signalNames.has(signalEmitMatch[1])) {
        return { signal: signalEmitMatch[1], line };
      }

      return null;
    })
    .filter((e): e is SignalEmission => e !== null);
}

function extractSignalConnections(tree: Tree): SignalConnection[] {
  const connections: SignalConnection[] = [];
  // Matches .connect() calls in both Godot 3.x and 4.x styles:
  //   Godot 3: signal.connect(self, "handler_method")
  //   Godot 4: signal.connect(handler_method) or signal.connect(Callable(self, "handler"))
  // Captures: [1] signal name, [2] handler method name
  const connectRegex = /\.connect\s*\(\s*["']?([A-Za-z_]\w*)["']?\s*,\s*(?:self\s*,\s*)?["']?([A-Za-z_]\w*)["']?/;

  for (const call of findAllDescendants(tree.rootNode, "call")) {
    const match = getNodeText(call).match(connectRegex);
    if (match) {
      connections.push({
        signal: match[1],
        handler: match[2],
        line: getLineNumber(call),
      });
    }
  }

  return connections;
}

function extractNodeAccesses(tree: Tree): string[] {
  const accesses = new Set<string>();

  // Method 1: Extract from get_node("NodePath") calls
  for (const call of findAllDescendants(tree.rootNode, "call")) {
    const match = getNodeText(call).match(/get_node\s*\(\s*["']([^"']+)["']\s*\)/);
    if (match) accesses.add(match[1]);
  }

  // Method 2: Extract from $NodePath syntax via AST "get_node" nodes
  // Handles both $NodePath and $"NodePath" forms
  for (const node of findAllDescendants(tree.rootNode, "get_node")) {
    const match = getNodeText(node).match(/\$"?([^"]+)"?/);
    if (match) accesses.add(match[1]);
  }

  // Method 3: Fallback regex scan for $ patterns that AST might miss
  // Matches simple paths like $Player, $Player/Sprite, $UI/HealthBar
  for (const match of tree.rootNode.text.matchAll(/\$([A-Za-z0-9_/]+)/g)) {
    accesses.add(match[1]);
  }

  return [...accesses];
}

function extractPreloads(tree: Tree): string[] {
  const preloads = new Set<string>();

  for (const call of findAllDescendants(tree.rootNode, "call")) {
    // Match both preload() (compile-time) and load() (runtime) resource loading
    const match = getNodeText(call).match(/(?:preload|load)\s*\(\s*["']([^"']+)["']\s*\)/);
    if (match) {
      // Normalize path by removing res:// prefix for consistent comparison
      const path = match[1].replace(/^res:\/\//, "");
      preloads.add(path);
    }
  }

  return [...preloads];
}

/** Calculate line offset within a text block */
function getLineOffset(text: string, index: number): number {
  return text.slice(0, index).split("\n").length - 1;
}

/** Detect performance issues in per-frame functions */
export function detectPerformanceIssues(
  tree: Tree,
  _functions: ParsedFunction[],
  filePath: string,
): PerformanceWarning[] {
  const warnings: PerformanceWarning[] = [];

  for (const funcNode of findAllDescendants(tree.rootNode, "function_definition")) {
    const nameNode = findChild(funcNode, "name");
    if (!nameNode) continue;

    const funcName = getNodeText(nameNode);
    if (!PER_FRAME_FUNCTIONS.includes(funcName)) continue;

    const funcText = getNodeText(funcNode);
    const funcStartLine = getLineNumber(funcNode);

    // Check for object allocations - creating new objects per-frame causes GC pressure
    // Matches both Type() constructor and Type.new() factory patterns
    for (const allocType of ALLOCATION_PATTERNS) {
      const regex = new RegExp(`${allocType}\\s*\\(|${allocType}\\.new\\s*\\(`, "g");
      for (const match of funcText.matchAll(regex)) {
        warnings.push({
          type: "allocation_in_loop",
          severity: "warning",
          message: `${allocType} allocation in ${funcName}()`,
          file: filePath,
          line: funcStartLine + getLineOffset(funcText, match.index!),
          function: funcName,
          suggestion: `Cache ${allocType} as a class variable or use object pooling`,
        });
      }
    }

    // Check for get_node() or $ in per-frame functions
    // Node lookups traverse the scene tree each call - expensive when done 60x/second
    for (const match of funcText.matchAll(/get_node\s*\(|\$[A-Za-z]/g)) {
      warnings.push({
        type: "get_node_in_loop",
        severity: "warning",
        message: `Node access in ${funcName}()`,
        file: filePath,
        line: funcStartLine + getLineOffset(funcText, match.index!),
        function: funcName,
        suggestion: "Cache node reference in _ready() using @onready var node = $NodePath",
      });
    }
  }

  return warnings;
}

/** Parse a GDScript file using Tree-Sitter and extract metadata */
export function parseGdScriptAST(
  content: string,
  filePath: string,
  lastModified: number,
): ScriptIndex {
  const tree = parseTree(content);
  const signals = extractSignals(tree);

  return {
    path: filePath,
    className: extractClassName(tree),
    extends: extractExtends(tree),
    functions: extractFunctions(tree),
    signals,
    exports: extractExports(tree),
    emitsSignals: extractSignalEmissions(tree, signals),
    connectsSignals: extractSignalConnections(tree),
    nodeAccesses: extractNodeAccesses(tree),
    preloads: extractPreloads(tree),
    checksum: createHash("md5").update(content).digest("hex"),
    lastModified,
  };
}

/** Parse a GDScript file with performance analysis */
export function parseGdScriptWithPerformanceAnalysis(
  content: string,
  filePath: string,
  lastModified: number,
): ScriptIndexWithPerformance {
  const tree = parseTree(content);
  const baseIndex = parseGdScriptAST(content, filePath, lastModified);

  return {
    ...baseIndex,
    performanceWarnings: detectPerformanceIssues(tree, baseIndex.functions, filePath),
  };
}

/** Parse content and return the raw AST */
export function parseToAST(content: string): Tree {
  return parseTree(content);
}

/** Get parser instance (throws if not initialized) */
export function getParser(): Parser {
  return getParserInstance();
}
