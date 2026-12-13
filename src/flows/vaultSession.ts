import {
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  migrateGraphDocument,
  migrateHabitsDocument,
  type GraphDocument,
  type HabitsDocument,
} from '../engine/index.ts';
import {
  GRAPH_FILE_PATH,
  GitHubSyncClient,
  GitHubSyncError,
  HABITS_FILE_PATH,
  flushOfflineQueue,
  type FetchLike,
} from '../sync/index.ts';
import {
  decryptJson,
  encryptJson,
  type LocalVault,
} from '../vault/index.ts';

export interface LoadedVaultData {
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  graphDirty: boolean;
  habitsDirty: boolean;
  syncedFromRemote: boolean;
  syncWarning?: string;
  queuedCapturesCount: number;
  inboxPendingCount: number;
}

export interface PersistVaultDocsOptions {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  isOnline?: boolean;
  saveGraph?: boolean;
  saveHabits?: boolean;
  now?: string;
}

export interface PersistVaultDocsResult {
  graphSha?: string;
  habitsSha?: string;
  graphDirty: boolean;
  habitsDirty: boolean;
  syncedToRemote: boolean;
}

/** Instantiates a `GitHubSyncClient` from locally persisted `DeviceCredentials`, or `null`. */
export async function createSyncClientFromVault(
  vault: LocalVault,
  fetchImpl?: FetchLike,
): Promise<GitHubSyncClient | null> {
  const creds = await vault.getCredentials();
  if (!creds) {
    return null;
  }
  return new GitHubSyncClient({
    repoOwner: creds.repoOwner,
    repoName: creds.repoName,
    branch: creds.branch,
    pat: creds.pat,
    fetchImpl,
  });
}

/**
 * Encrypts modified `GraphDocument` and/or `HabitsDocument` with the non-extractable
 * vault key (fresh 12-byte IV per write), writes to GitHub when online, and caches
 * the encrypted envelopes in IndexedDB (`dirty: true` if offline or network error).
 */
export async function persistGraphAndHabits(
  options: PersistVaultDocsOptions,
): Promise<PersistVaultDocsResult> {
  const keyRecord = await options.vault.getVaultKey();
  if (!keyRecord) {
    throw new Error('Vault key is not initialized on this device.');
  }

  const now = options.now ?? new Date().toISOString();
  const saveGraph = options.saveGraph !== false;
  const saveHabits = options.saveHabits !== false;
  const canSync = options.isOnline !== false && options.client !== null;

  const existingGraphCache = saveGraph ? null : await options.vault.getCachedDoc('graph');
  const existingHabitsCache = saveHabits ? null : await options.vault.getCachedDoc('habits');

  let graphSha = options.graphSha ?? existingGraphCache?.remoteSha;
  let habitsSha = options.habitsSha ?? existingHabitsCache?.remoteSha;
  let graphDirty = existingGraphCache?.dirty ?? false;
  let habitsDirty = existingHabitsCache?.dirty ?? false;
  let syncedToRemote = canSync;

  if (saveGraph) {
    const graphEnvelope = await encryptJson(options.graph, keyRecord.key, keyRecord.kdf);
    if (canSync && options.client) {
      try {
        const res = await options.client.writeGraphEnvelope(graphEnvelope, graphSha);
        graphSha = res.sha;
        graphDirty = false;
      } catch (err) {
        if (err instanceof GitHubSyncError && err.code === 'NETWORK_ERROR') {
          graphDirty = true;
          syncedToRemote = false;
        } else {
          throw err;
        }
      }
    } else {
      graphDirty = true;
      syncedToRemote = false;
    }

    await options.vault.saveCachedDoc({
      kind: 'graph',
      envelope: graphEnvelope,
      remoteSha: graphSha,
      dirty: graphDirty,
      updatedAt: now,
    });
  }

  if (saveHabits) {
    const habitsEnvelope = await encryptJson(options.habits, keyRecord.key, keyRecord.kdf);
    if (canSync && options.client && syncedToRemote) {
      try {
        const res = await options.client.writeHabitsEnvelope(habitsEnvelope, habitsSha);
        habitsSha = res.sha;
        habitsDirty = false;
      } catch (err) {
        if (err instanceof GitHubSyncError && err.code === 'NETWORK_ERROR') {
          habitsDirty = true;
          syncedToRemote = false;
        } else {
          throw err;
        }
      }
    } else {
      habitsDirty = true;
      syncedToRemote = false;
    }

    await options.vault.saveCachedDoc({
      kind: 'habits',
      envelope: habitsEnvelope,
      remoteSha: habitsSha,
      dirty: habitsDirty,
      updatedAt: now,
    });
  }

  return {
    graphSha,
    habitsSha,
    graphDirty,
    habitsDirty,
    syncedToRemote,
  };
}

/**
 * Loads encrypted `graph` and `habits` from local cache, flushes offline queue and
 * syncs dirty/remote state with GitHub when online, and migrates to latest schemas.
 */
export async function loadOrSyncVaultData(options: {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  isOnline?: boolean;
  now?: string;
}): Promise<LoadedVaultData> {
  const keyRecord = await options.vault.getVaultKey();
  if (!keyRecord) {
    throw new Error('Vault key is not initialized on this device.');
  }

  const now = options.now ?? new Date().toISOString();
  const [cachedGraphDoc, cachedHabitsDoc] = await Promise.all([
    options.vault.getCachedDoc('graph'),
    options.vault.getCachedDoc('habits'),
  ]);

  let graph = cachedGraphDoc
    ? migrateGraphDocument(
        await decryptJson<unknown>(cachedGraphDoc.envelope, keyRecord.key),
        now,
      )
    : createEmptyGraphDocument(now);

  let habits = cachedHabitsDoc
    ? migrateHabitsDocument(
        await decryptJson<unknown>(cachedHabitsDoc.envelope, keyRecord.key),
        now,
      )
    : createEmptyHabitsDocument(now);

  let graphSha = cachedGraphDoc?.remoteSha;
  let habitsSha = cachedHabitsDoc?.remoteSha;
  let graphDirty = cachedGraphDoc?.dirty ?? false;
  let habitsDirty = cachedHabitsDoc?.dirty ?? false;
  let syncedFromRemote = false;
  let syncWarning: string | undefined;
  let inboxPendingCount = 0;

  if (options.isOnline !== false && options.client !== null) {
    try {
      await flushOfflineQueue(options.vault, options.client);

      if (graphDirty && cachedGraphDoc) {
        const res = await options.client.writeGraphEnvelope(
          cachedGraphDoc.envelope,
          graphSha,
        );
        graphSha = res.sha;
        graphDirty = false;
        await options.vault.saveCachedDoc({
          kind: 'graph',
          envelope: cachedGraphDoc.envelope,
          remoteSha: graphSha,
          dirty: false,
          updatedAt: now,
        });
      } else {
        const remoteGraph = await options.client.readEncryptedEnvelope(GRAPH_FILE_PATH);
        if (remoteGraph) {
          const decrypted = await decryptJson<unknown>(remoteGraph.envelope, keyRecord.key);
          graph = migrateGraphDocument(decrypted, now);
          graphSha = remoteGraph.sha;
          graphDirty = false;
          await options.vault.saveCachedDoc({
            kind: 'graph',
            envelope: remoteGraph.envelope,
            remoteSha: graphSha,
            dirty: false,
            updatedAt: now,
          });
        }
      }

      if (habitsDirty && cachedHabitsDoc) {
        const res = await options.client.writeHabitsEnvelope(
          cachedHabitsDoc.envelope,
          habitsSha,
        );
        habitsSha = res.sha;
        habitsDirty = false;
        await options.vault.saveCachedDoc({
          kind: 'habits',
          envelope: cachedHabitsDoc.envelope,
          remoteSha: habitsSha,
          dirty: false,
          updatedAt: now,
        });
      } else {
        const remoteHabits = await options.client.readEncryptedEnvelope(HABITS_FILE_PATH);
        if (remoteHabits) {
          const decrypted = await decryptJson<unknown>(remoteHabits.envelope, keyRecord.key);
          habits = migrateHabitsDocument(decrypted, now);
          habitsSha = remoteHabits.sha;
          habitsDirty = false;
          await options.vault.saveCachedDoc({
            kind: 'habits',
            envelope: remoteHabits.envelope,
            remoteSha: habitsSha,
            dirty: false,
            updatedAt: now,
          });
        }
      }

      const inboxFiles = await options.client.listInboxFiles();
      inboxPendingCount = inboxFiles.length;
      syncedFromRemote = true;
    } catch (err) {
      syncedFromRemote = false;
      if (!(err instanceof GitHubSyncError) || err.code !== 'NETWORK_ERROR') {
        syncWarning =
          err instanceof Error
            ? err.message
            : 'Remote sync failed; using local encrypted cache.';
      }
    }
  }

  const queuedCapturesCount = await options.vault.countQueuedCaptures();

  return {
    graph,
    habits,
    graphSha,
    habitsSha,
    graphDirty,
    habitsDirty,
    syncedFromRemote,
    ...(syncWarning ? { syncWarning } : {}),
    queuedCapturesCount,
    inboxPendingCount,
  };
}
