import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WIP_CAP_PER_DOMAIN,
  LocalVault,
  bytesToBase64,
  createLocalVault,
  decryptJson,
  deleteLocalVaultDatabase,
  encryptJson,
  initializeVaultKey,
} from '../vault/index.ts';
import {
  MIN_PASSPHRASE_LENGTH,
  completeDeviceOnboarding,
  validateOnboardingInput,
} from './onboarding.ts';
import { GRAPH_FILE_PATH, type FetchLike } from './types.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const WRONG_PASSPHRASE = 'wrong-passphrase-not-real';
const DUMMY_PAT = 'github_pat_dummy_test_value';

const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function createTestVault(suffix: string): LocalVault {
  const dbName = `xtracker-onboard-test-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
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

describe('validateOnboardingInput', () => {
  it('validates repo URL, PAT, passphrase length, and confirmation', () => {
    const bad = validateOnboardingInput(
      {
        repoUrl: 'https://gitlab.com/user/repo',
        pat: '   ',
        passphrase: 'short',
        confirmPassphrase: 'different',
      },
      { requireConfirmation: true },
    );

    expect(bad.valid).toBe(false);
    if (!bad.valid) {
      expect(bad.errors.repoUrl).toBeTruthy();
      expect(bad.errors.pat).toBeTruthy();
      expect(bad.errors.passphrase).toContain(String(MIN_PASSPHRASE_LENGTH));
      expect(bad.errors.confirmPassphrase).toBeTruthy();
    }

    const okWithoutLlm = validateOnboardingInput(
      {
        repoUrl: 'https://github.com/example-owner/xTracker_Data',
        pat: DUMMY_PAT,
        passphrase: TEST_PASSPHRASE,
        confirmPassphrase: TEST_PASSPHRASE,
      },
      { requireConfirmation: true },
    );
    expect(okWithoutLlm.valid).toBe(true);
    if (okWithoutLlm.valid) {
      expect(okWithoutLlm.parsed.llmApiKey).toBeUndefined();
    }

    const okWithLlm = validateOnboardingInput({
      repoUrl: 'example-owner/xTracker_Data',
      pat: DUMMY_PAT,
      passphrase: TEST_PASSPHRASE,
      llmApiKey: 'dummy-llm-key-not-real',
    });
    expect(okWithLlm.valid).toBe(true);
    if (okWithLlm.valid) {
      expect(okWithLlm.parsed.llmApiKey).toBe('dummy-llm-key-not-real');
    }
  });
});

describe('completeDeviceOnboarding', () => {
  it('initializes a brand-new empty vault without saving the passphrase', async () => {
    const vault = createTestVault('init');

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/example-owner/xTracker_Data')) {
        return new Response(
          JSON.stringify({
            name: 'xTracker_Data',
            private: true,
            default_branch: 'main',
            owner: { login: 'example-owner' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    const result = await completeDeviceOnboarding(
      {
        repoUrl: 'https://github.com/example-owner/xTracker_Data',
        pat: DUMMY_PAT,
        passphrase: TEST_PASSPHRASE,
        confirmPassphrase: TEST_PASSPHRASE,
      },
      { vault, fetchImpl },
    );

    expect(result.mode).toBe('initialized');
    expect(result.settings.defaultWipCapPerDomain).toBe(DEFAULT_WIP_CAP_PER_DOMAIN);

    const savedKey = await vault.getVaultKey();
    expect(savedKey?.key.extractable).toBe(false);

    const savedCreds = await vault.getCredentials();
    expect(savedCreds).toMatchObject({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
    });
    expect(JSON.stringify(savedCreds)).not.toContain(TEST_PASSPHRASE);
  });

  it('unlocks an existing remote vault using the remote salt and decrypts existing data', async () => {
    const vault = createTestVault('unlock');
    const existing = await initializeVaultKey(TEST_PASSPHRASE);
    const remoteData = { schemaVersion: 1, title: 'Existing Graph' };
    const remoteEnvelope = await encryptJson(remoteData, existing.key, existing.kdf);
    const contentBase64 = bytesToBase64(
      new TextEncoder().encode(JSON.stringify(remoteEnvelope)),
    );

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/example-owner/xTracker_Data')) {
        return new Response(
          JSON.stringify({
            name: 'xTracker_Data',
            private: true,
            default_branch: 'main',
            owner: { login: 'example-owner' },
          }),
          { status: 200 },
        );
      }
      if (url.includes(`/contents/${GRAPH_FILE_PATH}`)) {
        return new Response(
          JSON.stringify({
            type: 'file',
            name: GRAPH_FILE_PATH,
            path: GRAPH_FILE_PATH,
            sha: 'graph-sha-1',
            encoding: 'base64',
            content: contentBase64,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    const result = await completeDeviceOnboarding(
      {
        repoUrl: 'example-owner/xTracker_Data',
        pat: DUMMY_PAT,
        passphrase: TEST_PASSPHRASE,
      },
      { vault, fetchImpl },
    );

    expect(result.mode).toBe('unlocked');
    const savedKey = await vault.getVaultKey();
    expect(savedKey?.key.extractable).toBe(false);
    expect(savedKey?.kdf).toEqual(existing.kdf);

    const decrypted = await decryptJson<typeof remoteData>(remoteEnvelope, savedKey!.key);
    expect(decrypted).toEqual(remoteData);
  });

  it('rejects wrong passphrase for an existing remote vault and leaves LocalVault empty', async () => {
    const vault = createTestVault('wrong-pass');
    const existing = await initializeVaultKey(TEST_PASSPHRASE);
    const remoteEnvelope = await encryptJson({ ok: true }, existing.key, existing.kdf);
    const contentBase64 = bytesToBase64(
      new TextEncoder().encode(JSON.stringify(remoteEnvelope)),
    );

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/example-owner/xTracker_Data')) {
        return new Response(
          JSON.stringify({
            name: 'xTracker_Data',
            private: true,
            default_branch: 'main',
            owner: { login: 'example-owner' },
          }),
          { status: 200 },
        );
      }
      if (url.includes(`/contents/${GRAPH_FILE_PATH}`)) {
        return new Response(
          JSON.stringify({
            type: 'file',
            name: GRAPH_FILE_PATH,
            path: GRAPH_FILE_PATH,
            sha: 'graph-sha-1',
            encoding: 'base64',
            content: contentBase64,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    await expect(
      completeDeviceOnboarding(
        {
          repoUrl: 'example-owner/xTracker_Data',
          pat: DUMMY_PAT,
          passphrase: WRONG_PASSPHRASE,
        },
        { vault, fetchImpl },
      ),
    ).rejects.toThrow(/Incorrect master passphrase/i);

    expect(await vault.getVaultKey()).toBeNull();
    expect(await vault.getCredentials()).toBeNull();
    expect(await vault.getSettings()).toBeNull();
  });

  it('rejects invalid PAT (401) and leaves LocalVault empty', async () => {
    const vault = createTestVault('bad-pat');
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });

    await expect(
      completeDeviceOnboarding(
        {
          repoUrl: 'example-owner/xTracker_Data',
          pat: DUMMY_PAT,
          passphrase: TEST_PASSPHRASE,
        },
        { vault, fetchImpl },
      ),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    expect(await vault.getVaultKey()).toBeNull();
    expect(await vault.getCredentials()).toBeNull();
  });

  it('unlocks from /inbox/*.enc.json when graph/habits do not exist and preserves queuedCount', async () => {
    const vault = createTestVault('inbox-unlock');
    const existing = await initializeVaultKey(TEST_PASSPHRASE);
    const inboxEnvelope = await encryptJson({ raw: 'first-capture' }, existing.key, existing.kdf);
    const inboxB64 = bytesToBase64(new TextEncoder().encode(JSON.stringify(inboxEnvelope)));

    // Pre-existing local offline item
    await vault.enqueueCapture({
      id: 'local-q-1',
      path: 'inbox/1700000000000-dev-local.enc.json',
      envelope: inboxEnvelope,
      createdAt: '2026-12-13T00:00:00.000Z',
    });

    const inboxPath = 'inbox/1700000000000-dev-remote.enc.json';
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/example-owner/xTracker_Data')) {
        return new Response(
          JSON.stringify({
            name: 'xTracker_Data',
            private: true,
            default_branch: 'main',
            owner: { login: 'example-owner' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/contents/inbox?')) {
        return new Response(
          JSON.stringify([
            {
              type: 'file',
              name: '1700000000000-dev-remote.enc.json',
              path: inboxPath,
              sha: 'inbox-sha-1',
              size: inboxB64.length,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes(`/contents/${encodeURIComponent('inbox')}/${encodeURIComponent('1700000000000-dev-remote.enc.json')}`)) {
        return new Response(
          JSON.stringify({
            type: 'file',
            name: '1700000000000-dev-remote.enc.json',
            path: inboxPath,
            sha: 'inbox-sha-1',
            encoding: 'base64',
            content: inboxB64,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };

    const result = await completeDeviceOnboarding(
      {
        repoUrl: 'example-owner/xTracker_Data',
        pat: DUMMY_PAT,
        passphrase: TEST_PASSPHRASE,
      },
      { vault, fetchImpl },
    );

    expect(result.mode).toBe('unlocked');
    expect(result.queuedCount).toBe(1);
    const savedKey = await vault.getVaultKey();
    expect(savedKey?.kdf).toEqual(existing.kdf);
  });

  it('rejects public repositories and nonexistent explicit branches without writing to LocalVault', async () => {
    const publicVault = createTestVault('public-repo');
    const publicFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          name: 'xTracker_Data',
          private: false,
          default_branch: 'main',
          owner: { login: 'example-owner' },
        }),
        { status: 200 },
      );

    await expect(
      completeDeviceOnboarding(
        {
          repoUrl: 'example-owner/xTracker_Data',
          pat: DUMMY_PAT,
          passphrase: TEST_PASSPHRASE,
        },
        { vault: publicVault, fetchImpl: publicFetch },
      ),
    ).rejects.toThrow(/must be private/i);

    const branchVault = createTestVault('bad-branch');
    const branchFetch: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/example-owner/xTracker_Data')) {
        return new Response(
          JSON.stringify({
            name: 'xTracker_Data',
            private: true,
            default_branch: 'main',
            owner: { login: 'example-owner' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: 'Branch not found' }), { status: 404 });
    };

    await expect(
      completeDeviceOnboarding(
        {
          repoUrl: 'example-owner/xTracker_Data',
          branch: 'typo-branch',
          pat: DUMMY_PAT,
          passphrase: TEST_PASSPHRASE,
        },
        { vault: branchVault, fetchImpl: branchFetch },
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(await branchVault.getVaultKey()).toBeNull();
    expect(await branchVault.getCredentials()).toBeNull();
  });
});
