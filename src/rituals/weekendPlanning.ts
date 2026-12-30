import {
  LIFE_DOMAINS,
  addGraphNode,
  getActiveInitiatives,
  getTotalWipCap,
  getWipCapForDomain,
  removeIdeaVaultItem,
  setNodeStatus,
  type EnergyLevel,
  type GraphDocument,
  type GraphNode,
  type Horizon,
  type IdeaVaultItem,
  type LifeDomain,
  type QualitativePriority,
  type ThreeWeekCycle,
} from '../engine/index.ts';

export interface WeekendDomainOverview {
  domain: LifeDomain;
  cap: number;
  activeInitiatives: GraphNode[];
  hibernatingInitiatives: GraphNode[];
  completedInitiativesCount: number;
  activeTasksCount: number;
  slotsRemaining: number;
}

export interface ActiveCycleProgress {
  cycle: ThreeWeekCycle | null;
  totalNodes: number;
  completedNodes: number;
  activeNodes: number;
  completionPct: number;
}

/** Summarizes Active Orbit WIP capacity, initiatives, and tasks across all 6 domains. */
export function getWeekendDomainOverview(graph: GraphDocument): WeekendDomainOverview[] {
  const totalRemaining =
    getTotalWipCap(graph.wipConfig) - getActiveInitiatives(graph).length;
  return LIFE_DOMAINS.map((domain) => {
    const cap = getWipCapForDomain(graph.wipConfig, domain);
    const domainNodes = graph.nodes.filter((n) => n.domain === domain);
    const activeInitiatives = domainNodes.filter(
      (n) => n.type === 'initiative' && n.status === 'active_orbit',
    );
    const hibernatingInitiatives = domainNodes.filter(
      (n) => n.type === 'initiative' && n.status === 'hibernating',
    );
    const completedInitiativesCount = domainNodes.filter(
      (n) => n.type === 'initiative' && n.status === 'completed',
    ).length;
    const activeTasksCount = domainNodes.filter(
      (n) => n.type === 'task' && n.status === 'active_orbit',
    ).length;

    return {
      domain,
      cap,
      activeInitiatives,
      hibernatingInitiatives,
      completedInitiativesCount,
      activeTasksCount,
      slotsRemaining: Math.max(0, Math.min(cap - activeInitiatives.length, totalRemaining)),
    };
  });
}

/** Computes node completion progress for the currently active 3-week cycle. */
export function getActiveCycleProgress(graph: GraphDocument): ActiveCycleProgress {
  const activeCycle = graph.cycles.find((c) => c.status === 'active') ?? null;
  if (!activeCycle) {
    return {
      cycle: null,
      totalNodes: 0,
      completedNodes: 0,
      activeNodes: 0,
      completionPct: 0,
    };
  }

  const directCycleNodeIds = new Set(
    graph.nodes
      .filter((n) => n.cycleId === activeCycle.id && n.status !== 'archived')
      .map((n) => n.id),
  );

  const cycleNodes = graph.nodes.filter(
    (n) =>
      n.status !== 'archived' &&
      (n.cycleId === activeCycle.id ||
        (n.parentId !== undefined && directCycleNodeIds.has(n.parentId))),
  );

  const completedNodes = cycleNodes.filter((n) => n.status === 'completed').length;
  const activeNodes = cycleNodes.filter((n) => n.status === 'active_orbit').length;
  const totalNodes = cycleNodes.length;

  return {
    cycle: activeCycle,
    totalNodes,
    completedNodes,
    activeNodes,
    completionPct: totalNodes > 0 ? Math.round((completedNodes / totalNodes) * 100) : 0,
  };
}

/** Searches and filters the separate Idea Vault catalog without touching active nodes. */
export function filterIdeaVault(
  graph: GraphDocument,
  query?: { search?: string; domain?: LifeDomain | 'all'; tag?: string },
): IdeaVaultItem[] {
  const search = query?.search?.trim().toLowerCase() ?? '';
  const domain = query?.domain ?? 'all';
  const tag = query?.tag?.trim().toLowerCase() ?? '';

  return graph.ideaVault.filter((item) => {
    if (domain !== 'all' && item.domain !== domain) return false;
    if (tag && !item.tags.some((t) => t.toLowerCase() === tag)) return false;
    if (search) {
      const haystack = `${item.title}\n${item.notes}\n${item.tags.join(' ')}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
}

/**
 * Promotes an Idea Vault item into an Active Orbit or Hibernating node,
 * enforcing per-domain WIP caps (with optional atomic `swapHibernateId`) and
 * removing the promoted entry from `ideaVault`.
 */
export function promoteIdeaToNode(
  graph: GraphDocument,
  input: {
    ideaId: string;
    status: 'active_orbit' | 'hibernating';
    nodeType: 'initiative' | 'task';
    horizon: Horizon;
    qualitativePriority: QualitativePriority;
    estimatedMinutes: number;
    energyLevel: EnergyLevel;
    cycleId?: string;
    swapHibernateId?: string;
    now: string;
  },
): GraphDocument {
  const idea = graph.ideaVault.find((i) => i.id === input.ideaId);
  if (!idea) {
    throw new Error(`Idea "${input.ideaId}" not found in Idea Vault.`);
  }
  if (input.cycleId && !graph.cycles.some((c) => c.id === input.cycleId)) {
    throw new Error(`Cycle "${input.cycleId}" not found.`);
  }

  let nextGraph = graph;
  if (
    input.status === 'active_orbit' &&
    input.nodeType === 'initiative' &&
    input.swapHibernateId
  ) {
    const swapTarget = nextGraph.nodes.find((n) => n.id === input.swapHibernateId);
    if (
      !swapTarget ||
      swapTarget.type !== 'initiative' ||
      swapTarget.domain !== idea.domain ||
      swapTarget.status !== 'active_orbit'
    ) {
      throw new Error(
        `Swap target "${input.swapHibernateId}" is not an active_orbit initiative in "${idea.domain}".`,
      );
    }
    nextGraph = setNodeStatus(nextGraph, input.swapHibernateId, 'hibernating', input.now);
  }

  const baseId = `node-${idea.id}`;
  let candidateId = baseId;
  let suffix = 2;
  while (nextGraph.nodes.some((n) => n.id === candidateId)) {
    candidateId = `${baseId}-${suffix++}`;
  }

  nextGraph = addGraphNode(
    nextGraph,
    {
      id: candidateId,
      title: idea.title,
      description: idea.notes,
      type: input.nodeType,
      domain: idea.domain,
      status: input.status,
      horizon: input.horizon,
      qualitativePriority: input.qualitativePriority,
      estimatedMinutes: input.estimatedMinutes,
      energyLevel: input.energyLevel,
      moodTags: [...idea.tags],
      dependencies: [],
      ...(input.cycleId ? { cycleId: input.cycleId } : {}),
      createdAt: idea.createdAt,
      updatedAt: input.now,
      lastTouchedAt: input.now,
    },
    input.now,
  );

  return removeIdeaVaultItem(nextGraph, idea.id, input.now);
}
