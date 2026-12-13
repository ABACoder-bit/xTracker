import type { EncryptedEnvelope } from '../vault/index.ts';

export const GITHUB_API_BASE_URL = 'https://api.github.com' as const;
export const GRAPH_FILE_PATH = 'graph.enc.json' as const;
export const HABITS_FILE_PATH = 'habits.enc.json' as const;
export const INBOX_DIR_PATH = 'inbox' as const;

export type GitHubSyncErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'INVALID_PATH';

/** Typed error for GitHub REST sync operations without leaking credentials. */
export class GitHubSyncError extends Error {
  readonly code: GitHubSyncErrorCode;
  readonly status?: number;
  readonly path?: string;

  constructor(
    code: GitHubSyncErrorCode,
    message: string,
    options?: { status?: number; path?: string; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'GitHubSyncError';
    this.code = code;
    this.status = options?.status;
    this.path = options?.path;
  }
}

export type FetchLike = typeof fetch;

export interface RepoAccessInfo {
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
}

export interface RemoteEnvelopeRecord {
  path: string;
  sha: string;
  envelope: EncryptedEnvelope;
}

export interface RemoteEncryptedFile<T> {
  path: string;
  sha: string;
  envelope: EncryptedEnvelope;
  data: T;
}

export interface InboxFileEntry {
  name: string;
  path: string;
  sha: string;
  size: number;
}

export interface FlushQueueResult {
  uploaded: string[];
  failed: Array<{ id: string; path: string; error: string }>;
}
