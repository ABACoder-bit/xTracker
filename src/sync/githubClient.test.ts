import { describe, expect, it } from 'vitest';
import { bytesToBase64, initializeVaultKey } from '../vault/index.ts';
import { GitHubSyncClient, parseGitHubRepoUrl } from './githubClient.ts';
import {
  GRAPH_FILE_PATH,
  GitHubSyncError,
  HABITS_FILE_PATH,
  type FetchLike,
} from './types.ts';

const DUMMY_PAT = 'github_pat_dummy_test_value';
const TEST_PASSPHRASE = 'test-passphrase-not-real';

interface StoredRemoteFile {
  sha: string;
  contentBase64: string;
}

function encodeContentWithNewlines(json: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  const b64 = bytesToBase64(bytes);
  return b64.match(/.{1,60}/g)?.join('\n') ?? b64;
}

function createMockGitHubFetch(options?: {
  owner?: string;
  repo?: string;
  defaultBranch?: string;
  initialFiles?: Record<string, StoredRemoteFile>;
  forceStatus?: { status: number; headers?: Record<string, string> };
  throwNetworkError?: boolean;
}): {
  fetchImpl: FetchLike;
  files: Map<string, StoredRemoteFile>;
  calls: Array<{
    method: string;
    url: string;
    cache?: RequestCache;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  }>;
} {
  const owner = options?.owner ?? 'example-owner';
  const repo = options?.repo ?? 'xTracker_Data';
  const defaultBranch = options?.defaultBranch ?? 'main';
  const files = new Map<string, StoredRemoteFile>(
    Object.entries(options?.initialFiles ?? {}),
  );
  const calls: Array<{
    method: string;
    url: string;
    cache?: RequestCache;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  }> = [];
  let seq = 1;

  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({
      method,
      url,
      cache: init?.cache,
      headers: init?.headers as Record<string, string> | undefined,
      body,
    });

    if (options?.throwNetworkError) {
      throw new TypeError('Failed to fetch');
    }

    if (options?.forceStatus) {
      return new Response(JSON.stringify({ message: 'Forced error' }), {
        status: options.forceStatus.status,
        headers: options.forceStatus.headers,
      });
    }

    const parsed = new URL(url);
    const repoPrefix = `/repos/${owner}/${repo}`;

    if (parsed.pathname === repoPrefix && method === 'GET') {
      return new Response(
        JSON.stringify({
          name: repo,
          private: true,
          default_branch: defaultBranch,
          owner: { login: owner },
        }),
        { status: 200 },
      );
    }

    const contentsPrefix = `${repoPrefix}/contents/`;
    if (parsed.pathname.startsWith(`${repoPrefix}/branches/`) && method === 'GET') {
      const branch = decodeURIComponent(
        parsed.pathname.slice(`${repoPrefix}/branches/`.length),
      );
      if (branch === defaultBranch) {
        return new Response(JSON.stringify({ name: branch }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Branch not found' }), { status: 404 });
    }

    if (parsed.pathname.startsWith(contentsPrefix)) {
      const path = decodeURIComponent(parsed.pathname.slice(contentsPrefix.length));

      if (method === 'GET' && path === 'inbox') {
        const list = Array.from(files.entries())
          .filter(([filePath]) => filePath.startsWith('inbox/'))
          .map(([filePath, entry]) => ({
            type: 'file',
            name: filePath.slice('inbox/'.length),
            path: filePath,
            sha: entry.sha,
            size: entry.contentBase64.length,
          }));
        if (list.length === 0) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(JSON.stringify(list), { status: 200 });
      }

      if (method === 'GET') {
        const file = files.get(path);
        if (!file) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            type: 'file',
            name: path.split('/').pop(),
            path,
            sha: file.sha,
            encoding: 'base64',
            content: file.contentBase64,
          }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        const existing = files.get(path);
        const sentSha = typeof body?.sha === 'string' ? body.sha : undefined;
        if (existing && sentSha !== existing.sha) {
          return new Response(JSON.stringify({ message: 'SHA conflict' }), {
            status: existing && !sentSha ? 422 : 409,
          });
        }
        if (!existing && sentSha) {
          return new Response(JSON.stringify({ message: 'SHA mismatch' }), { status: 409 });
        }

        const newSha = `sha-${seq++}`;
        const contentBase64 = String(body?.content ?? '');
        files.set(path, { sha: newSha, contentBase64 });
        return new Response(
          JSON.stringify({
            content: { path, sha: newSha },
          }),
          { status: existing ? 200 : 201 },
        );
      }

      if (method === 'DELETE') {
        const existing = files.get(path);
        if (!existing) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        if (body?.sha !== existing.sha) {
          return new Response(JSON.stringify({ message: 'Conflict' }), { status: 409 });
        }
        files.delete(path);
        return new Response(JSON.stringify({ commit: { sha: `del-${seq++}` } }), {
          status: 200,
        });
      }
    }

    return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
  };

  return { fetchImpl, files, calls };
}

describe('parseGitHubRepoUrl', () => {
  it('parses valid GitHub URLs and owner/repo shorthand', () => {
    expect(parseGitHubRepoUrl('https://github.com/ABACoder-bit/xTracker_Data')).toEqual({
      repoOwner: 'ABACoder-bit',
      repoName: 'xTracker_Data',
    });
    expect(parseGitHubRepoUrl('https://github.com/ABACoder-bit/xTracker_Data.git/')).toEqual({
      repoOwner: 'ABACoder-bit',
      repoName: 'xTracker_Data',
    });
    expect(parseGitHubRepoUrl('ABACoder-bit/xTracker_Data')).toEqual({
      repoOwner: 'ABACoder-bit',
      repoName: 'xTracker_Data',
    });
  });

  it('rejects invalid hosts, non-HTTPS URLs, traversal segments, and malformed inputs', () => {
    expect(() => parseGitHubRepoUrl('http://github.com/user/repo')).toThrow(GitHubSyncError);
    expect(() => parseGitHubRepoUrl('ftp://github.com/user/repo')).toThrow(GitHubSyncError);
    expect(() => parseGitHubRepoUrl('https://gitlab.com/user/repo')).toThrow(GitHubSyncError);
    expect(() => parseGitHubRepoUrl('https://github.com/user/repo/extra')).toThrow(
      GitHubSyncError,
    );
    expect(() => parseGitHubRepoUrl('../secret')).toThrow(GitHubSyncError);
    expect(() => parseGitHubRepoUrl('')).toThrow(GitHubSyncError);
  });
});

describe('GitHubSyncClient', () => {
  it('verifies repository access and maps HTTP/network errors without leaking PAT', async () => {
    const okMock = createMockGitHubFetch();
    const okClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: okMock.fetchImpl,
    });

    await expect(okClient.verifyRepoAccess()).resolves.toEqual({
      owner: 'example-owner',
      name: 'xTracker_Data',
      defaultBranch: 'main',
      private: true,
    });

    const cases: Array<{
      label: string;
      forceStatus?: { status: number; headers?: Record<string, string> };
      throwNetworkError?: boolean;
      expectedCode: string;
    }> = [
      { label: '401', forceStatus: { status: 401 }, expectedCode: 'UNAUTHORIZED' },
      { label: '403 forbidden', forceStatus: { status: 403 }, expectedCode: 'FORBIDDEN' },
      {
        label: '403 rate limited',
        forceStatus: { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
        expectedCode: 'RATE_LIMITED',
      },
      { label: '404', forceStatus: { status: 404 }, expectedCode: 'NOT_FOUND' },
      { label: '429', forceStatus: { status: 429 }, expectedCode: 'RATE_LIMITED' },
      { label: 'network', throwNetworkError: true, expectedCode: 'NETWORK_ERROR' },
    ];

    for (const testCase of cases) {
      const mock = createMockGitHubFetch(testCase);
      const client = new GitHubSyncClient({
        repoOwner: 'example-owner',
        repoName: 'xTracker_Data',
        branch: 'main',
        pat: DUMMY_PAT,
        fetchImpl: mock.fetchImpl,
      });

      try {
        await client.verifyRepoAccess();
        throw new Error(`Expected ${testCase.label} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(GitHubSyncError);
        const syncErr = err as GitHubSyncError;
        expect(syncErr.code).toBe(testCase.expectedCode);
        expect(syncErr.message).not.toContain(DUMMY_PAT);
      }
    }
  });

  it('round-trips graph.enc.json and habits.enc.json with SHA optimistic locking', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const mock = createMockGitHubFetch();
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    expect(await client.readEncryptedJson(GRAPH_FILE_PATH, key)).toBeNull();

    const graphPayload = { schemaVersion: 1, nodes: [{ id: 'n1', title: 'Ship Task 3' }] };
    const createdGraph = await client.writeGraphJson(graphPayload, key, kdf);
    expect(createdGraph.path).toBe(GRAPH_FILE_PATH);

    // Simulate newline-wrapped base64 from GitHub API
    const stored = mock.files.get(GRAPH_FILE_PATH)!;
    const rawEnvelope = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(stored.contentBase64), (c) => c.charCodeAt(0))),
    );
    mock.files.set(GRAPH_FILE_PATH, {
      sha: stored.sha,
      contentBase64: encodeContentWithNewlines(rawEnvelope),
    });

    const loadedGraph = await client.readEncryptedJson<typeof graphPayload>(
      GRAPH_FILE_PATH,
      key,
    );
    expect(loadedGraph?.sha).toBe(createdGraph.sha);
    expect(loadedGraph?.data).toEqual(graphPayload);

    // Wrong SHA fails with CONFLICT
    await expect(
      client.writeGraphJson({ schemaVersion: 1, nodes: [] }, key, kdf, 'stale-sha'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Correct SHA succeeds
    const updatedGraph = await client.writeGraphJson(
      { schemaVersion: 1, nodes: [{ id: 'n1', title: 'Updated' }] },
      key,
      kdf,
      createdGraph.sha,
    );
    expect(updatedGraph.sha).not.toBe(createdGraph.sha);

    const habitsPayload = { schemaVersion: 1, habits: [{ id: 'h1', title: 'Walk' }] };
    const createdHabits = await client.writeHabitsJson(habitsPayload, key, kdf);
    expect(createdHabits.path).toBe(HABITS_FILE_PATH);
    const loadedHabits = await client.readEncryptedJson<typeof habitsPayload>(
      HABITS_FILE_PATH,
      key,
    );
    expect(loadedHabits?.data).toEqual(habitsPayload);
  });

  it('enforces strictly append-only /inbox/ writes, directory listing, and merge deletion', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const mock = createMockGitHubFetch();
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    expect(await client.listInboxFiles()).toEqual([]);

    const first = await client.appendInboxJson(
      { raw: 'capture two' },
      key,
      kdf,
      'dev-1',
      1_700_000_002_000,
    );
    const second = await client.appendInboxJson(
      { raw: 'capture one' },
      key,
      kdf,
      'dev-1',
      1_700_000_001_000,
    );

    const putCalls = mock.calls.filter((call) => call.method === 'PUT');
    expect(putCalls).toHaveLength(2);
    for (const call of putCalls) {
      expect(call.body).not.toHaveProperty('sha');
    }

    // Attempting to overwrite existing inbox path fails with CONFLICT (422)
    await expect(client.appendInboxEnvelope(first.path, first.envelope)).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    // Traversal path is rejected client-side
    await expect(
      client.appendInboxEnvelope('../graph.enc.json', first.envelope),
    ).rejects.toMatchObject({ code: 'INVALID_PATH' });

    const listed = await client.listInboxFiles();
    expect(listed.map((f) => f.path)).toEqual([second.path, first.path]);

    await client.deleteInboxFile(second.path, second.sha);
    const afterDelete = await client.listInboxFiles();
    expect(afterDelete.map((f) => f.path)).toEqual([first.path]);

    // Deleting with invalid path or empty SHA rejects cleanly
    await expect(client.deleteInboxFile('../bad.enc.json', first.sha)).rejects.toMatchObject({
      code: 'INVALID_PATH',
    });
    await expect(client.deleteInboxFile(first.path, '   ')).rejects.toMatchObject({
      code: 'INVALID_PATH',
    });

    // Verifies existing vs missing branches
    await expect(client.verifyBranchExists('main')).resolves.toBeUndefined();
    await expect(client.verifyBranchExists('nonexistent-branch')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('ignores non-.enc.json files in /inbox/ and rejects malformed remote envelopes', async () => {
    const mock = createMockGitHubFetch({
      initialFiles: {
        'inbox/README.md': { sha: 'readme-sha', contentBase64: encodeContentWithNewlines({ note: 'ignore' }) },
        'graph.enc.json': { sha: 'bad-env-sha', contentBase64: encodeContentWithNewlines({ notAnEnvelope: true }) },
      },
    });
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    expect(await client.listInboxFiles()).toEqual([]);
    await expect(client.readEncryptedEnvelope(GRAPH_FILE_PATH)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('uses fetch cache: no-store on GET requests without adding non-CORS headers', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const mock = createMockGitHubFetch();
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    await client.verifyRepoAccess();
    const uploaded = await client.appendInboxJson(
      { raw: 'freshness check' },
      key,
      kdf,
      'dev-cache',
      1_700_000_003_000,
    );
    await client.listInboxFiles();
    await client.deleteInboxFile(uploaded.path, uploaded.sha);

    const getCalls = mock.calls.filter((c) => c.method === 'GET');
    expect(getCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of getCalls) {
      expect(call.cache).toBe('no-store');
      expect(call.headers?.['Cache-Control']).toBeUndefined();
      expect(call.headers?.Pragma).toBeUndefined();
    }

    const writeCalls = mock.calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE');
    expect(writeCalls.length).toBe(2);
    for (const call of writeCalls) {
      expect(call.cache).toBeUndefined();
    }
  });

  it('handles www.github.com URLs, stale delete SHA 409 conflicts, malformed 200 JSON, and incomplete repo responses', async () => {
    expect(parseGitHubRepoUrl('https://www.github.com/example-owner/xTracker_Data.git')).toEqual({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
    });

    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const mock = createMockGitHubFetch();
    const client = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: mock.fetchImpl,
    });

    const uploaded = await client.appendInboxJson(
      { raw: 'delete conflict check' },
      key,
      kdf,
      'dev-del',
      1_700_000_004_000,
    );
    await expect(
      client.deleteInboxFile(uploaded.path, 'stale-sha-value'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const nonJsonClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: async () => new Response('not valid json {{{', { status: 200 }),
    });
    await expect(nonJsonClient.verifyRepoAccess()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });

    const missingOwnerClient = new GitHubSyncClient({
      repoOwner: 'example-owner',
      repoName: 'xTracker_Data',
      branch: 'main',
      pat: DUMMY_PAT,
      fetchImpl: async () =>
        new Response(JSON.stringify({ name: 'xTracker_Data', private: true }), { status: 200 }),
    });
    await expect(missingOwnerClient.verifyRepoAccess()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});
