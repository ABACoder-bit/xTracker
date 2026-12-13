import {
  getBlockingDependencies,
  getFogOfWarMap,
  getUnlockedSkills,
  type GraphDocument,
  type Horizon,
  type LifeDomain,
  type NodeStatus,
  type NodeType,
} from '../engine/index.ts';

export const DOMAIN_COLORS: Record<LifeDomain, string> = {
  work_career: '#38bdf8',
  learning_skills: '#a78bfa',
  fun_projects: '#2dd4bf',
  health_fitness: '#4ade80',
  social_relationships: '#fb7185',
  admin_maintenance: '#fbbf24',
};

const HORIZON_SIZES: Record<Horizon, number> = {
  life: 16,
  six_month: 11,
  quarterly: 8,
  cycle: 5.5,
  task: 3,
};

export interface GalaxyNode {
  id: string;
  title: string;
  domain: LifeDomain;
  horizon: Horizon;
  nodeType: NodeType;
  status: NodeStatus;
  fogState: 'completed' | 'unlocked' | 'locked';
  isRecommended: boolean;
  color: string;
  val: number;
  estimatedMinutes: number;
  blockingIds: string[];
  skillUnlocked?: string;
  cycleId?: string;
  x?: number;
  y?: number;
  z?: number;
}

export interface GalaxyLink {
  source: string;
  target: string;
  kind: 'hierarchy' | 'sequential' | 'parallel';
  isBlocking: boolean;
  color: string;
  directionalParticles: number;
}

export interface GalaxySceneData {
  nodes: GalaxyNode[];
  links: GalaxyLink[];
  stats: {
    totalNodes: number;
    completedCount: number;
    unlockedCount: number;
    lockedCount: number;
    unlockedSkills: string[];
  };
}

/**
 * Pure adapter converting `GraphDocument` into 3D fog-of-war / skill-tree graph data.
 * Strictly excludes `HabitsDocument` (`/habits.enc.json` remains separate from the 3D graph).
 */
export function buildGalaxySceneData(
  graph: GraphDocument,
  options?: {
    domainFilter?: LifeDomain | 'all';
    includeCompleted?: boolean;
    includeHibernating?: boolean;
    recommendedNodeId?: string | null;
  },
): GalaxySceneData {
  const domainFilter = options?.domainFilter ?? 'all';
  const includeCompleted = options?.includeCompleted ?? true;
  const includeHibernating = options?.includeHibernating ?? true;
  const recommendedNodeId = options?.recommendedNodeId ?? null;

  const fogMap = getFogOfWarMap(graph);
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

  const visibleNodes = graph.nodes.filter((node) => {
    if (node.status === 'archived') return false;
    if (domainFilter !== 'all' && node.domain !== domainFilter) return false;
    if (!includeCompleted && node.status === 'completed') return false;
    if (!includeHibernating && node.status === 'hibernating') return false;
    return true;
  });

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const galaxyNodes: GalaxyNode[] = [];
  let completedCount = 0;
  let unlockedCount = 0;
  let lockedCount = 0;

  for (const node of visibleNodes) {
    const fogState = fogMap[node.id] ?? 'locked';
    if (fogState === 'completed') completedCount += 1;
    else if (fogState === 'unlocked') unlockedCount += 1;
    else lockedCount += 1;

    const isRecommended = recommendedNodeId === node.id;
    const baseSize = HORIZON_SIZES[node.horizon];

    let color: string;
    if (isRecommended) {
      color = '#facc15';
    } else if (fogState === 'completed') {
      color = node.skillUnlocked?.trim() ? '#f59e0b' : '#10b981';
    } else if (fogState === 'locked') {
      color = '#475569';
    } else {
      color = DOMAIN_COLORS[node.domain];
    }

    galaxyNodes.push({
      id: node.id,
      title: node.title,
      domain: node.domain,
      horizon: node.horizon,
      nodeType: node.type,
      status: node.status,
      fogState,
      isRecommended,
      color,
      val: isRecommended ? baseSize + 3 : baseSize,
      estimatedMinutes: node.estimatedMinutes,
      blockingIds: getBlockingDependencies(graph, node.id),
      ...(node.skillUnlocked?.trim() ? { skillUnlocked: node.skillUnlocked.trim() } : {}),
      ...(node.cycleId ? { cycleId: node.cycleId } : {}),
    });
  }

  const galaxyLinks: GalaxyLink[] = [];
  for (const node of visibleNodes) {
    if (node.parentId && visibleIds.has(node.parentId)) {
      galaxyLinks.push({
        source: node.parentId,
        target: node.id,
        kind: 'hierarchy',
        isBlocking: false,
        color: '#64748b',
        directionalParticles: 0,
      });
    }

    for (const dep of node.dependencies) {
      if (!visibleIds.has(dep.nodeId)) continue;
      if (dep.mode === 'sequential') {
        const blocker = nodeMap.get(dep.nodeId);
        const isBlocking = !blocker || blocker.status !== 'completed';
        galaxyLinks.push({
          source: dep.nodeId,
          target: node.id,
          kind: 'sequential',
          isBlocking,
          color: isBlocking ? '#f59e0b' : '#10b981',
          directionalParticles: isBlocking ? 3 : 0,
        });
      } else {
        galaxyLinks.push({
          source: dep.nodeId,
          target: node.id,
          kind: 'parallel',
          isBlocking: false,
          color: '#38bdf8',
          directionalParticles: 0,
        });
      }
    }
  }

  return {
    nodes: galaxyNodes,
    links: galaxyLinks,
    stats: {
      totalNodes: galaxyNodes.length,
      completedCount,
      unlockedCount,
      lockedCount,
      unlockedSkills: getUnlockedSkills(graph),
    },
  };
}

/**
 * Computes deterministic 3D camera position & lookAt target to fly toward a node.
 * Handles origin `(0, 0, 0)` safely without divide-by-zero (`NaN`).
 */
export function computeCameraFlyToPosition(
  nodePos: { x?: number; y?: number; z?: number },
  distance = 120,
): {
  position: { x: number; y: number; z: number };
  lookAt: { x: number; y: number; z: number };
} {
  const x = typeof nodePos.x === 'number' && Number.isFinite(nodePos.x) ? nodePos.x : 0;
  const y = typeof nodePos.y === 'number' && Number.isFinite(nodePos.y) ? nodePos.y : 0;
  const z = typeof nodePos.z === 'number' && Number.isFinite(nodePos.z) ? nodePos.z : 0;

  const mag = Math.hypot(x, y, z);
  if (mag < 1e-6) {
    return {
      position: { x: 0, y: 0, z: distance },
      lookAt: { x: 0, y: 0, z: 0 },
    };
  }

  const distRatio = 1 + distance / mag;
  return {
    position: {
      x: x * distRatio,
      y: y * distRatio,
      z: z * distRatio,
    },
    lookAt: { x, y, z },
  };
}
