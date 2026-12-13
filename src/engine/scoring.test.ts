import { describe, expect, it } from 'vitest';
import {
  MAX_FEATURE_WEIGHT,
  MIN_FEATURE_WEIGHT,
  applyRecommendationFeedback,
  getEligibleCandidates,
  isHabitDue,
  normalizeWeights,
  rankCandidates,
  recommendNextAction,
} from './scoring.ts';
import {
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  type GraphDocument,
  type GraphNode,
  type HabitsDocument,
  type RecurringHabit,
} from './types.ts';

const NOW = '2026-12-13T10:00:00.000Z';

function makeTask(id: string, overrides?: Partial<GraphNode>): GraphNode {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    type: 'task',
    domain: 'fun_projects',
    status: 'active_orbit',
    horizon: 'task',
    qualitativePriority: 'normal',
    estimatedMinutes: 30,
    energyLevel: 'medium',
    moodTags: [],
    dependencies: [],
    createdAt: NOW,
    updatedAt: NOW,
    lastTouchedAt: NOW,
    ...overrides,
  };
}

function makeHabit(id: string, overrides?: Partial<RecurringHabit>): RecurringHabit {
  return {
    id,
    title: `Habit ${id}`,
    domain: 'health_fitness',
    targetPerWeek: 3,
    completionsThisWeek: [],
    repeatability: 'steady',
    energyLevel: 'medium',
    estimatedMinutes: 15,
    actualMinutesHistory: [],
    moodTags: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('Weekday Compass scoring & eligibility', () => {
  it('filters eligibility by Active Orbit, unlock state, availableMinutes, deadlines, and habit due status', () => {
    const graph: GraphDocument = {
      ...createEmptyGraphDocument(NOW),
      nodes: [
        makeTask('ok-active', { estimatedMinutes: 20 }),
        makeTask('too-long', { estimatedMinutes: 45 }),
        makeTask('locked', {
          estimatedMinutes: 15,
          dependencies: [{ nodeId: 'ok-active', mode: 'sequential' }],
        }),
        makeTask('hib-no-deadline', { status: 'hibernating', estimatedMinutes: 15 }),
        makeTask('hib-urgent', {
          status: 'hibernating',
          estimatedMinutes: 15,
          deadline: '2026-12-15T10:00:00.000Z',
        }),
        makeTask('done', { status: 'completed', estimatedMinutes: 10 }),
      ],
    };

    const habitsDoc: HabitsDocument = {
      ...createEmptyHabitsDocument(NOW),
      habits: [
        makeHabit('due-habit', { estimatedMinutes: 15, targetPerWeek: 3 }),
        makeHabit('already-done-today', {
          estimatedMinutes: 10,
          lastCompletedAt: '2026-12-13T07:00:00.000Z',
          completionsThisWeek: ['2026-12-13T07:00:00.000Z'],
        }),
        makeHabit('quota-met-this-week', {
          estimatedMinutes: 10,
          targetPerWeek: 2,
          completionsThisWeek: [
            '2026-12-10T09:00:00.000Z',
            '2026-12-12T09:00:00.000Z',
          ],
        }),
      ],
    };

    expect(isHabitDue(habitsDoc.habits[0], NOW)).toBe(true);
    expect(isHabitDue(habitsDoc.habits[1], NOW)).toBe(false);
    expect(isHabitDue(habitsDoc.habits[2], NOW)).toBe(false);

    // Daily habit completed 7 consecutive days at 18:00 is still due on day 8 at 09:00 UTC
    const dailyHabit = makeHabit('daily-7', {
      targetPerWeek: 7,
      lastCompletedAt: '2026-12-12T18:00:00.000Z',
      completionsThisWeek: [
        '2026-12-06T18:00:00.000Z',
        '2026-12-07T18:00:00.000Z',
        '2026-12-08T18:00:00.000Z',
        '2026-12-09T18:00:00.000Z',
        '2026-12-10T18:00:00.000Z',
        '2026-12-11T18:00:00.000Z',
        '2026-12-12T18:00:00.000Z',
      ],
    });
    expect(isHabitDue(dailyHabit, '2026-12-13T09:00:00.000Z')).toBe(true);

    const eligibleIds = getEligibleCandidates(graph, habitsDoc, {
      availableMinutes: 30,
      energyLevel: 'medium',
      now: NOW,
    }).map((item) => (item.kind === 'node' ? item.node.id : item.habit.id));

    expect(eligibleIds.sort()).toEqual(['due-habit', 'hib-urgent', 'ok-active']);
  });

  it('scores urgency, mood/energy fit, unlock value, active cycle, and staleness deterministically', () => {
    const graph: GraphDocument = {
      ...createEmptyGraphDocument(NOW),
      cycles: [
        {
          id: 'cycle-1',
          quarterLabel: '2026-Q4',
          indexInQuarter: 4,
          title: 'Core Engine',
          startDate: '2026-12-01T00:00:00.000Z',
          endDate: '2026-12-21T00:00:00.000Z',
          status: 'active',
          goalIds: [],
        },
      ],
      nodes: [
        makeTask('urgent-cycle-fit', {
          deadline: '2026-12-14T10:00:00.000Z',
          energyLevel: 'high',
          moodTags: ['deep-focus'],
          cycleId: 'cycle-1',
          lastTouchedAt: '2026-12-01T10:00:00.000Z',
        }),
        makeTask('blocker', { energyLevel: 'low' }),
        makeTask('downstream', {
          dependencies: [{ nodeId: 'blocker', mode: 'sequential' }],
        }),
        makeTask('casual', {
          energyLevel: 'low',
          lastTouchedAt: NOW,
        }),
      ],
    };

    const ranked = rankCandidates(graph, createEmptyHabitsDocument(NOW), {
      availableMinutes: 60,
      energyLevel: 'high',
      moodTags: ['deep-focus'],
      now: NOW,
    });

    expect(ranked[0].id).toBe('urgent-cycle-fit');
    expect(ranked[1].id).toBe('blocker');
    expect(ranked[2].id).toBe('casual');
  });

  it('supports Reroll vs Quick-Win presentation modes cleanly', () => {
    const graph: GraphDocument = {
      ...createEmptyGraphDocument(NOW),
      nodes: [
        makeTask('deep-45', {
          estimatedMinutes: 45,
          deadline: '2026-12-14T10:00:00.000Z',
          qualitativePriority: 'critical',
        }),
        makeTask('mid-30', { estimatedMinutes: 30, qualitativePriority: 'high' }),
        makeTask('quick-10', { estimatedMinutes: 10, qualitativePriority: 'low' }),
      ],
    };
    const habitsDoc = createEmptyHabitsDocument(NOW);
    const context = { availableMinutes: 60, energyLevel: 'medium' as const, now: NOW };

    const reroll1 = recommendNextAction(graph, habitsDoc, context, {
      mode: 'reroll',
      rerollsUsed: 0,
      maxRerolls: 2,
    });
    expect(reroll1.mode).toBe('reroll');
    if (reroll1.mode === 'reroll') {
      expect(reroll1.primary?.id).toBe('deep-45');
      expect(reroll1.rerollsRemaining).toBe(2);
    }

    const reroll2 = recommendNextAction(graph, habitsDoc, context, {
      mode: 'reroll',
      excludeIds: ['deep-45'],
      rerollsUsed: 1,
      maxRerolls: 2,
    });
    if (reroll2.mode === 'reroll') {
      expect(reroll2.primary?.id).toBe('mid-30');
      expect(reroll2.rerollsRemaining).toBe(1);
    }

    const quickWinMode = recommendNextAction(graph, habitsDoc, context, {
      mode: 'quick-win',
    });
    expect(quickWinMode.mode).toBe('quick-win');
    if (quickWinMode.mode === 'quick-win') {
      expect(quickWinMode.primary?.id).toBe('deep-45');
      expect(quickWinMode.quickWin?.id).toBe('quick-10');
    }

    // Active child task under hibernating parent is excluded unless parent deadline approaches, and IdeaVault never appears
    const childGraph: GraphDocument = {
      ...createEmptyGraphDocument(NOW),
      ideaVault: [
        {
          id: 'idea-only',
          title: 'Random idea',
          notes: '',
          domain: 'fun_projects',
          tags: [],
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      nodes: [
        {
          ...makeTask('hib-parent-no-deadline', { status: 'hibernating' }),
          type: 'initiative',
        },
        makeTask('child-no-deadline', {
          parentId: 'hib-parent-no-deadline',
          estimatedMinutes: 10,
        }),
        {
          ...makeTask('hib-parent-urgent', {
            status: 'hibernating',
            deadline: '2026-12-14T10:00:00.000Z',
          }),
          type: 'initiative',
        },
        makeTask('child-urgent', {
          parentId: 'hib-parent-urgent',
          estimatedMinutes: 10,
        }),
      ],
    };
    const childEligible = getEligibleCandidates(childGraph, habitsDoc, context).map(
      (i) => (i.kind === 'node' ? i.node.id : i.habit.id),
    );
    expect(childEligible).toEqual(['child-urgent']);
  });
});

describe('online adaptive weight learning', () => {
  it('normalizes weights within [0.05, 0.60] summing to 1.0', () => {
    const normalized = normalizeWeights({
      urgency: 0.99,
      moodEnergyFit: 0.001,
      graphUnlockValue: 0,
      activeCycle: 0.01,
      staleness: 0.01,
    });

    const values = Object.values(normalized);
    const sum = values.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 6);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(MIN_FEATURE_WEIGHT - 1e-9);
      expect(v).toBeLessThanOrEqual(MAX_FEATURE_WEIGHT + 1e-9);
    }
  });

  it('nudges weights toward accepted features and away from skipped/rerolled features', () => {
    const initial = createEmptyGraphDocument(NOW);
    const highUrgencyFeatures = {
      urgency: 1.0,
      moodEnergyFit: 0.2,
      graphUnlockValue: 0.1,
      activeCycle: 0.2,
      staleness: 0.1,
    };
    const highMoodFeatures = {
      urgency: 0.1,
      moodEnergyFit: 1.0,
      graphUnlockValue: 0.2,
      activeCycle: 0.2,
      staleness: 0.2,
    };

    const afterAccept = applyRecommendationFeedback(initial, {
      action: 'accept',
      targetFeatures: highUrgencyFeatures,
      contrastFeatures: highMoodFeatures,
      now: '2026-12-13T11:00:00.000Z',
    });

    expect(afterAccept.scoringWeights.urgency).toBeGreaterThan(
      initial.scoringWeights.urgency,
    );
    expect(afterAccept.scoringWeights.moodEnergyFit).toBeLessThan(
      initial.scoringWeights.moodEnergyFit,
    );
    expect(afterAccept.learningStats.acceptCount).toBe(1);

    const afterSkip = applyRecommendationFeedback(afterAccept, {
      action: 'skip',
      targetFeatures: highUrgencyFeatures,
      now: '2026-12-13T12:00:00.000Z',
    });

    expect(afterSkip.scoringWeights.urgency).toBeLessThan(
      afterAccept.scoringWeights.urgency,
    );
    expect(afterSkip.learningStats.skipCount).toBe(1);

    const sum = Object.values(afterSkip.scoringWeights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 6);
  });
});
