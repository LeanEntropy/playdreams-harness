/**
 * Code Intelligence Types
 * TypeScript types for GDScript/scene parsing and project indexing.
 */

/** Function parameter info */
export interface FunctionParam {
  name: string;
  type?: string;
  default?: string;
}

/** Parsed function from GDScript */
export interface ParsedFunction {
  name: string;
  params: FunctionParam[];
  returnType?: string;
  line: number;
  isPrivate: boolean;
  isCallback: boolean; // _on_* pattern
  isLifecycle: boolean; // _ready, _process, etc.
}

/** Parsed signal from GDScript */
export interface ParsedSignal {
  name: string;
  params?: FunctionParam[];
  line: number;
}

/** Parsed export variable from GDScript */
export interface ParsedExport {
  name: string;
  type: string;
  default?: string;
  hint?: string;
  line: number;
}

/** Signal emission found in code */
export interface SignalEmission {
  signal: string;
  line: number;
}

/** Signal connection found in code */
export interface SignalConnection {
  signal: string;
  handler: string;
  line: number;
}

/** Indexed GDScript file */
export interface ScriptIndex {
  path: string;
  className?: string;
  extends?: string;
  functions: ParsedFunction[];
  signals: ParsedSignal[];
  exports: ParsedExport[];
  emitsSignals: SignalEmission[];
  connectsSignals: SignalConnection[];
  nodeAccesses: string[];
  preloads: string[];
  checksum: string;
  lastModified: number;
  /** Performance warnings detected during indexing (optional) */
  performanceWarnings?: PerformanceWarning[];
}

/** Signal connection from .tscn file */
export interface SceneSignalConnection {
  from: string;
  signal: string;
  to: string;
  method: string;
}

/** Indexed scene file */
export interface SceneIndex {
  path: string;
  rootType: string;
  rootName: string;
  attachedScript?: string;
  signalConnections: SceneSignalConnection[];
  instancedScenes: string[];
  checksum: string;
  lastModified: number;
}

/** Signal flow across project */
export interface SignalFlow {
  signal: string;
  emitters: string[];
  handlers: Array<{
    script: string;
    method: string;
  }>;
}

/** Project index summary */
export interface IndexSummary {
  totalScripts: number;
  totalScenes: number;
  totalFunctions: number;
  totalSignals: number;
  totalExports: number;
  totalAutoloads: number;
}

/** Autoload (singleton) registered in project.godot */
export interface AutoloadIndex {
  /** Name used to access the singleton (e.g., "GameConfig") */
  name: string;
  /** Path to the script (e.g., "res://code/game_config.gd") */
  path: string;
  /** Whether it's enabled (asterisk prefix in project.godot) */
  enabled: boolean;
  /** Methods available on this singleton (parsed from script) */
  methods: ParsedFunction[];
  /** Signals defined by this singleton */
  signals: ParsedSignal[];
  /** Export variables (configurable properties) */
  exports: ParsedExport[];
}

/** Complete project index */
export interface ProjectIndex {
  version: string;
  generatedAt: string;
  templateId?: string;
  summary: IndexSummary;
  scripts: ScriptIndex[];
  scenes: SceneIndex[];
  signalFlows: SignalFlow[];
  /** Autoloads (singletons) registered in project.godot */
  autoloads: AutoloadIndex[];
}

/** Validation result */
export interface IndexValidation {
  valid: boolean;
  errors: string[];
}

/** Performance issue severity */
export type PerformanceSeverity = "critical" | "warning" | "info";

/** Performance warning detected in code */
export interface PerformanceWarning {
  type: "allocation_in_loop" | "get_node_in_loop" | "expensive_operation";
  severity: PerformanceSeverity;
  message: string;
  file: string;
  line: number;
  function: string;
  suggestion: string;
}

/** Extended script index with performance analysis */
export interface ScriptIndexWithPerformance extends ScriptIndex {
  performanceWarnings: PerformanceWarning[];
}

/** Types of dependencies between code elements */
export type DependencyType =
  | "signal_emits"      // Script emits this signal
  | "signal_handles"    // Script handles this signal
  | "calls_function"    // Function calls another function
  | "preloads"          // Script preloads resource
  | "instantiates"      // Scene instances another scene
  | "extends"           // Script extends another class
  | "accesses_node";    // Script accesses a node

/** A dependency edge in the graph */
export interface DependencyEdge {
  from: string;         // Source (script path or "script:function")
  to: string;           // Target (script path, signal name, or function)
  type: DependencyType;
  line?: number;        // Line number where dependency occurs
  weight: number;       // 1.0 for direct, higher for inferred
}

/** Result of multi-hop dependency trace */
export interface DependencyTrace {
  /** Starting point of the trace */
  origin: string;
  /** All nodes reachable within maxHops */
  affected: Array<{
    node: string;
    hops: number;
    path: string[];     // How we got here
    type: DependencyType;
  }>;
  /** Total count of affected elements */
  totalAffected: number;
}

/** Extended project index with dependency graph */
export interface ProjectIndexWithDependencies extends ProjectIndex {
  dependencyEdges: DependencyEdge[];
}
