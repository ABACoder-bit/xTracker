import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LocalVault,
  createLocalVault,
  decryptJson,
  deleteLocalVaultDatabase,
  initializeVaultKey,
} from '../vault/index.ts';
import { GitHubSyncClient } from './githubClient.ts';
import { captureToInboxOrQueue, flushOfflineQueue } from './offlineSync.ts';
import type { FetchLike } from './types.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const DUMMY_PAT = 'github_pat_dummy_test_value';

const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function createTestVault(suffix: string): LocalVault {
  const dbName = `xtracker-sync-test-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const vault = createLocalVault(dbName);
  createdDatabases.push(dbName);
  openedVaults.push(vault);
  return vault;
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

describe('offlineSync (captureToInboxOrQueue & flushOfflineQueue)', () => {
  it('uploads directly when online and leaves offline queue empty', async () => {
    const vault = createTestVault('online');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);
    await vault.getOrCreateSettings();

    const uploaded = new Map<string, string>();
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const path = decodeURIComponent(url.split('/contents/')[1]);
      const body = JSON.parse(String(init?.body ?? '{}')) as { content: string };
      uploaded.set(path, body.content);
      return new Response(JSON.stringify({ content: { path, sha: 'sha-online-1' } }), {
        status: 201,
      });
    };

    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl,
    });

    const result = await captureToInboxOrQueue({
      payload: { thought: 'online capture' },
      vault,
      client,
      isOnline: true,
      timestampMs: 1_700_000_010_000,
    });

    expect(result.status).toBe('synced');
    expect(await vault.countQueuedCaptures()).toBe(0);
    expect(uploaded.size).toBe(1);
  });

  it('queues encrypted envelopes offline (zero plaintext) and on network failure, then flushes FIFO', async () => {
    const vault = createTestVault('offline-flush');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);
    await vault.getOrCreateSettings();

    // 1. Offline capture
    const offlineResult = await captureToInboxOrQueue({
      payload: { thought: 'sensitive-offline-note-1' },
      vault,
      client: null,
      isOnline: false,
      timestampMs: 1_700_000_001_000,
      nonce: 'n1',
    });
    expect(offlineResult.status).toBe('queued');

    // 2. Network error during online attempt falls back to queue
    const failingFetch: FetchLike = async () => {
      throw new TypeError('Network unreachable');
    };
    const failingClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: failingFetch,
    });

    const fallbackResult = await captureToInboxOrQueue({
      payload: { thought: 'sensitive-offline-note-2' },
      vault,
      client: failingClient,
      isOnline: true,
      timestampMs: 1_700_000_002_000,
      nonce: 'n2',
    });
    expect(fallbackResult.status).toBe('queued');

    const queuedBeforeFlush = await vault.listQueuedCaptures();
    expect(queuedBeforeFlush).toHaveLength(2);
    expect(JSON.stringify(queuedBeforeFlush)).not.toContain('sensitive-offline-note');

    // 3. Partial flush: first succeeds, second fails with NETWORK_ERROR
    let callCount = 0;
    const remoteContents = new Map<string, string>();
    const partialFetch: FetchLike = async (input, init) => {
      callCount++;
      if (callCount === 2) {
        throw new TypeError('Dropped mid-flush');
      }
      const url = typeof input === 'string' ? input : input.toString();
      const path = decodeURIComponent(url.split('/contents/')[1]);
      const body = JSON.parse(String(init?.body ?? '{}')) as { content: string };
      remoteContents.set(path, body.content);
      return new Response(
        JSON.stringify({ content: { path, sha: `sha-${callCount}` } }),
        { status: 201 },
      );
    };

    const partialClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: partialFetch,
    });

    const firstFlush = await flushOfflineQueue(vault, partialClient);
    expect(firstFlush.uploaded).toHaveLength(1);
    expect(firstFlush.failed).toHaveLength(1);

    const remaining = await vault.listQueuedCaptures();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].attempts).toBe(1);
    expect(remaining[0].envelope).toEqual(queuedBeforeFlush[1].envelope);

    // 4. Second flush uploads remaining item cleanly
    const healthyFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const path = decodeURIComponent(url.split('/contents/')[1]);
      const body = JSON.parse(String(init?.body ?? '{}')) as { content: string };
      remoteContents.set(path, body.content);
      return new Response(JSON.stringify({ content: { path, sha: 'sha-final' } }), {
        status: 201,
      });
    };
    const healthyClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: healthyFetch,
    });

    const secondFlush = await flushOfflineQueue(vault, healthyClient);
    expect(secondFlush.uploaded).toHaveLength(1);
    expect(secondFlush.failed).toHaveLength(0);
    expect(await vault.countQueuedCaptures()).toBe(0);

    // Verify both uploaded envelopes decrypt to original payloads
    const decodedPayloads = await Promise.all(
      Array.from(remoteContents.values()).map(async (b64) => {
        const envelope = JSON.parse(
          new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))),
        );
        return decryptJson<{ thought: string }>(envelope, keyRecord.key);
      }),
    );
    expect(decodedPayloads).toEqual([
      { thought: 'sensitive-offline-note-1' },
      { thought: 'sensitive-offline-note-2' },
    ]);
  });

  it('generates distinct inbox paths for same-millisecond captures without explicit nonce', async () => {
    const vault = createTestVault('same-ms');
    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);
    await vault.getOrCreateSettings();

    const first = await captureToInboxOrQueue({
      payload: { thought: 'first same-ms' },
      vault,
      client: null,
      isOnline: false,
      timestampMs: 1_700_000_050_000,
    });
    const second = await captureToInboxOrQueue({
      payload: { thought: 'second same-ms' },
      vault,
      client: null,
      isOnline: false,
      timestampMs: 1_700_000_050_000,
    });

    expect(first.path).not.toBe(second.path);
  });

  it('stops flushOfflineQueue early on UNAUTHORIZED without touching later items, and queues captures GitHub rejects', async () => {
    const vault = createTestVault('early-stop-auth');

    await expect(
      captureToInboxOrQueue({
        payload: { thought: 'no key yet' },
        vault,
        client: null,
      }),
    ).rejects.toThrow(/not initialized/i);

    const keyRecord = await initializeVaultKey(TEST_PASSPHRASE);
    await vault.saveVaultKey(keyRecord);
    await vault.getOrCreateSettings();

    const unauthorizedFetch: FetchLike = async () =>
      new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
    const unauthorizedClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: unauthorizedFetch,
    });

    await expect(
      captureToInboxOrQueue({
        payload: { thought: 'auth failure' },
        vault,
        client: unauthorizedClient,
        isOnline: true,
      }),
    ).resolves.toMatchObject({ status: 'queued', syncError: expect.stringContaining('401') });
    for (const item of await vault.listQueuedCaptures()) {
      await vault.removeQueuedCapture(item.id);
    }

    for (let i = 1; i <= 3; i++) {
      await captureToInboxOrQueue({
        payload: { thought: `item-${i}` },
        vault,
        client: null,
        isOnline: false,
        timestampMs: 1_700_000_060_000 + i,
      });
    }

    let attemptsSeen = 0;
    const partialAuthFetch: FetchLike = async (input) => {
      attemptsSeen++;
      if (attemptsSeen === 2) {
        return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
      }
      const url = typeof input === 'string' ? input : input.toString();
      const path = decodeURIComponent(url.split('/contents/')[1]);
      return new Response(JSON.stringify({ content: { path, sha: `sha-${attemptsSeen}` } }), {
        status: 201,
      });
    };
    const partialAuthClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: partialAuthFetch,
    });

    const result = await flushOfflineQueue(vault, partialAuthClient);
    expect(result.uploaded).toHaveLength(1);
    expect(result.failed).toHaveLength(1);
    expect(attemptsSeen).toBe(2);

    const remaining = await vault.listQueuedCaptures();
    expect(remaining).toHaveLength(2);
    expect(remaining[0].attempts).toBe(1);
    expect(remaining[1].attempts).toBe(0);
  });
});
