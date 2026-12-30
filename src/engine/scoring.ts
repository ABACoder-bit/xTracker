import { computeGraphUnlockValue, isNodeUnlocked } from './dependencies.ts';
import {
  MAIN_SLOT_SCORE_BOOST,
  type AdaptiveScoringWeights,
  type EnergyLevel,
  type GraphDocument,
  type GraphNode,
  type HabitsDocument,
  type LifeDomain,
  type QualitativePriority,
  type RecurringHabit,
  type WeightLearningStats,
} from './types.ts';

export const MIN_FEATURE_WEIGHT = 0.05 as const;
export const MAX_FEATURE_WEIGHT = 0.6 as const;
export const DEFAULT_LEARNING_RATE = 0.08 as const;
export const DEFAULT_DEADLINE_GRACE_DAYS = 7 as const;
export const DEFAULT_MAX_REROLLS = 2 as const;
export const QUICK_WIN_MAX_MINUTES = 20 as const;

const MS_PER_DAY = 86_400_000;
const WEIGHT_KEYS: ReadonlyArray<keyof AdaptiveScoringWeights> = [
  'urgency',
  'moodEnergyFit',
  'graphUnlockValue',
  'activeCycle',
  'staleness',
];

export interface CompassContext {
  availableMinutes: number;
  energyLevel: EnergyLevel;
  moodTags?: string[];
  now: string;
  deadlineGraceDays?: number;
}

export interface ScoringFeatureBreakdown {
  urgency: number;
  moodEnergyFit: number;
  graphUnlockValue: number;
  activeCycle: number;
  staleness: number;
}

export interface ScoredCandidate {
  id: string;
  kind: 'node' | 'habit';
  title: string;
  domain: LifeDomain;
  estimatedMinutes: number;
  energyLevel: EnergyLevel;
  score: number;
  features: ScoringFeatureBreakdown;
  reason: string;
  node?: GraphNode;
  habit?: RecurringHabit;
}

export type RecommendationResult =
  | {
      mode: 'reroll';
      primary: ScoredCandidate | null;
      rerollsRemaining: number;
      excludedIds: string[];
      totalEligible: number;
    }
  | {
      mode: 'quick-win';
      primary: ScoredCandidate | null;
      quickWin: ScoredCandidate | null;
      totalEligible: number;
    };

/**
 * Clamps adaptive weights into `[MIN_FEATURE_WEIGHT, MAX_FEATURE_WEIGHT]`
 * and normalizes so their sum is `1.0`.
 */
export function normalizeWeights(
  weights: AdaptiveScoringWeights,
): AdaptiveScoringWeights {
  const working: Record<keyof AdaptiveScoringWeights, number> = {
    urgency: weights.urgency,
    moodEnergyFit: weights.moodEnergyFit,
    graphUnlockValue: weights.graphUnlockValue,
    activeCycle: weights.activeCycle,
    staleness: weights.staleness,
  };

  for (const key of WEIGHT_KEYS) {
    const val = Number.isFinite(working[key]) ? working[key] : 0.2;
    working[key] = Math.min(MAX_FEATURE_WEIGHT, Math.max(MIN_FEATURE_WEIGHT, val));
  }

  for (let pass = 0; pass < WEIGHT_KEYS.length + 2; pass++) {
    const sum = WEIGHT_KEYS.reduce((acc, k) => acc + working[k], 0);
    if (Math.abs(sum - 1) <= 1e-12) {
      break;
    }

    if (sum < 1) {
      const unlocked = WEIGHT_KEYS.filter(
        (k) => working[k] < MAX_FEATURE_WEIGHT - 1e-12,
      );
      const lockedSum = WEIGHT_KEYS.filter((k) => !unlocked.includes(k)).reduce(
        (acc, k) => acc + working[k],
        0,
      );
      const unlockedSum = unlocked.reduce((acc, k) => acc + working[k], 0);
      const targetUnlockedSum = Math.max(0, 1 - lockedSum);
      for (const k of unlocked) {
        const scaled =
          unlockedSum > 0
            ? (working[k] * targetUnlockedSum) / unlockedSum
            : targetUnlockedSum / unlocked.length;
        working[k] = Math.min(MAX_FEATURE_WEIGHT, scaled);
      }
    } else {
      const unlocked = WEIGHT_KEYS.filter(
        (k) => working[k] > MIN_FEATURE_WEIGHT + 1e-12,
      );
      const lockedSum = WEIGHT_KEYS.filter((k) => !unlocked.includes(k)).reduce(
        (acc, k) => acc + working[k],
        0,
      );
      const unlockedSum = unlocked.reduce((acc, k) => acc + working[k], 0);
      const targetUnlockedSum = Math.max(0, 1 - lockedSum);
      for (const k of unlocked) {
        const scaled =
          unlockedSum > 0
            ? (working[k] * targetUnlockedSum) / unlockedSum
            : targetUnlockedSum / unlocked.length;
        working[k] = Math.max(MIN_FEATURE_WEIGHT, scaled);
      }
    }
  }

  return working;
}

function utcDateKey(isoTimestamp: string): string {
  return new Date(isoTimestamp).toISOString().slice(0, 10);
}

function utcWeekWindowStartMs(referenceMs: number): number {
  const d = new Date(referenceMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 6);
}

function countCompletionsLast7Days(habit: RecurringHabit, nowMs: number): number {
  const windowStart = utcWeekWindowStartMs(nowMs);
  let count = 0;
  for (const ts of habit.completionsThisWeek) {
    const ms = Date.parse(ts);
    if (!Number.isNaN(ms) && ms >= windowStart && ms <= nowMs) {
      count += 1;
    }
  }
  return count;
}

/** True iff the habit has not been completed today (UTC) and is under `targetPerWeek`. */
export function isHabitDue(habit: RecurringHabit, now: string): boolean {
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) {
    throw new Error(`Invalid timestamp "${now}".`);
  }
  const today = utcDateKey(now);
  if (habit.lastCompletedAt && utcDateKey(habit.lastCompletedAt) === today) {
    return false;
  }
  if (habit.completionsThisWeek.some((ts) => utcDateKey(ts) === today)) {
    return false;
  }
  return countCompletionsLast7Days(habit, nowMs) < habit.targetPerWeek;
}

function priorityBaseScore(priority: QualitativePriority): number {
  switch (priority) {
    case 'critical':
      return 0.45;
    case 'high':
      return 0.3;
    case 'normal':
      return 0.15;
    case 'low':
      return 0.05;
  }
}

const ENERGY_INDEX: Record<EnergyLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

function computeMoodEnergyFit(
  itemEnergy: EnergyLevel,
  itemMoodTags: string[],
  context: CompassContext,
): number {
  const diff = Math.abs(ENERGY_INDEX[itemEnergy] - ENERGY_INDEX[context.energyLevel]);
  const energyScore = diff === 0 ? 1.0 : diff === 1 ? 0.55 : 0.15;

  const requestedTags = (context.moodTags ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (requestedTags.length === 0) {
    return energyScore;
  }

  const itemTags = new Set(itemMoodTags.map((t) => t.trim().toLowerCase()));
  let matches = 0;
  for (const tag of requestedTags) {
    if (itemTags.has(tag)) {
      matches += 1;
    }
  }
  const tagOverlap = matches / requestedTags.length;
  return 0.7 * energyScore + 0.3 * tagOverlap;
}

function computeNodeUrgency(node: GraphNode, nowMs: number, fallbackDeadline?: string): number {
  const base = priorityBaseScore(node.qualitativePriority);
  const deadline = node.deadline ?? fallbackDeadline;
  if (!deadline) {
    return base;
  }
  const deadlineMs = Date.parse(deadline);
  if (Number.isNaN(deadlineMs)) {
    return base;
  }
  const daysLeft = (deadlineMs - nowMs) / MS_PER_DAY;
  const deadlineUrgency = daysLeft <= 0 ? 1.0 : Math.max(0, Math.min(1, 1 - daysLeft / 14));
  return Math.max(base, deadlineUrgency);
}

function computeStaleness(lastTouchedAt: string, nowMs: number): number {
  const touchedMs = Date.parse(lastTouchedAt);
  if (Number.isNaN(touchedMs)) return 0;
  const days = Math.max(0, (nowMs - touchedMs) / MS_PER_DAY);
  return Math.min(1, days / 14);
}

function summarizeReason(features: ScoringFeatureBreakdown): string {
  const ranked = [...WEIGHT_KEYS].sort((a, b) => features[b] - features[a]);
  switch (ranked[0]) {
    case 'urgency':
      return 'High urgency / approaching deadline';
    case 'moodEnergyFit':
      return 'Strong fit for your current mood and energy';
    case 'graphUnlockValue':
      return 'Unlocks downstream tasks or skills';
    case 'activeCycle':
      return 'Aligned with your active 3-week cycle';
    case 'staleness':
      return 'Untouched for a while — good time to resume';
  }
}

export type EligibleItem =
  | { kind: 'node'; node: GraphNode; parent?: GraphNode }
  | { kind: 'habit'; habit: RecurringHabit };

function pickEarlierDeadline(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return aMs <= bMs ? a : b;
}

/**
 * Filters graph nodes and recurring habits down to actionable items that fit
 * `availableMinutes`, respect Active Orbit / deadline rules, and are unlocked.
 */
export function getEligibleCandidates(
  graph: GraphDocument,
  habitsDoc: HabitsDocument,
  context: CompassContext,
): EligibleItem[] {
  if (!Number.isFinite(context.availableMinutes) || context.availableMinutes <= 0) {
    return [];
  }
  const nowMs = Date.parse(context.now);
  if (Number.isNaN(nowMs)) {
    throw new Error(`Invalid timestamp "${context.now}".`);
  }

  const graceDays = context.deadlineGraceDays ?? DEFAULT_DEADLINE_GRACE_DAYS;
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

  const parentsWithActiveChildren = new Set<string>();
  for (const n of graph.nodes) {
    if (n.parentId && n.status !== 'completed' && n.status !== 'archived') {
      parentsWithActiveChildren.add(n.parentId);
    }
  }

  const eligible: EligibleItem[] = [];

  for (const node of graph.nodes) {
    if (node.type === 'goal') continue;
    if (node.type === 'initiative' && parentsWithActiveChildren.has(node.id)) {
      continue;
    }
    if (node.estimatedMinutes > context.availableMinutes) continue;
    if (!isNodeUnlocked(graph, node.id)) continue;

    const parent = node.parentId ? nodeMap.get(node.parentId) : undefined;
    const parentAllowsActive =
      !parent ||
      parent.status === 'active_orbit' ||
      (parent.type === 'goal' &&
        parent.status !== 'hibernating' &&
        parent.status !== 'archived') ||
      (parent.type === 'task' && parent.status === 'completed');
    const inActiveOrbit = node.status === 'active_orbit' && parentAllowsActive;

    const effectiveDeadline =
      parent?.status === 'hibernating'
        ? pickEarlierDeadline(node.deadline, parent.deadline)
        : node.deadline;
    let deadlineApproaching = false;
    if (effectiveDeadline) {
      const deadlineMs = Date.parse(effectiveDeadline);
      if (!Number.isNaN(deadlineMs)) {
        deadlineApproaching = deadlineMs - nowMs <= graceDays * MS_PER_DAY;
      }
    }

    const isHibernatingWithDeadline =
      (node.status === 'hibernating' || parent?.status === 'hibernating') &&
      parent?.status !== 'archived' &&
      deadlineApproaching;

    if (inActiveOrbit || isHibernatingWithDeadline) {
      eligible.push({ kind: 'node', node, parent });
    }
  }

  for (const habit of habitsDoc.habits) {
    if (habit.estimatedMinutes > context.availableMinutes) continue;
    if (isHabitDue(habit, context.now)) {
      eligible.push({ kind: 'habit', habit });
    }
  }

  return eligible;
}

/**
 * Scores and ranks all eligible candidates deterministically using the graph's
 * adaptive weights.
 */
export function rankCandidates(
  graph: GraphDocument,
  habitsDoc: HabitsDocument,
  context: CompassContext,
  options?: { excludeIds?: string[] },
): ScoredCandidate[] {
  const nowMs = Date.parse(context.now);
  const weights = normalizeWeights(graph.scoringWeights);
  const excluded = new Set(options?.excludeIds ?? []);
  const activeCycleIds = new Set(
    graph.cycles.filter((c) => c.status === 'active').map((c) => c.id),
  );
  const activeCycleGoalIds = new Set(
    graph.cycles
      .filter((c) => c.status === 'active')
      .flatMap((c) => c.goalIds),
  );

  const eligible = getEligibleCandidates(graph, habitsDoc, context);
  const scored: ScoredCandidate[] = [];

  for (const item of eligible) {
    if (item.kind === 'node') {
      const { node, parent } = item;
      if (excluded.has(node.id)) continue;

      const cycleId = node.cycleId ?? parent?.cycleId;
      const inActiveCycle = cycleId ? activeCycleIds.has(cycleId) : false;
      const fallbackDeadline =
        parent?.status === 'hibernating'
          ? pickEarlierDeadline(node.deadline, parent.deadline)
          : node.deadline;

      const features: ScoringFeatureBreakdown = {
        urgency: computeNodeUrgency(node, nowMs, fallbackDeadline),
        moodEnergyFit: computeMoodEnergyFit(node.energyLevel, node.moodTags, context),
        graphUnlockValue: computeGraphUnlockValue(graph, node.id),
        activeCycle: inActiveCycle
          ? 1.0
          : node.status === 'active_orbit'
            ? 0.6
            : 0.1,
        staleness: computeStaleness(node.lastTouchedAt, nowMs),
      };

      const weightedScore =
        weights.urgency * features.urgency +
        weights.moodEnergyFit * features.moodEnergyFit +
        weights.graphUnlockValue * features.graphUnlockValue +
        weights.activeCycle * features.activeCycle +
        weights.staleness * features.staleness;
      const isMainBoosted = node.slot === 'main' || parent?.slot === 'main';
      const score = isMainBoosted ? weightedScore + MAIN_SLOT_SCORE_BOOST : weightedScore;

      scored.push({
        id: node.id,
        kind: 'node',
        title: node.title,
        domain: node.domain,
        estimatedMinutes: node.estimatedMinutes,
        energyLevel: node.energyLevel,
        score,
        features,
        reason: isMainBoosted
          ? `${summarizeReason(features)} (Main project boost)`
          : summarizeReason(features),
        node,
      });
    } else {
      const { habit } = item;
      if (excluded.has(habit.id)) continue;

      const recentCount = countCompletionsLast7Days(habit, nowMs);
      const gapRatio = Math.max(
        0,
        Math.min(1, (habit.targetPerWeek - recentCount) / habit.targetPerWeek),
      );
      const repeatabilityScale =
        habit.repeatability === 'essential'
          ? 1.0
          : habit.repeatability === 'steady'
            ? 0.75
            : 0.5;

      const features: ScoringFeatureBreakdown = {
        urgency: Math.min(1, gapRatio * repeatabilityScale),
        moodEnergyFit: computeMoodEnergyFit(habit.energyLevel, habit.moodTags, context),
        graphUnlockValue: habit.parentGoalId ? 0.35 : 0.15,
        activeCycle:
          habit.parentGoalId && activeCycleGoalIds.has(habit.parentGoalId)
            ? 0.75
            : 0.45,
        staleness: computeStaleness(habit.lastCompletedAt ?? habit.createdAt, nowMs),
      };

      const score =
        weights.urgency * features.urgency +
        weights.moodEnergyFit * features.moodEnergyFit +
        weights.graphUnlockValue * features.graphUnlockValue +
        weights.activeCycle * features.activeCycle +
        weights.staleness * features.staleness;

      scored.push({
        id: habit.id,
        kind: 'habit',
        title: habit.title,
        domain: habit.domain,
        estimatedMinutes: habit.estimatedMinutes,
        energyLevel: habit.energyLevel,
        score,
        features,
        reason: summarizeReason(features),
        habit,
      });
    }
  }

  return scored.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 1e-12) return scoreDiff;
    const minDiff = a.estimatedMinutes - b.estimatedMinutes;
    if (minDiff !== 0) return minDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Returns the Weekday Compass recommendation in either `reroll`
 * (Single Pick + Limited Rerolls) or `quick-win` (1 Primary + 1 Quick-Win) mode.
 */
export function recommendNextAction(
  graph: GraphDocument,
  habitsDoc: HabitsDocument,
  context: CompassContext,
  options:
    | {
        mode: 'reroll';
        excludeIds?: string[];
        rerollsUsed?: number;
        maxRerolls?: number;
      }
    | {
        mode: 'quick-win';
        excludeIds?: string[];
      },
): RecommendationResult {
  const excludedIds = [...(options.excludeIds ?? [])];
  const ranked = rankCandidates(graph, habitsDoc, context, { excludeIds: excludedIds });

  if (options.mode === 'reroll') {
    const maxRerolls = options.maxRerolls ?? DEFAULT_MAX_REROLLS;
    const rerollsUsed = options.rerollsUsed ?? 0;
    return {
      mode: 'reroll',
      primary: ranked[0] ?? null,
      rerollsRemaining: Math.max(0, maxRerolls - rerollsUsed),
      excludedIds,
      totalEligible: ranked.length,
    };
  }

  const primary = ranked[0] ?? null;
  const quickWinCap = Math.min(QUICK_WIN_MAX_MINUTES, context.availableMinutes);
  const quickWin =
    primary === null
      ? null
      : (ranked.find(
          (candidate) =>
            candidate.id !== primary.id && candidate.estimatedMinutes <= quickWinCap,
        ) ?? null);

  return {
    mode: 'quick-win',
    primary,
    quickWin,
    totalEligible: ranked.length,
  };
}

export interface RecommendationFeedback {
  action: 'accept' | 'skip' | 'reroll';
  targetFeatures: ScoringFeatureBreakdown;
  contrastFeatures?: ScoringFeatureBreakdown;
  learningRate?: number;
  now: string;
}

/**
 * Performs an online contextual-bandit / pairwise weight nudge based on
 * user accept, skip, or reroll feedback.
 */
export function updateScoringWeights(
  weights: AdaptiveScoringWeights,
  stats: WeightLearningStats,
  feedback: RecommendationFeedback,
): { weights: AdaptiveScoringWeights; stats: WeightLearningStats } {
  const lr = feedback.learningRate ?? DEFAULT_LEARNING_RATE;
  if (!Number.isFinite(lr) || lr <= 0) {
    throw new Error('learningRate must be a positive finite number.');
  }
  if (Number.isNaN(Date.parse(feedback.now))) {
    throw new Error(`Invalid feedback timestamp "${feedback.now}".`);
  }
  const normalizedCurrent = normalizeWeights(weights);
  const targetMean =
    WEIGHT_KEYS.reduce((acc, k) => acc + feedback.targetFeatures[k], 0) /
    WEIGHT_KEYS.length;

  const updated: AdaptiveScoringWeights = { ...normalizedCurrent };
  const sign = feedback.action === 'accept' ? 1 : -1;

  for (const key of WEIGHT_KEYS) {
    const delta = feedback.contrastFeatures
      ? lr * sign * (feedback.targetFeatures[key] - feedback.contrastFeatures[key])
      : lr * sign * (feedback.targetFeatures[key] - targetMean);
    updated[key] = Math.max(MIN_FEATURE_WEIGHT, normalizedCurrent[key] + delta);
  }

  return {
    weights: normalizeWeights(updated),
    stats: {
      acceptCount: stats.acceptCount + (feedback.action === 'accept' ? 1 : 0),
      skipCount: stats.skipCount + (feedback.action === 'skip' ? 1 : 0),
      rerollCount: stats.rerollCount + (feedback.action === 'reroll' ? 1 : 0),
      lastUpdatedAt: feedback.now,
    },
  };
}

/** Immutable wrapper updating `graph.scoringWeights` and `graph.learningStats`. */
export function applyRecommendationFeedback(
  graph: GraphDocument,
  feedback: RecommendationFeedback,
): GraphDocument {
  const result = updateScoringWeights(graph.scoringWeights, graph.learningStats, feedback);
  return {
    ...graph,
    updatedAt: feedback.now,
    scoringWeights: result.weights,
    learningStats: result.stats,
  };
}
