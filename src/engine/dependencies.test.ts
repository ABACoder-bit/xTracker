import { describe, expect, it } from 'vitest';
import {
  DependencyCycleError,
  addDependency,
  computeGraphUnlockValue,
  getBlockingDependencies,
  getFogOfWarMap,
  getNewlyUnlockedNodes,
  getParallelDependencies,
  getUnlockedSkills,
  isNodeUnlocked,
} from './dependencies.ts';
import { createEmptyGraphDocument, type GraphNode } from './types.ts';
import { setNodeStatus } from './wip.ts';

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

describe('dependency graph resolver', () => {
  it('blocks sequential dependents until completed while allowing parallel dependencies', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = {
      ...graph,
      nodes: [
        makeTask('a'),
        makeTask('b'),
        makeTask('c', {
          dependencies: [
            { nodeId: 'a', mode: 'sequential' },
            { nodeId: 'b', mode: 'parallel' },
          ],
        }),
      ],
    };

    expect(isNodeUnlocked(graph, 'a')).toBe(true);
    expect(isNodeUnlocked(graph, 'b')).toBe(true);
    expect(isNodeUnlocked(graph, 'c')).toBe(false);
    expect(getBlockingDependencies(graph, 'c')).toEqual(['a']);
    expect(getParallelDependencies(graph, 'c')).toEqual(['b']);

    // Completing 'a' unlocks 'c' even while parallel dep 'b' is still active
    const afterA = setNodeStatus(graph, 'a', 'completed', NOW);
    expect(isNodeUnlocked(afterA, 'c')).toBe(true);
    expect(getNewlyUnlockedNodes(afterA, 'a').map((n) => n.id)).toEqual(['c']);
  });

  it('requires ALL sequential blockers to complete before unlocking multi-dep node', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = {
      ...graph,
      nodes: [
        makeTask('a'),
        makeTask('b'),
        makeTask('c', {
          dependencies: [
            { nodeId: 'a', mode: 'sequential' },
            { nodeId: 'b', mode: 'sequential' },
          ],
        }),
      ],
    };

    const afterA = setNodeStatus(graph, 'a', 'completed', NOW);
    expect(isNodeUnlocked(afterA, 'c')).toBe(false);
    expect(getNewlyUnlockedNodes(afterA, 'a')).toEqual([]);

    const afterB = setNodeStatus(afterA, 'b', 'completed', NOW);
    expect(isNodeUnlocked(afterB, 'c')).toBe(true);
    expect(getNewlyUnlockedNodes(afterB, 'b').map((n) => n.id)).toEqual(['c']);
  });

  it('rejects self-loops, 2-node, and 3-node sequential cycles while allowing parallel edges', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = {
      ...graph,
      nodes: [makeTask('a'), makeTask('b'), makeTask('c')],
    };

    // Self-loop
    expect(() =>
      addDependency(graph, 'a', { nodeId: 'a', mode: 'sequential' }, NOW),
    ).toThrow(DependencyCycleError);

    // 2-node cycle: b -> a, then a -> b
    graph = addDependency(graph, 'b', { nodeId: 'a', mode: 'sequential' }, NOW);
    expect(() =>
      addDependency(graph, 'a', { nodeId: 'b', mode: 'sequential' }, NOW),
    ).toThrow(DependencyCycleError);

    // 3-node cycle: c -> b -> a, then a -> c
    graph = addDependency(graph, 'c', { nodeId: 'b', mode: 'sequential' }, NOW);
    expect(() =>
      addDependency(graph, 'a', { nodeId: 'c', mode: 'sequential' }, NOW),
    ).toThrow(DependencyCycleError);

    // Parallel edge a -> c is allowed (does not block)
    const withParallel = addDependency(graph, 'a', { nodeId: 'c', mode: 'parallel' }, NOW);
    expect(getParallelDependencies(withParallel, 'a')).toEqual(['c']);
  });

  it('computes unlock leverage, fog-of-war states, and unlocked skills', () => {
    const graph = {
      ...createEmptyGraphDocument(NOW),
      nodes: [
        makeTask('done', { status: 'completed', skillUnlocked: 'Web Crypto' }),
        makeTask('bottleneck', { skillUnlocked: 'DAG Resolver' }),
        makeTask('mid', { dependencies: [{ nodeId: 'bottleneck', mode: 'sequential' }] }),
        makeTask('end', { dependencies: [{ nodeId: 'mid', mode: 'sequential' }] }),
        makeTask('leaf'),
      ],
    };

    expect(computeGraphUnlockValue(graph, 'bottleneck')).toBeGreaterThan(
      computeGraphUnlockValue(graph, 'leaf'),
    );

    expect(getFogOfWarMap(graph)).toEqual({
      done: 'completed',
      bottleneck: 'unlocked',
      mid: 'locked',
      end: 'locked',
      leaf: 'unlocked',
    });

    expect(getUnlockedSkills(graph)).toEqual(['Web Crypto']);
  });

  it('handles archived nodes, missing blocker IDs, and duplicate/missing addDependency errors', () => {
    const graph = {
      ...createEmptyGraphDocument(NOW),
      nodes: [
        makeTask('archived', { status: 'archived' }),
        makeTask('dangling', {
          dependencies: [{ nodeId: 'missing-id', mode: 'sequential' }],
        }),
        makeTask('a'),
        makeTask('b', { dependencies: [{ nodeId: 'a', mode: 'parallel' }] }),
      ],
    };

    expect(isNodeUnlocked(graph, 'archived')).toBe(false);
    expect(isNodeUnlocked(graph, 'dangling')).toBe(false);
    expect(getFogOfWarMap(graph).archived).toBe('locked');
    expect(() => addDependency(graph, 'missing', { nodeId: 'a', mode: 'sequential' })).toThrow();
    expect(() => addDependency(graph, 'a', { nodeId: 'missing', mode: 'sequential' })).toThrow();
    expect(() => addDependency(graph, 'b', { nodeId: 'a', mode: 'sequential' })).toThrow(
      /already declares/i,
    );
  });
});
