import { describe, expect, it } from 'vitest';
import {
  addGraphNode,
  addHabit,
  addIdeaVaultItem,
  removeHabit,
  removeIdeaVaultItem,
  upsertCycle,
} from './storeOps.ts';
import {
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  type GraphNode,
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
    estimatedMinutes: 25,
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

describe('storeOps immutable mutations & invariant guards', () => {
  it('validates addGraphNode uniqueness, positive estimates, and self/cycle dependencies', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeTask('t1'), NOW);

    expect(() => addGraphNode(graph, makeTask('t1'), NOW)).toThrow(/already exists/i);
    expect(() =>
      addGraphNode(graph, makeTask('t2', { estimatedMinutes: 0 }), NOW),
    ).toThrow(/positive finite/i);
    expect(() =>
      addGraphNode(
        graph,
        makeTask('t2', { dependencies: [{ nodeId: 't2', mode: 'parallel' }] }),
        NOW,
      ),
    ).toThrow(/depend on itself/i);
  });

  it('adds and removes Idea Vault items cleanly while rejecting duplicate IDs', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addIdeaVaultItem(
      graph,
      {
        id: 'idea-1',
        title: 'Offline voice capture',
        notes: 'Future idea',
        domain: 'fun_projects',
        tags: ['mobile'],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );
    expect(graph.ideaVault).toHaveLength(1);

    expect(() =>
      addIdeaVaultItem(
        graph,
        {
          id: 'idea-1',
          title: 'Duplicate',
          notes: '',
          domain: 'fun_projects',
          tags: [],
          createdAt: NOW,
          updatedAt: NOW,
        },
        NOW,
      ),
    ).toThrow(/already exists/i);

    graph = removeIdeaVaultItem(graph, 'idea-1', NOW);
    expect(graph.ideaVault).toHaveLength(0);
  });

  it('inserts and updates 3-week cycles and rejects invalid date ranges', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = upsertCycle(
      graph,
      {
        id: 'c1',
        quarterLabel: '2026-Q4',
        indexInQuarter: 1,
        title: 'Cycle 1',
        startDate: '2026-10-01T00:00:00.000Z',
        endDate: '2026-10-21T00:00:00.000Z',
        status: 'planned',
        goalIds: [],
      },
      NOW,
    );
    expect(graph.cycles).toHaveLength(1);

    graph = upsertCycle(
      graph,
      {
        ...graph.cycles[0],
        status: 'active',
      },
      NOW,
    );
    expect(graph.cycles).toHaveLength(1);
    expect(graph.cycles[0].status).toBe('active');

    expect(() =>
      upsertCycle(
        graph,
        {
          id: 'c2',
          quarterLabel: '2026-Q4',
          indexInQuarter: 2,
          title: 'Bad dates',
          startDate: '2026-11-10T00:00:00.000Z',
          endDate: '2026-11-01T00:00:00.000Z',
          status: 'planned',
          goalIds: [],
        },
        NOW,
      ),
    ).toThrow(/endDate/i);
  });

  it('adds and removes habits in HabitsDocument while validating targetPerWeek and estimatedMinutes', () => {
    let habitsDoc = createEmptyHabitsDocument(NOW);
    habitsDoc = addHabit(habitsDoc, makeHabit('h1'), NOW);
    expect(habitsDoc.habits).toHaveLength(1);

    expect(() => addHabit(habitsDoc, makeHabit('h1'), NOW)).toThrow(/already exists/i);
    expect(() =>
      addHabit(habitsDoc, makeHabit('h2', { targetPerWeek: 0 }), NOW),
    ).toThrow(/targetPerWeek/i);
    expect(() =>
      addHabit(habitsDoc, makeHabit('h3', { estimatedMinutes: -10 }), NOW),
    ).toThrow(/estimatedMinutes/i);

    habitsDoc = removeHabit(habitsDoc, 'h1', NOW);
    expect(habitsDoc.habits).toHaveLength(0);
  });
});
