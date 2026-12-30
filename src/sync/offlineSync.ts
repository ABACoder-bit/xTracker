import {
  buildInboxPath,
  encryptJson,
  type LocalVault,
} from '../vault/index.ts';
import type { GitHubSyncClient } from './githubClient.ts';
import { GitHubSyncError, type FlushQueueResult } from './types.ts';

function randomHex4Bytes(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface CaptureToInboxOptions<T> {
  payload: T;
  vault: LocalVault;
  client: GitHubSyncClient | null;
  isOnline?: boolean;
  timestampMs?: number;
  nonce?: string;
}

export type CaptureToInboxResult =
  | { status: 'synced'; path: string; sha: string }
  | {
      status: 'queued';
      path: string;
      queueId: string;
      /** Set when GitHub rejected the upload (expired PAT, 5xx, …) rather than being offline. */
      syncError?: string;
    };

/**
 * Encrypts a capture payload immediately on-device and uploads it to `/inbox/`.
 * Queues the encrypted envelope in IndexedDB if offline or if GitHub rejects the upload
 * for any reason, so a capture is never lost to an expired PAT or a server error.
 */
export async function captureToInboxOrQueue<T>(
  options: CaptureToInboxOptions<T>,
): Promise<CaptureToInboxResult> {
  const keyRecord = await options.vault.getVaultKey();
  if (!keyRecord) {
    throw new Error('Vault key is not initialized on this device.');
  }

  const settings = await options.vault.getOrCreateSettings();
  const timestampMs = options.timestampMs ?? Date.now();
  const randomSuffix = randomHex4Bytes();
  const effectiveNonce = options.nonce ?? randomSuffix;
  const path = buildInboxPath(settings.deviceId, timestampMs, effectiveNonce);
  const envelope = await encryptJson(options.payload, keyRecord.key, keyRecord.kdf);
  const queueId = `${timestampMs}-${settings.deviceId}-${randomSuffix}`;
  const createdAt = new Date(timestampMs).toISOString();

  let syncError: string | undefined;
  if (options.isOnline !== false && options.client !== null) {
    try {
      const uploaded = await options.client.appendInboxEnvelope(path, envelope);
      return {
        status: 'synced',
        path: uploaded.path,
        sha: uploaded.sha,
      };
    } catch (err) {
      if (!(err instanceof GitHubSyncError)) {
        throw err;
      }
      if (err.code !== 'NETWORK_ERROR') {
        syncError = err.message;
      }
    }
  }

  await options.vault.enqueueCapture({
    id: queueId,
    path,
    envelope,
    createdAt,
  });

  return {
    status: 'queued',
    path,
    queueId,
    ...(syncError ? { syncError } : {}),
  };
}

/**
 * Flushes queued offline `/inbox/` envelopes to GitHub in FIFO order.
 * Stops early on `NETWORK_ERROR` and records attempt metadata on failed items.
 */
export async function flushOfflineQueue(
  vault: LocalVault,
  client: GitHubSyncClient,
): Promise<FlushQueueResult> {
  const queued = await vault.listQueuedCaptures();
  const uploaded: string[] = [];
  const failed: Array<{ id: string; path: string; error: string }> = [];

  for (const item of queued) {
    try {
      await client.appendInboxEnvelope(item.path, item.envelope);
      await vault.removeQueuedCapture(item.id);
      uploaded.push(item.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to upload queued capture.';
      await vault.recordCaptureFailure(item.id, message);
      failed.push({ id: item.id, path: item.path, error: message });

      if (
        err instanceof GitHubSyncError &&
        (err.code === 'NETWORK_ERROR' ||
          err.code === 'UNAUTHORIZED' ||
          err.code === 'FORBIDDEN' ||
          err.code === 'RATE_LIMITED')
      ) {
        break;
      }
    }
  }

  return { uploaded, failed };
}
