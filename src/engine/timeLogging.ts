import { getNewlyUnlockedNodes } from './dependencies.ts';
import { setNodeStatus } from './wip.ts';
import type {
  GraphDocument,
  GraphNode,
  HabitsDocument,
  LifeDomain,
} from './types.ts';

const MIN_CALIBRATION_FACTOR = 0.5;
const MAX_CALIBRATION_FACTOR = 2.5;

function utcWeekWindowStartMs(referenceMs: number): number {
  const d = new Date(referenceMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 6);
}

function assertValidMinutes(minutes: number): void {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error('actualMinutes must be a positive finite number.');
  }
}

function assertValidIso(timestamp: string, field: string): number {
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid ${field} timestamp "${timestamp}".`);
  }
  return ms;
}

/**
 * Records `actualMinutes` after-the-fact on a node (either immediately upon completion
 * or on a subsequent check-in). Never uses upfront countdown timers.
 */
export function logActualMinutesForNode(
  graph: GraphDocument,
  nodeId: string,
  actualMinutes: number,
  now = graph.updatedAt,
): GraphDocument {
  assertValidMinutes(actualMinutes);
  assertValidIso(now, 'now');
  const exists = graph.nodes.some((n) => n.id === nodeId);
  if (!exists) {
    throw new Error(`Node "${nodeId}" not found.`);
  }

  return {
    ...graph,
    updatedAt: now,
    nodes: graph.nodes.map((node) =>
      node.id === nodeId
        ? {
            ...node,
            actualMinutes,
            updatedAt: now,
            lastTouchedAt: now,
          }
        : node,
    ),
  };
}

/**
 * Marks a graph node completed, optionally records post-completion `actualMinutes`,
 * and returns any newly unlocked downstream sequential nodes and unlocked skill.
 */
export function completeNodeWithTimeLog(
  graph: GraphDocument,
  input: {
    nodeId: string;
    actualMinutes?: number;
    completedAt: string;
  },
): {
  graph: GraphDocument;
  newlyUnlocked: GraphNode[];
  unlockedSkill?: string;
} {
  if (input.actualMinutes !== undefined) {
    assertValidMinutes(input.actualMinutes);
  }
  assertValidIso(input.completedAt, 'completedAt');

  const target = graph.nodes.find((n) => n.id === input.nodeId);
  if (!target) {
    throw new Error(`Node "${input.nodeId}" not found.`);
  }

  let updated = setNodeStatus(graph, input.nodeId, 'completed', input.completedAt);
  if (input.actualMinutes !== undefined) {
    updated = logActualMinutesForNode(
      updated,
      input.nodeId,
      input.actualMinutes,
      input.completedAt,
    );
  }

  const newlyUnlocked = getNewlyUnlockedNodes(updated, input.nodeId);
  return {
    graph: updated,
    newlyUnlocked,
    ...(target.skillUnlocked?.trim()
      ? { unlockedSkill: target.skillUnlocked.trim() }
      : {}),
  };
}

/**
 * Records a recurring habit completion, prunes entries older than 7 days relative to
 * `completedAt`, and optionally appends `actualMinutes` to `actualMinutesHistory`.
 */
export function completeHabitWithTimeLog(
  habitsDoc: HabitsDocument,
  input: {
    habitId: string;
    actualMinutes?: number;
    completedAt: string;
  },
): HabitsDocument {
  if (input.actualMinutes !== undefined) {
    assertValidMinutes(input.actualMinutes);
  }
  const completedMs = assertValidIso(input.completedAt, 'completedAt');

  const target = habitsDoc.habits.find((h) => h.id === input.habitId);
  if (!target) {
    throw new Error(`Habit "${input.habitId}" not found.`);
  }

  return {
    ...habitsDoc,
    updatedAt: input.completedAt,
    habits: habitsDoc.habits.map((habit) => {
      if (habit.id !== input.habitId) return habit;

      const existingLastMs = habit.lastCompletedAt ? Date.parse(habit.lastCompletedAt) : NaN;
      const latestMs =
        !Number.isNaN(existingLastMs) && existingLastMs > completedMs
          ? existingLastMs
          : completedMs;
      const latestIso =
        !Number.isNaN(existingLastMs) && existingLastMs > completedMs
          ? habit.lastCompletedAt!
          : input.completedAt;
      const windowStart = utcWeekWindowStartMs(latestMs);

      const prunedCompletions = habit.completionsThisWeek.filter((ts) => {
        const ms = Date.parse(ts);
        return !Number.isNaN(ms) && ms >= windowStart && ms <= latestMs;
      });
      if (completedMs >= windowStart) {
        prunedCompletions.push(input.completedAt);
      }

      return {
        ...habit,
        lastCompletedAt: latestIso,
        completionsThisWeek: prunedCompletions,
        actualMinutesHistory:
          input.actualMinutes !== undefined
            ? [...habit.actualMinutesHistory, input.actualMinutes]
            : [...habit.actualMinutesHistory],
        updatedAt: latestIso,
      };
    }),
  };
}

/**
 * Records `actualMinutes` after-the-fact on a recurring habit (`actualMinutesHistory`)
 * when the user deferred time logging during completion.
 */
export function logActualMinutesForHabit(
  habitsDoc: HabitsDocument,
  habitId: string,
  actualMinutes: number,
  now = habitsDoc.updatedAt,
): HabitsDocument {
  assertValidMinutes(actualMinutes);
  assertValidIso(now, 'now');
  const exists = habitsDoc.habits.some((h) => h.id === habitId);
  if (!exists) {
    throw new Error(`Habit "${habitId}" not found.`);
  }

  return {
    ...habitsDoc,
    updatedAt: now,
    habits: habitsDoc.habits.map((habit) =>
      habit.id === habitId
        ? {
            ...habit,
            actualMinutesHistory: [...habit.actualMinutesHistory, actualMinutes],
            updatedAt: now,
          }
        : habit,
    ),
  };
}

/**
 * Computes the mean `actualMinutes / estimatedMinutes` calibration multiplier
 * across completed nodes (optionally scoped to a single domain), clamped to `[0.5, 2.5]`.
 */
export function computeCalibrationFactor(
  graph: GraphDocument,
  domain?: LifeDomain,
): { factor: number; sampleCount: number } {
  const samples = graph.nodes.filter(
    (node) =>
      node.status === 'completed' &&
      node.actualMinutes !== undefined &&
      node.actualMinutes > 0 &&
      node.estimatedMinutes > 0 &&
      (domain === undefined || node.domain === domain),
  );

  if (samples.length === 0) {
    return { factor: 1, sampleCount: 0 };
  }

  const ratioSum = samples.reduce(
    (sum, node) => sum + node.actualMinutes! / node.estimatedMinutes,
    0,
  );
  const rawMean = ratioSum / samples.length;
  const clamped = Math.min(
    MAX_CALIBRATION_FACTOR,
    Math.max(MIN_CALIBRATION_FACTOR, rawMean),
  );

  return { factor: clamped, sampleCount: samples.length };
}

/** Applies a calibration factor to a raw estimate, returning at least 1 minute. */
export function calibrateEstimatedMinutes(
  estimatedMinutes: number,
  factor: number,
): number {
  if (!Number.isFinite(estimatedMinutes) || estimatedMinutes <= 0) {
    throw new Error('estimatedMinutes must be a positive finite number.');
  }
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new Error('calibration factor must be a positive finite number.');
  }
  return Math.max(1, Math.round(estimatedMinutes * factor));
}
