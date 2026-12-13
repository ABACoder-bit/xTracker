import {
  addGraphNode,
  computeCalibrationFactor,
  getUnlockedSkills,
  migrateGraphDocument,
  upsertCycle,
  validateWipCaps,
  type EnergyLevel,
  type GraphDocument,
  type LifeDomain,
  type QualitativePriority,
  type ThreeWeekCycle,
} from '../engine/index.ts';

const MS_PER_DAY = 86_400_000;
const DAYS_PER_CYCLE = 21;

/** Actionable strategic horizons (strictly NO annual horizon per SPEC.md). */
export const STRATEGIC_HORIZONS = ['life', 'six_month', 'quarterly'] as const;
export type StrategicHorizon = (typeof STRATEGIC_HORIZONS)[number];

export interface QuarterlyReflectionSummary {
  windowDays: number;
  completedTotal: number;
  completedGoals: number;
  completedInitiatives: number;
  completedTasks: number;
  unlockedSkills: string[];
  calibrationFactor: number;
  calibrationSamples: number;
  completedCyclesCount: number;
  activeCycle: ThreeWeekCycle | null;
  strategicCounts: Record<StrategicHorizon, number>;
}

/** Summarizes the past 90 days (3 months) of execution, skills, and time calibration. */
export function buildQuarterlyReflectionSummary(
  graph: GraphDocument,
  now: string,
  windowDays = 90,
): QuarterlyReflectionSummary {
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) {
    throw new Error(`Invalid timestamp "${now}".`);
  }
  const cutoffMs = nowMs - windowDays * MS_PER_DAY;

  const recentCompleted = graph.nodes.filter((node) => {
    if (node.status !== 'completed') return false;
    const completedAt = node.completedAt ?? node.updatedAt;
    const ms = Date.parse(completedAt);
    return !Number.isNaN(ms) && ms >= cutoffMs && ms <= nowMs;
  });

  const calibration = computeCalibrationFactor(graph);

  return {
    windowDays,
    completedTotal: recentCompleted.length,
    completedGoals: recentCompleted.filter((n) => n.type === 'goal').length,
    completedInitiatives: recentCompleted.filter((n) => n.type === 'initiative').length,
    completedTasks: recentCompleted.filter((n) => n.type === 'task').length,
    unlockedSkills: getUnlockedSkills(graph),
    calibrationFactor: calibration.factor,
    calibrationSamples: calibration.sampleCount,
    completedCyclesCount: graph.cycles.filter((c) => c.status === 'completed').length,
    activeCycle: graph.cycles.find((c) => c.status === 'active') ?? null,
    strategicCounts: {
      life: graph.nodes.filter(
        (n) => n.horizon === 'life' && n.status !== 'archived',
      ).length,
      six_month: graph.nodes.filter(
        (n) => n.horizon === 'six_month' && n.status !== 'archived',
      ).length,
      quarterly: graph.nodes.filter(
        (n) => n.horizon === 'quarterly' && n.status !== 'archived',
      ).length,
    },
  };
}

function shortLabelHash(label: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    hash ^= label.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

/**
 * Generates exact 4 consecutive non-overlapping 21-day (`3-week`) cycles for a quarter.
 */
export function generateQuarterCycles(input: {
  quarterLabel: string;
  startDate: string;
  cycleTitles?: [string, string, string, string];
  goalIds?: string[];
  activateFirst?: boolean;
}): ThreeWeekCycle[] {
  const quarterLabel = input.quarterLabel.trim();
  if (!quarterLabel) {
    throw new Error('quarterLabel must be non-empty.');
  }

  const startMs = Date.parse(input.startDate);
  if (Number.isNaN(startMs)) {
    throw new Error(`Invalid quarter startDate "${input.startDate}".`);
  }

  const normalizedSlug = quarterLabel.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  const labelHash = shortLabelHash(quarterLabel);
  const goalIds = [...(input.goalIds ?? [])];

  const cycles: ThreeWeekCycle[] = [];
  for (let i = 0; i < 4; i++) {
    const indexInQuarter = (i + 1) as 1 | 2 | 3 | 4;
    const cycleStartMs = startMs + i * DAYS_PER_CYCLE * MS_PER_DAY;
    const cycleEndMs = startMs + (i + 1) * DAYS_PER_CYCLE * MS_PER_DAY - 1;
    const defaultTitle = `${quarterLabel} · Cycle ${indexInQuarter}`;
    const customTitle = input.cycleTitles?.[i]?.trim();

    cycles.push({
      id: `cycle-${normalizedSlug}-${labelHash}-${indexInQuarter}`,
      quarterLabel,
      indexInQuarter,
      title: customTitle || defaultTitle,
      startDate: new Date(cycleStartMs).toISOString(),
      endDate: new Date(cycleEndMs).toISOString(),
      status: input.activateFirst && i === 0 ? 'active' : 'planned',
      goalIds: [...goalIds],
    });
  }

  return cycles;
}

/**
 * Adds a Life, 6-Month, or Quarterly goal aligned strictly along the 5-horizon
 * hierarchy (`life` <- `six_month` <- `quarterly`). Never creates `annual` nodes.
 */
export function addAlignedGoal(
  graph: GraphDocument,
  input: {
    id?: string;
    title: string;
    description?: string;
    domain: LifeDomain;
    horizon: StrategicHorizon;
    parentId?: string;
    qualitativePriority?: QualitativePriority;
    estimatedMinutes?: number;
    energyLevel?: EnergyLevel;
    now: string;
  },
): GraphDocument {
  if (!STRATEGIC_HORIZONS.includes(input.horizon)) {
    throw new Error(`Unsupported strategic horizon: "${String(input.horizon)}".`);
  }

  const title = input.title.trim();
  if (!title) {
    throw new Error('Goal title cannot be empty.');
  }

  const parentId = input.parentId?.trim() || undefined;
  if (input.horizon === 'life' && parentId) {
    throw new Error('Life goals sit at the top horizon and cannot have a parentId.');
  }
  if (parentId) {
    const parent = graph.nodes.find((n) => n.id === parentId);
    if (!parent || parent.status === 'archived') {
      throw new Error(`Parent goal "${parentId}" does not exist or is archived.`);
    }
    if (input.horizon === 'six_month' && parent.horizon !== 'life') {
      throw new Error('6-Month horizon goals can only link to a Life goal parent.');
    }
    if (
      input.horizon === 'quarterly' &&
      parent.horizon !== 'six_month' &&
      parent.horizon !== 'life'
    ) {
      throw new Error(
        'Quarterly goals can only link to a 6-Month or Life goal parent.',
      );
    }
  }

  const id =
    input.id?.trim() ||
    `goal-${input.horizon}-${Date.parse(input.now) || 0}-${graph.nodes.length + 1}`;

  return addGraphNode(
    graph,
    {
      id,
      title,
      description: input.description?.trim() ?? '',
      type: 'goal',
      domain: input.domain,
      status: 'active_orbit',
      horizon: input.horizon,
      qualitativePriority: input.qualitativePriority ?? 'high',
      estimatedMinutes: input.estimatedMinutes ?? 60,
      energyLevel: input.energyLevel ?? 'medium',
      moodTags: [],
      dependencies: [],
      ...(parentId ? { parentId } : {}),
      createdAt: input.now,
      updatedAt: input.now,
      lastTouchedAt: input.now,
    },
    input.now,
  );
}

/**
 * Generates and stores 4 × 3-week cycles for a quarter, linking existing quarterly
 * goals and validating full graph schema & WIP invariants.
 */
export function planQuarterWithFourCycles(
  graph: GraphDocument,
  input: {
    quarterLabel: string;
    startDate: string;
    cycleTitles?: [string, string, string, string];
    goalIds?: string[];
    activateFirst?: boolean;
    now: string;
  },
): { graph: GraphDocument; cycles: ThreeWeekCycle[] } {
  const goalIds = input.goalIds ?? [];
  for (const goalId of goalIds) {
    const goal = graph.nodes.find((n) => n.id === goalId);
    if (!goal || goal.type !== 'goal' || goal.status === 'archived') {
      throw new Error(`Goal "${goalId}" not found, not a goal, or is archived.`);
    }
  }

  let nextGraph = graph;
  if (input.activateFirst) {
    for (const existing of nextGraph.cycles) {
      if (existing.status === 'active') {
        nextGraph = upsertCycle(
          nextGraph,
          { ...existing, status: 'completed' },
          input.now,
        );
      }
    }
  }

  const cycles = generateQuarterCycles({
    quarterLabel: input.quarterLabel,
    startDate: input.startDate,
    cycleTitles: input.cycleTitles,
    goalIds,
    activateFirst: input.activateFirst,
  });

  for (const cycle of cycles) {
    nextGraph = upsertCycle(nextGraph, cycle, input.now);
  }

  // Validate invariants before returning
  const validated = migrateGraphDocument(nextGraph, input.now);
  const violations = validateWipCaps(validated);
  if (violations.length > 0) {
    throw new Error(
      `Quarter planning detected pre-existing WIP cap violation in ${violations[0].domain}.`,
    );
  }

  return { graph: validated, cycles };
}

/** Transitions a 3-week cycle's status while keeping at most one cycle `active`. */
export function setCycleStatus(
  graph: GraphDocument,
  cycleId: string,
  status: ThreeWeekCycle['status'],
  now: string,
): GraphDocument {
  const target = graph.cycles.find((c) => c.id === cycleId);
  if (!target) {
    throw new Error(`Cycle "${cycleId}" not found.`);
  }

  let nextGraph = graph;
  if (status === 'active') {
    for (const cycle of nextGraph.cycles) {
      if (cycle.id !== cycleId && cycle.status === 'active') {
        nextGraph = upsertCycle(nextGraph, { ...cycle, status: 'planned' }, now);
      }
    }
  }

  return upsertCycle(nextGraph, { ...target, status }, now);
}

/** Links or unlinks a graph node (`initiative` or `task`) to a 3-week cycle. */
export function assignNodeToCycle(
  graph: GraphDocument,
  nodeId: string,
  cycleId: string | undefined,
  now: string,
): GraphDocument {
  const target = graph.nodes.find((n) => n.id === nodeId);
  if (!target) {
    throw new Error(`Node "${nodeId}" not found.`);
  }
  if (target.type === 'goal' || target.status === 'archived') {
    throw new Error(
      `Only active/hibernating initiatives or tasks can be assigned to a cycle.`,
    );
  }
  if (cycleId !== undefined && !graph.cycles.some((c) => c.id === cycleId)) {
    throw new Error(`Cycle "${cycleId}" not found.`);
  }

  return {
    ...graph,
    updatedAt: now,
    nodes: graph.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const updated = { ...node, updatedAt: now };
      if (cycleId !== undefined) {
        updated.cycleId = cycleId;
      } else {
        delete updated.cycleId;
      }
      return updated;
    }),
  };
}
