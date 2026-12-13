import { assertAesGcmKey, validateEnvelope, validateKdfParams } from './crypto.ts';
import {
  DEFAULT_WIP_CAP_PER_DOMAIN,
  type CachedEncryptedDoc,
  type CachedVaultDocKind,
  type DeviceCredentials,
  type DeviceSettings,
  type OfflineCaptureItem,
  type VaultKeyRecord,
} from './types.ts';

export const DEFAULT_VAULT_DB_NAME = 'xtracker-vault';
export const VAULT_DB_VERSION = 2;

const STORE_CRYPTO_KEYS = 'cryptoKeys';
const STORE_CREDENTIALS = 'credentials';
const STORE_SETTINGS = 'settings';
const STORE_OFFLINE_QUEUE = 'offlineQueue';
const STORE_VAULT_CACHE = 'vaultCache';
const INDEX_CREATED_AT = 'by_createdAt';

const KEY_PRIMARY_VAULT = 'primary';
const KEY_GITHUB_CREDS = 'github';
const KEY_DEVICE_SETTINGS = 'device';

const INBOX_PATH_REGEX = /^inbox\/[A-Za-z0-9._-]+\.enc\.json$/;

function getIndexedDb(): IDBFactory {
  if (!globalThis.indexedDB) {
    throw new Error('IndexedDB is unavailable in this environment.');
  }
  return globalThis.indexedDB;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

/** Sanitizes a device identifier for safe use in `/inbox/` file names. */
export function sanitizeDeviceId(deviceId: string): string {
  const sanitized = deviceId
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (sanitized.length === 0) {
    throw new Error('Device ID must contain at least one alphanumeric character.');
  }
  return sanitized;
}

/** Generates a random `dev-<8-hex>` device identifier. */
export function generateDeviceId(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `dev-${hex}`;
}

/** Builds an append-only `/inbox/<timestamp>-<device>.enc.json` path (without leading slash). */
export function buildInboxPath(
  deviceId: string,
  timestampMs = Date.now(),
  nonce?: string,
): string {
  if (!Number.isInteger(timestampMs) || timestampMs < 0) {
    throw new Error('Inbox timestamp must be a non-negative integer.');
  }
  const safeDevice = sanitizeDeviceId(deviceId);
  if (nonce !== undefined && nonce.trim().length > 0) {
    const safeNonce = sanitizeDeviceId(nonce);
    return `inbox/${timestampMs}-${safeDevice}-${safeNonce}.enc.json`;
  }
  return `inbox/${timestampMs}-${safeDevice}.enc.json`;
}

/** Validates that a path is a safe append-only `inbox/*.enc.json` path. */
export function isValidInboxPath(path: string): boolean {
  return typeof path === 'string' && !path.includes('..') && INBOX_PATH_REGEX.test(path);
}

/** Deletes an IndexedDB vault database (close open connections first). */
export function deleteLocalVaultDatabase(
  dbName = DEFAULT_VAULT_DB_NAME,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = getIndexedDb().deleteDatabase(dbName);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error(`Failed to delete IndexedDB database "${dbName}".`));
    request.onblocked = () =>
      reject(new Error(`Deletion of IndexedDB database "${dbName}" was blocked.`));
  });
}

/**
 * IndexedDB persistence layer for the non-extractable vault CryptoKey,
 * device-local GitHub/LLM credentials, settings, and offline `/inbox/` queue.
 */
export class LocalVault {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName = DEFAULT_VAULT_DB_NAME) {
    this.dbName = dbName;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = getIndexedDb().open(this.dbName, VAULT_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_CRYPTO_KEYS)) {
          db.createObjectStore(STORE_CRYPTO_KEYS);
        }
        if (!db.objectStoreNames.contains(STORE_CREDENTIALS)) {
          db.createObjectStore(STORE_CREDENTIALS);
        }
        if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
          db.createObjectStore(STORE_SETTINGS);
        }
        if (!db.objectStoreNames.contains(STORE_OFFLINE_QUEUE)) {
          const queueStore = db.createObjectStore(STORE_OFFLINE_QUEUE, { keyPath: 'id' });
          queueStore.createIndex(INDEX_CREATED_AT, 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_VAULT_CACHE)) {
          db.createObjectStore(STORE_VAULT_CACHE, { keyPath: 'kind' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error ?? new Error(`Failed to open IndexedDB "${this.dbName}".`));
      };
    });

    return this.dbPromise;
  }

  /** Closes the cached IndexedDB connection if open. */
  close(): void {
    if (!this.dbPromise) return;
    const pending = this.dbPromise;
    this.dbPromise = null;
    void pending
      .then((db) => {
        db.close();
      })
      .catch(() => undefined);
  }

  /** Persists a non-extractable AES-GCM-256 CryptoKey and its vault KDF parameters. */
  async saveVaultKey(record: VaultKeyRecord): Promise<void> {
    assertAesGcmKey(record.key, true);
    if (!validateKdfParams(record.kdf)) {
      throw new Error('Cannot save vault key with invalid KDF parameters.');
    }

    const db = await this.open();
    const tx = db.transaction(STORE_CRYPTO_KEYS, 'readwrite');
    tx.objectStore(STORE_CRYPTO_KEYS).put(
      {
        key: record.key,
        kdf: { ...record.kdf },
        createdAt: record.createdAt,
      } satisfies VaultKeyRecord,
      KEY_PRIMARY_VAULT,
    );
    await transactionDone(tx);
  }

  async getVaultKey(): Promise<VaultKeyRecord | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_CRYPTO_KEYS, 'readonly');
    const result = await requestToPromise<VaultKeyRecord | undefined>(
      tx.objectStore(STORE_CRYPTO_KEYS).get(KEY_PRIMARY_VAULT) as IDBRequest<
        VaultKeyRecord | undefined
      >,
    );
    await transactionDone(tx);
    return result ?? null;
  }

  async clearVaultKey(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_CRYPTO_KEYS, 'readwrite');
    tx.objectStore(STORE_CRYPTO_KEYS).delete(KEY_PRIMARY_VAULT);
    await transactionDone(tx);
  }

  /** Saves device-local GitHub PAT, repo coordinates, and optional LLM API key. */
  async saveCredentials(creds: DeviceCredentials): Promise<void> {
    const repoOwner = creds.repoOwner.trim();
    const repoName = creds.repoName.trim();
    const branch = creds.branch.trim();
    const pat = creds.pat.trim();
    if (!repoOwner || !repoName || !branch || !pat) {
      throw new Error('repoOwner, repoName, branch, and pat must be non-empty.');
    }

    const normalized: DeviceCredentials = {
      repoOwner,
      repoName,
      branch,
      pat,
      updatedAt: creds.updatedAt || new Date().toISOString(),
      ...(creds.llmApiKey?.trim() ? { llmApiKey: creds.llmApiKey.trim() } : {}),
    };

    const db = await this.open();
    const tx = db.transaction(STORE_CREDENTIALS, 'readwrite');
    tx.objectStore(STORE_CREDENTIALS).put(normalized, KEY_GITHUB_CREDS);
    await transactionDone(tx);
  }

  async getCredentials(): Promise<DeviceCredentials | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_CREDENTIALS, 'readonly');
    const result = await requestToPromise<DeviceCredentials | undefined>(
      tx.objectStore(STORE_CREDENTIALS).get(KEY_GITHUB_CREDS) as IDBRequest<
        DeviceCredentials | undefined
      >,
    );
    await transactionDone(tx);
    return result ?? null;
  }

  async clearCredentials(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_CREDENTIALS, 'readwrite');
    tx.objectStore(STORE_CREDENTIALS).delete(KEY_GITHUB_CREDS);
    await transactionDone(tx);
  }

  async saveSettings(settings: DeviceSettings): Promise<void> {
    const deviceId = sanitizeDeviceId(settings.deviceId);
    if (
      !Number.isInteger(settings.defaultWipCapPerDomain) ||
      settings.defaultWipCapPerDomain < 1
    ) {
      throw new Error('defaultWipCapPerDomain must be an integer >= 1.');
    }

    const normalized: DeviceSettings = {
      deviceId,
      defaultWipCapPerDomain: settings.defaultWipCapPerDomain,
      presentationMode: settings.presentationMode,
      updatedAt: settings.updatedAt || new Date().toISOString(),
    };

    const db = await this.open();
    const tx = db.transaction(STORE_SETTINGS, 'readwrite');
    tx.objectStore(STORE_SETTINGS).put(normalized, KEY_DEVICE_SETTINGS);
    await transactionDone(tx);
  }

  async getSettings(): Promise<DeviceSettings | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_SETTINGS, 'readonly');
    const result = await requestToPromise<DeviceSettings | undefined>(
      tx.objectStore(STORE_SETTINGS).get(KEY_DEVICE_SETTINGS) as IDBRequest<
        DeviceSettings | undefined
      >,
    );
    await transactionDone(tx);
    return result ?? null;
  }

  async getOrCreateSettings(): Promise<DeviceSettings> {
    const existing = await this.getSettings();
    if (existing) {
      return existing;
    }

    const defaults: DeviceSettings = {
      deviceId: generateDeviceId(),
      defaultWipCapPerDomain: DEFAULT_WIP_CAP_PER_DOMAIN,
      presentationMode: 'reroll',
      updatedAt: new Date().toISOString(),
    };
    await this.saveSettings(defaults);
    return defaults;
  }

  /**
   * Queues an append-only encrypted capture for `/inbox/` upload.
   * Rejects duplicate IDs to preserve immutability.
   */
  async enqueueCapture(
    item: Omit<OfflineCaptureItem, 'attempts'>,
  ): Promise<OfflineCaptureItem> {
    const id = item.id.trim();
    if (id.length === 0) {
      throw new Error('Offline capture id must be non-empty.');
    }
    if (!isValidInboxPath(item.path)) {
      throw new Error(`Invalid inbox path: "${item.path}".`);
    }
    if (!validateEnvelope(item.envelope)) {
      throw new Error('Offline capture envelope failed validation.');
    }

    const record: OfflineCaptureItem = {
      id,
      path: item.path,
      envelope: {
        ...item.envelope,
        kdf: { ...item.envelope.kdf },
      },
      createdAt: item.createdAt,
      attempts: 0,
      ...(item.lastError !== undefined ? { lastError: item.lastError } : {}),
    };

    const db = await this.open();
    const tx = db.transaction(STORE_OFFLINE_QUEUE, 'readwrite');
    tx.objectStore(STORE_OFFLINE_QUEUE).add(record);
    await transactionDone(tx);
    return record;
  }

  /** Lists queued captures in FIFO order (ascending `createdAt`). */
  async listQueuedCaptures(): Promise<OfflineCaptureItem[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_OFFLINE_QUEUE, 'readonly');
    const items = await requestToPromise<OfflineCaptureItem[]>(
      tx.objectStore(STORE_OFFLINE_QUEUE).getAll() as IDBRequest<OfflineCaptureItem[]>,
    );
    await transactionDone(tx);
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Increments retry metadata on a queued capture without altering its encrypted payload. */
  async recordCaptureFailure(
    id: string,
    errorMessage: string,
  ): Promise<OfflineCaptureItem | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_OFFLINE_QUEUE, 'readwrite');
    const store = tx.objectStore(STORE_OFFLINE_QUEUE);
    const existing = await requestToPromise<OfflineCaptureItem | undefined>(
      store.get(id) as IDBRequest<OfflineCaptureItem | undefined>,
    );
    if (!existing) {
      await transactionDone(tx);
      return null;
    }

    const updated: OfflineCaptureItem = {
      ...existing,
      attempts: existing.attempts + 1,
      lastError: errorMessage,
    };
    store.put(updated);
    await transactionDone(tx);
    return updated;
  }

  async removeQueuedCapture(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_OFFLINE_QUEUE, 'readwrite');
    tx.objectStore(STORE_OFFLINE_QUEUE).delete(id);
    await transactionDone(tx);
  }

  async countQueuedCaptures(): Promise<number> {
    const db = await this.open();
    const tx = db.transaction(STORE_OFFLINE_QUEUE, 'readonly');
    const count = await requestToPromise<number>(
      tx.objectStore(STORE_OFFLINE_QUEUE).count(),
    );
    await transactionDone(tx);
    return count;
  }

  /** Saves an encrypted vault document (`graph` or `habits`) to the local offline cache. */
  async saveCachedDoc(doc: CachedEncryptedDoc): Promise<void> {
    if (doc.kind !== 'graph' && doc.kind !== 'habits') {
      throw new Error(`Invalid cached document kind: "${String(doc.kind)}".`);
    }
    if (!validateEnvelope(doc.envelope)) {
      throw new Error('Cached vault document must contain a valid encrypted envelope.');
    }

    const record: CachedEncryptedDoc = {
      kind: doc.kind,
      envelope: {
        ...doc.envelope,
        kdf: { ...doc.envelope.kdf },
      },
      dirty: Boolean(doc.dirty),
      updatedAt: doc.updatedAt || new Date().toISOString(),
      ...(doc.remoteSha ? { remoteSha: doc.remoteSha } : {}),
    };

    const db = await this.open();
    const tx = db.transaction(STORE_VAULT_CACHE, 'readwrite');
    tx.objectStore(STORE_VAULT_CACHE).put(record);
    await transactionDone(tx);
  }

  /** Retrieves a cached encrypted vault document (`graph` or `habits`), or `null` if absent. */
  async getCachedDoc(kind: CachedVaultDocKind): Promise<CachedEncryptedDoc | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_VAULT_CACHE, 'readonly');
    const result = await requestToPromise<CachedEncryptedDoc | undefined>(
      tx.objectStore(STORE_VAULT_CACHE).get(kind) as IDBRequest<
        CachedEncryptedDoc | undefined
      >,
    );
    await transactionDone(tx);
    return result ?? null;
  }

  /** Clears all stores in a single atomic transaction (used for device reset / sign-out). */
  async clearAll(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(
      [
        STORE_CRYPTO_KEYS,
        STORE_CREDENTIALS,
        STORE_SETTINGS,
        STORE_OFFLINE_QUEUE,
        STORE_VAULT_CACHE,
      ],
      'readwrite',
    );
    tx.objectStore(STORE_CRYPTO_KEYS).clear();
    tx.objectStore(STORE_CREDENTIALS).clear();
    tx.objectStore(STORE_SETTINGS).clear();
    tx.objectStore(STORE_OFFLINE_QUEUE).clear();
    tx.objectStore(STORE_VAULT_CACHE).clear();
    await transactionDone(tx);
  }
}

export function createLocalVault(dbName = DEFAULT_VAULT_DB_NAME): LocalVault {
  return new LocalVault(dbName);
}
