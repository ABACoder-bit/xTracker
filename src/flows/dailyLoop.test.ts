import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  recommendNextAction,
  type GraphDocument,
} from '../engine/index.ts';
import {
  GRAPH_FILE_PATH,
  GitHubSyncClient,
  HABITS_FILE_PATH,
  type FetchLike,
} from '../sync/index.ts';
import {
  LocalVault,
  base64ToBytes,
  createLocalVault,
  decryptJson,
  deleteLocalVaultDatabase,
  initializeVaultKey,
} from '../vault/index.ts';
import {
  completeCompassItemAndPersist,
  logDeferredHabitTimeAndPersist,
  logDeferredNodeTimeAndPersist,
  recordCompassFeedbackAndPersist,
} from './compassActions.ts';
import { commitTriageBatch, loadPendingInboxCaptures } from './mergeTriage.ts';
import { submitBrainDump } from './quickCapture.ts';
import { loadOrSyncVaultData } from './vaultSession.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const DUMMY_PAT = 'github_pat_dummy_test_value';

const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function createTestVault(suffix: string): LocalVault {
  const dbName = `xtracker-daily-loop-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const vault = createLocalVault(dbName);
  createdDatabases.push(dbName);
  openedVaults.push(vault);
  return vault;
}

function createMockGitHub(): {
  fetchImpl: FetchLike;
  files: Map<string, { sha: string; contentBase64: string }>;
} {
  const files = new Map<string, { sha: string; contentBase64: string }>();
  let seq = 1;

  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;

    const parsed = new URL(url);
    const contentsPrefix = '/repos/example-owner/xTracker_Data/contents/';

    if (parsed.pathname.startsWith(contentsPrefix)) {
      const path = decodeURIComponent(parsed.pathname.slice(contentsPrefix.length));

      if (method === 'GET' && path === 'inbox') {
        const list = Array.from(files.entries())
          .filter(([p]) => p.startsWith('inbox/'))
          .map(([p, entry]) => ({
            type: 'file',
            name: p.slice('inbox/'.length),
            path: p,
            sha: entry.sha,
            size: entry.contentBase64.length,
          }));
        if (list.length === 0) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(JSON.stringify(list), { status: 200 });
      }

      if (method === 'GET') {
        const file = files.get(path);
        if (!file) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            type: 'file',
            name: path.split('/').pop(),
            path,
            sha: file.sha,
            encoding: 'base64',
            content: file.contentBase64,
          }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        const existing = files.get(path);
        const sentSha = typeof body?.sha === 'string' ? body.sha : undefined;
        if (existing && sentSha !== existing.sha) {
          return new Response(JSON.stringify({ message: 'SHA conflict' }), {
            status: existing && !sentSha ? 422 : 409,
          });
        }
        const newSha = `sha-${seq++}`;
        files.set(path, { sha: newSha, contentBase64: String(body?.content ?? '') });
        return new Response(JSON.stringify({ content: { path, sha: newSha } }), {
          status: existing ? 200 : 201,
        });
      }

      if (method === 'DELETE') {
        const existing = files.get(path);
        if (!existing || body?.sha !== existing.sha) {
          return new Response(JSON.stringify({ message: 'Conflict' }), { status: 409 });
        }
        files.delete(path);
        return new Response(JSON.stringify({ commit: { sha: `del-${seq++}` } }), {
          status: 200,
        });
      }
    }

    return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
  };

  return { fetchImpl, files };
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

describe('Phase 3A full daily loop (Zero-LLM)', () => {
  it('runs synced capture -> merge -> recommend -> complete -> log-time E2E', async () => {
    const vault = createTestVault('synced');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);
    await vault.getOrCreateSettings();

    const mock = createMockGitHub();
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    // 1. Brain dumps -> /inbox/
    const cap1 = await submitBrainDump({
      rawText: 'Ship core schema tests',
      suggestedDomain: 'fun_projects',
      vault,
      client,
      isOnline: true,
      timestampMs: 1_700_000_001_000,
      nonce: 'c1',
    });
    await submitBrainDump({
      rawText: 'Build compass UI after schema tests',
      suggestedDomain: 'fun_projects',
      vault,
      client,
      isOnline: true,
      timestampMs: 1_700_000_002_000,
      nonce: 'c2',
    });
    await submitBrainDump({
      rawText: 'Stretch 15 min',
      suggestedDomain: 'health_fitness',
      vault,
      client,
      isOnline: true,
      timestampMs: 1_700_000_003_000,
      nonce: 'c3',
    });
    await submitBrainDump({
      rawText: 'Try WebGL starfield shaders someday',
      suggestedDomain: 'fun_projects',
      vault,
      client,
      isOnline: true,
      timestampMs: 1_700_000_004_000,
      nonce: 'c4',
    });

    expect(cap1.status).toBe('synced');
    expect(Array.from(mock.files.keys()).filter((k) => k.startsWith('inbox/'))).toHaveLength(
      4,
    );

    // 2. Load pending inbox & compact triage batch
    const pending = await loadPendingInboxCaptures({ vault, client, isOnline: true });
    expect(pending).toHaveLength(4);

    const t0 = '2026-12-13T10:00:00.000Z';
    const triageResult = await commitTriageBatch({
      vault,
      client,
      graph: createEmptyGraphDocument(t0),
      habits: createEmptyHabitsDocument(t0),
      items: [
        {
          captureItem: pending[0],
          decision: {
            destination: 'active_orbit',
            title: 'Ship core schema tests',
            nodeType: 'task',
            domain: 'fun_projects',
            horizon: 'task',
            qualitativePriority: 'critical',
            estimatedMinutes: 30,
            energyLevel: 'high',
            deadline: '2026-12-14T10:00:00.000Z',
            skillUnlocked: 'Schema Rigor',
          },
        },
        {
          captureItem: pending[1],
          decision: {
            destination: 'active_orbit',
            title: 'Build compass UI',
            nodeType: 'task',
            domain: 'fun_projects',
            horizon: 'task',
            qualitativePriority: 'normal',
            estimatedMinutes: 45,
            energyLevel: 'medium',
            dependencies: [{ nodeId: `node-${pending[0].capture.id}`, mode: 'sequential' }],
          },
        },
        {
          captureItem: pending[2],
          decision: {
            destination: 'habit',
            title: 'Stretch 15 min',
            domain: 'health_fitness',
            targetPerWeek: 5,
            repeatability: 'essential',
            energyLevel: 'low',
            estimatedMinutes: 15,
          },
        },
        {
          captureItem: pending[3],
          decision: {
            destination: 'idea_vault',
            title: 'WebGL starfield shaders',
            domain: 'fun_projects',
            tags: ['3d'],
          },
        },
      ],
      isOnline: true,
      now: t0,
    });

    expect(triageResult.deletedPaths).toHaveLength(4);
    expect(triageResult.failedCleanupPaths).toHaveLength(0);
    expect(Array.from(mock.files.keys()).filter((k) => k.startsWith('inbox/'))).toHaveLength(
      0,
    );
    expect(mock.files.has(GRAPH_FILE_PATH)).toBe(true);
    expect(mock.files.has(HABITS_FILE_PATH)).toBe(true);
    // Zero plaintext in remote GitHub files
    expect(JSON.stringify(Array.from(mock.files.values()))).not.toContain(
      'Ship core schema tests',
    );

    // 3. Weekday Compass recommend in both Quick-Win and Reroll modes
    const ctx = {
      availableMinutes: 60,
      energyLevel: 'high' as const,
      now: '2026-12-13T10:30:00.000Z',
    };
    const quickWinRec = recommendNextAction(triageResult.graph, triageResult.habits, ctx, {
      mode: 'quick-win',
    });
    expect(quickWinRec.mode).toBe('quick-win');
    if (quickWinRec.mode !== 'quick-win') throw new Error('Expected quick-win mode');
    expect(quickWinRec.primary?.title).toBe('Ship core schema tests');
    expect(quickWinRec.quickWin?.title).toBe('Stretch 15 min');

    // Accept primary recommendation (nudges weights)
    const afterFeedback = await recordCompassFeedbackAndPersist({
      vault,
      client,
      graph: triageResult.graph,
      habits: triageResult.habits,
      graphSha: triageResult.graphSha,
      habitsSha: triageResult.habitsSha,
      feedback: {
        action: 'accept',
        targetFeatures: quickWinRec.primary!.features,
        contrastFeatures: quickWinRec.quickWin!.features,
        now: '2026-12-13T10:31:00.000Z',
      },
      isOnline: true,
    });
    expect(afterFeedback.graph.learningStats.acceptCount).toBe(1);

    // 4. Complete primary without time first -> unlocks downstream task + skill
    const completed = await completeCompassItemAndPersist({
      vault,
      client,
      graph: afterFeedback.graph,
      habits: triageResult.habits,
      graphSha: afterFeedback.graphSha,
      habitsSha: triageResult.habitsSha,
      candidate: quickWinRec.primary!,
      completedAt: '2026-12-13T11:05:00.000Z',
      isOnline: true,
    });
    expect(completed.unlockedSkill).toBe('Schema Rigor');
    expect(completed.newlyUnlocked.map((n) => n.title)).toEqual(['Build compass UI']);

    // 5. Deferred after-the-fact time logging ("How much time did you take?")
    const afterTimeLog = await logDeferredNodeTimeAndPersist({
      vault,
      client,
      graph: completed.graph,
      habits: completed.habits,
      graphSha: completed.graphSha,
      habitsSha: completed.habitsSha,
      nodeId: quickWinRec.primary!.id,
      actualMinutes: 34,
      now: '2026-12-13T11:10:00.000Z',
      isOnline: true,
    });
    expect(
      afterTimeLog.graph.nodes.find((n) => n.id === quickWinRec.primary!.id)?.actualMinutes,
    ).toBe(34);

    // Verify encrypted remote graph decrypts cleanly with actualMinutes = 34
    const remoteGraphRaw = mock.files.get(GRAPH_FILE_PATH)!;
    const envelope = JSON.parse(
      new TextDecoder().decode(base64ToBytes(remoteGraphRaw.contentBase64)),
    );
    const decryptedGraph = await decryptJson<GraphDocument>(envelope, keyRecord.key);
    expect(
      decryptedGraph.nodes.find((n) => n.id === quickWinRec.primary!.id)?.actualMinutes,
    ).toBe(34);
  });

  it('runs the entire daily loop completely offline and syncs cleanly on reconnect', async () => {
    const vault = createTestVault('offline-e2e');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);
    await vault.getOrCreateSettings();

    // All steps run with isOnline: false and client: null
    const cap = await submitBrainDump({
      rawText: 'Offline deep work task',
      suggestedDomain: 'learning_skills',
      vault,
      client: null,
      isOnline: false,
      timestampMs: 1_700_000_100_000,
      nonce: 'off1',
    });
    expect(cap.status).toBe('queued');
    expect(await vault.countQueuedCaptures()).toBe(1);

    const pending = await loadPendingInboxCaptures({
      vault,
      client: null,
      isOnline: false,
    });
    expect(pending).toHaveLength(1);
    expect(pending[0].source).toBe('local_queue');

    const t0 = '2026-12-13T12:00:00.000Z';
    const triaged = await commitTriageBatch({
      vault,
      client: null,
      graph: createEmptyGraphDocument(t0),
      habits: createEmptyHabitsDocument(t0),
      items: [
        {
          captureItem: pending[0],
          decision: {
            destination: 'active_orbit',
            title: 'Offline deep work task',
            nodeType: 'task',
            domain: 'learning_skills',
            horizon: 'task',
            qualitativePriority: 'high',
            estimatedMinutes: 25,
            energyLevel: 'medium',
          },
        },
      ],
      isOnline: false,
      now: t0,
    });

    expect(triaged.graphDirty).toBe(true);
    expect(await vault.countQueuedCaptures()).toBe(0);

    const rec = recommendNextAction(
      triaged.graph,
      triaged.habits,
      {
        availableMinutes: 30,
        energyLevel: 'medium',
        now: '2026-12-13T12:05:00.000Z',
      },
      { mode: 'reroll' },
    );
    expect(rec.primary?.title).toBe('Offline deep work task');

    const completed = await completeCompassItemAndPersist({
      vault,
      client: null,
      graph: triaged.graph,
      habits: triaged.habits,
      candidate: rec.primary!,
      actualMinutes: 22,
      completedAt: '2026-12-13T12:30:00.000Z',
      isOnline: false,
    });
    expect(completed.graphDirty).toBe(true);

    // Reconnect and sync to GitHub
    const mock = createMockGitHub();
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    const synced = await loadOrSyncVaultData({
      vault,
      client,
      isOnline: true,
      now: '2026-12-13T12:35:00.000Z',
    });

    expect(synced.syncedFromRemote).toBe(true);
    expect(synced.graphDirty).toBe(false);
    expect(synced.graphSha).toBeTruthy();
    expect(synced.graph.nodes[0].actualMinutes).toBe(22);

    // Confirm remote HabitsDocument remains separate (not created unnecessarily here)
    expect(mock.files.has(GRAPH_FILE_PATH)).toBe(true);
    expect(mock.files.has(HABITS_FILE_PATH)).toBe(false);

    // Verify habit completion (deferred time) -> deferred habit log -> reconnect sync
    const habitCap = await submitBrainDump({
      rawText: 'Offline morning walk',
      suggestedDomain: 'health_fitness',
      vault,
      client: null,
      isOnline: false,
      timestampMs: 1_700_000_200_000,
      nonce: 'offh1',
    });
    const pendingHabit = (
      await loadPendingInboxCaptures({ vault, client: null, isOnline: false })
    ).find((p) => p.capture.id === habitCap.capture.id)!;

    const habitTriage = await commitTriageBatch({
      vault,
      client: null,
      graph: synced.graph,
      habits: synced.habits,
      graphSha: synced.graphSha,
      habitsSha: synced.habitsSha,
      items: [
        {
          captureItem: pendingHabit,
          decision: {
            destination: 'habit',
            title: 'Offline morning walk',
            domain: 'health_fitness',
            targetPerWeek: 5,
            repeatability: 'steady',
            energyLevel: 'low',
            estimatedMinutes: 20,
          },
        },
      ],
      isOnline: false,
      now: '2026-12-13T12:40:00.000Z',
    });
    expect(habitTriage.habitsDirty).toBe(true);

    const habitRec = recommendNextAction(
      habitTriage.graph,
      habitTriage.habits,
      {
        availableMinutes: 30,
        energyLevel: 'low',
        now: '2026-12-13T12:41:00.000Z',
      },
      { mode: 'reroll' },
    );
    expect(habitRec.primary?.kind).toBe('habit');

    const afterHabitDone = await completeCompassItemAndPersist({
      vault,
      client: null,
      graph: habitTriage.graph,
      habits: habitTriage.habits,
      candidate: habitRec.primary!,
      completedAt: '2026-12-13T12:55:00.000Z',
      isOnline: false,
    });
    const afterDeferredHabitTime = await logDeferredHabitTimeAndPersist({
      vault,
      client: null,
      graph: afterHabitDone.graph,
      habits: afterHabitDone.habits,
      habitId: habitRec.primary!.id,
      actualMinutes: 18,
      now: '2026-12-13T13:00:00.000Z',
      isOnline: false,
    });
    expect(afterDeferredHabitTime.habits.habits[0].actualMinutesHistory).toEqual([18]);
    expect(afterDeferredHabitTime.habitsDirty).toBe(true);

    // Reconnect pushes dirty habits to /habits.enc.json cleanly
    const reconnectedWithHabit = await loadOrSyncVaultData({
      vault,
      client,
      isOnline: true,
      now: '2026-12-13T13:05:00.000Z',
    });
    expect(reconnectedWithHabit.syncedFromRemote).toBe(true);
    expect(reconnectedWithHabit.habitsDirty).toBe(false);
    expect(mock.files.has(HABITS_FILE_PATH)).toBe(true);

    // Non-network remote error (401) returns cached local data + syncWarning instead of throwing
    const authFailClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 }),
    });
    const degraded = await loadOrSyncVaultData({
      vault,
      client: authFailClient,
      isOnline: true,
      now: '2026-12-13T13:10:00.000Z',
    });
    expect(degraded.syncedFromRemote).toBe(false);
    expect(degraded.syncWarning).toContain('401');
    expect(degraded.graph.nodes).toHaveLength(1);
    expect(degraded.habits.habits).toHaveLength(1);
  });
});
