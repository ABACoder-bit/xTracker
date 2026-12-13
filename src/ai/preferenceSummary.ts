import {
  LIFE_DOMAINS,
  canActivateInitiative,
  computeCalibrationFactor,
  normalizeWeights,
  type AdaptiveScoringWeights,
  type GraphDocument,
  type HabitsDocument,
  type LifeDomain,
} from '../engine/index.ts';
import type { PresentationMode } from '../vault/index.ts';

export const MAX_PREFERENCE_SUMMARY_TOKENS = 120 as const;

const WEIGHT_LABELS: Record<keyof AdaptiveScoringWeights, string> = {
  urgency: 'urgency',
  moodEnergyFit: 'mood/energy',
  graphUnlockValue: 'unlock-value',
  activeCycle: 'active-cycle',
  staleness: 'staleness',
};

const DOMAIN_SHORT: Record<LifeDomain, string> = {
  work_career: 'work_career',
  learning_skills: 'learning_skills',
  fun_projects: 'fun_projects',
  health_fitness: 'health_fitness',
  social_relationships: 'social_relationships',
  admin_maintenance: 'admin_maintenance',
};

/** Deterministic ~4-chars-per-token estimator for prompt budget checks. */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

/**
 * Builds a stateless ~100-token preference summary strictly from aggregate
 * scoring weights, learning stats, calibration, and WIP capacity.
 * Never includes personal node titles, descriptions, or vault contents.
 */
export function buildStatelessPreferenceSummary(
  graph: GraphDocument,
  habitsDoc: HabitsDocument,
  options?: { presentationMode?: PresentationMode },
): { summary: string; estimatedTokens: number } {
  const weights = normalizeWeights(graph.scoringWeights);
  const sortedWeights = (
    Object.keys(weights) as Array<keyof AdaptiveScoringWeights>
  ).sort((a, b) => weights[b] - weights[a]);

  const topTwo = sortedWeights
    .slice(0, 2)
    .map((k) => `${WEIGHT_LABELS[k]}=${Math.round(weights[k] * 100)}%`)
    .join(', ');
  const lowestKey = sortedWeights[sortedWeights.length - 1];
  const lowest = `${WEIGHT_LABELS[lowestKey]}=${Math.round(weights[lowestKey] * 100)}%`;

  const calibration = computeCalibrationFactor(graph);
  const mode = options?.presentationMode ?? 'reroll';

  const fullDomains = LIFE_DOMAINS.filter(
    (domain) => !canActivateInitiative(graph, domain).allowed,
  ).map((d) => DOMAIN_SHORT[d]);

  const activeCycles = graph.cycles.filter((c) => c.status === 'active').length;
  const { acceptCount, skipCount, rerollCount } = graph.learningStats;

  const parts = [
    `Weights: top[${topTwo}], low[${lowest}].`,
    `Feedback(a/s/r): ${acceptCount}/${skipCount}/${rerollCount}, mode=${mode}.`,
    `Time-cal=${calibration.factor.toFixed(2)}x(n=${calibration.sampleCount}).`,
    `WIP cap=${graph.wipConfig.defaultCap}/domain${fullDomains.length > 0 ? `; full=[${fullDomains.join(',')}]` : ''}.`,
    `Cycles=${activeCycles} active; habits=${habitsDoc.habits.length}.`,
  ];

  let summary = parts.join(' ');
  const maxChars = MAX_PREFERENCE_SUMMARY_TOKENS * 4;
  if (summary.length > maxChars) {
    summary = `${summary.slice(0, maxChars - 3).trimEnd()}...`;
  }

  return {
    summary,
    estimatedTokens: estimateTokenCount(summary),
  };
}
