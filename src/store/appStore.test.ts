import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LocalVault,
  buildInboxPath,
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
});
