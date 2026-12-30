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

export type VaultConflictDoc = 'graph' | 'habits';

export interface LoadedVaultData {
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  graphDirty: boolean;
  habitsDirty: boolean;
  conflictDocs: VaultConflictDoc[];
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
 * the encrypted envelopes in IndexedDB (`dirty: true` if offline or GitHub failed).
 * Rejections (401/403/409/5xx) are re-thrown after the local cache is saved.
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
  let rejection: GitHubSyncError | undefined;

  if (saveGraph) {
    const graphEnvelope = await encryptJson(options.graph, keyRecord.key, keyRecord.kdf);
    if (canSync && options.client) {
      try {
        const res = await options.client.writeGraphEnvelope(graphEnvelope, graphSha);
        graphSha = res.sha;
        graphDirty = false;
      } catch (err) {
        if (!(err instanceof GitHubSyncError)) {
          throw err;
        }
        graphDirty = true;
        syncedToRemote = false;
        if (err.code !== 'NETWORK_ERROR') {
          rejection = rejection ?? err;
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
        if (!(err instanceof GitHubSyncError)) {
          throw err;
        }
        habitsDirty = true;
        syncedToRemote = false;
        if (err.code !== 'NETWORK_ERROR') {
          rejection = rejection ?? err;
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

  // Thrown only after the local encrypted cache is written, so the change is never lost.
  if (rejection) {
    throw rejection;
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
  const conflictDocs: VaultConflictDoc[] = [];
  let syncedFromRemote = false;
  let syncWarning: string | undefined;
  let inboxPendingCount = 0;

  if (options.isOnline !== false && options.client !== null) {
    try {
      await flushOfflineQueue(options.vault, options.client);

      if (graphDirty && cachedGraphDoc) {
        try {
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
        } catch (err) {
          if (err instanceof GitHubSyncError && err.code === 'CONFLICT') {
            conflictDocs.push('graph');
          } else {
            throw err;
          }
        }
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
        try {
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
        } catch (err) {
          if (err instanceof GitHubSyncError && err.code === 'CONFLICT') {
            conflictDocs.push('habits');
          } else {
            throw err;
          }
        }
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
      if (conflictDocs.length > 0) {
        syncedFromRemote = false;
        const filesLabel = conflictDocs
          .map((d) => (d === 'graph' ? 'graph.enc.json' : 'habits.enc.json'))
          .join(' and ');
        syncWarning = `Sync conflict on ${filesLabel}: another device updated remote while offline. Pull latest remote or force-push local changes.`;
      } else {
        syncedFromRemote = true;
      }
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
    conflictDocs,
    syncedFromRemote,
    ...(syncWarning ? { syncWarning } : {}),
    queuedCapturesCount,
    inboxPendingCount,
  };
}

/**
 * Resolves a remote/local SHA conflict on `graph.enc.json` and/or `habits.enc.json`
 * without wiping device credentials, non-extractable key, or queued `/inbox/` captures.
 */
export async function resolveVaultConflict(options: {
  vault: LocalVault;
  client: GitHubSyncClient;
  strategy: 'keep_remote' | 'keep_local';
  docs?: VaultConflictDoc[];
  now?: string;
}): Promise<LoadedVaultData> {
  const keyRecord = await options.vault.getVaultKey();
  if (!keyRecord) {
    throw new Error('Vault key is not initialized on this device.');
  }

  const now = options.now ?? new Date().toISOString();
  const targetDocs: VaultConflictDoc[] =
    options.docs && options.docs.length > 0
      ? Array.from(new Set(options.docs))
      : ['graph', 'habits'];

  for (const kind of targetDocs) {
    const path = kind === 'graph' ? GRAPH_FILE_PATH : HABITS_FILE_PATH;

    if (options.strategy === 'keep_remote') {
      const remote = await options.client.readEncryptedEnvelope(path);
      if (remote) {
        const decrypted = await decryptJson<unknown>(remote.envelope, keyRecord.key);
        if (kind === 'graph') {
          migrateGraphDocument(decrypted, now);
        } else {
          migrateHabitsDocument(decrypted, now);
        }
        await options.vault.saveCachedDoc({
          kind,
          envelope: remote.envelope,
          remoteSha: remote.sha,
          dirty: false,
          updatedAt: now,
        });
      } else {
        const emptyDoc =
          kind === 'graph'
            ? createEmptyGraphDocument(now)
            : createEmptyHabitsDocument(now);
        const envelope = await encryptJson(emptyDoc, keyRecord.key, keyRecord.kdf);
        await options.vault.saveCachedDoc({
          kind,
          envelope,
          dirty: false,
          updatedAt: now,
        });
      }
      continue;
    }

    const cached = await options.vault.getCachedDoc(kind);
    const localDoc = cached
      ? kind === 'graph'
        ? migrateGraphDocument(await decryptJson<unknown>(cached.envelope, keyRecord.key), now)
        : migrateHabitsDocument(await decryptJson<unknown>(cached.envelope, keyRecord.key), now)
      : kind === 'graph'
        ? createEmptyGraphDocument(now)
        : createEmptyHabitsDocument(now);

    const freshEnvelope = await encryptJson(localDoc, keyRecord.key, keyRecord.kdf);
    const remoteTip = await options.client.readEncryptedEnvelope(path);
    const written =
      kind === 'graph'
        ? await options.client.writeGraphEnvelope(
            freshEnvelope,
            remoteTip?.sha,
            'chore(vault): force-push local graph resolution',
          )
        : await options.client.writeHabitsEnvelope(
            freshEnvelope,
            remoteTip?.sha,
            'chore(vault): force-push local habits resolution',
          );

    await options.vault.saveCachedDoc({
      kind,
      envelope: freshEnvelope,
      remoteSha: written.sha,
      dirty: false,
      updatedAt: now,
    });
  }

  return loadOrSyncVaultData({
    vault: options.vault,
    client: options.client,
    isOnline: true,
    now,
  });
}
