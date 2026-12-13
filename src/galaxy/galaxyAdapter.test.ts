import { describe, expect, it } from 'vitest';
import { addGraphNode, createEmptyGraphDocument, type GraphNode } from '../engine/index.ts';
import {
  DOMAIN_COLORS,
  buildGalaxySceneData,
  computeCameraFlyToPosition,
} from './index.ts';

const NOW = '2026-12-13T10:00:00.000Z';

function makeNode(id: string, overrides?: Partial<GraphNode>): GraphNode {
  return {
    id,
    title: `Node ${id}`,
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

describe('3D Galaxy Adapter', () => {
  it('projects fog-of-war colors, horizon sizes, recommended highlight, and unlocked skills', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(
      graph,
      makeNode('life-1', {
        type: 'goal',
        horizon: 'life',
        domain: 'work_career',
        status: 'completed',
        skillUnlocked: 'Systems Architecture',
        completedAt: NOW,
      }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('task-open', {
        horizon: 'task',
        domain: 'work_career',
        parentId: 'life-1',
      }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('task-locked', {
        horizon: 'task',
        domain: 'work_career',
        dependencies: [{ nodeId: 'task-open', mode: 'sequential' }],
      }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('task-archived', {
        status: 'archived',
        domain: 'work_career',
      }),
      NOW,
    );

    const scene = buildGalaxySceneData(graph, {
      recommendedNodeId: 'task-open',
    });

    expect(scene.nodes.map((n) => n.id)).toEqual(['life-1', 'task-open', 'task-locked']);
    expect(scene.stats).toEqual({
      totalNodes: 3,
      completedCount: 1,
      unlockedCount: 1,
      lockedCount: 1,
      unlockedSkills: ['Systems Architecture'],
    });

    const lifeNode = scene.nodes.find((n) => n.id === 'life-1')!;
    const openNode = scene.nodes.find((n) => n.id === 'task-open')!;
    const lockedNode = scene.nodes.find((n) => n.id === 'task-locked')!;

    expect(lifeNode.fogState).toBe('completed');
    expect(lifeNode.color).toBe('#f59e0b');
    expect(lifeNode.val).toBeGreaterThan(openNode.val);

    expect(openNode.isRecommended).toBe(true);
    expect(openNode.color).toBe('#facc15');
    expect(openNode.val).toBeGreaterThan(lockedNode.val);

    expect(lockedNode.fogState).toBe('locked');
    expect(lockedNode.color).toBe('#475569');
    expect(lockedNode.blockingIds).toEqual(['task-open']);

    // Without recommended highlight, unlocked uses DOMAIN_COLORS
    const unhighlighted = buildGalaxySceneData(graph);
    expect(unhighlighted.nodes.find((n) => n.id === 'task-open')?.color).toBe(
      DOMAIN_COLORS.work_career,
    );
  });

  it('builds hierarchy, blocking/satisfied sequential, and parallel links while respecting filters', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(
      graph,
      makeNode('done-dep', { status: 'completed', domain: 'fun_projects' }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('open-dep', { domain: 'fun_projects' }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('parallel-dep', { domain: 'fun_projects' }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('target', {
        domain: 'fun_projects',
        dependencies: [
          { nodeId: 'done-dep', mode: 'sequential' },
          { nodeId: 'open-dep', mode: 'sequential' },
          { nodeId: 'parallel-dep', mode: 'parallel' },
        ],
      }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('other-domain', { domain: 'health_fitness' }),
      NOW,
    );

    const scene = buildGalaxySceneData(graph, { domainFilter: 'fun_projects' });
    expect(scene.nodes.some((n) => n.id === 'other-domain')).toBe(false);

    const doneLink = scene.links.find((l) => l.source === 'done-dep')!;
    const openLink = scene.links.find((l) => l.source === 'open-dep')!;
    const parallelLink = scene.links.find((l) => l.source === 'parallel-dep')!;

    expect(doneLink.kind).toBe('sequential');
    expect(doneLink.isBlocking).toBe(false);
    expect(doneLink.directionalParticles).toBe(0);

    expect(openLink.kind).toBe('sequential');
    expect(openLink.isBlocking).toBe(true);
    expect(openLink.directionalParticles).toBe(3);

    expect(parallelLink.kind).toBe('parallel');
    expect(parallelLink.isBlocking).toBe(false);

    // Filtering out completed nodes drops links referencing hidden completed nodes
    const noCompleted = buildGalaxySceneData(graph, {
      domainFilter: 'fun_projects',
      includeCompleted: false,
    });
    expect(noCompleted.links.some((l) => l.source === 'done-dep')).toBe(false);
  });

  it('computes safe camera fly-to coordinates including at origin (0, 0, 0)', () => {
    const atOrigin = computeCameraFlyToPosition({ x: 0, y: 0, z: 0 }, 120);
    expect(atOrigin).toEqual({
      position: { x: 0, y: 0, z: 120 },
      lookAt: { x: 0, y: 0, z: 0 },
    });

    const away = computeCameraFlyToPosition({ x: 30, y: 40, z: 0 }, 100);
    expect(away.lookAt).toEqual({ x: 30, y: 40, z: 0 });
    expect(away.position.x).toBeCloseTo(90, 5);
    expect(away.position.y).toBeCloseTo(120, 5);
    expect(away.position.z).toBe(0);

    expect(computeCameraFlyToPosition({ x: undefined, y: NaN }, 120)).toEqual({
      position: { x: 0, y: 0, z: 120 },
      lookAt: { x: 0, y: 0, z: 0 },
    });
  });

  it('filters out hibernating nodes and their incident links when includeHibernating is false', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(
      graph,
      makeNode('hib-1', { status: 'hibernating', domain: 'work_career' }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      makeNode('act-1', {
        status: 'active_orbit',
        domain: 'work_career',
        dependencies: [{ nodeId: 'hib-1', mode: 'parallel' }],
      }),
      NOW,
    );

    const hidden = buildGalaxySceneData(graph, { includeHibernating: false });
    expect(hidden.nodes.map((n) => n.id)).toEqual(['act-1']);
    expect(hidden.links).toEqual([]);
  });
});
