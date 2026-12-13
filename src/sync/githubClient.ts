import {
  base64ToBytes,
  buildInboxPath,
  bytesToBase64,
  decryptJson,
  encryptJson,
  isValidInboxPath,
  validateEnvelope,
  type EncryptedEnvelope,
  type KdfParams,
} from '../vault/index.ts';
import {
  GITHUB_API_BASE_URL,
  GRAPH_FILE_PATH,
  GitHubSyncError,
  HABITS_FILE_PATH,
  INBOX_DIR_PATH,
  type FetchLike,
  type InboxFileEntry,
  type RemoteEncryptedFile,
  type RemoteEnvelopeRecord,
  type RepoAccessInfo,
} from './types.ts';

const GITHUB_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function assertSafeRepoSegment(segment: string, label: string): string {
  const trimmed = segment.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || !GITHUB_SEGMENT_REGEX.test(trimmed)) {
    throw new GitHubSyncError('INVALID_PATH', `Invalid GitHub ${label}.`);
  }
  return trimmed;
}

/**
 * Parses a GitHub repository URL (`https://github.com/owner/repo[.git]`)
 * or shorthand (`owner/repo`) into validated `{ repoOwner, repoName }`.
 */
export function parseGitHubRepoUrl(input: string): {
  repoOwner: string;
  repoName: string;
} {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new GitHubSyncError('INVALID_PATH', 'Repository URL or owner/repo is required.');
  }

  let rawPath = trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch (err) {
      throw new GitHubSyncError('INVALID_PATH', 'Invalid repository URL.', { cause: err });
    }
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:') {
      throw new GitHubSyncError('INVALID_PATH', 'Repository URL must use HTTPS.');
    }
    if (host !== 'github.com' && host !== 'www.github.com') {
      throw new GitHubSyncError('INVALID_PATH', 'Repository URL must point to github.com.');
    }
    rawPath = parsed.pathname;
  }

  const normalizedPath = rawPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  const parts = normalizedPath.split('/').filter((part) => part.length > 0);
  if (parts.length !== 2) {
    throw new GitHubSyncError(
      'INVALID_PATH',
      'Repository must be in the format "https://github.com/owner/repo" or "owner/repo".',
    );
  }

  return {
    repoOwner: assertSafeRepoSegment(parts[0], 'repository owner'),
    repoName: assertSafeRepoSegment(parts[1], 'repository name'),
  };
}

function encodeContentsPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function encodeJsonBase64(value: unknown): string {
  const json = JSON.stringify(value);
  const bytes = new Uint8Array(textEncoder.encode(json));
  return bytesToBase64(bytes);
}

function decodeBase64Json(base64Content: string, path: string): unknown {
  const compact = base64Content.replace(/\s+/g, '');
  if (!compact) {
    throw new GitHubSyncError('INVALID_RESPONSE', `Remote file "${path}" has empty content.`, {
      path,
    });
  }
  try {
    const bytes = base64ToBytes(compact);
    const json = textDecoder.decode(bytes);
    return JSON.parse(json) as unknown;
  } catch (err) {
    throw new GitHubSyncError(
      'INVALID_RESPONSE',
      `Remote file "${path}" could not be decoded as JSON.`,
      { path, cause: err },
    );
  }
}

export interface GitHubSyncClientOptions {
  repoOwner: string;
  repoName: string;
  branch: string;
  pat: string;
  apiBaseUrl?: string;
  fetchImpl?: FetchLike;
}

interface GitHubContentFileResponse {
  type?: string;
  name?: string;
  path?: string;
  sha?: string;
  size?: number;
  encoding?: string;
  content?: string;
}

interface GitHubPutResponse {
  content?: {
    path?: string;
    sha?: string;
  };
}

interface GitHubRepoResponse {
  name?: string;
  private?: boolean;
  default_branch?: string;
  owner?: {
    login?: string;
  };
}

/**
 * Browser-only GitHub REST Contents API client for syncing encrypted vault files.
 * Never logs or exposes the Fine-Grained PAT in errors.
 */
export class GitHubSyncClient {
  private readonly repoOwner: string;
  private readonly repoName: string;
  private readonly branch: string;
  private readonly pat: string;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: GitHubSyncClientOptions) {
    this.repoOwner = assertSafeRepoSegment(options.repoOwner, 'repository owner');
    this.repoName = assertSafeRepoSegment(options.repoName, 'repository name');
    const branch = options.branch.trim();
    const pat = options.pat.trim();
    if (!branch) {
      throw new GitHubSyncError('INVALID_PATH', 'Repository branch must be non-empty.');
    }
    if (!pat) {
      throw new GitHubSyncError('UNAUTHORIZED', 'Fine-Grained PAT must be non-empty.');
    }

    this.branch = branch;
    this.pat = pat;
    this.apiBaseUrl = (options.apiBaseUrl ?? GITHUB_API_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private repoBaseUrl(): string {
    return `${this.apiBaseUrl}/repos/${encodeURIComponent(this.repoOwner)}/${encodeURIComponent(this.repoName)}`;
  }

  private async requestJson<T>(
    url: string,
    init: { method: string; body?: string; path?: string },
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${this.pat}`,
    };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method,
        headers,
        // Bypass browser HTTP cache on GitHub Contents GETs without custom headers that break CORS
        ...(init.method === 'GET' ? { cache: 'no-store' as RequestCache } : {}),
        ...(init.body !== undefined ? { body: init.body } : {}),
      });
    } catch (err) {
      throw new GitHubSyncError(
        'NETWORK_ERROR',
        'Network error while communicating with GitHub.',
        { path: init.path, cause: err },
      );
    }

    if (!response.ok) {
      throw this.mapHttpError(response, init.path);
    }

    try {
      return (await response.json()) as T;
    } catch (err) {
      throw new GitHubSyncError(
        'INVALID_RESPONSE',
        'GitHub API returned malformed JSON.',
        { status: response.status, path: init.path, cause: err },
      );
    }
  }

  private mapHttpError(response: Response, path?: string): GitHubSyncError {
    const { status } = response;
    if (status === 401) {
      return new GitHubSyncError(
        'UNAUTHORIZED',
        'GitHub authentication failed (401). Check your Fine-Grained PAT.',
        { status, path },
      );
    }
    if (status === 403) {
      const remaining = response.headers.get('x-ratelimit-remaining');
      if (remaining === '0') {
        return new GitHubSyncError('RATE_LIMITED', 'GitHub API rate limit exceeded (403).', {
          status,
          path,
        });
      }
      return new GitHubSyncError(
        'FORBIDDEN',
        'GitHub access forbidden (403). Verify repository permissions on your PAT.',
        { status, path },
      );
    }
    if (status === 404) {
      return new GitHubSyncError(
        'NOT_FOUND',
        path ? `Remote path "${path}" was not found (404).` : 'GitHub repository was not found (404).',
        { status, path },
      );
    }
    if (status === 409 || status === 422) {
      return new GitHubSyncError(
        'CONFLICT',
        path
          ? `Remote write conflict for "${path}" (${status}).`
          : `GitHub request conflict (${status}).`,
        { status, path },
      );
    }
    if (status === 429) {
      return new GitHubSyncError('RATE_LIMITED', 'GitHub API rate limit exceeded (429).', {
        status,
        path,
      });
    }
    return new GitHubSyncError(
      'INVALID_RESPONSE',
      `Unexpected GitHub API status ${status}.`,
      { status, path },
    );
  }

  /** Verifies that the configured repository is accessible with the PAT. */
  async verifyRepoAccess(): Promise<RepoAccessInfo> {
    const data = await this.requestJson<GitHubRepoResponse>(this.repoBaseUrl(), {
      method: 'GET',
    });

    if (typeof data.name !== 'string' || typeof data.owner?.login !== 'string') {
      throw new GitHubSyncError(
        'INVALID_RESPONSE',
        'GitHub repository response was missing expected fields.',
      );
    }

    return {
      owner: data.owner.login,
      name: data.name,
      defaultBranch:
        typeof data.default_branch === 'string' && data.default_branch.trim()
          ? data.default_branch
          : this.branch,
      private: Boolean(data.private),
    };
  }

  /** Verifies that the configured or specified branch exists in the repository. */
  async verifyBranchExists(branch = this.branch): Promise<void> {
    const cleanBranch = branch.trim();
    if (!cleanBranch) {
      throw new GitHubSyncError('INVALID_PATH', 'Repository branch must be non-empty.');
    }
    const url = `${this.repoBaseUrl()}/branches/${encodeURIComponent(cleanBranch)}`;
    await this.requestJson<unknown>(url, {
      method: 'GET',
      path: cleanBranch,
    });
  }

  /** Reads and validates an encrypted envelope from the repository (`null` on 404). */
  async readEncryptedEnvelope(path: string): Promise<RemoteEnvelopeRecord | null> {
    const url = `${this.repoBaseUrl()}/contents/${encodeContentsPath(path)}?ref=${encodeURIComponent(this.branch)}`;

    let data: GitHubContentFileResponse;
    try {
      data = await this.requestJson<GitHubContentFileResponse>(url, {
        method: 'GET',
        path,
      });
    } catch (err) {
      if (err instanceof GitHubSyncError && err.code === 'NOT_FOUND') {
        return null;
      }
      throw err;
    }

    if (
      Array.isArray(data) ||
      data.type !== 'file' ||
      typeof data.sha !== 'string' ||
      typeof data.content !== 'string'
    ) {
      throw new GitHubSyncError(
        'INVALID_RESPONSE',
        `Remote path "${path}" is not a valid file response.`,
        { path },
      );
    }

    const parsed = decodeBase64Json(data.content, path);
    if (!validateEnvelope(parsed)) {
      throw new GitHubSyncError(
        'INVALID_RESPONSE',
        `Remote file "${path}" is not a valid encrypted envelope.`,
        { path },
      );
    }

    return {
      path: data.path ?? path,
      sha: data.sha,
      envelope: parsed,
    };
  }

  /** Fetches and decrypts a remote encrypted JSON file (`null` if missing). */
  async readEncryptedJson<T>(
    path: string,
    key: CryptoKey,
  ): Promise<RemoteEncryptedFile<T> | null> {
    const record = await this.readEncryptedEnvelope(path);
    if (!record) {
      return null;
    }

    const data = await decryptJson<T>(record.envelope, key);
    return {
      path: record.path,
      sha: record.sha,
      envelope: record.envelope,
      data,
    };
  }

  private async putEncryptedEnvelope(
    path: string,
    envelope: EncryptedEnvelope,
    options: { expectedSha?: string; message: string },
  ): Promise<{ sha: string; path: string }> {
    if (!validateEnvelope(envelope)) {
      throw new GitHubSyncError('INVALID_RESPONSE', 'Refusing to upload invalid envelope.', {
        path,
      });
    }

    const url = `${this.repoBaseUrl()}/contents/${encodeContentsPath(path)}`;
    const body: Record<string, string> = {
      message: options.message,
      content: encodeJsonBase64(envelope),
      branch: this.branch,
    };
    if (options.expectedSha !== undefined) {
      body.sha = options.expectedSha;
    }

    const response = await this.requestJson<GitHubPutResponse>(url, {
      method: 'PUT',
      body: JSON.stringify(body),
      path,
    });

    const sha = response.content?.sha;
    const responsePath = response.content?.path ?? path;
    if (typeof sha !== 'string' || sha.length === 0) {
      throw new GitHubSyncError(
        'INVALID_RESPONSE',
        `GitHub upload response for "${path}" was missing content.sha.`,
        { path },
      );
    }

    return { sha, path: responsePath };
  }

  /** Writes `/graph.enc.json` with optional optimistic-concurrency `expectedSha`. */
  writeGraphEnvelope(
    envelope: EncryptedEnvelope,
    expectedSha?: string,
    message = 'chore(vault): update graph.enc.json',
  ): Promise<{ sha: string; path: string }> {
    return this.putEncryptedEnvelope(GRAPH_FILE_PATH, envelope, {
      expectedSha,
      message,
    });
  }

  /** Writes `/habits.enc.json` with optional optimistic-concurrency `expectedSha`. */
  writeHabitsEnvelope(
    envelope: EncryptedEnvelope,
    expectedSha?: string,
    message = 'chore(vault): update habits.enc.json',
  ): Promise<{ sha: string; path: string }> {
    return this.putEncryptedEnvelope(HABITS_FILE_PATH, envelope, {
      expectedSha,
      message,
    });
  }

  async writeGraphJson<T>(
    payload: T,
    key: CryptoKey,
    kdf: KdfParams,
    expectedSha?: string,
  ): Promise<{ sha: string; path: string }> {
    const envelope = await encryptJson(payload, key, kdf);
    return this.writeGraphEnvelope(envelope, expectedSha);
  }

  async writeHabitsJson<T>(
    payload: T,
    key: CryptoKey,
    kdf: KdfParams,
    expectedSha?: string,
  ): Promise<{ sha: string; path: string }> {
    const envelope = await encryptJson(payload, key, kdf);
    return this.writeHabitsEnvelope(envelope, expectedSha);
  }

  /**
   * Appends a new encrypted capture to `/inbox/<timestamp>-<device>.enc.json`.
   * Strictly append-only: never sends `sha` so existing files cannot be overwritten.
   */
  async appendInboxEnvelope(
    path: string,
    envelope: EncryptedEnvelope,
    message = 'chore(inbox): append capture',
  ): Promise<{ sha: string; path: string }> {
    if (!isValidInboxPath(path)) {
      throw new GitHubSyncError('INVALID_PATH', `Invalid append-only inbox path: "${path}".`, {
        path,
      });
    }
    return this.putEncryptedEnvelope(path, envelope, { message });
  }

  async appendInboxJson<T>(
    payload: T,
    key: CryptoKey,
    kdf: KdfParams,
    deviceId: string,
    timestampMs = Date.now(),
    nonce?: string,
  ): Promise<{ sha: string; path: string; envelope: EncryptedEnvelope }> {
    const path = buildInboxPath(deviceId, timestampMs, nonce);
    const envelope = await encryptJson(payload, key, kdf);
    const result = await this.appendInboxEnvelope(path, envelope);
    return {
      sha: result.sha,
      path: result.path,
      envelope,
    };
  }

  /** Lists encrypted capture files in `/inbox/`, sorted ascending by filename (`[]` on 404). */
  async listInboxFiles(): Promise<InboxFileEntry[]> {
    const url = `${this.repoBaseUrl()}/contents/${encodeContentsPath(INBOX_DIR_PATH)}?ref=${encodeURIComponent(this.branch)}`;

    let data: unknown;
    try {
      data = await this.requestJson<unknown>(url, {
        method: 'GET',
        path: INBOX_DIR_PATH,
      });
    } catch (err) {
      if (err instanceof GitHubSyncError && err.code === 'NOT_FOUND') {
        return [];
      }
      throw err;
    }

    if (!Array.isArray(data)) {
      throw new GitHubSyncError(
        'INVALID_RESPONSE',
        'Expected directory listing array for /inbox/.',
        { path: INBOX_DIR_PATH },
      );
    }

    const entries: InboxFileEntry[] = [];
    for (const raw of data) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as GitHubContentFileResponse;
      if (
        item.type === 'file' &&
        typeof item.name === 'string' &&
        typeof item.path === 'string' &&
        typeof item.sha === 'string' &&
        isValidInboxPath(item.path)
      ) {
        entries.push({
          name: item.name,
          path: item.path,
          sha: item.sha,
          size: typeof item.size === 'number' ? item.size : 0,
        });
      }
    }

    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Deletes a processed `/inbox/*.enc.json` file by path and SHA during Merge cleanup. */
  async deleteInboxFile(
    path: string,
    sha: string,
    message = 'chore(inbox): compact processed capture',
  ): Promise<void> {
    if (!isValidInboxPath(path)) {
      throw new GitHubSyncError('INVALID_PATH', `Invalid inbox path for deletion: "${path}".`, {
        path,
      });
    }
    const cleanSha = sha.trim();
    if (!cleanSha) {
      throw new GitHubSyncError('INVALID_PATH', 'File SHA is required to delete an inbox file.', {
        path,
      });
    }

    const url = `${this.repoBaseUrl()}/contents/${encodeContentsPath(path)}`;
    await this.requestJson<unknown>(url, {
      method: 'DELETE',
      body: JSON.stringify({
        message,
        sha: cleanSha,
        branch: this.branch,
      }),
      path,
    });
  }
}
