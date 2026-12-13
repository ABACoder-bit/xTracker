import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptJson, encryptJson, initializeVaultKey } from './crypto.ts';
import {
  LocalVault,
  buildInboxPath,
  createLocalVault,
  deleteLocalVaultDatabase,
  isValidInboxPath,
} from './localVault.ts';
import { DEFAULT_WIP_CAP_PER_DOMAIN } from './types.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function createTestVault(suffix: string): { vault: LocalVault; dbName: string } {
  const dbName = `xtracker-test-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const vault = createLocalVault(dbName);
  createdDatabases.push(dbName);
  openedVaults.push(vault);
  return { vault, dbName };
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

describe('LocalVault (IndexedDB)', () => {
  it('persists and reloads a non-extractable CryptoKey across vault instances', async () => {
    const { vault, dbName } = createTestVault('cryptokey');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ hello: 'vault' }, record.key, record.kdf);

    await vault.saveVaultKey(record);
    vault.close();

    const reopened = createLocalVault(dbName);
    openedVaults.push(reopened);

    const loaded = await reopened.getVaultKey();
    expect(loaded).not.toBeNull();
    expect(loaded?.key.extractable).toBe(false);
    expect(loaded?.kdf).toEqual(record.kdf);

    const decrypted = await decryptJson<{ hello: string }>(envelope, loaded!.key);
    expect(decrypted).toEqual({ hello: 'vault' });

    const secondEnvelope = await encryptJson({ next: 2 }, loaded!.key, loaded!.kdf);
    await expect(decryptJson(secondEnvelope, record.key)).resolves.toEqual({ next: 2 });
  });

  it('rejects saving an extractable AES-GCM CryptoKey', async () => {
    const { vault } = createTestVault('reject-extractable');
    const { kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const extractableKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt'],
    );

    await expect(
      vault.saveVaultKey({
        key: extractableKey,
        kdf,
        createdAt: new Date().toISOString(),
      }),
    ).rejects.toThrow(/non-extractable/i);
  });

  it('stores, reads, validates, and clears device credentials', async () => {
    const { vault } = createTestVault('credentials');
    expect(await vault.getCredentials()).toBeNull();

    await expect(
      vault.saveCredentials({
        repoOwner: '',
        repoName: 'xTracker_Data',
        branch: 'main',
        pat: 'github_pat_dummy_test_value',
        updatedAt: new Date().toISOString(),
      }),
    ).rejects.toThrow();

    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: 'github_pat_dummy_test_value',
      llmApiKey: 'dummy-llm-key-not-real',
      updatedAt: '2026-12-13T00:00:00.000Z',
    });

    const loaded = await vault.getCredentials();
    expect(loaded).toEqual({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: 'github_pat_dummy_test_value',
      llmApiKey: 'dummy-llm-key-not-real',
      updatedAt: '2026-12-13T00:00:00.000Z',
    });

    await vault.clearCredentials();
    expect(await vault.getCredentials()).toBeNull();
  });

  it('creates default settings with WIP cap 2 and persists updates', async () => {
    const { vault } = createTestVault('settings');

    const defaults = await vault.getOrCreateSettings();
    expect(defaults.defaultWipCapPerDomain).toBe(DEFAULT_WIP_CAP_PER_DOMAIN);
    expect(defaults.presentationMode).toBe('reroll');
    expect(defaults.deviceId).toMatch(/^dev-[0-9a-f]{8}$/);

    await vault.saveSettings({
      ...defaults,
      defaultWipCapPerDomain: 3,
      presentationMode: 'quick-win',
      updatedAt: '2026-12-13T01:00:00.000Z',
    });

    const updated = await vault.getOrCreateSettings();
    expect(updated.defaultWipCapPerDomain).toBe(3);
    expect(updated.presentationMode).toBe('quick-win');
  });

  it('enforces append-only offline queue invariants, FIFO order, retries, and removal', async () => {
    const { vault } = createTestVault('queue');
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);

    const env1 = await encryptJson({ text: 'first capture' }, key, kdf);
    const env2 = await encryptJson({ text: 'second capture' }, key, kdf);
    const path1 = buildInboxPath('Pixel 8', 1_700_000_001_000);
    const path2 = buildInboxPath('iPhone', 1_700_000_002_000, 'abc');

    expect(isValidInboxPath(path1)).toBe(true);
    expect(isValidInboxPath('../evil.enc.json')).toBe(false);

    await expect(
      vault.enqueueCapture({
        id: 'bad-path',
        path: '../evil.enc.json',
        envelope: env1,
        createdAt: '2026-12-13T00:00:01.000Z',
      }),
    ).rejects.toThrow(/Invalid inbox path/);

    await vault.enqueueCapture({
      id: 'cap-2',
      path: path2,
      envelope: env2,
      createdAt: '2026-12-13T00:00:02.000Z',
    });
    await vault.enqueueCapture({
      id: 'cap-1',
      path: path1,
      envelope: env1,
      createdAt: '2026-12-13T00:00:01.000Z',
    });

    await expect(
      vault.enqueueCapture({
        id: 'cap-1',
        path: path1,
        envelope: env1,
        createdAt: '2026-12-13T00:00:01.000Z',
      }),
    ).rejects.toThrow();

    expect(await vault.countQueuedCaptures()).toBe(2);

    const queued = await vault.listQueuedCaptures();
    expect(queued.map((item) => item.id)).toEqual(['cap-1', 'cap-2']);

    const retried = await vault.recordCaptureFailure('cap-1', 'Network offline');
    expect(retried?.attempts).toBe(1);
    expect(retried?.lastError).toBe('Network offline');
    expect(retried?.envelope).toEqual(env1);
    expect(retried?.path).toBe(path1);

    await vault.removeQueuedCapture('cap-1');
    expect(await vault.countQueuedCaptures()).toBe(1);
    expect((await vault.listQueuedCaptures()).map((i) => i.id)).toEqual(['cap-2']);
  });

  it('clears all stores atomically via clearAll()', async () => {
    const { vault } = createTestVault('clear-all');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ item: 'queued' }, record.key, record.kdf);

    await vault.saveVaultKey(record);
    await vault.saveCredentials({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: 'github_pat_dummy_test_value',
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    await vault.getOrCreateSettings();
    await vault.enqueueCapture({
      id: 'cap-clear',
      path: buildInboxPath('dev-1', 1_700_000_003_000),
      envelope,
      createdAt: '2026-12-13T00:00:03.000Z',
    });
    await vault.saveCachedDoc({
      kind: 'graph',
      envelope,
      remoteSha: 'sha-1',
      dirty: false,
      updatedAt: '2026-12-13T00:00:03.000Z',
    });

    await vault.clearAll();

    expect(await vault.getVaultKey()).toBeNull();
    expect(await vault.getCredentials()).toBeNull();
    expect(await vault.getSettings()).toBeNull();
    expect(await vault.countQueuedCaptures()).toBe(0);
    expect(await vault.getCachedDoc('graph')).toBeNull();
  });

  it('persists and retrieves encrypted vaultCache docs while rejecting invalid envelopes', async () => {
    const { vault } = createTestVault('vault-cache');
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ nodes: [] }, record.key, record.kdf);

    expect(await vault.getCachedDoc('graph')).toBeNull();

    await vault.saveCachedDoc({
      kind: 'graph',
      envelope,
      remoteSha: 'sha-graph-1',
      dirty: true,
      updatedAt: '2026-12-13T01:00:00.000Z',
    });

    const cached = await vault.getCachedDoc('graph');
    expect(cached).toEqual({
      kind: 'graph',
      envelope,
      remoteSha: 'sha-graph-1',
      dirty: true,
      updatedAt: '2026-12-13T01:00:00.000Z',
    });

    await expect(
      vault.saveCachedDoc({
        kind: 'habits',
        envelope: { bad: true } as never,
        dirty: false,
        updatedAt: '2026-12-13T01:00:00.000Z',
      }),
    ).rejects.toThrow(/valid encrypted envelope/i);
  });

  it('upgrades an existing v1 IndexedDB database to v2 preserving existing stores', async () => {
    const dbName = `xtracker-test-v1-upgrade-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    createdDatabases.push(dbName);
    const record = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ legacy: true }, record.key, record.kdf);

    // Seed a legacy v1 DB directly
    const legacyDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('cryptoKeys');
        db.createObjectStore('credentials');
        db.createObjectStore('settings');
        const q = db.createObjectStore('offlineQueue', { keyPath: 'id' });
        q.createIndex('by_createdAt', 'createdAt', { unique: false });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    await new Promise<void>((resolve, reject) => {
      const tx = legacyDb.transaction(['cryptoKeys', 'offlineQueue'], 'readwrite');
      tx.objectStore('cryptoKeys').put(record, 'primary');
      tx.objectStore('offlineQueue').add({
        id: 'legacy-q',
        path: buildInboxPath('dev-legacy', 1_700_000_000_000),
        envelope,
        createdAt: '2026-12-13T00:00:00.000Z',
        attempts: 0,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    legacyDb.close();

    // Open with v2 LocalVault
    const upgraded = createLocalVault(dbName);
    openedVaults.push(upgraded);
    expect((await upgraded.getVaultKey())?.kdf).toEqual(record.kdf);
    expect(await upgraded.countQueuedCaptures()).toBe(1);
    await upgraded.saveCachedDoc({
      kind: 'graph',
      envelope,
      dirty: false,
      updatedAt: '2026-12-13T01:00:00.000Z',
    });
    expect((await upgraded.getCachedDoc('graph'))?.envelope).toEqual(envelope);
  });
});
