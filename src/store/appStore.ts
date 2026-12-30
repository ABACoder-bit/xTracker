import { create } from 'zustand';
import {
  DEFAULT_GEMINI_MODEL,
  createLlmClient,
  suggestTriageWithAi,
  type AiQaAnswer,
  type AiTriageSuggestion,
} from '../ai/index.ts';
import {
  migrateGraphDocument,
  validateWipCaps,
  type EnergyLevel,
  type GraphDocument,
  type GraphNode,
  type HabitsDocument,
  type LifeDomain,
  type RecommendationFeedback,
  type ScoredCandidate,
} from '../engine/index.ts';
import {
  commitTriageBatch,
  completeCompassItemAndPersist,
  createSyncClientFromVault,
  loadOrSyncVaultData,
  loadPendingInboxCaptures,
  logDeferredHabitTimeAndPersist,
  logDeferredNodeTimeAndPersist,
  persistGraphAndHabits,
  recordCompassFeedbackAndPersist,
  resolveVaultConflict,
  submitBrainDump,
  type PendingInboxCapture,
  type SubmitBrainDumpResult,
  type TriageDecision,
  type VaultConflictDoc,
} from '../flows/index.ts';
import {
  GRAPH_FILE_PATH,
  GitHubSyncError,
  HABITS_FILE_PATH,
  type FetchLike,
} from '../sync/index.ts';
import {
  createLocalVault,
  type LocalVault,
  type PresentationMode,
} from '../vault/index.ts';

export type AppStatus = 'ready' | 'syncing';
export type VaultState = 'loading' | 'onboarding' | 'ready';
export type OnboardingMode = 'initialized' | 'unlocked';
export type WorkspaceTab =
  | 'compass'
  | 'galaxy'
  | 'capture'
  | 'merge'
  | 'rituals'
  | 'vault';

export interface PendingHabitTimeLog {
  habitId: string;
  title: string;
}

function getBrowserOnlineState(): boolean {
  return typeof globalThis.navigator?.onLine === 'boolean'
    ? globalThis.navigator.onLine
    : true;
}

function markAlreadyCompacted(
  items: PendingInboxCapture[],
  graph: GraphDocument | null,
  habits: HabitsDocument | null,
): PendingInboxCapture[] {
  if (!graph && !habits) return items;
  const compactedIds = new Set<string>();
  for (const n of graph?.nodes ?? []) {
    if (n.id.startsWith('node-')) compactedIds.add(n.id.slice('node-'.length));
  }
  for (const idea of graph?.ideaVault ?? []) {
    if (idea.id.startsWith('idea-')) compactedIds.add(idea.id.slice('idea-'.length));
  }
  for (const habit of habits?.habits ?? []) {
    if (habit.id.startsWith('habit-')) compactedIds.add(habit.id.slice('habit-'.length));
  }

  return items.map((item) =>
    compactedIds.has(item.capture.id) ? { ...item, alreadyCompacted: true } : item,
  );
}

let storeMutationChain: Promise<unknown> = Promise.resolve();

function detectConflictDocs(
  err: unknown,
  existing: VaultConflictDoc[],
): VaultConflictDoc[] {
  if (!(err instanceof GitHubSyncError) || err.code !== 'CONFLICT') {
    return existing;
  }
  const doc: VaultConflictDoc =
    err.path === HABITS_FILE_PATH
      ? 'habits'
      : err.path === GRAPH_FILE_PATH
        ? 'graph'
        : 'graph';
  return existing.includes(doc) ? existing : [...existing, doc];
}

function enqueueStoreMutation<T>(task: () => Promise<T>): Promise<T> {
  const next = storeMutationChain.then(task, task);
  storeMutationChain = next.catch(() => undefined);
  return next;
}

interface AppState {
  appName: string;
  status: AppStatus;
  vaultState: VaultState;
  repoLabel: string | null;
  deviceId: string | null;
  queuedCount: number;
  onboardingMode: OnboardingMode | null;
  hasLlmApiKey: boolean;
  vaultError: string | null;
  activeTab: WorkspaceTab;
  graph: GraphDocument | null;
  habits: HabitsDocument | null;
  graphSha?: string;
  habitsSha?: string;
  graphDirty: boolean;
  habitsDirty: boolean;
  syncConflictDocs: VaultConflictDoc[];
  presentationMode: PresentationMode;
  pendingInbox: PendingInboxCapture[];
  syncError: string | null;
  lastSyncedAt: string | null;
  compassMinutesInput: string;
  compassEnergy: EnergyLevel;
  compassMoodTagsInput: string;
  compassExcludedIds: string[];
  compassRerollsUsed: number;
  compassAcceptedId: string | null;
  pendingHabitTimeLogs: PendingHabitTimeLog[];
  galaxyFocusNodeId: string | null;
  setStatus: (status: AppStatus) => void;
  setActiveTab: (tab: WorkspaceTab) => void;
  setGalaxyFocusNodeId: (nodeId: string | null) => void;
  focusNodeInGalaxy: (nodeId: string) => void;
  setPresentationMode: (mode: PresentationMode, vault?: LocalVault) => Promise<void>;
  setCompassMinutesInput: (value: string) => void;
  setCompassEnergy: (energy: EnergyLevel) => void;
  setCompassMoodTagsInput: (value: string) => void;
  setCompassAcceptedId: (id: string | null) => void;
  excludeCompassCandidate: (id: string, isReroll: boolean) => void;
  resetCompassSkips: () => void;
  hydrateFromVault: (vault?: LocalVault) => Promise<void>;
  markOnboarded: (info: {
    repoLabel: string;
    deviceId: string;
    mode: OnboardingMode;
    queuedCount?: number;
    hasLlmApiKey?: boolean;
  }) => void;
  updateLlmApiKey: (apiKey: string, vault?: LocalVault) => Promise<void>;
  requestAiTriageSuggestion: (options: {
    captureItem: PendingInboxCapture;
    qaAnswers?: AiQaAnswer[];
    vault?: LocalVault;
    fetchImpl?: FetchLike;
  }) => Promise<AiTriageSuggestion>;
  resetDeviceVault: (vault?: LocalVault) => Promise<void>;
  syncWorkspace: (options?: {
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<void>;
  resolveSyncConflict: (options: {
    strategy: 'keep_remote' | 'keep_local';
    vault?: LocalVault;
    fetchImpl?: FetchLike;
  }) => Promise<void>;
  submitQuickCapture: (options: {
    rawText: string;
    suggestedDomain?: LifeDomain;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<SubmitBrainDumpResult>;
  refreshPendingInbox: (options?: {
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<PendingInboxCapture[]>;
  commitSingleTriage: (options: {
    captureItem: PendingInboxCapture;
    decision: TriageDecision;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<void>;
  submitCompassFeedback: (options: {
    feedback: RecommendationFeedback;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<void>;
  completeCompassCandidate: (options: {
    candidate: ScoredCandidate;
    actualMinutes?: number;
    completedAt?: string;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<{ newlyUnlocked: GraphNode[]; unlockedSkill?: string }>;
  logDeferredNodeTime: (options: {
    nodeId: string;
    actualMinutes: number;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<void>;
  logDeferredHabitTime: (options: {
    habitId: string;
    actualMinutes: number;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<void>;
  mutateGraphAndPersist: (options: {
    updater: (graph: GraphDocument, now: string) => GraphDocument;
    vault?: LocalVault;
    isOnline?: boolean;
    fetchImpl?: FetchLike;
  }) => Promise<GraphDocument>;
}

type SetAppState = (update: (state: AppState) => Partial<AppState>) => void;

/**
 * After GitHub rejects a save, `persistGraphAndHabits` has already cached the change
 * locally as dirty. Reload that cache so the screen matches it and later edits build on it.
 */
async function recoverFromFailedSave(
  err: unknown,
  vault: LocalVault,
  set: SetAppState,
  fallback: string,
): Promise<unknown> {
  const reason = err instanceof Error ? err.message : fallback;
  if (!(err instanceof GitHubSyncError)) {
    set(() => ({ syncError: reason }));
    return err;
  }

  const local = await loadOrSyncVaultData({ vault, client: null, isOnline: false });
  const message = `Saved on this device, but not on GitHub yet: ${reason}`;
  set((s) => ({
    graph: local.graph,
    habits: local.habits,
    graphSha: local.graphSha,
    habitsSha: local.habitsSha,
    graphDirty: local.graphDirty,
    habitsDirty: local.habitsDirty,
    pendingInbox: markAlreadyCompacted(s.pendingInbox, local.graph, local.habits),
    syncError: message,
    syncConflictDocs: detectConflictDocs(err, s.syncConflictDocs),
  }));
  return new Error(message, { cause: err });
}

export const defaultLocalVault = createLocalVault();

export const useAppStore = create<AppState>((set, get) => ({
  appName: 'xTracker',
  status: 'ready',
  vaultState: 'loading',
  repoLabel: null,
  deviceId: null,
  queuedCount: 0,
  onboardingMode: null,
  hasLlmApiKey: false,
  vaultError: null,
  activeTab: 'compass',
  graph: null,
  habits: null,
  graphSha: undefined,
  habitsSha: undefined,
  graphDirty: false,
  habitsDirty: false,
  syncConflictDocs: [],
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

  setStatus: (status) => set({ status }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setGalaxyFocusNodeId: (galaxyFocusNodeId) => set({ galaxyFocusNodeId }),
  focusNodeInGalaxy: (nodeId) =>
    set({ galaxyFocusNodeId: nodeId, activeTab: 'galaxy' }),
  setCompassMinutesInput: (compassMinutesInput) => set({ compassMinutesInput }),
  setCompassEnergy: (compassEnergy) => set({ compassEnergy }),
  setCompassMoodTagsInput: (compassMoodTagsInput) => set({ compassMoodTagsInput }),
  setCompassAcceptedId: (compassAcceptedId) => set({ compassAcceptedId }),
  excludeCompassCandidate: (id, isReroll) =>
    set((state) => ({
      compassExcludedIds: state.compassExcludedIds.includes(id)
        ? state.compassExcludedIds
        : [...state.compassExcludedIds, id],
      compassRerollsUsed: isReroll
        ? state.compassRerollsUsed + 1
        : state.compassRerollsUsed,
      compassAcceptedId: null,
    })),
  resetCompassSkips: () =>
    set({
      compassExcludedIds: [],
      compassRerollsUsed: 0,
      compassAcceptedId: null,
    }),

  setPresentationMode: async (presentationMode, vault = defaultLocalVault) => {
    set({ presentationMode });
    const current = await vault.getOrCreateSettings();
    await vault.saveSettings({
      ...current,
      presentationMode,
      updatedAt: new Date().toISOString(),
    });
  },

  hydrateFromVault: async (vault = defaultLocalVault) => {
    set({ vaultState: 'loading', vaultError: null });
    try {
      const [keyRecord, credentials, settings, queuedCount] = await Promise.all([
        vault.getVaultKey(),
        vault.getCredentials(),
        vault.getSettings(),
        vault.countQueuedCaptures(),
      ]);

      const presentationMode = settings?.presentationMode ?? 'reroll';

      if (keyRecord && credentials) {
        set({
          vaultState: 'ready',
          repoLabel: `${credentials.repoOwner}/${credentials.repoName}`,
          deviceId: settings?.deviceId ?? null,
          queuedCount,
          hasLlmApiKey: Boolean(credentials.llmApiKey?.trim()),
          presentationMode,
          vaultError: null,
        });
      } else {
        set({
          vaultState: 'onboarding',
          repoLabel: null,
          deviceId: settings?.deviceId ?? null,
          queuedCount,
          onboardingMode: null,
          hasLlmApiKey: false,
          presentationMode,
          vaultError: null,
        });
      }
    } catch (err) {
      set({
        vaultState: 'onboarding',
        vaultError:
          err instanceof Error ? err.message : 'Unable to read local vault storage.',
      });
    }
  },

  markOnboarded: (info) =>
    set({
      vaultState: 'ready',
      repoLabel: info.repoLabel,
      deviceId: info.deviceId,
      onboardingMode: info.mode,
      queuedCount: info.queuedCount ?? 0,
      hasLlmApiKey: info.hasLlmApiKey ?? false,
      vaultError: null,
    }),

  updateLlmApiKey: (apiKey, vault = defaultLocalVault) =>
    enqueueStoreMutation(async () => {
      const creds = await vault.getCredentials();
      if (!creds) {
        throw new Error('Connect your device vault before configuring an LLM API key.');
      }
      const trimmed = apiKey.trim();
      const nextCreds = {
        repoOwner: creds.repoOwner,
        repoName: creds.repoName,
        branch: creds.branch,
        pat: creds.pat,
        updatedAt: new Date().toISOString(),
        ...(trimmed ? { llmApiKey: trimmed } : {}),
      };
      await vault.saveCredentials(nextCreds);
      set({ hasLlmApiKey: Boolean(trimmed) });
    }),

  requestAiTriageSuggestion: async (options) => {
    const vault = options.vault ?? defaultLocalVault;
    const state = get();
    if (!state.graph || !state.habits) {
      throw new Error('Workspace is not loaded yet.');
    }
    const creds = await vault.getCredentials();
    const apiKey = creds?.llmApiKey?.trim();
    if (!apiKey) {
      throw new Error('No BYOK Gemini API key is configured on this device.');
    }

    const client = createLlmClient({
      provider: 'gemini',
      apiKey,
      model: DEFAULT_GEMINI_MODEL,
      fetchImpl: options.fetchImpl,
    });

    return suggestTriageWithAi({
      client,
      capture: options.captureItem.capture,
      graph: state.graph,
      habits: state.habits,
      presentationMode: state.presentationMode,
      qaAnswers: options.qaAnswers,
    });
  },

  resetDeviceVault: (vault = defaultLocalVault) =>
    enqueueStoreMutation(async () => {
      await vault.clearAll();
      set({
        vaultState: 'onboarding',
        repoLabel: null,
        deviceId: null,
        queuedCount: 0,
        onboardingMode: null,
        hasLlmApiKey: false,
        vaultError: null,
        activeTab: 'compass',
        graph: null,
        habits: null,
        graphSha: undefined,
        habitsSha: undefined,
        graphDirty: false,
        habitsDirty: false,
        syncConflictDocs: [],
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
    }),

  syncWorkspace: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options?.vault ?? defaultLocalVault;
      const isOnline = options?.isOnline ?? getBrowserOnlineState();
      set({ status: 'syncing', syncError: null });

      try {
        const client = await createSyncClientFromVault(vault, options?.fetchImpl);
        const data = await loadOrSyncVaultData({ vault, client, isOnline });

        let pendingInbox = get().pendingInbox;
        let inboxWarning: string | undefined;
        try {
          const loaded = await loadPendingInboxCaptures({ vault, client, isOnline });
          pendingInbox = markAlreadyCompacted(loaded, data.graph, data.habits);
        } catch (inboxErr) {
          inboxWarning =
            inboxErr instanceof Error
              ? inboxErr.message
              : 'Unable to refresh remote inbox.';
        }

        set({
          graph: data.graph,
          habits: data.habits,
          graphSha: data.graphSha,
          habitsSha: data.habitsSha,
          graphDirty: data.graphDirty,
          habitsDirty: data.habitsDirty,
          syncConflictDocs: data.conflictDocs,
          queuedCount: data.queuedCapturesCount,
          pendingInbox,
          lastSyncedAt: data.syncedFromRemote
            ? new Date().toISOString()
            : get().lastSyncedAt,
          syncError: data.syncWarning ?? inboxWarning ?? null,
        });
      } catch (err) {
        set({
          syncError:
            err instanceof Error ? err.message : 'Failed to sync vault workspace.',
        });
      } finally {
        set({ status: 'ready' });
      }
    }),

  resolveSyncConflict: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        if (!client) {
          throw new Error('Connect your device vault before resolving sync conflicts.');
        }

        const currentConflicts = get().syncConflictDocs;
        const data = await resolveVaultConflict({
          vault,
          client,
          strategy: options.strategy,
          docs: currentConflicts.length > 0 ? currentConflicts : ['graph', 'habits'],
        });

        let pendingInbox = get().pendingInbox;
        let inboxWarning: string | undefined;
        try {
          const loaded = await loadPendingInboxCaptures({ vault, client, isOnline: true });
          pendingInbox = markAlreadyCompacted(loaded, data.graph, data.habits);
        } catch (inboxErr) {
          inboxWarning =
            inboxErr instanceof Error
              ? inboxErr.message
              : 'Unable to refresh remote inbox.';
        }

        set({
          graph: data.graph,
          habits: data.habits,
          graphSha: data.graphSha,
          habitsSha: data.habitsSha,
          graphDirty: data.graphDirty,
          habitsDirty: data.habitsDirty,
          syncConflictDocs: data.conflictDocs,
          queuedCount: data.queuedCapturesCount,
          pendingInbox,
          lastSyncedAt: data.syncedFromRemote
            ? new Date().toISOString()
            : get().lastSyncedAt,
          syncError: data.syncWarning ?? inboxWarning ?? null,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to resolve sync conflict.';
        set((s) => ({
          syncError: msg,
          syncConflictDocs: detectConflictDocs(err, s.syncConflictDocs),
        }));
        throw err;
      } finally {
        set({ status: 'ready' });
      }
    }),

  submitQuickCapture: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      set({ status: 'syncing', syncError: null });

      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const result = await submitBrainDump({
          rawText: options.rawText,
          suggestedDomain: options.suggestedDomain,
          vault,
          client,
          isOnline,
        });
        const queuedCount = await vault.countQueuedCaptures();

        try {
          const refreshed = await loadPendingInboxCaptures({ vault, client, isOnline });
          set({
            queuedCount,
            pendingInbox: markAlreadyCompacted(refreshed, get().graph, get().habits),
          });
        } catch (refreshErr) {
          set({
            queuedCount,
            syncError:
              refreshErr instanceof Error
                ? `Capture saved, but inbox refresh failed: ${refreshErr.message}`
                : 'Capture saved, but inbox refresh failed.',
          });
        }

        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to save capture.';
        set({ syncError: msg });
        throw err;
      } finally {
        set({ status: 'ready' });
      }
    }),

  refreshPendingInbox: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options?.vault ?? defaultLocalVault;
      const isOnline = options?.isOnline ?? getBrowserOnlineState();
      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options?.fetchImpl);
        const loaded = await loadPendingInboxCaptures({ vault, client, isOnline });
        const pendingInbox = markAlreadyCompacted(loaded, get().graph, get().habits);
        const queuedCount = await vault.countQueuedCaptures();
        set({ pendingInbox, queuedCount });
        return pendingInbox;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to load inbox captures.';
        set({ syncError: msg });
        throw err;
      } finally {
        set({ status: 'ready' });
      }
    }),

  commitSingleTriage: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      const state = get();
      if (!state.graph || !state.habits) {
        throw new Error('Workspace is not loaded yet.');
      }

      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const result = await commitTriageBatch({
          vault,
          client,
          graph: state.graph,
          habits: state.habits,
          graphSha: state.graphSha,
          habitsSha: state.habitsSha,
          items: [{ captureItem: options.captureItem, decision: options.decision }],
          isOnline,
        });

        const failedSet = new Set(result.failedCleanupPaths);
        const pendingInbox = state.pendingInbox.flatMap((item) => {
          if (item.path !== options.captureItem.path) return [item];
          if (failedSet.has(item.path)) {
            return [{ ...item, alreadyCompacted: true }];
          }
          return [];
        });
        const queuedCount = await vault.countQueuedCaptures();

        set({
          graph: result.graph,
          habits: result.habits,
          graphSha: result.graphSha,
          habitsSha: result.habitsSha,
          graphDirty: result.graphDirty,
          habitsDirty: result.habitsDirty,
          pendingInbox,
          queuedCount,
          syncError:
            result.failedCleanupPaths.length > 0
              ? 'Compacted into vault, but remote /inbox/ cleanup failed or is pending online sync.'
              : null,
        });
      } catch (err) {
        throw await recoverFromFailedSave(err, vault, set, 'Failed to commit triage.');
      } finally {
        set({ status: 'ready' });
      }
    }),

  submitCompassFeedback: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      const state = get();
      if (!state.graph || !state.habits) {
        throw new Error('Workspace is not loaded yet.');
      }

      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const res = await recordCompassFeedbackAndPersist({
          vault,
          client,
          graph: state.graph,
          habits: state.habits,
          graphSha: state.graphSha,
          habitsSha: state.habitsSha,
          feedback: options.feedback,
          isOnline,
        });
        set({
          graph: res.graph,
          graphSha: res.graphSha,
          graphDirty: res.graphDirty,
        });
      } catch (err) {
        throw await recoverFromFailedSave(err, vault, set, 'Failed to record feedback.');
      } finally {
        set({ status: 'ready' });
      }
    }),

  completeCompassCandidate: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      const state = get();
      if (!state.graph || !state.habits) {
        throw new Error('Workspace is not loaded yet.');
      }

      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const res = await completeCompassItemAndPersist({
          vault,
          client,
          graph: state.graph,
          habits: state.habits,
          graphSha: state.graphSha,
          habitsSha: state.habitsSha,
          candidate: options.candidate,
          actualMinutes: options.actualMinutes,
          completedAt: options.completedAt ?? new Date().toISOString(),
          isOnline,
        });

        const nextPendingHabits =
          options.candidate.kind === 'habit' && options.actualMinutes === undefined
            ? [
                ...state.pendingHabitTimeLogs.filter(
                  (h) => h.habitId !== options.candidate.id,
                ),
                { habitId: options.candidate.id, title: options.candidate.title },
              ]
            : state.pendingHabitTimeLogs.filter(
                (h) => h.habitId !== options.candidate.id,
              );

        set({
          graph: res.graph,
          habits: res.habits,
          graphSha: res.graphSha,
          habitsSha: res.habitsSha,
          graphDirty: res.graphDirty,
          habitsDirty: res.habitsDirty,
          compassAcceptedId: null,
          pendingHabitTimeLogs: nextPendingHabits,
        });
        return {
          newlyUnlocked: res.newlyUnlocked,
          unlockedSkill: res.unlockedSkill,
        };
      } catch (err) {
        throw await recoverFromFailedSave(err, vault, set, 'Failed to complete item.');
      } finally {
        set({ status: 'ready' });
      }
    }),

  logDeferredNodeTime: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      const state = get();
      if (!state.graph || !state.habits) {
        throw new Error('Workspace is not loaded yet.');
      }

      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const res = await logDeferredNodeTimeAndPersist({
          vault,
          client,
          graph: state.graph,
          habits: state.habits,
          graphSha: state.graphSha,
          habitsSha: state.habitsSha,
          nodeId: options.nodeId,
          actualMinutes: options.actualMinutes,
          now: new Date().toISOString(),
          isOnline,
        });
        set({
          graph: res.graph,
          graphSha: res.graphSha,
          graphDirty: res.graphDirty,
        });
      } catch (err) {
        throw await recoverFromFailedSave(err, vault, set, 'Failed to log time.');
      } finally {
        set({ status: 'ready' });
      }
    }),

  logDeferredHabitTime: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      const state = get();
      if (!state.graph || !state.habits) {
        throw new Error('Workspace is not loaded yet.');
      }

      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const res = await logDeferredHabitTimeAndPersist({
          vault,
          client,
          graph: state.graph,
          habits: state.habits,
          graphSha: state.graphSha,
          habitsSha: state.habitsSha,
          habitId: options.habitId,
          actualMinutes: options.actualMinutes,
          now: new Date().toISOString(),
          isOnline,
        });
        set({
          habits: res.habits,
          habitsSha: res.habitsSha,
          habitsDirty: res.habitsDirty,
          pendingHabitTimeLogs: state.pendingHabitTimeLogs.filter(
            (h) => h.habitId !== options.habitId,
          ),
        });
      } catch (err) {
        throw await recoverFromFailedSave(err, vault, set, 'Failed to log habit time.');
      } finally {
        set({ status: 'ready' });
      }
    }),

  mutateGraphAndPersist: (options) =>
    enqueueStoreMutation(async () => {
      const vault = options.vault ?? defaultLocalVault;
      const isOnline = options.isOnline ?? getBrowserOnlineState();
      const state = get();
      if (!state.graph || !state.habits) {
        throw new Error('Workspace is not loaded yet.');
      }

      const now = new Date().toISOString();
      const candidateGraph = options.updater(state.graph, now);
      const validatedGraph = migrateGraphDocument(candidateGraph, now);
      const wipViolations = validateWipCaps(validatedGraph);
      if (wipViolations.length > 0) {
        const v = wipViolations[0];
        throw new Error(
          `WIP cap (${v.cap}) exceeded in ${v.domain}; hibernate an active initiative first.`,
        );
      }

      set({ status: 'syncing', syncError: null });
      try {
        const client = await createSyncClientFromVault(vault, options.fetchImpl);
        const persisted = await persistGraphAndHabits({
          vault,
          client,
          graph: validatedGraph,
          habits: state.habits,
          graphSha: state.graphSha,
          habitsSha: state.habitsSha,
          isOnline,
          saveGraph: true,
          saveHabits: false,
          now,
        });
        set({
          graph: validatedGraph,
          graphSha: persisted.graphSha,
          graphDirty: persisted.graphDirty,
        });
        return validatedGraph;
      } catch (err) {
        throw await recoverFromFailedSave(err, vault, set, 'Failed to update encrypted graph.');
      } finally {
        set({ status: 'ready' });
      }
    }),
}));
