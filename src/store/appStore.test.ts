import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyGraphDocument, createEmptyHabitsDocument } from '../engine/index.ts';
import type { FetchLike } from '../sync/index.ts';
import {
  LocalVault,
  buildInboxPath,
  bytesToBase64,
  createLocalVault,
  deleteLocalVaultDatabase,
  encryptJson,
  initializeVaultKey,
} from '../vault/index.ts';
import { useAppStore } from './appStore.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const DUMMY_PAT = 'github_pat_dummy_test_value';

const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function createTestVault(suffix: string): LocalVault {
  const dbName = `xtracker-store-test-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const vault = createLocalVault(dbName);
  createdDatabases.push(dbName);
  openedVaults.push(vault);
  return vault;
}

afterEach(async () => {
  useAppStore.setState({
    appName: 'xTracker',
    status: 'ready',
    vaultState: 'loading',
    repoLabel: null,
    deviceId: null,
    queuedCount: 0,
    onboardingMode: null,
    vaultError: null,
    hasLlmApiKey: false,
    activeTab: 'compass',
    graph: null,
    habits: null,
    graphSha: undefined,
    habitsSha: undefined,
    graphDirty: false,
    habitsDirty: false,
    presentationMode: 'reroll',
    pendingInbox: [],
    syncError: null,
    lastSyncedAt: null,
    compassMinutesInput: '45',
    compassEnergy: 'medium',
    compassMoodTagsInput: '',
    compassExcludedIds: [],
    compassRerollsUsed: 0,
    compassAcceptedId: null,
    pendingHabitTimeLogs: [],
    galaxyFocusNodeId: null,
  });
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

describe('useAppStore vault lifecycle', () => {
  it('hydrates to onboarding when vault is empty while preserving queuedCount', async () => {
    const vault = createTestVault('onboarding');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ raw: 'queued' }, record.key, record.kdf);
    await vault.enqueueCapture({
      id: 'q-1',
      path: buildInboxPath('dev-1', 1_700_000_000_000),
      envelope,
      createdAt: '2026-12-13T00:00:00.000Z',
    });

    await useAppStore.getState().hydrateFromVault(vault);

    const state = useAppStore.getState();
    expect(state.vaultState).toBe('onboarding');
    expect(state.repoLabel).toBeNull();
    expect(state.queuedCount).toBe(1);
    expect(state.vaultError).toBeNull();
  });

  it('hydrates to ready when key and credentials exist, and resets cleanly', async () => {
    const vault = createTestVault('ready');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(record);
    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    const settings = await vault.getOrCreateSettings();

    await useAppStore.getState().hydrateFromVault(vault);
    expect(useAppStore.getState().vaultState).toBe('ready');
    expect(useAppStore.getState().repoLabel).toBe('example-owner/xTracker_Data');
    expect(useAppStore.getState().deviceId).toBe(settings.deviceId);

    await useAppStore.getState().resetDeviceVault(vault);
    expect(useAppStore.getState().vaultState).toBe('onboarding');
    expect(useAppStore.getState().repoLabel).toBeNull();
    expect(await vault.getVaultKey()).toBeNull();
    expect(await vault.getCredentials()).toBeNull();
  });

  it('surfaces vaultError and falls back to onboarding when vault read fails', async () => {
    const brokenVault = {
      getVaultKey: async () => {
        throw new Error('IndexedDB blocked');
      },
      getCredentials: async () => null,
      getSettings: async () => null,
      countQueuedCaptures: async () => 0,
    } as unknown as LocalVault;

    await useAppStore.getState().hydrateFromVault(brokenVault);

    const state = useAppStore.getState();
    expect(state.vaultState).toBe('onboarding');
    expect(state.vaultError).toBe('IndexedDB blocked');
  });

  it('updates ready state via markOnboarded preserving queuedCount', () => {
    useAppStore.getState().markOnboarded({
      repoLabel: 'example-owner/xTracker_Data',
      deviceId: 'dev-12345678',
      mode: 'unlocked',
      queuedCount: 3,
    });

    const state = useAppStore.getState();
    expect(state.vaultState).toBe('ready');
    expect(state.onboardingMode).toBe('unlocked');
    expect(state.queuedCount).toBe(3);
  });

  it('syncWorkspace preserves cached graph/habits on 401 and submitQuickCapture succeeds even if inbox refresh fails', async () => {
    const vault = createTestVault('resilient-sync');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(record);
    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    const now = '2026-12-13T10:00:00.000Z';
    const graphEnv = await encryptJson(createEmptyGraphDocument(now), record.key, record.kdf);
    const habitsEnv = await encryptJson(createEmptyHabitsDocument(now), record.key, record.kdf);
    await vault.saveCachedDoc({ kind: 'graph', envelope: graphEnv, dirty: false, updatedAt: now });
    await vault.saveCachedDoc({ kind: 'habits', envelope: habitsEnv, dirty: false, updatedAt: now });

    const authFailFetch: FetchLike = async () =>
      new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });

    await useAppStore.getState().syncWorkspace({ vault, isOnline: true, fetchImpl: authFailFetch });
    expect(useAppStore.getState().graph).not.toBeNull();
    expect(useAppStore.getState().habits).not.toBeNull();
    expect(useAppStore.getState().syncError).toContain('401');

    // submitQuickCapture succeeds when POST/PUT succeeds even if subsequent listInboxFiles returns 429
    const captureFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PUT') {
        const path = decodeURIComponent(url.split('/contents/')[1]);
        return new Response(JSON.stringify({ content: { path, sha: 'sha-cap' } }), {
          status: 201,
        });
      }
      return new Response(JSON.stringify({ message: 'Rate limited' }), { status: 429 });
    };

    const res = await useAppStore.getState().submitQuickCapture({
      rawText: 'Capture succeeds despite refresh error',
      vault,
      isOnline: true,
      fetchImpl: captureFetch,
    });
    expect(res.status).toBe('synced');
    expect(useAppStore.getState().syncError).toContain('Capture saved');
  });

  it('commitSingleTriage keeps failedCleanupPaths marked alreadyCompacted and supports deferred habit time logs', async () => {
    const vault = createTestVault('compact-and-habit');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(record);
    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      updatedAt: '2026-12-13T00:00:00.000Z',
    });

    const now = '2026-12-13T10:00:00.000Z';
    useAppStore.setState({
      graph: createEmptyGraphDocument(now),
      habits: createEmptyHabitsDocument(now),
      pendingInbox: [
        {
          source: 'remote',
          path: 'inbox/1700000000000-dev-1-h.enc.json',
          sha: 'sha-h',
          capture: {
            schemaVersion: 1,
            id: 'cap-h1',
            rawText: 'Morning stretch',
            capturedAt: now,
            deviceId: 'dev-1',
          },
        },
      ],
    });

    const habitEnv = await encryptJson(createEmptyHabitsDocument(now), record.key, record.kdf);
    void bytesToBase64(new TextEncoder().encode(JSON.stringify(habitEnv)));

    // Compact offline -> remote inbox delete cannot run -> marked alreadyCompacted
    await useAppStore.getState().commitSingleTriage({
      captureItem: useAppStore.getState().pendingInbox[0],
      decision: {
        destination: 'habit',
        title: 'Morning stretch',
        domain: 'health_fitness',
        targetPerWeek: 5,
        repeatability: 'steady',
        energyLevel: 'low',
        estimatedMinutes: 15,
      },
      vault,
      isOnline: false,
    });

    expect(useAppStore.getState().pendingInbox).toHaveLength(1);
    expect(useAppStore.getState().pendingInbox[0].alreadyCompacted).toBe(true);

    // Complete habit with "Log Time Later" -> creates pendingHabitTimeLogs -> logDeferredHabitTime clears it
    const habit = useAppStore.getState().habits!.habits[0];
    await useAppStore.getState().completeCompassCandidate({
      candidate: {
        id: habit.id,
        kind: 'habit',
        title: habit.title,
        domain: habit.domain,
        estimatedMinutes: habit.estimatedMinutes,
        energyLevel: habit.energyLevel,
        score: 0.8,
        features: {
          urgency: 0.8,
          moodEnergyFit: 1,
          graphUnlockValue: 0.2,
          activeCycle: 0.5,
          staleness: 0.1,
        },
        reason: 'Test',
        habit,
      },
      vault,
      isOnline: false,
    });

    expect(useAppStore.getState().pendingHabitTimeLogs).toEqual([
      { habitId: habit.id, title: 'Morning stretch' },
    ]);

    await useAppStore.getState().logDeferredHabitTime({
      habitId: habit.id,
      actualMinutes: 12,
      vault,
      isOnline: false,
    });

    expect(useAppStore.getState().pendingHabitTimeLogs).toEqual([]);
    expect(useAppStore.getState().habits!.habits[0].actualMinutesHistory).toEqual([12]);
  });

  it('manages BYOK LLM API key in LocalVault without exposing it in Zustand state and runs requestAiTriageSuggestion', async () => {
    const vault = createTestVault('byok-gemini');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(record);
    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      updatedAt: '2026-12-13T00:00:00.000Z',
    });

    const now = '2026-12-13T10:00:00.000Z';
    const captureItem = {
      source: 'local_queue' as const,
      queueId: 'q-ai-1',
      path: 'inbox/1700000000000-dev-1-ai.enc.json',
      capture: {
        schemaVersion: 1,
        id: 'cap-ai-1',
        rawText: 'Prepare system design notes',
        capturedAt: now,
        deviceId: 'dev-1',
      },
    };
    useAppStore.setState({
      graph: createEmptyGraphDocument(now),
      habits: createEmptyHabitsDocument(now),
      hasLlmApiKey: false,
    });

    await expect(
      useAppStore.getState().requestAiTriageSuggestion({ captureItem, vault }),
    ).rejects.toThrow(/No BYOK Gemini API key/i);

    const dummyKey = 'dummy-gemini-key-not-real';
    await useAppStore.getState().updateLlmApiKey(dummyKey, vault);
    expect(useAppStore.getState().hasLlmApiKey).toBe(true);
    expect(JSON.stringify(useAppStore.getState())).not.toContain(dummyKey);
    expect((await vault.getCredentials())?.llmApiKey).toBe(dummyKey);

    const suggestion = await useAppStore.getState().requestAiTriageSuggestion({
      captureItem,
      vault,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        decision: {
                          destination: 'active_orbit',
                          title: 'Prepare system design notes',
                          nodeType: 'task',
                          domain: 'work_career',
                          horizon: 'task',
                          qualitativePriority: 'high',
                          estimatedMinutes: 30,
                          energyLevel: 'medium',
                        },
                        confidence: 'high',
                        rationale: 'Clear career prep task.',
                        clarifyingQuestions: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });

    expect(suggestion.decision.destination).toBe('active_orbit');

    await useAppStore.getState().updateLlmApiKey('', vault);
    expect(useAppStore.getState().hasLlmApiKey).toBe(false);
    expect((await vault.getCredentials())?.llmApiKey).toBeUndefined();

    // Verify hydrateFromVault detects saved llmApiKey and resetDeviceVault clears hasLlmApiKey
    await useAppStore.getState().updateLlmApiKey(dummyKey, vault);
    useAppStore.setState({ hasLlmApiKey: false });
    await useAppStore.getState().hydrateFromVault(vault);
    expect(useAppStore.getState().hasLlmApiKey).toBe(true);

    await useAppStore.getState().resetDeviceVault(vault);
    expect(useAppStore.getState().hasLlmApiKey).toBe(false);
    await expect(useAppStore.getState().updateLlmApiKey(dummyKey, vault)).rejects.toThrow(
      /Connect your device vault/i,
    );
    await expect(
      useAppStore.getState().requestAiTriageSuggestion({ captureItem, vault }),
    ).rejects.toThrow(/Workspace is not loaded/i);
  });

  it('supports focusNodeInGalaxy and encrypted mutateGraphAndPersist (offline & synced)', async () => {
    const vault = createTestVault('galaxy-ritual-store');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(record);
    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      updatedAt: '2026-12-13T00:00:00.000Z',
    });

    const now = '2026-12-13T10:00:00.000Z';
    useAppStore.setState({
      graph: createEmptyGraphDocument(now),
      habits: createEmptyHabitsDocument(now),
    });

    useAppStore.getState().focusNodeInGalaxy('node-focus-1');
    expect(useAppStore.getState().activeTab).toBe('galaxy');
    expect(useAppStore.getState().galaxyFocusNodeId).toBe('node-focus-1');

    // Offline mutation marks graphDirty and caches encrypted envelope
    await useAppStore.getState().mutateGraphAndPersist({
      vault,
      isOnline: false,
      updater: (g, ts) => ({
        ...g,
        updatedAt: ts,
        cycles: [
          {
            id: 'c-1',
            quarterLabel: '2027-Q1',
            indexInQuarter: 1,
            title: 'Cycle 1',
            startDate: '2027-01-04T00:00:00.000Z',
            endDate: '2027-01-24T23:59:59.999Z',
            status: 'active',
            goalIds: [],
          },
        ],
      }),
    });

    expect(useAppStore.getState().graphDirty).toBe(true);
    expect(useAppStore.getState().graph?.cycles).toHaveLength(1);
    expect((await vault.getCachedDoc('graph'))?.dirty).toBe(true);

    // Online mutation writes to GitHub and clears graphDirty
    await useAppStore.getState().mutateGraphAndPersist({
      vault,
      isOnline: true,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ content: { path: 'graph.enc.json', sha: 'sha-ritual-1' } }),
          { status: 201 },
        ),
      updater: (g, ts) => ({ ...g, updatedAt: ts }),
    });

    expect(useAppStore.getState().graphDirty).toBe(false);
    expect(useAppStore.getState().graphSha).toBe('sha-ritual-1');

    // Rejects WIP cap violation before persisting or setting global syncError
    await expect(
      useAppStore.getState().mutateGraphAndPersist({
        vault,
        isOnline: false,
        updater: (g, ts) => ({
          ...g,
          updatedAt: ts,
          wipConfig: { defaultCap: 1, domainOverrides: {} },
          nodes: [
            {
              id: 'i1',
              title: 'I1',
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
              createdAt: ts,
              updatedAt: ts,
              lastTouchedAt: ts,
            },
            {
              id: 'i2',
              title: 'I2',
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
              createdAt: ts,
              updatedAt: ts,
              lastTouchedAt: ts,
            },
          ],
        }),
      }),
    ).rejects.toThrow(/WIP cap/i);
    expect(useAppStore.getState().syncError).toBeNull();
  });
});
