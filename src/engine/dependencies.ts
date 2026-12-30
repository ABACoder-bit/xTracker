import type { GraphDocument, GraphNode, NodeDependency } from './types.ts';

export class DependencyCycleError extends Error {
  readonly nodeId: string;
  readonly dependencyId: string;

  constructor(nodeId: string, dependencyId: string) {
    super(
      `Adding sequential dependency "${dependencyId}" to "${nodeId}" would create a cycle.`,
    );
    this.name = 'DependencyCycleError';
    this.nodeId = nodeId;
    this.dependencyId = dependencyId;
  }
}

function buildNodeMap(graph: GraphDocument): Map<string, GraphNode> {
  return new Map(graph.nodes.map((node) => [node.id, node]));
}

/**
 * Returns IDs of `sequential` dependencies that are missing or not yet `completed`.
 * Dropped (`archived`) dependencies no longer block.
 */
export function getBlockingDependencies(graph: GraphDocument, nodeId: string): string[] {
  const nodeMap = buildNodeMap(graph);
  const node = nodeMap.get(nodeId);
  if (!node) return [];

  const blockers: string[] = [];
  for (const dep of node.dependencies) {
    if (dep.mode !== 'sequential') continue;
    const target = nodeMap.get(dep.nodeId);
    if (!target || (target.status !== 'completed' && target.status !== 'archived')) {
      blockers.push(dep.nodeId);
    }
  }
  return blockers;
}

/** Returns IDs of `parallel` dependencies for a node (never block execution). */
export function getParallelDependencies(graph: GraphDocument, nodeId: string): string[] {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return [];
  return node.dependencies
    .filter((dep) => dep.mode === 'parallel')
    .map((dep) => dep.nodeId);
}

/**
 * True iff the node exists, is active/hibernating (not completed/archived),
 * and has zero incomplete `sequential` blockers.
 */
export function isNodeUnlocked(graph: GraphDocument, nodeId: string): boolean {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return false;
  if (node.status === 'completed' || node.status === 'archived') {
    return false;
  }
  return getBlockingDependencies(graph, nodeId).length === 0;
}

/**
 * Checks whether adding a `sequential` edge `fromNodeId -> newDependencyId`
 * would introduce a cycle along existing `sequential` dependency edges.
 */
export function hasSequentialCycle(
  graph: GraphDocument,
  fromNodeId: string,
  newDependencyId: string,
): boolean {
  if (fromNodeId === newDependencyId) {
    return true;
  }

  const nodeMap = buildNodeMap(graph);
  const visited = new Set<string>();
  const queue: string[] = [newDependencyId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (currentId === fromNodeId) {
      return true;
    }
    if (visited.has(currentId)) {
      continue;
    }
    visited.add(currentId);

    const current = nodeMap.get(currentId);
    if (!current) continue;
    for (const dep of current.dependencies) {
      if (dep.mode === 'sequential' && !visited.has(dep.nodeId)) {
        queue.push(dep.nodeId);
      }
    }
  }

  return false;
}

/**
 * Returns an updated GraphDocument with `dependency` added to `nodeId`,
 * rejecting missing nodes, duplicate edges, or sequential cycles.
 */
export function addDependency(
  graph: GraphDocument,
  nodeId: string,
  dependency: NodeDependency,
  now = graph.updatedAt,
): GraphDocument {
  const nodeMap = buildNodeMap(graph);
  const node = nodeMap.get(nodeId);
  if (!node) {
    throw new Error(`Node "${nodeId}" not found.`);
  }
  if (!nodeMap.has(dependency.nodeId)) {
    throw new Error(`Dependency target "${dependency.nodeId}" not found.`);
  }
  if (nodeId === dependency.nodeId) {
    throw new DependencyCycleError(nodeId, dependency.nodeId);
  }
  if (node.dependencies.some((d) => d.nodeId === dependency.nodeId)) {
    throw new Error(
      `Node "${nodeId}" already declares a dependency on "${dependency.nodeId}".`,
    );
  }
  if (
    dependency.mode === 'sequential' &&
    hasSequentialCycle(graph, nodeId, dependency.nodeId)
  ) {
    throw new DependencyCycleError(nodeId, dependency.nodeId);
  }

  return {
    ...graph,
    updatedAt: now,
    nodes: graph.nodes.map((n) =>
      n.id === nodeId
        ? {
            ...n,
            dependencies: [...n.dependencies, { ...dependency }],
            updatedAt: now,
          }
        : n,
    ),
  };
}

/**
 * Returns downstream non-completed, non-archived nodes that sequentially depended
 * on `completedNodeId` and now have zero remaining sequential blockers.
 */
export function getNewlyUnlockedNodes(
  graph: GraphDocument,
  completedNodeId: string,
): GraphNode[] {
  return graph.nodes.filter((node) => {
    if (node.id === completedNodeId) return false;
    if (node.status === 'completed' || node.status === 'archived') return false;
    const dependsOnCompleted = node.dependencies.some(
      (dep) => dep.mode === 'sequential' && dep.nodeId === completedNodeId,
    );
    if (!dependsOnCompleted) return false;
    return getBlockingDependencies(graph, node.id).length === 0;
  });
}

/**
 * Computes normalized `[0, 1]` downstream unlock leverage for a node based on
 * direct + transitive sequential dependents and optional `skillUnlocked`.
 */
export function computeGraphUnlockValue(
  graph: GraphDocument,
  nodeId: string,
): number {
  const nodeMap = buildNodeMap(graph);
  const sourceNode = nodeMap.get(nodeId);
  if (!sourceNode) return 0;

  // Build reverse adjacency map: blockerId -> downstream non-completed/non-archived nodeIds
  const reverseAdj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.status === 'completed' || node.status === 'archived') continue;
    for (const dep of node.dependencies) {
      if (dep.mode !== 'sequential') continue;
      const list = reverseAdj.get(dep.nodeId) ?? [];
      list.push(node.id);
      reverseAdj.set(dep.nodeId, list);
    }
  }

  const direct = (reverseAdj.get(nodeId) ?? []).filter((id) => id !== nodeId);
  const seen = new Set<string>([nodeId, ...direct]);
  const queue = [...direct];
  let transitiveCount = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const nextId of reverseAdj.get(current) ?? []) {
      if (!seen.has(nextId)) {
        seen.add(nextId);
        transitiveCount += 1;
        queue.push(nextId);
      }
    }
  }

  const skillBonus = sourceNode.skillUnlocked?.trim() ? 0.15 : 0;
  const rawScore = direct.length * 1.0 + transitiveCount * 0.4 + skillBonus;
  return Math.min(1, rawScore / 3);
}

/** Maps each node ID to its fog-of-war state (`completed`, `unlocked`, or `locked`). */
export function getFogOfWarMap(
  graph: GraphDocument,
): Record<string, 'completed' | 'unlocked' | 'locked'> {
  const map: Record<string, 'completed' | 'unlocked' | 'locked'> = {};
  for (const node of graph.nodes) {
    if (node.status === 'completed') {
      map[node.id] = 'completed';
    } else if (isNodeUnlocked(graph, node.id)) {
      map[node.id] = 'unlocked';
    } else {
      map[node.id] = 'locked';
    }
  }
  return map;
}

/** Returns a sorted, deduplicated list of skills unlocked by completed nodes. */
export function getUnlockedSkills(graph: GraphDocument): string[] {
  const skills = new Set<string>();
  for (const node of graph.nodes) {
    if (node.status === 'completed' && node.skillUnlocked?.trim()) {
      skills.add(node.skillUnlocked.trim());
    }
  }
  return Array.from(skills).sort((a, b) => a.localeCompare(b));
}
