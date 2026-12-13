import {
  INBOX_CAPTURE_SCHEMA_VERSION,
  type InboxCapturePayload,
  type LifeDomain,
} from '../engine/index.ts';
import {
  captureToInboxOrQueue,
  type CaptureToInboxResult,
  type GitHubSyncClient,
} from '../sync/index.ts';
import type { LocalVault } from '../vault/index.ts';

function randomHex4Bytes(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface SubmitBrainDumpOptions {
  rawText: string;
  suggestedDomain?: LifeDomain;
  vault: LocalVault;
  client: GitHubSyncClient | null;
  isOnline?: boolean;
  timestampMs?: number;
  nonce?: string;
}

export type SubmitBrainDumpResult = CaptureToInboxResult & {
  capture: InboxCapturePayload;
};

/**
 * Frictionless Brain Dump: encrypts a raw capture on-device and writes it to
 * append-only `/inbox/` (or queues it encrypted in IndexedDB when offline).
 */
export async function submitBrainDump(
  options: SubmitBrainDumpOptions,
): Promise<SubmitBrainDumpResult> {
  const trimmed = options.rawText.trim();
  if (!trimmed) {
    throw new Error('Capture text cannot be empty.');
  }

  const settings = await options.vault.getOrCreateSettings();
  const timestampMs = options.timestampMs ?? Date.now();
  const capturedAt = new Date(timestampMs).toISOString();
  const suffix = options.nonce?.trim() || randomHex4Bytes();

  const capture: InboxCapturePayload = {
    schemaVersion: INBOX_CAPTURE_SCHEMA_VERSION,
    id: `cap-${timestampMs}-${suffix}`,
    rawText: trimmed,
    capturedAt,
    deviceId: settings.deviceId,
    ...(options.suggestedDomain ? { suggestedDomain: options.suggestedDomain } : {}),
  };

  const result = await captureToInboxOrQueue({
    payload: capture,
    vault: options.vault,
    client: options.client,
    isOnline: options.isOnline,
    timestampMs,
    nonce: suffix,
  });

  return {
    capture,
    ...result,
  };
}
