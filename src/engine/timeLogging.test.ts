import { describe, expect, it } from 'vitest';
import {
  calibrateEstimatedMinutes,
  completeHabitWithTimeLog,
  completeNodeWithTimeLog,
  computeCalibrationFactor,
  logActualMinutesForNode,
} from './timeLogging.ts';
import {
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  type GraphDocument,
  type HabitsDocument,
} from './types.ts';

const NOW = '2026-12-13T10:00:00.000Z';

describe('after-the-fact time logging & calibration', () => {
  it('completes a node, records actualMinutes, unlocks downstream nodes, and logs delayed check-ins', () => {
    const graph: GraphDocument = {
      ...createEmptyGraphDocument(NOW),
      nodes: [
        {
          id: 't1',
          title: 'Build schema',
          description: '',
          type: 'task',
          domain: 'learning_skills',
          status: 'active_orbit',
          horizon: 'task',
          qualitativePriority: 'high',
          estimatedMinutes: 30,
          energyLevel: 'medium',
          moodTags: [],
          dependencies: [],
          skillUnlocked: 'Schema Design',
          createdAt: NOW,
          updatedAt: NOW,
          lastTouchedAt: NOW,
        },
        {
          id: 't2',
          title: 'Build scoring',
          description: '',
          type: 'task',
          domain: 'learning_skills',
          status: 'active_orbit',
          horizon: 'task',
          qualitativePriority: 'normal',
          estimatedMinutes: 40,
          energyLevel: 'high',
          moodTags: [],
          dependencies: [{ nodeId: 't1', mode: 'sequential' }],
          createdAt: NOW,
          updatedAt: NOW,
          lastTouchedAt: NOW,
        },
      ],
    };

    const completed = completeNodeWithTimeLog(graph, {
      nodeId: 't1',
      completedAt: '2026-12-13T11:00:00.000Z',
    });

    expect(completed.unlockedSkill).toBe('Schema Design');
    expect(completed.newlyUnlocked.map((n) => n.id)).toEqual(['t2']);
    expect(completed.graph.nodes[0].actualMinutes).toBeUndefined();

    // Delayed check-in prompt: "How much time did you take?"
    const withTime = logActualMinutesForNode(
      completed.graph,
      't1',
      45,
      '2026-12-13T18:00:00.000Z',
    );
    expect(withTime.nodes[0].actualMinutes).toBe(45);

    expect(() => logActualMinutesForNode(withTime, 't1', 0, NOW)).toThrow();
    expect(() => logActualMinutesForNode(withTime, 't1', -5, NOW)).toThrow();
  });

  it('logs habit completions, prunes entries older than 7 days, and records actualMinutesHistory', () => {
    const habitsDoc: HabitsDocument = {
      ...createEmptyHabitsDocument(NOW),
      habits: [
        {
          id: 'h1',
          title: 'Run 5k',
          domain: 'health_fitness',
          targetPerWeek: 3,
          completionsThisWeek: [
            '2026-12-01T08:00:00.000Z', // >7 days old
            '2026-12-10T08:00:00.000Z', // within 7 days
          ],
          repeatability: 'steady',
          energyLevel: 'high',
          estimatedMinutes: 30,
          actualMinutesHistory: [],
          moodTags: [],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-10T08:00:00.000Z',
        },
      ],
    };

    const updated = completeHabitWithTimeLog(habitsDoc, {
      habitId: 'h1',
      actualMinutes: 28,
      completedAt: '2026-12-13T09:00:00.000Z',
    });

    expect(updated.habits[0].lastCompletedAt).toBe('2026-12-13T09:00:00.000Z');
    expect(updated.habits[0].completionsThisWeek).toEqual([
      '2026-12-10T08:00:00.000Z',
      '2026-12-13T09:00:00.000Z',
    ]);
    expect(updated.habits[0].actualMinutesHistory).toEqual([28]);

    // Backdated completion preserves newer lastCompletedAt and today's completion
    const withBackdated = completeHabitWithTimeLog(updated, {
      habitId: 'h1',
      completedAt: '2026-12-11T08:00:00.000Z',
    });
    expect(withBackdated.habits[0].lastCompletedAt).toBe('2026-12-13T09:00:00.000Z');
    expect(withBackdated.habits[0].completionsThisWeek).toEqual([
      '2026-12-10T08:00:00.000Z',
      '2026-12-13T09:00:00.000Z',
      '2026-12-11T08:00:00.000Z',
    ]);
  });

  it('computes domain-scoped calibration factors clamped to [0.5, 2.5]', () => {
    let graph = createEmptyGraphDocument(NOW);
    expect(computeCalibrationFactor(graph)).toEqual({ factor: 1, sampleCount: 0 });

    graph = {
      ...graph,
      nodes: [
        {
          id: 'a',
          title: 'A',
          description: '',
          type: 'task',
          domain: 'work_career',
          status: 'completed',
          horizon: 'task',
          qualitativePriority: 'normal',
          estimatedMinutes: 20,
          actualMinutes: 30, // 1.5x
          energyLevel: 'medium',
          moodTags: [],
          dependencies: [],
          createdAt: NOW,
          updatedAt: NOW,
          lastTouchedAt: NOW,
          completedAt: NOW,
        },
        {
          id: 'b',
          title: 'B',
          description: '',
          type: 'task',
          domain: 'fun_projects',
          status: 'completed',
          horizon: 'task',
          qualitativePriority: 'normal',
          estimatedMinutes: 10,
          actualMinutes: 100, // 10x -> clamped at 2.5x
          energyLevel: 'medium',
          moodTags: [],
          dependencies: [],
          createdAt: NOW,
          updatedAt: NOW,
          lastTouchedAt: NOW,
          completedAt: NOW,
        },
      ],
    };

    const workCal = computeCalibrationFactor(graph, 'work_career');
    expect(workCal).toEqual({ factor: 1.5, sampleCount: 1 });
    expect(calibrateEstimatedMinutes(20, workCal.factor)).toBe(30);

    const funCal = computeCalibrationFactor(graph, 'fun_projects');
    expect(funCal).toEqual({ factor: 2.5, sampleCount: 1 });
  });
});
