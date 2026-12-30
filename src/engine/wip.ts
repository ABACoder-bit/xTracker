import {
  DEFAULT_TOTAL_WIP_CAP,
  LIFE_DOMAINS,
  type GraphDocument,
  type GraphNode,
  type InitiativeReason,
  type InitiativeSlot,
  type LifeDomain,
  type NodeStatus,
  type WipConfig,
} from './types.ts';

export class WipCapExceededError extends Error {
  readonly domain: LifeDomain;
  readonly cap: number;
  readonly activeIds: string[];

  constructor(
    domain: LifeDomain,
    cap: number,
    activeIds: string[],
    totalCapReached?: number,
  ) {
    super(
      totalCapReached !== undefined
        ? `Total WIP cap (${totalCapReached}) reached across all domains. Finish, hibernate or drop an active initiative first.`
        : `Active Orbit WIP cap (${cap}) reached for domain "${domain}". Active initiatives: ${activeIds.join(', ')}.`,
    );
    this.name = 'WipCapExceededError';
    this.domain = domain;
    this.cap = cap;
    this.activeIds = activeIds;
  }
}

export interface WipViolation {
  domain: LifeDomain;
  cap: number;
  activeIds: string[];
}

/** Returns the configured Active Orbit initiative cap for a given life domain. */
export function getWipCapForDomain(config: WipConfig, domain: LifeDomain): number {
  const cap = config.domainOverrides[domain] ?? config.defaultCap;
  if (!Number.isInteger(cap) || cap < 1) {
    throw new Error(`Invalid WIP cap (${cap}) for domain "${domain}".`);
  }
  return cap;
}

/** Returns the cap on active initiatives across all domains. */
export function getTotalWipCap(config: WipConfig): number {
  return config.totalCap ?? DEFAULT_TOTAL_WIP_CAP;
}

/** Returns every Active Orbit initiative, in any domain. */
export function getActiveInitiatives(graph: GraphDocument): GraphNode[] {
  return graph.nodes.filter(
    (node) => node.type === 'initiative' && node.status === 'active_orbit',
  );
}

/** Returns all Active Orbit initiatives for the specified domain. */
export function getActiveInitiativesForDomain(
  graph: GraphDocument,
  domain: LifeDomain,
): GraphNode[] {
  return graph.nodes.filter(
    (node) =>
      node.type === 'initiative' &&
      node.status === 'active_orbit' &&
      node.domain === domain,
  );
}

/** Checks whether another initiative can enter Active Orbit in `domain`. */
export function canActivateInitiative(
  graph: GraphDocument,
  domain: LifeDomain,
  excludeNodeId?: string,
): {
  allowed: boolean;
  activeCount: number;
  cap: number;
  activeIds: string[];
  /** Set when the domain has room but the total cap across domains is full. */
  totalCapReached?: number;
} {
  const cap = getWipCapForDomain(graph.wipConfig, domain);
  const active = getActiveInitiativesForDomain(graph, domain).filter(
    (node) => node.id !== excludeNodeId,
  );
  const activeIds = active.map((node) => node.id);
  const totalCap = getTotalWipCap(graph.wipConfig);
  const totalActive = getActiveInitiatives(graph).filter((n) => n.id !== excludeNodeId).length;
  const domainHasRoom = activeIds.length < cap;
  const totalHasRoom = totalActive < totalCap;
  return {
    allowed: domainHasRoom && totalHasRoom,
    ...(domainHasRoom && !totalHasRoom ? { totalCapReached: totalCap } : {}),
    activeCount: activeIds.length,
    cap,
    activeIds,
  };
}

/** Reports any domains currently exceeding their Active Orbit WIP cap. */
export function validateWipCaps(graph: GraphDocument): WipViolation[] {
  const violations: WipViolation[] = [];
  for (const domain of LIFE_DOMAINS) {
    const cap = getWipCapForDomain(graph.wipConfig, domain);
    const activeIds = getActiveInitiativesForDomain(graph, domain).map((n) => n.id);
    if (activeIds.length > cap) {
      violations.push({ domain, cap, activeIds });
    }
  }
  return violations;
}

/**
 * Transitions a node's status while enforcing the per-domain Active Orbit WIP cap
 * for initiatives.
 */
export function setNodeStatus(
  graph: GraphDocument,
  nodeId: string,
  nextStatus: NodeStatus,
  now = graph.updatedAt,
): GraphDocument {
  const target = graph.nodes.find((n) => n.id === nodeId);
  if (!target) {
    throw new Error(`Node "${nodeId}" not found.`);
  }

  if (target.type === 'initiative' && nextStatus === 'active_orbit') {
    if (target.reason === 'feel_should') {
      throw new Error(
        `Cannot activate "${target.title}" while its reason is "feel_should". Restate it as a "want_to" or "have_to" first.`,
      );
    }
    const check = canActivateInitiative(graph, target.domain, target.id);
    if (!check.allowed) {
      throw new WipCapExceededError(
        target.domain,
        check.cap,
        check.activeIds,
        check.totalCapReached,
      );
    }
  }

  return {
    ...graph,
    updatedAt: now,
    nodes: graph.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const updated: GraphNode = {
        ...node,
        status: nextStatus,
        updatedAt: now,
        lastTouchedAt: now,
      };
      if (nextStatus === 'completed') {
        updated.completedAt = now;
      } else {
        delete updated.completedAt;
      }
      return updated;
    }),
  };
}

/**
 * Atomically hibernates an active initiative and promotes another initiative in the
 * same domain into Active Orbit.
 */
export function swapActiveInitiative(
  graph: GraphDocument,
  activateId: string,
  hibernateId: string,
  now = graph.updatedAt,
): GraphDocument {
  if (activateId === hibernateId) {
    throw new Error('Cannot swap an initiative with itself.');
  }
  const toActivate = graph.nodes.find((n) => n.id === activateId);
  const toHibernate = graph.nodes.find((n) => n.id === hibernateId);
  if (!toActivate) {
    throw new Error(`Initiative "${activateId}" not found.`);
  }
  if (!toHibernate) {
    throw new Error(`Initiative "${hibernateId}" not found.`);
  }
  if (toActivate.type !== 'initiative' || toHibernate.type !== 'initiative') {
    throw new Error('WIP slot swap requires both nodes to be initiatives.');
  }
  if (toActivate.domain !== toHibernate.domain) {
    throw new Error(
      `Cannot swap initiatives across domains ("${toActivate.domain}" vs "${toHibernate.domain}").`,
    );
  }
  if (toHibernate.status !== 'active_orbit') {
    throw new Error(`Initiative "${hibernateId}" is not currently in Active Orbit.`);
  }

  const hibernatedGraph = setNodeStatus(graph, hibernateId, 'hibernating', now);
  return setNodeStatus(hibernatedGraph, activateId, 'active_orbit', now);
}

/** Archives (drops) a node and optionally saves a one-line lesson learned. */
export function dropNodeWithLesson(
  graph: GraphDocument,
  nodeId: string,
  lesson: string | undefined,
  now = graph.updatedAt,
): GraphDocument {
  const archived = setNodeStatus(graph, nodeId, 'archived', now);
  const trimmed = lesson?.trim();
  if (!trimmed) {
    return archived;
  }
  return {
    ...archived,
    updatedAt: now,
    nodes: archived.nodes.map((node) =>
      node.id === nodeId ? { ...node, dropLesson: trimmed, updatedAt: now } : node,
    ),
  };
}

/** Updates an initiative's v1.1 slot, reason, and/or "done" definition. */
export function updateInitiativeMeta(
  graph: GraphDocument,
  nodeId: string,
  patch: {
    slot?: InitiativeSlot;
    reason?: InitiativeReason;
    doneDefinition?: string;
  },
  now = graph.updatedAt,
): GraphDocument {
  const target = graph.nodes.find((n) => n.id === nodeId);
  if (!target) {
    throw new Error(`Node "${nodeId}" not found.`);
  }
  if (
    target.type === 'initiative' &&
    target.status === 'active_orbit' &&
    patch.reason === 'feel_should'
  ) {
    throw new Error(
      `Active initiative "${target.title}" cannot be marked "feel_should". Park/drop it or restate it as "want_to" / "have_to".`,
    );
  }
  return {
    ...graph,
    updatedAt: now,
    nodes: graph.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const next: GraphNode = { ...node, updatedAt: now };
      if ('slot' in patch) {
        if (patch.slot) next.slot = patch.slot;
        else delete next.slot;
      }
      if ('reason' in patch) {
        if (patch.reason) next.reason = patch.reason;
        else delete next.reason;
      }
      if ('doneDefinition' in patch) {
        const trimmed = patch.doneDefinition?.trim();
        if (trimmed) next.doneDefinition = trimmed;
        else delete next.doneDefinition;
      }
      return next;
    }),
  };
}

/** Validates and updates the graph's Active Orbit WIP configuration. */
export function updateWipConfig(
  graph: GraphDocument,
  nextConfig: WipConfig,
  now = graph.updatedAt,
): GraphDocument {
  if (!Number.isInteger(nextConfig.defaultCap) || nextConfig.defaultCap < 1) {
    throw new Error('defaultCap must be an integer >= 1.');
  }
  const totalCap = nextConfig.totalCap ?? graph.wipConfig.totalCap;
  if (totalCap !== undefined && (!Number.isInteger(totalCap) || totalCap < 1)) {
    throw new Error('totalCap must be an integer >= 1.');
  }
  const cleanOverrides: Partial<Record<LifeDomain, number>> = {};
  for (const [domain, cap] of Object.entries(nextConfig.domainOverrides)) {
    if (cap === undefined) continue;
    if (!LIFE_DOMAINS.includes(domain as LifeDomain)) {
      throw new Error(`Invalid life domain "${domain}" in WIP config overrides.`);
    }
    if (!Number.isInteger(cap) || cap < 1) {
      throw new Error(`WIP cap override for "${domain}" must be an integer >= 1.`);
    }
    cleanOverrides[domain as LifeDomain] = cap;
  }

  return {
    ...graph,
    updatedAt: now,
    wipConfig: {
      defaultCap: nextConfig.defaultCap,
      domainOverrides: cleanOverrides,
      ...(totalCap !== undefined ? { totalCap } : {}),
    },
  };
}
