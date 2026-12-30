import { describe, expect, it } from 'vitest';
import { addGraphNode } from './storeOps.ts';
import {
  DEFAULT_WIP_CAP,
  createEmptyGraphDocument,
  type GraphNode,
  type LifeDomain,
} from './types.ts';
import {
  WipCapExceededError,
  canActivateInitiative,
  setNodeStatus,
  swapActiveInitiative,
  updateWipConfig,
  validateWipCaps,
} from './wip.ts';

const NOW = '2026-12-13T10:00:00.000Z';

function makeInitiative(
  id: string,
  domain: LifeDomain,
  status: GraphNode['status'] = 'hibernating',
): GraphNode {
  return {
    id,
    title: `Initiative ${id}`,
    description: '',
    type: 'initiative',
    domain,
    status,
    horizon: 'cycle',
    qualitativePriority: 'high',
    estimatedMinutes: 60,
    energyLevel: 'medium',
    moodTags: [],
    dependencies: [],
    createdAt: NOW,
    updatedAt: NOW,
    lastTouchedAt: NOW,
  };
}

describe('Active Orbit WIP cap enforcement', () => {
  it('enforces default cap of 2 active initiatives per domain independently', () => {
    let graph = createEmptyGraphDocument(NOW);
    expect(graph.wipConfig.defaultCap).toBe(DEFAULT_WIP_CAP);
    graph.wipConfig.totalCap = 12; // isolate the per-domain rule

    graph = addGraphNode(graph, makeInitiative('w1', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w2', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w3', 'work_career', 'hibernating'), NOW);
    graph = addGraphNode(graph, makeInitiative('h1', 'health_fitness', 'active_orbit'), NOW);

    expect(canActivateInitiative(graph, 'work_career').allowed).toBe(false);
    expect(canActivateInitiative(graph, 'health_fitness').allowed).toBe(true);

    expect(() => setNodeStatus(graph, 'w3', 'active_orbit', NOW)).toThrow(
      WipCapExceededError,
    );
    expect(() =>
      addGraphNode(graph, makeInitiative('w4', 'work_career', 'active_orbit'), NOW),
    ).toThrow(WipCapExceededError);

    expect(validateWipCaps(graph)).toEqual([]);
  });

  it('respects configurable per-domain WIP overrides and detects violations', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeInitiative('w1', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w2', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w3', 'work_career', 'hibernating'), NOW);

    // Lower cap to 1 -> triggers violation detection
    const tighter = updateWipConfig(
      graph,
      { defaultCap: 2, domainOverrides: { work_career: 1 } },
      NOW,
    );
    expect(validateWipCaps(tighter)).toEqual([
      { domain: 'work_career', cap: 1, activeIds: ['w1', 'w2'] },
    ]);

    // Raise cap to 3 -> allows promoting w3
    const expanded = updateWipConfig(
      graph,
      { defaultCap: 2, domainOverrides: { work_career: 3 } },
      NOW,
    );
    const promoted = setNodeStatus(expanded, 'w3', 'active_orbit', NOW);
    expect(validateWipCaps(promoted)).toEqual([]);
    expect(promoted.nodes.find((n) => n.id === 'w3')?.status).toBe('active_orbit');
  });

  it('atomically swaps a hibernating initiative with an active one in the same domain', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeInitiative('w1', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w2', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w3', 'work_career', 'hibernating'), NOW);
    graph = addGraphNode(graph, makeInitiative('h1', 'health_fitness', 'hibernating'), NOW);

    const swapped = swapActiveInitiative(graph, 'w3', 'w1', NOW);
    expect(swapped.nodes.find((n) => n.id === 'w1')?.status).toBe('hibernating');
    expect(swapped.nodes.find((n) => n.id === 'w3')?.status).toBe('active_orbit');
    expect(validateWipCaps(swapped)).toEqual([]);

    // Rejects cross-domain swap
    expect(() => swapActiveInitiative(graph, 'h1', 'w2', NOW)).toThrow(/across domains/i);
  });

  it('allows tasks/goals without consuming WIP slots, frees slots on completion, and rejects invalid config keys', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(graph, makeInitiative('w1', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w2', 'work_career', 'active_orbit'), NOW);
    graph = addGraphNode(graph, makeInitiative('w3', 'work_career', 'hibernating'), NOW);
    graph = addGraphNode(
      graph,
      {
        ...makeInitiative('task-1', 'work_career', 'active_orbit'),
        type: 'task',
      },
      NOW,
    );

    // Task in active_orbit does not consume initiative WIP slot, so completing w1 frees a slot for w3
    const completed = setNodeStatus(graph, 'w1', 'completed', NOW);
    const promoted = setNodeStatus(completed, 'w3', 'active_orbit', NOW);
    expect(promoted.nodes.find((n) => n.id === 'w3')?.status).toBe('active_orbit');

    expect(() =>
      updateWipConfig(
        graph,
        { defaultCap: 2, domainOverrides: { bogus_domain: 1 } as never },
        NOW,
      ),
    ).toThrow(/Invalid life domain/i);
  });
});
