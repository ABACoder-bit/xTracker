import { describe, expect, it } from 'vitest';
import {
  WipCapExceededError,
  addGraphNode,
  addIdeaVaultItem,
  createEmptyGraphDocument,
  migrateGraphDocument,
  validateWipCaps,
  type GraphNode,
} from '../engine/index.ts';
import {
  addAlignedGoal,
  assignNodeToCycle,
  buildQuarterlyReflectionSummary,
  filterIdeaVault,
  generateQuarterCycles,
  getActiveCycleProgress,
  getWeekendDomainOverview,
  planQuarterWithFourCycles,
  promoteIdeaToNode,
  setCycleStatus,
} from './index.ts';

const NOW = '2026-12-13T10:00:00.000Z';

function makeInitiative(id: string, overrides?: Partial<GraphNode>): GraphNode {
  return {
    id,
    title: `Initiative ${id}`,
    description: '',
    type: 'initiative',
    domain: 'work_career',
    status: 'active_orbit',
    horizon: 'cycle',
    qualitativePriority: 'high',
    estimatedMinutes: 60,
    energyLevel: 'high',
    moodTags: [],
    dependencies: [],
    createdAt: NOW,
    updatedAt: NOW,
    lastTouchedAt: NOW,
    ...overrides,
  };
}

describe('Weekend Macro-Planning Ritual', () => {
  it('summarizes 6-domain WIP slots, active cycle progress, and filters Idea Vault', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeInitiative('w1', { cycleId: 'c1' }), NOW);
    graph = addGraphNode(
      graph,
      {
        ...makeInitiative('t1', {
          type: 'task',
          horizon: 'task',
          status: 'completed',
          parentId: 'w1',
          completedAt: NOW,
        }),
      },
      NOW,
    );
    graph = addIdeaVaultItem(
      graph,
      {
        id: 'idea-1',
        title: 'Build WebGL starfield',
        notes: 'Shader experiment',
        domain: 'fun_projects',
        tags: ['3d', 'webgl'],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );
    graph = addIdeaVaultItem(
      graph,
      {
        id: 'idea-2',
        title: 'Meal prep rotation',
        notes: 'Sunday routine',
        domain: 'health_fitness',
        tags: ['nutrition'],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );
    graph = {
      ...graph,
      cycles: [
        {
          id: 'c1',
          quarterLabel: '2026-Q4',
          indexInQuarter: 4,
          title: 'Final Sprint',
          startDate: '2026-12-01T00:00:00.000Z',
          endDate: '2026-12-21T23:59:59.999Z',
          status: 'active',
          goalIds: [],
        },
      ],
    };

    const overview = getWeekendDomainOverview(graph);
    expect(overview).toHaveLength(6);
    const work = overview.find((o) => o.domain === 'work_career')!;
    expect(work.activeInitiatives).toHaveLength(1);
    expect(work.slotsRemaining).toBe(1);

    const progress = getActiveCycleProgress(graph);
    expect(progress).toMatchObject({
      totalNodes: 2,
      completedNodes: 1,
      activeNodes: 1,
      completionPct: 50,
    });

    expect(filterIdeaVault(graph, { search: 'shader' })).toHaveLength(1);
    expect(filterIdeaVault(graph, { domain: 'health_fitness' })).toHaveLength(1);
    expect(filterIdeaVault(graph, { tag: '3d' })).toHaveLength(1);
  });

  it('promotes Idea Vault items while enforcing Active Orbit WIP cap and supporting atomic swap', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeInitiative('w1'), NOW);
    graph = addGraphNode(graph, makeInitiative('w2'), NOW);
    graph = addIdeaVaultItem(
      graph,
      {
        id: 'idea-career',
        title: 'Open-source compiler project',
        notes: 'Showcase systems skills',
        domain: 'work_career',
        tags: ['rust'],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );

    // Promoting as active_orbit initiative when cap (2/2) is full fails without swapHibernateId
    expect(() =>
      promoteIdeaToNode(graph, {
        ideaId: 'idea-career',
        status: 'active_orbit',
        nodeType: 'initiative',
        horizon: 'cycle',
        qualitativePriority: 'high',
        estimatedMinutes: 60,
        energyLevel: 'high',
        now: NOW,
      }),
    ).toThrow(WipCapExceededError);

    // Atomic swap succeeds, moves w1 to hibernating, promotes idea, and removes from ideaVault
    const swapped = promoteIdeaToNode(graph, {
      ideaId: 'idea-career',
      status: 'active_orbit',
      nodeType: 'initiative',
      horizon: 'cycle',
      qualitativePriority: 'high',
      estimatedMinutes: 60,
      energyLevel: 'high',
      swapHibernateId: 'w1',
      now: NOW,
    });

    expect(swapped.ideaVault).toHaveLength(0);
    expect(swapped.nodes.find((n) => n.id === 'w1')?.status).toBe('hibernating');
    expect(
      swapped.nodes.find((n) => n.title === 'Open-source compiler project')?.status,
    ).toBe('active_orbit');
    expect(validateWipCaps(swapped)).toEqual([]);
  });
});

describe('Quarterly Sit-Down Ritual', () => {
  it('enforces 5-horizon alignment hierarchy and builds 90-day reflection summary', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addAlignedGoal(graph, {
      id: 'life-north',
      title: 'Independent Systems Builder',
      domain: 'work_career',
      horizon: 'life',
      now: NOW,
    });

    expect(() =>
      addAlignedGoal(graph, {
        title: 'Invalid life with parent',
        domain: 'work_career',
        horizon: 'life',
        parentId: 'life-north',
        now: NOW,
      }),
    ).toThrow(/cannot have a parentId/i);

    graph = addAlignedGoal(graph, {
      id: 'six-1',
      title: 'Launch two high-craft tools',
      domain: 'fun_projects',
      horizon: 'six_month',
      parentId: 'life-north',
      now: NOW,
    });
    graph = addAlignedGoal(graph, {
      id: 'q1-goal',
      title: 'Ship xTracker v1.0',
      domain: 'fun_projects',
      horizon: 'quarterly',
      parentId: 'six-1',
      now: NOW,
    });

    expect(() =>
      addAlignedGoal(graph, {
        title: 'Bad 6-month under quarterly',
        domain: 'fun_projects',
        horizon: 'six_month',
        parentId: 'q1-goal',
        now: NOW,
      }),
    ).toThrow(/Life goal parent/i);

    graph = addGraphNode(
      graph,
      makeInitiative('done-task', {
        type: 'task',
        horizon: 'task',
        status: 'completed',
        estimatedMinutes: 30,
        actualMinutes: 45,
        skillUnlocked: 'Three.js',
        completedAt: NOW,
      }),
      NOW,
    );

    const summary = buildQuarterlyReflectionSummary(graph, NOW);
    expect(summary.completedTasks).toBe(1);
    expect(summary.unlockedSkills).toEqual(['Three.js']);
    expect(summary.calibrationFactor).toBe(1.5);
    expect(summary.strategicCounts).toEqual({ life: 1, six_month: 1, quarterly: 1 });
  });

  it('generates 4 non-overlapping 3-week cycles, manages active cycle, and preserves graph invariants', () => {
    const cycles = generateQuarterCycles({
      quarterLabel: '2027-Q1',
      startDate: '2027-01-04T00:00:00.000Z',
      activateFirst: true,
    });

    expect(cycles).toHaveLength(4);
    expect(cycles.map((c) => c.indexInQuarter)).toEqual([1, 2, 3, 4]);
    expect(cycles[0].status).toBe('active');
    expect(cycles[1].status).toBe('planned');

    for (let i = 0; i < 3; i++) {
      expect(Date.parse(cycles[i].endDate)).toBeLessThan(
        Date.parse(cycles[i + 1].startDate),
      );
    }

    let graph = createEmptyGraphDocument(NOW);
    graph = addAlignedGoal(graph, {
      id: 'q-goal-1',
      title: 'Quarterly Goal 1',
      domain: 'work_career',
      horizon: 'quarterly',
      now: NOW,
    });
    graph = addGraphNode(graph, makeInitiative('init-q1'), NOW);

    const planned = planQuarterWithFourCycles(graph, {
      quarterLabel: '2027-Q1',
      startDate: '2027-01-04T00:00:00.000Z',
      goalIds: ['q-goal-1'],
      activateFirst: true,
      now: NOW,
    });

    expect(planned.graph.cycles).toHaveLength(4);
    expect(migrateGraphDocument(planned.graph, NOW).cycles).toHaveLength(4);

    // Switching active cycle keeps strictly one active cycle
    const activatedC2 = setCycleStatus(
      planned.graph,
      planned.cycles[1].id,
      'active',
      NOW,
    );
    expect(activatedC2.cycles.filter((c) => c.status === 'active')).toHaveLength(1);
    expect(activatedC2.cycles.find((c) => c.id === planned.cycles[1].id)?.status).toBe(
      'active',
    );

    const assigned = assignNodeToCycle(
      activatedC2,
      'init-q1',
      planned.cycles[1].id,
      NOW,
    );
    expect(assigned.nodes.find((n) => n.id === 'init-q1')?.cycleId).toBe(
      planned.cycles[1].id,
    );

    // Unlink cycle cleanly
    const unassigned = assignNodeToCycle(assigned, 'init-q1', undefined, NOW);
    expect(unassigned.nodes.find((n) => n.id === 'init-q1')?.cycleId).toBeUndefined();

    // Distinct quarter labels with same alphanumeric characters get distinct IDs
    const qSpace = generateQuarterCycles({
      quarterLabel: '2027 Q1',
      startDate: '2027-01-04T00:00:00.000Z',
    });
    expect(qSpace[0].id).not.toBe(cycles[0].id);

    // Rejects invalid goal / cycle / node errors
    expect(() =>
      addAlignedGoal(graph, {
        title: 'Annual forbidden',
        domain: 'work_career',
        horizon: 'annual' as never,
        now: NOW,
      }),
    ).toThrow(/Unsupported strategic horizon/i);
    expect(() => setCycleStatus(planned.graph, 'missing-cycle', 'active', NOW)).toThrow(
      /not found/i,
    );
    expect(() =>
      assignNodeToCycle(planned.graph, 'q-goal-1', planned.cycles[0].id, NOW),
    ).toThrow(/initiatives or tasks/i);
    expect(() =>
      planQuarterWithFourCycles(graph, {
        quarterLabel: '2027-Q2',
        startDate: '2027-04-05T00:00:00.000Z',
        goalIds: ['init-q1'],
        now: NOW,
      }),
    ).toThrow(/not a goal/i);
  });

  it('validates promoteIdeaToNode error paths and 90-day reflection cutoff', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeInitiative('w1', { domain: 'work_career' }), NOW);
    graph = addGraphNode(graph, makeInitiative('f1', { domain: 'fun_projects' }), NOW);
    graph = addIdeaVaultItem(
      graph,
      {
        id: 'idea-x',
        title: 'Cross-domain idea',
        notes: 'notes',
        domain: 'work_career',
        tags: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );

    expect(() =>
      promoteIdeaToNode(graph, {
        ideaId: 'idea-x',
        status: 'active_orbit',
        nodeType: 'initiative',
        horizon: 'cycle',
        qualitativePriority: 'normal',
        estimatedMinutes: 30,
        energyLevel: 'medium',
        swapHibernateId: 'f1',
        now: NOW,
      }),
    ).toThrow(/not an active_orbit initiative/i);

    expect(() =>
      promoteIdeaToNode(graph, {
        ideaId: 'idea-x',
        status: 'hibernating',
        nodeType: 'task',
        horizon: 'task',
        qualitativePriority: 'normal',
        estimatedMinutes: 30,
        energyLevel: 'medium',
        cycleId: 'missing-cycle',
        now: NOW,
      }),
    ).toThrow(/not found/i);

    // 90-day reflection cutoff ignores completions >90 days old
    graph = addGraphNode(
      graph,
      makeInitiative('old-done', {
        type: 'task',
        horizon: 'task',
        status: 'completed',
        completedAt: '2026-01-01T00:00:00.000Z',
      }),
      NOW,
    );
    const reflection = buildQuarterlyReflectionSummary(graph, NOW, 90);
    expect(reflection.completedTotal).toBe(0);
  });
});
