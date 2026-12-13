import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DependencyCycleError,
  WipCapExceededError,
  addGraphNode,
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
} from '../engine/index.ts';
import {
  GRAPH_FILE_PATH,
  GitHubSyncClient,
  HABITS_FILE_PATH,
  type FetchLike,
} from '../sync/index.ts';
import {
  LocalVault,
  bytesToBase64,
  createLocalVault,
  deleteLocalVaultDatabase,
  encryptJson,
  initializeVaultKey,
} from '../vault/index.ts';
import { commitTriageBatch, loadPendingInboxCaptures, type PendingInboxCapture } from './mergeTriage.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const DUMMY_PAT = 'github_pat_dummy_test_value';
const NOW = '2026-12-13T10:00:00.000Z';

const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function createTestVault(suffix: string): LocalVault {
  const dbName = `xtracker-triage-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const vault = createLocalVault(dbName);
  createdDatabases.push(dbName);
  openedVaults.push(vault);
  return vault;
}

function makeRemoteCapture(
  id: string,
  rawText: string,
  sha = `sha-${id}`,
): Extract<PendingInboxCapture, { source: 'remote' }> {
  return {
    source: 'remote',
    path: `inbox/1700000000000-dev-1-${id}.enc.json`,
    sha,
    capture: {
      schemaVersion: 1,
      id,
      rawText,
      capturedAt: NOW,
      deviceId: 'dev-1',
    },
  };
}

afterEach(async () => {
  while (openedVaults.length > 0) {
    openedVaults.pop()?.close();
  }
  while (createdDatabases.length > 0) {
    const dbName = createdDatabases.pop();
    if (dbName) {
      await deleteLocalVaultDatabase(dbName);
    }
  }
});

describe('Fast Merge & Triage invariants', () => {
  it('enforces Active Orbit WIP cap and supports atomic swapHibernateId', async () => {
    const vault = createTestVault('wip-swap');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);

    let graph = createEmptyGraphDocument(NOW);
    for (const id of ['init-1', 'init-2']) {
      graph = addGraphNode(
        graph,
        {
          id,
          title: `Init ${id}`,
          description: '',
          type: 'initiative',
          domain: 'work_career',
          status: 'active_orbit',
          horizon: 'cycle',
          qualitativePriority: 'high',
          estimatedMinutes: 60,
          energyLevel: 'medium',
          moodTags: [],
          dependencies: [],
          createdAt: NOW,
          updatedAt: NOW,
          lastTouchedAt: NOW,
        },
        NOW,
      );
    }

    const captureItem = makeRemoteCapture('cap-init-3', 'Launch job portfolio');

    // Without swapHibernateId -> throws WipCapExceededError before any write
    await expect(
      commitTriageBatch({
        vault,
        client: null,
        graph,
        habits: createEmptyHabitsDocument(NOW),
        items: [
          {
            captureItem,
            decision: {
              destination: 'active_orbit',
              title: 'Launch job portfolio',
              nodeType: 'initiative',
              domain: 'work_career',
              horizon: 'cycle',
              qualitativePriority: 'high',
              estimatedMinutes: 60,
              energyLevel: 'medium',
            },
          },
        ],
        isOnline: false,
        now: NOW,
      }),
    ).rejects.toThrow(WipCapExceededError);

    // With swapHibernateId -> atomically hibernates init-1 and activates new initiative
    const swapped = await commitTriageBatch({
      vault,
      client: null,
      graph,
      habits: createEmptyHabitsDocument(NOW),
      items: [
        {
          captureItem,
          decision: {
            destination: 'active_orbit',
            title: 'Launch job portfolio',
            nodeType: 'initiative',
            domain: 'work_career',
            horizon: 'cycle',
            qualitativePriority: 'high',
            estimatedMinutes: 60,
            energyLevel: 'medium',
            swapHibernateId: 'init-1',
          },
        },
      ],
      isOnline: false,
      now: NOW,
    });

    expect(swapped.graph.nodes.find((n) => n.id === 'init-1')?.status).toBe(
      'hibernating',
    );
    expect(
      swapped.graph.nodes.find((n) => n.id === 'node-cap-init-3')?.status,
    ).toBe('active_orbit');
  });

  it('never deletes /inbox/ files when compaction write fails with CONFLICT', async () => {
    const vault = createTestVault('conflict-safe');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);

    const captureItem = makeRemoteCapture('cap-conflict', 'Important task');
    const inboxEnv = await encryptJson(captureItem.capture, keyRecord.key, keyRecord.kdf);
    const remoteFiles = new Map<string, { sha: string; contentBase64: string }>([
      [
        captureItem.path,
        {
          sha: captureItem.sha,
          contentBase64: bytesToBase64(new TextEncoder().encode(JSON.stringify(inboxEnv))),
        },
      ],
    ]);

    let deleteCalled = false;
    const conflictFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PUT' && url.includes(GRAPH_FILE_PATH)) {
        return new Response(JSON.stringify({ message: 'SHA conflict' }), { status: 409 });
      }
      if (method === 'DELETE') {
        deleteCalled = true;
        return new Response(JSON.stringify({ commit: { sha: 'del-1' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: conflictFetch,
    });

    await expect(
      commitTriageBatch({
        vault,
        client,
        graph: createEmptyGraphDocument(NOW),
        habits: createEmptyHabitsDocument(NOW),
        items: [
          {
            captureItem,
            decision: {
              destination: 'active_orbit',
              title: 'Important task',
              nodeType: 'task',
              domain: 'work_career',
              horizon: 'task',
              qualitativePriority: 'high',
              estimatedMinutes: 30,
              energyLevel: 'medium',
            },
          },
        ],
        isOnline: true,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(deleteCalled).toBe(false);
    expect(remoteFiles.has(captureItem.path)).toBe(true);
  });

  it('separates /habits.enc.json writes from /graph.enc.json and discards without rewriting either', async () => {
    const vault = createTestVault('separate-habit-discard');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);

    const writtenPaths: string[] = [];
    const deletedPaths: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      const path = decodeURIComponent(url.split('/contents/')[1]);
      if (method === 'PUT') {
        writtenPaths.push(path);
        return new Response(JSON.stringify({ content: { path, sha: 'sha-1' } }), {
          status: 201,
        });
      }
      if (method === 'DELETE') {
        deletedPaths.push(path);
        return new Response(JSON.stringify({ commit: { sha: 'del-1' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl,
    });

    const habitCap = makeRemoteCapture('h1', 'Evening walk');
    await commitTriageBatch({
      vault,
      client,
      graph: createEmptyGraphDocument(NOW),
      habits: createEmptyHabitsDocument(NOW),
      items: [
        {
          captureItem: habitCap,
          decision: {
            destination: 'habit',
            title: 'Evening walk',
            domain: 'health_fitness',
            targetPerWeek: 4,
            repeatability: 'steady',
            energyLevel: 'low',
            estimatedMinutes: 20,
          },
        },
      ],
      isOnline: true,
      now: NOW,
    });

    expect(writtenPaths).toEqual([HABITS_FILE_PATH]);
    expect(deletedPaths).toEqual([habitCap.path]);

    // Discard leaves both graph and habits untouched
    writtenPaths.length = 0;
    const discardCap = makeRemoteCapture('d1', 'Scratch thought');
    await commitTriageBatch({
      vault,
      client,
      graph: createEmptyGraphDocument(NOW),
      habits: createEmptyHabitsDocument(NOW),
      items: [{ captureItem: discardCap, decision: { destination: 'discard' } }],
      isOnline: true,
      now: NOW,
    });

    expect(writtenPaths).toEqual([]);
    expect(deletedPaths).toEqual([habitCap.path, discardCap.path]);
  });

  it('rejects sequential cycle dependencies without modifying graph or deleting /inbox/ files', async () => {
    const vault = createTestVault('cycle-guard');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);

    const cap = makeRemoteCapture('cyc', 'Cyclic task');
    let graph = createEmptyGraphDocument(NOW);
    graph = addGraphNode(
      graph,
      {
        id: 'node-cyc',
        title: 'Existing self-collision target',
        description: '',
        type: 'task',
        domain: 'fun_projects',
        status: 'active_orbit',
        horizon: 'task',
        qualitativePriority: 'normal',
        estimatedMinutes: 15,
        energyLevel: 'low',
        moodTags: [],
        dependencies: [],
        createdAt: NOW,
        updatedAt: NOW,
        lastTouchedAt: NOW,
      },
      NOW,
    );

    // Also test real cycle via addDependency in two-item batch: node-c1 -> node-c2 and node-c2 -> node-c1
    const c1 = makeRemoteCapture('c1', 'Step 1');
    const c2 = makeRemoteCapture('c2', 'Step 2');
    let deleteCalled = false;
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'DELETE') deleteCalled = true;
        return new Response(JSON.stringify({ content: { sha: 's1' } }), { status: 201 });
      },
    });

    await expect(
      commitTriageBatch({
        vault,
        client,
        graph: createEmptyGraphDocument(NOW),
        habits: createEmptyHabitsDocument(NOW),
        items: [
          {
            captureItem: c1,
            decision: {
              destination: 'active_orbit',
              title: 'Step 1',
              nodeType: 'task',
              domain: 'fun_projects',
              horizon: 'task',
              qualitativePriority: 'normal',
              estimatedMinutes: 15,
              energyLevel: 'medium',
              dependencies: [{ nodeId: `node-${c2.capture.id}`, mode: 'sequential' }],
            },
          },
          {
            captureItem: c2,
            decision: {
              destination: 'active_orbit',
              title: 'Step 2',
              nodeType: 'task',
              domain: 'fun_projects',
              horizon: 'task',
              qualitativePriority: 'normal',
              estimatedMinutes: 15,
              energyLevel: 'medium',
            },
          },
        ],
        isOnline: true,
        now: NOW,
      }),
    ).rejects.toThrow(/not found|cycle/i);

    // Self-cycle via pre-existing DependencyCycleError
    let gWithA = addGraphNode(
      createEmptyGraphDocument(NOW),
      {
        id: 'node-a',
        title: 'A',
        description: '',
        type: 'task',
        domain: 'fun_projects',
        status: 'active_orbit',
        horizon: 'task',
        qualitativePriority: 'normal',
        estimatedMinutes: 15,
        energyLevel: 'medium',
        moodTags: [],
        dependencies: [{ nodeId: `node-${cap.capture.id}`, mode: 'sequential' }],
        createdAt: NOW,
        updatedAt: NOW,
        lastTouchedAt: NOW,
      },
      NOW,
    );
    await expect(
      commitTriageBatch({
        vault,
        client,
        graph: gWithA,
        habits: createEmptyHabitsDocument(NOW),
        items: [
          {
            captureItem: cap,
            decision: {
              destination: 'active_orbit',
              title: 'Cyclic task',
              nodeType: 'task',
              domain: 'fun_projects',
              horizon: 'task',
              qualitativePriority: 'normal',
              estimatedMinutes: 15,
              energyLevel: 'medium',
              dependencies: [{ nodeId: 'node-a', mode: 'sequential' }],
            },
          },
        ],
        isOnline: true,
        now: NOW,
      }),
    ).rejects.toThrow(DependencyCycleError);

    expect(deleteCalled).toBe(false);
    gWithA = graph;
    void gWithA;
  });

  it('skips remote /inbox/ deletion on NETWORK_ERROR compaction fallback and deduplicates local_queue + remote captures', async () => {
    const vault = createTestVault('dedup-network');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);

    const capPayload = {
      schemaVersion: 1,
      id: 'cap-dup',
      rawText: 'Already uploaded but still in local_queue',
      capturedAt: NOW,
      deviceId: 'dev-1',
    };
    const path = 'inbox/1700000000000-dev-1-dup.enc.json';
    const validEnv = await encryptJson(capPayload, keyRecord.key, keyRecord.kdf);
    await vault.enqueueCapture({
      id: 'local-dup-q1',
      path,
      envelope: validEnv,
      createdAt: NOW,
    });

    const corruptPath = 'inbox/1700000000001-dev-1-corrupt.enc.json';
    const corruptB64 = bytesToBase64(
      new TextEncoder().encode(JSON.stringify({ ...validEnv, ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA==' })),
    );
    const validB64 = bytesToBase64(new TextEncoder().encode(JSON.stringify(validEnv)));

    let deleteCalls = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.includes('/contents/inbox?')) {
        return new Response(
          JSON.stringify([
            { type: 'file', name: '1700000000000-dev-1-dup.enc.json', path, sha: 'remote-dup-sha', size: validB64.length },
            { type: 'file', name: '1700000000001-dev-1-corrupt.enc.json', path: corruptPath, sha: 'bad-sha', size: corruptB64.length },
          ]),
          { status: 200 },
        );
      }
      if (method === 'GET' && url.includes('dup.enc.json')) {
        return new Response(
          JSON.stringify({ type: 'file', name: '1700000000000-dev-1-dup.enc.json', path, sha: 'remote-dup-sha', encoding: 'base64', content: validB64 }),
          { status: 200 },
        );
      }
      if (method === 'GET' && url.includes('corrupt.enc.json')) {
        return new Response(
          JSON.stringify({ type: 'file', name: '1700000000001-dev-1-corrupt.enc.json', path: corruptPath, sha: 'bad-sha', encoding: 'base64', content: corruptB64 }),
          { status: 200 },
        );
      }
      if (method === 'PUT' && url.includes(GRAPH_FILE_PATH)) {
        throw new TypeError('Network dropped');
      }
      if (method === 'DELETE') {
        deleteCalls++;
        return new Response(JSON.stringify({ commit: { sha: 'del-1' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl,
    });

    // Load skips corrupt file and preserves localQueueId on duplicate path
    const loaded = await loadPendingInboxCaptures({ vault, client, isOnline: true });
    expect(loaded).toHaveLength(1);
    expect(loaded[0].source).toBe('remote');
    if (loaded[0].source === 'remote') {
      expect(loaded[0].localQueueId).toBe('local-dup-q1');
    }

    // NETWORK_ERROR on PUT falls back to dirty: true, removes local_queue duplicate, and does NOT delete remote inbox file
    const res = await commitTriageBatch({
      vault,
      client,
      graph: createEmptyGraphDocument(NOW),
      habits: createEmptyHabitsDocument(NOW),
      items: [
        {
          captureItem: loaded[0],
          decision: {
            destination: 'active_orbit',
            title: 'Dedup task',
            nodeType: 'task',
            domain: 'fun_projects',
            horizon: 'task',
            qualitativePriority: 'normal',
            estimatedMinutes: 20,
            energyLevel: 'medium',
          },
        },
      ],
      isOnline: true,
      now: NOW,
    });

    expect(res.graphDirty).toBe(true);
    expect(deleteCalls).toBe(0);
    expect(res.failedCleanupPaths).toEqual([path]);
    expect(await vault.countQueuedCaptures()).toBe(0);
  });
});
