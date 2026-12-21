/**
 * Dependency Graph Builder
 *
 * Builds and traverses dependency graphs from a Godot project index.
 * Enables impact analysis to understand how changes propagate through
 * scripts, scenes, signals, and node references.
 *
 * Key exports:
 * - buildDependencyGraph: Convert project index to edge list
 * - traceDependencies: Find what a node affects (forward traversal)
 * - traceDependenciesReverse: Find what affects a node (backward traversal)
 * - getImpactAnalysis: Full impact report for a target
 * - findAffectedBySignal: Find all emitters/handlers for a signal
 *
 * Usage:
 *   const edges = buildDependencyGraph(projectIndex);
 *   const impact = getImpactAnalysis(projectIndex, "player.gd", 3);
 */

import type {
  DependencyEdge,
  DependencyTrace,
  DependencyType,
  ProjectIndex,
  ScriptIndex,
} from "./types";

/**
 * Build dependency graph edges from a project index.
 *
 * Creates edges for:
 * - Inheritance (extends)
 * - Resource loading (preload/load)
 * - Signal emissions and handlers
 * - Node access patterns
 * - Scene instantiation
 *
 * Signal nodes use "signal:" prefix, handler nodes use "script:method" format.
 */
export function buildDependencyGraph(index: ProjectIndex): DependencyEdge[] {
  const edges: DependencyEdge[] = [];

  const addEdge = (edge: DependencyEdge) => edges.push(edge);

  // Process scripts - extract inheritance, preloads, signal flows, and node access
  for (const script of index.scripts) {
    if (script.extends) {
      addEdge({ from: script.path, to: script.extends, type: "extends", weight: 1.0 });
    }

    for (const preload of script.preloads) {
      addEdge({ from: script.path, to: preload, type: "preloads", weight: 1.0 });
    }

    for (const emission of script.emitsSignals) {
      addEdge({
        from: script.path,
        to: `signal:${emission.signal}`,
        type: "signal_emits",
        line: emission.line,
        weight: 1.0,
      });
    }

    for (const connection of script.connectsSignals) {
      addEdge({
        from: `signal:${connection.signal}`,
        to: `${script.path}:${connection.handler}`,
        type: "signal_handles",
        line: connection.line,
        weight: 1.0,
      });
    }

    // Node access edges have higher weight (1.5) as they represent tighter coupling
    for (const nodeAccess of script.nodeAccesses) {
      addEdge({ from: script.path, to: `node:${nodeAccess}`, type: "accesses_node", weight: 1.5 });
    }
  }

  // Process scenes
  for (const scene of index.scenes) {
    for (const connection of scene.signalConnections) {
      addEdge({ from: scene.path, to: `signal:${connection.signal}`, type: "signal_emits", weight: 1.0 });
      const targetScript = scene.attachedScript || scene.path;
      addEdge({
        from: `signal:${connection.signal}`,
        to: `${targetScript}:${connection.method}`,
        type: "signal_handles",
        weight: 1.0,
      });
    }

    for (const instancedScene of scene.instancedScenes) {
      addEdge({ from: scene.path, to: instancedScene, type: "instantiates", weight: 1.0 });
    }
  }

  // Process signal flows - add cross-file signal connections not captured above
  // These have slightly higher weight (1.2) as they often represent important data flow
  const edgeExists = (from: string, to: string, type: DependencyType) =>
    edges.some((e) => e.from === from && e.to === to && e.type === type);

  for (const flow of index.signalFlows) {
    const signalNode = `signal:${flow.signal}`;

    for (const emitter of flow.emitters) {
      if (!edgeExists(emitter, signalNode, "signal_emits")) {
        addEdge({ from: emitter, to: signalNode, type: "signal_emits", weight: 1.2 });
      }
    }

    for (const handler of flow.handlers) {
      const handlerNode = `${handler.script}:${handler.method}`;
      if (!edgeExists(signalNode, handlerNode, "signal_handles")) {
        addEdge({ from: signalNode, to: handlerNode, type: "signal_handles", weight: 1.2 });
      }
    }
  }

  return edges;
}

type QueueItem = { node: string; hops: number; path: string[]; type: DependencyType };

/**
 * BFS traversal helper - direction determined by getNeighbors function.
 *
 * Uses breadth-first search to find all reachable nodes within maxHops.
 * BFS ensures we find shortest paths and process nodes in order of distance.
 * The getNeighbors function controls whether we traverse forward (from->to)
 * or backward (to->from) along edges.
 */
function bfsTraverse(
  edges: DependencyEdge[],
  start: string,
  maxHops: number,
  getNeighbors: (edge: DependencyEdge, currentNode: string) => { node: string; type: DependencyType } | null
): DependencyTrace["affected"] {
  const affected: DependencyTrace["affected"] = [];
  const visited = new Set<string>([start]);
  const queue: QueueItem[] = [];

  // Seed queue with direct neighbors (hop 1)
  for (const edge of edges) {
    const neighbor = getNeighbors(edge, start);
    if (neighbor && !visited.has(neighbor.node)) {
      visited.add(neighbor.node);
      queue.push({ node: neighbor.node, hops: 1, path: [start, neighbor.node], type: neighbor.type });
    }
  }

  // BFS traversal - process nodes level by level, respecting maxHops limit
  while (queue.length > 0) {
    const current = queue.shift()!;
    affected.push({ node: current.node, hops: current.hops, path: current.path, type: current.type });

    // Only expand if we haven't reached max depth
    if (current.hops < maxHops) {
      for (const edge of edges) {
        const neighbor = getNeighbors(edge, current.node);
        if (neighbor && !visited.has(neighbor.node)) {
          visited.add(neighbor.node);
          queue.push({
            node: neighbor.node,
            hops: current.hops + 1,
            path: [...current.path, neighbor.node],
            type: neighbor.type,
          });
        }
      }
    }
  }

  return affected;
}

/**
 * Trace dependencies forward from an origin node using BFS.
 * Answers: "What will be affected if I change this?"
 */
export function traceDependencies(
  edges: DependencyEdge[],
  origin: string,
  maxHops: number = 3
): DependencyTrace {
  const affected = bfsTraverse(edges, origin, maxHops, (edge, node) =>
    edge.from === node ? { node: edge.to, type: edge.type } : null
  );
  return { origin, affected, totalAffected: affected.length };
}

/**
 * Trace dependencies backward (what depends on this node).
 * Answers: "What uses this? What would break if I remove it?"
 */
export function traceDependenciesReverse(
  edges: DependencyEdge[],
  target: string,
  maxHops: number = 3
): DependencyTrace {
  const affected = bfsTraverse(edges, target, maxHops, (edge, node) =>
    edge.to === node ? { node: edge.from, type: edge.type } : null
  );
  return { origin: target, affected, totalAffected: affected.length };
}

export interface ImpactAnalysis {
  target: string;
  directImpact: string[];
  indirectImpact: string[];
  signalChains: Array<{ signal: string; emitters: string[]; handlers: string[] }>;
  summary: string;
  forwardTrace: DependencyTrace;
  backwardTrace: DependencyTrace;
}

/**
 * Analyze the impact of changing a target (script, signal, or function).
 *
 * Combines forward and backward traces with signal flow analysis to provide
 * a comprehensive view of how changes to the target would propagate.
 * Default maxHops=3 balances thoroughness with relevance (most impacts are within 3 hops).
 */
export function getImpactAnalysis(
  index: ProjectIndex,
  target: string,
  maxHops: number = 3
): ImpactAnalysis {
  const edges = buildDependencyGraph(index);
  const forwardTrace = traceDependencies(edges, target, maxHops);
  const backwardTrace = traceDependenciesReverse(edges, target, maxHops);

  const directImpact = forwardTrace.affected.filter((a) => a.hops === 1).map((a) => a.node);
  const indirectImpact = forwardTrace.affected.filter((a) => a.hops > 1).map((a) => a.node);

  // Extract signal chains involving the target
  const allTraceNodes = new Set([
    ...forwardTrace.affected.map((a) => a.node),
    ...backwardTrace.affected.map((a) => a.node),
  ]);

  const signalChains = index.signalFlows
    .filter((flow) =>
      flow.emitters.includes(target) ||
      flow.handlers.some((h) => h.script === target || `${h.script}:${h.method}` === target) ||
      allTraceNodes.has(`signal:${flow.signal}`)
    )
    .map((flow) => ({
      signal: flow.signal,
      emitters: flow.emitters,
      handlers: flow.handlers.map((h) => `${h.script}:${h.method}`),
    }));

  return {
    target,
    directImpact,
    indirectImpact,
    signalChains,
    summary: generateImpactSummary(target, directImpact, indirectImpact, signalChains, backwardTrace),
    forwardTrace,
    backwardTrace,
  };
}

function generateImpactSummary(
  target: string,
  directImpact: string[],
  indirectImpact: string[],
  signalChains: ImpactAnalysis["signalChains"],
  backwardTrace: DependencyTrace
): string {
  const lines: string[] = [`Impact Analysis for: ${target}`, ""];

  const addSection = (title: string, items: string[], limit: number) => {
    if (items.length === 0) return;
    lines.push(`${title} (${items.length}):`);
    items.slice(0, limit).forEach((item) => lines.push(`  - ${item}`));
    if (items.length > limit) lines.push(`  ... and ${items.length - limit} more`);
    lines.push("");
  };

  addSection("Direct Impact", directImpact, 5);
  addSection("Indirect Impact", indirectImpact, 3);

  if (signalChains.length > 0) {
    lines.push(`Signal Chains (${signalChains.length}):`);
    signalChains.slice(0, 3).forEach((chain) =>
      lines.push(`  - ${chain.signal}: ${chain.emitters.length} emitters -> ${chain.handlers.length} handlers`)
    );
    if (signalChains.length > 3) lines.push(`  ... and ${signalChains.length - 3} more`);
    lines.push("");
  }

  if (backwardTrace.totalAffected > 0) {
    lines.push(`Dependents (${backwardTrace.totalAffected}):`);
    backwardTrace.affected.slice(0, 3).forEach((dep) =>
      lines.push(`  - ${dep.node} (${dep.hops} hop${dep.hops > 1 ? "s" : ""} away)`)
    );
    if (backwardTrace.totalAffected > 3) lines.push(`  ... and ${backwardTrace.totalAffected - 3} more`);
  }

  const totalImpact = directImpact.length + indirectImpact.length;
  lines.push("");
  lines.push(
    totalImpact === 0 && backwardTrace.totalAffected === 0
      ? "This element appears to be isolated with no dependencies."
      : `Total: ${totalImpact} affected element${totalImpact !== 1 ? "s" : ""}, ${backwardTrace.totalAffected} dependent${backwardTrace.totalAffected !== 1 ? "s" : ""}.`
  );

  return lines.join("\n");
}

/** Find all scripts that would be affected by changing a signal */
export function findAffectedBySignal(
  index: ProjectIndex,
  signalName: string
): { emitters: ScriptIndex[]; handlers: ScriptIndex[] } {
  const flow = index.signalFlows.find((f) => f.signal === signalName);
  if (!flow) return { emitters: [], handlers: [] };

  return {
    emitters: index.scripts.filter((s) => flow.emitters.includes(s.path)),
    handlers: index.scripts.filter((s) => flow.handlers.some((h) => h.script === s.path)),
  };
}

/** Get all dependency edges for a specific script */
export function getScriptDependencies(
  edges: DependencyEdge[],
  scriptPath: string
): { outgoing: DependencyEdge[]; incoming: DependencyEdge[] } {
  return {
    outgoing: edges.filter((e) => e.from === scriptPath),
    incoming: edges.filter((e) => e.to === scriptPath),
  };
}
