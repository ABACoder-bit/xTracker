import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addGraphNode,
  addIdeaVaultItem,
  canActivateInitiative,
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  dropNodeWithLesson,
  isNodeUnlocked,
  migrateGraphDocument,
  rankCandidates,
  recommendNextAction,
  setNodeStatus,
  updateInitiativeMeta,
  updateWipConfig,
  type GraphDocument,
  type GraphNode,
  type LifeDomain,
} from '../engine/index.ts';
import { useAppStore } from '../store/appStore.ts';
import type { FetchLike } from '../sync/index.ts';
import { createLocalVault, initializeVaultKey, type LocalVault } from '../vault/index.ts';

const NOW = '2026-12-30T00:00:00.000Z';

function createFakeGitHub() {
  const files = new Map<string, { sha: string; content: string }>();
  let seq = 0;
  const control = { failWrites: 0 };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname.split('/contents/')[1] ?? '');
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      if (path === 'inbox') {
        return json(
          [...files]
            .filter(([p]) => p.startsWith('inbox/'))
            .map(([p, f]) => ({ type: 'file', name: p.slice(6), path: p, sha: f.sha })),
        );
      }
      const file = files.get(path);
      return file ? json({ type: 'file', path, ...file }) : json({}, 404);
    }
    if (control.failWrites) return json({}, control.failWrites);
    const body = JSON.parse(String(init?.body)) as { content: string; sha?: string };
    const current = files.get(path);
    if (current && body.sha !== current.sha) return json({}, body.sha ? 409 : 422);
    if (method === 'DELETE') {
      files.delete(path);
      return json({});
    }
    const sha = `sha-${++seq}`;
    files.set(path, { sha, content: body.content });
    return json({ content: { path, sha } });
  };
  return { control, fetchImpl };
}

const addIdea = (id: string) => (graph: GraphDocument, now: string) =>
  addIdeaVaultItem(
    graph,
    { id, title: id, notes: '', domain: 'fun_projects', tags: [], createdAt: now, updatedAt: now },
    now,
  );
const ideaIds = () => useAppStore.getState().graph!.ideaVault.map((i) => i.id).sort();

function initiative(id: string, domain: LifeDomain, extra: Partial<GraphNode> = {}): GraphNode {
  return {
    id, title: id, description: '', type: 'initiative', domain, status: 'active_orbit',
    horizon: 'cycle', qualitativePriority: 'normal', estimatedMinutes: 30,
    energyLevel: 'medium', moodTags: [], dependencies: [],
    createdAt: NOW, updatedAt: NOW, lastTouchedAt: NOW, ...extra,
  };
}

describe('changes survive GitHub failures', () => {
  let gh: ReturnType<typeof createFakeGitHub>;
  let deviceA: LocalVault;
  let deviceB: LocalVault;

  /** Loads a device into the single app store, as opening the app there would. */
  async function open(vault: LocalVault) {
    useAppStore.setState({ graph: null, habits: null, pendingInbox: [], syncConflictDocs: [] });
    await useAppStore.getState().syncWorkspace({ vault, isOnline: true, fetchImpl: gh.fetchImpl });
  }
  const mutate = (vault: LocalVault, id: string) =>
    useAppStore.getState().mutateGraphAndPersist({
      updater: addIdea(id), vault, isOnline: true, fetchImpl: gh.fetchImpl,
    });

  beforeEach(async () => {
    gh = createFakeGitHub();
    const key = await initializeVaultKey('dummy-passphrase');
    [deviceA, deviceB] = ['a', 'b'].map((n) => createLocalVault(`safety-${n}-${Math.random()}`));
    for (const vault of [deviceA, deviceB]) {
      await vault.saveVaultKey(key);
      await vault.saveCredentials({
        repoOwner: 'o', repoName: 'r', branch: 'main', pat: 'dummy', updatedAt: NOW,
      });
    }
  });

  it.each([401, 403, 409, 429, 500, 503])('queues a brain dump on HTTP %i, then uploads it', async (status) => {
    await open(deviceA);
    gh.control.failWrites = status;
    const result = await useAppStore.getState().submitQuickCapture({
      rawText: 'precious idea', vault: deviceA, isOnline: true, fetchImpl: gh.fetchImpl,
    });
    expect(result.status).toBe('queued');
    gh.control.failWrites = 0;
    await open(deviceA);
    expect(await deviceA.countQueuedCaptures()).toBe(0);
    expect(useAppStore.getState().pendingInbox[0].capture.rawText).toBe('precious idea');
  });

  it.each([401, 503])('keeps consecutive graph edits on HTTP %i, then uploads them', async (status) => {
    await open(deviceA);
    gh.control.failWrites = status;
    await expect(mutate(deviceA, 'one')).rejects.toThrow(/Saved on this device/);
    await expect(mutate(deviceA, 'two')).rejects.toThrow(/Saved on this device/);
    expect(ideaIds()).toEqual(['one', 'two']);
    expect(useAppStore.getState().graphDirty).toBe(true);
    gh.control.failWrites = 0;
    await open(deviceA);
    expect(useAppStore.getState().graphDirty).toBe(false);
    await open(deviceB);
    expect(ideaIds()).toEqual(['one', 'two']);
  });

  async function makeOnlineConflict() {
    await open(deviceA);
    await mutate(deviceA, 'base');
    await open(deviceB);
    const stale = useAppStore.getState();
    await open(deviceA);
    await mutate(deviceA, 'fromA');
    useAppStore.setState({ graph: stale.graph, habits: stale.habits, graphSha: stale.graphSha });
    await expect(mutate(deviceB, 'fromB')).rejects.toThrow(/Saved on this device/);
    expect(useAppStore.getState().syncConflictDocs).toEqual(['graph']);
    expect(useAppStore.getState().graphDirty).toBe(true); // both choices are offered
  }

  it('online conflict: keeping local uploads the latest local edit', async () => {
    await makeOnlineConflict();
    await useAppStore.getState().resolveSyncConflict({
      strategy: 'keep_local', vault: deviceB, fetchImpl: gh.fetchImpl,
    });
    expect(ideaIds()).toEqual(['base', 'fromB']);
  });

  it('online conflict: keeping remote takes the other device', async () => {
    await makeOnlineConflict();
    await useAppStore.getState().resolveSyncConflict({
      strategy: 'keep_remote', vault: deviceB, fetchImpl: gh.fetchImpl,
    });
    expect(ideaIds()).toEqual(['base', 'fromA']);
    expect(useAppStore.getState().graphDirty).toBe(false);
  });
});

describe('total active cap and dropping', () => {
  const three = () =>
    [
      initiative('a', 'work_career'),
      initiative('b', 'fun_projects'),
      initiative('c', 'health_fitness'),
    ].reduce((g, n) => addGraphNode(g, n, NOW), createEmptyGraphDocument(NOW));

  it('blocks a 4th active initiative in an empty domain until one is dropped', () => {
    const graph = three();
    expect(canActivateInitiative(graph, 'learning_skills')).toMatchObject({
      allowed: false, activeCount: 0, totalCapReached: 3,
    });
    expect(() => addGraphNode(graph, initiative('d', 'learning_skills'), NOW)).toThrow(/Total WIP cap/);
    const dropped = setNodeStatus(graph, 'a', 'archived', NOW);
    expect(addGraphNode(dropped, initiative('d', 'learning_skills'), NOW).nodes).toHaveLength(4);
  });

  it('keeps a custom total cap through migration and domain cap edits', () => {
    const raised = updateWipConfig(three(), { defaultCap: 2, domainOverrides: {}, totalCap: 5 }, NOW);
    const edited = updateWipConfig(raised, { defaultCap: 2, domainOverrides: { work_career: 1 } }, NOW);
    expect(migrateGraphDocument(edited, NOW).wipConfig.totalCap).toBe(5);
  });

  it('dropping stops recommendations for it and its tasks, and unblocks dependents', () => {
    let graph = three();
    graph = addGraphNode(graph, initiative('child', 'work_career', {
      type: 'task', parentId: 'a', status: 'hibernating', deadline: NOW,
    }), NOW);
    graph = addGraphNode(graph, initiative('next', 'work_career', {
      type: 'task', dependencies: [{ nodeId: 'a', mode: 'sequential' }],
    }), NOW);
    expect(isNodeUnlocked(graph, 'next')).toBe(false);
    graph = setNodeStatus(graph, 'a', 'archived', NOW);
    expect(isNodeUnlocked(graph, 'next')).toBe(true);
    const seen = new Set<string>();
    for (;;) {
      const pick = recommendNextAction(graph, createEmptyHabitsDocument(NOW), {
        availableMinutes: 60, energyLevel: 'medium', now: NOW,
      }, { mode: 'quick-win', excludeIds: [...seen] }).primary;
      if (!pick) break;
      seen.add(pick.id);
    }
    expect([...seen].sort()).toEqual(['b', 'c', 'next']);
  });

  it('blocks activating feel_should initiatives and allows want_to / have_to', () => {
    let graph = createEmptyGraphDocument(NOW);
    expect(() =>
      addGraphNode(
        graph,
        initiative('should-init', 'admin_maintenance', { reason: 'feel_should' }),
        NOW,
      ),
    ).toThrow(/feel_should/i);

    graph = addGraphNode(
      graph,
      initiative('should-hib', 'admin_maintenance', {
        status: 'hibernating',
        reason: 'feel_should',
      }),
      NOW,
    );
    expect(() => setNodeStatus(graph, 'should-hib', 'active_orbit', NOW)).toThrow(
      /feel_should/i,
    );

    const restated = updateInitiativeMeta(
      graph,
      'should-hib',
      { reason: 'want_to', slot: 'trial', doneDefinition: 'Finish prototype in 1 cycle' },
      NOW,
    );
    const activated = setNodeStatus(restated, 'should-hib', 'active_orbit', NOW);
    const migrated = migrateGraphDocument(activated, NOW);
    expect(migrated.nodes[0]).toMatchObject({
      status: 'active_orbit',
      reason: 'want_to',
      slot: 'trial',
      doneDefinition: 'Finish prototype in 1 cycle',
    });
  });

  it('gives Main slot initiatives and their child tasks a fixed boost unaffected by weights', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(
      graph,
      initiative('main-init', 'fun_projects', { slot: 'main' }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      initiative('small-init', 'work_career', { slot: 'small' }),
      NOW,
    );
    graph = addGraphNode(
      graph,
      initiative('main-task', 'fun_projects', {
        type: 'task',
        parentId: 'main-init',
        dependencies: [],
      }),
      NOW,
    );

    const ranked = rankCandidates(graph, createEmptyHabitsDocument(NOW), {
      availableMinutes: 60,
      energyLevel: 'medium',
      now: NOW,
    });
    expect(ranked[0].id).toBe('main-task');
    expect(ranked[0].reason).toContain('Main project boost');
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
  });

  it('dropNodeWithLesson archives the node, preserves the lesson, and unblocks dependents', () => {
    let graph = three();
    graph = addGraphNode(
      graph,
      initiative('dep-task', 'work_career', {
        type: 'task',
        dependencies: [{ nodeId: 'a', mode: 'sequential' }],
      }),
      NOW,
    );
    const dropped = dropNodeWithLesson(graph, 'a', 'Scope was too broad for one cycle', NOW);
    const nodeA = dropped.nodes.find((n) => n.id === 'a')!;
    expect(nodeA.status).toBe('archived');
    expect(nodeA.dropLesson).toBe('Scope was too broad for one cycle');
    expect(isNodeUnlocked(dropped, 'dep-task')).toBe(true);
    expect(migrateGraphDocument(dropped, NOW).nodes.find((n) => n.id === 'a')?.dropLesson).toBe(
      'Scope was too broad for one cycle',
    );
  });
});
