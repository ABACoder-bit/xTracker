import { hasSequentialCycle } from './dependencies.ts';
import { canActivateInitiative, WipCapExceededError } from './wip.ts';
import type {
  GraphDocument,
  GraphNode,
  HabitsDocument,
  IdeaVaultItem,
  RecurringHabit,
  ThreeWeekCycle,
} from './types.ts';

/** Adds a node to the graph while enforcing unique IDs, WIP caps, and DAG acyclicity. */
export function addGraphNode(
  graph: GraphDocument,
  node: GraphNode,
  now = node.updatedAt,
): GraphDocument {
  if (graph.nodes.some((n) => n.id === node.id)) {
    throw new Error(`Node "${node.id}" already exists.`);
  }
  if (!Number.isFinite(node.estimatedMinutes) || node.estimatedMinutes <= 0) {
    throw new Error('Node estimatedMinutes must be a positive finite number.');
  }
  if (node.type === 'initiative' && node.status === 'active_orbit') {
    if (node.reason === 'feel_should') {
      throw new Error(
        `Cannot activate "${node.title}" while its reason is "feel_should". Restate it as a "want_to" or "have_to" first.`,
      );
    }
    const check = canActivateInitiative(graph, node.domain);
    if (!check.allowed) {
      throw new WipCapExceededError(
        node.domain,
        check.cap,
        check.activeIds,
        check.totalCapReached,
      );
    }
  }
  for (const dep of node.dependencies) {
    if (dep.nodeId === node.id) {
      throw new Error(`Node "${node.id}" cannot depend on itself.`);
    }
    if (dep.mode === 'sequential' && hasSequentialCycle(graph, node.id, dep.nodeId)) {
      throw new Error(
        `Node "${node.id}" sequential dependency "${dep.nodeId}" introduces a cycle.`,
      );
    }
  }

  return {
    ...graph,
    updatedAt: now,
    nodes: [...graph.nodes, { ...node }],
  };
}

/** Adds an item to the searchable Idea Vault (separate from active execution). */
export function addIdeaVaultItem(
  graph: GraphDocument,
  item: IdeaVaultItem,
  now = item.updatedAt,
): GraphDocument {
  if (graph.ideaVault.some((existing) => existing.id === item.id)) {
    throw new Error(`Idea "${item.id}" already exists in Idea Vault.`);
  }
  return {
    ...graph,
    updatedAt: now,
    ideaVault: [...graph.ideaVault, { ...item }],
  };
}

/** Removes an item from the Idea Vault by ID. */
export function removeIdeaVaultItem(
  graph: GraphDocument,
  ideaId: string,
  now: string,
): GraphDocument {
  return {
    ...graph,
    updatedAt: now,
    ideaVault: graph.ideaVault.filter((item) => item.id !== ideaId),
  };
}

/** Inserts or updates a 3-week cycle definition (`indexInQuarter` 1..4). */
export function upsertCycle(
  graph: GraphDocument,
  cycle: ThreeWeekCycle,
  now: string,
): GraphDocument {
  const startMs = Date.parse(cycle.startDate);
  const endMs = Date.parse(cycle.endDate);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    throw new Error('Cycle endDate must be a valid ISO timestamp >= startDate.');
  }

  const exists = graph.cycles.some((c) => c.id === cycle.id);
  return {
    ...graph,
    updatedAt: now,
    cycles: exists
      ? graph.cycles.map((c) => (c.id === cycle.id ? { ...cycle } : c))
      : [...graph.cycles, { ...cycle }],
  };
}

/** Adds a recurring habit to the separate `HabitsDocument` store. */
export function addHabit(
  habitsDoc: HabitsDocument,
  habit: RecurringHabit,
  now = habit.updatedAt,
): HabitsDocument {
  if (habitsDoc.habits.some((h) => h.id === habit.id)) {
    throw new Error(`Habit "${habit.id}" already exists.`);
  }
  if (!Number.isInteger(habit.targetPerWeek) || habit.targetPerWeek < 1) {
    throw new Error('Habit targetPerWeek must be an integer >= 1.');
  }
  if (!Number.isFinite(habit.estimatedMinutes) || habit.estimatedMinutes <= 0) {
    throw new Error('Habit estimatedMinutes must be a positive finite number.');
  }

  return {
    ...habitsDoc,
    updatedAt: now,
    habits: [...habitsDoc.habits, { ...habit }],
  };
}

/** Removes a recurring habit by ID from `HabitsDocument`. */
export function removeHabit(
  habitsDoc: HabitsDocument,
  habitId: string,
  now: string,
): HabitsDocument {
  return {
    ...habitsDoc,
    updatedAt: now,
    habits: habitsDoc.habits.filter((h) => h.id !== habitId),
  };
}
