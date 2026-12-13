import { createEmptyGraphDocument } from '../engine/index.ts';
import {
  VaultCryptoError,
  decryptJson,
  deriveVaultKey,
  encryptJson,
  initializeVaultKey,
  type DeviceSettings,
  type LocalVault,
} from '../vault/index.ts';
import { GitHubSyncClient, parseGitHubRepoUrl } from './githubClient.ts';
import {
  GRAPH_FILE_PATH,
  HABITS_FILE_PATH,
  type FetchLike,
  type RemoteEnvelopeRecord,
  type RepoAccessInfo,
} from './types.ts';

export const MIN_PASSPHRASE_LENGTH = 8;

export interface OnboardingInput {
  repoUrl: string;
  branch?: string;
  pat: string;
  passphrase: string;
  confirmPassphrase?: string;
  llmApiKey?: string;
}

export interface ParsedOnboardingInput {
  repoOwner: string;
  repoName: string;
  branch?: string;
  pat: string;
  passphrase: string;
  llmApiKey?: string;
}

export type OnboardingValidationResult =
  | { valid: true; parsed: ParsedOnboardingInput }
  | { valid: false; errors: Record<string, string> };

/** Validates onboarding form fields before making any network or crypto calls. */
export function validateOnboardingInput(
  input: OnboardingInput,
  options?: { requireConfirmation?: boolean },
): OnboardingValidationResult {
  const errors: Record<string, string> = {};

  let repoOwner = '';
  let repoName = '';
  try {
    const parsedRepo = parseGitHubRepoUrl(input.repoUrl);
    repoOwner = parsedRepo.repoOwner;
    repoName = parsedRepo.repoName;
  } catch (err) {
    errors.repoUrl = err instanceof Error ? err.message : 'Invalid GitHub repository URL.';
  }

  const pat = input.pat.trim();
  if (!pat) {
    errors.pat = 'Fine-Grained Personal Access Token is required.';
  }

  if (input.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    errors.passphrase = `Master passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  }

  const shouldConfirm =
    options?.requireConfirmation === true || input.confirmPassphrase !== undefined;
  if (shouldConfirm && input.confirmPassphrase !== input.passphrase) {
    errors.confirmPassphrase = 'Passphrases do not match.';
  }

  const trimmedBranch = input.branch?.trim();
  const trimmedLlmKey = input.llmApiKey?.trim();

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    parsed: {
      repoOwner,
      repoName,
      ...(trimmedBranch ? { branch: trimmedBranch } : {}),
      pat,
      passphrase: input.passphrase,
      ...(trimmedLlmKey ? { llmApiKey: trimmedLlmKey } : {}),
    },
  };
}

async function probeRemoteEnvelope(
  client: GitHubSyncClient,
): Promise<RemoteEnvelopeRecord | null> {
  const graph = await client.readEncryptedEnvelope(GRAPH_FILE_PATH);
  if (graph) return graph;

  const habits = await client.readEncryptedEnvelope(HABITS_FILE_PATH);
  if (habits) return habits;

  const inboxFiles = await client.listInboxFiles();
  if (inboxFiles.length > 0) {
    return client.readEncryptedEnvelope(inboxFiles[0].path);
  }

  return null;
}

export interface CompleteOnboardingResult {
  mode: 'initialized' | 'unlocked';
  repo: RepoAccessInfo;
  settings: DeviceSettings;
  queuedCount: number;
}

/**
 * Verifies GitHub repo access, initializes or unlocks the vault key via PBKDF2-SHA256,
 * and persists the non-extractable CryptoKey, credentials (never passphrase), and settings.
 */
export async function completeDeviceOnboarding(
  input: OnboardingInput,
  deps: { vault: LocalVault; fetchImpl?: FetchLike; apiBaseUrl?: string },
): Promise<CompleteOnboardingResult> {
  const validation = validateOnboardingInput(input);
  if (!validation.valid) {
    const firstError = Object.values(validation.errors)[0] ?? 'Invalid onboarding input.';
    throw new Error(firstError);
  }

  const { parsed } = validation;
  const initialClient = new GitHubSyncClient({
    repoOwner: parsed.repoOwner,
    repoName: parsed.repoName,
    branch: parsed.branch ?? 'main',
    pat: parsed.pat,
    apiBaseUrl: deps.apiBaseUrl,
    fetchImpl: deps.fetchImpl,
  });

  const repo = await initialClient.verifyRepoAccess();
  if (!repo.private) {
    throw new Error(
      'Data repository must be private. Public repositories are not supported for encrypted vault storage.',
    );
  }
  const resolvedBranch = parsed.branch ?? (repo.defaultBranch || 'main');

  const client =
    resolvedBranch === (parsed.branch ?? 'main')
      ? initialClient
      : new GitHubSyncClient({
          repoOwner: parsed.repoOwner,
          repoName: parsed.repoName,
          branch: resolvedBranch,
          pat: parsed.pat,
          apiBaseUrl: deps.apiBaseUrl,
          fetchImpl: deps.fetchImpl,
        });

  if (parsed.branch !== undefined) {
    await client.verifyBranchExists(resolvedBranch);
  }

  const existingEnvelope = await probeRemoteEnvelope(client);

  let mode: 'initialized' | 'unlocked';
  let keyRecord: Awaited<ReturnType<typeof initializeVaultKey>>;
  let initialGraphCache:
    | {
        envelope: Awaited<ReturnType<typeof encryptJson>>;
        sha: string;
        updatedAt: string;
      }
    | undefined;

  if (existingEnvelope) {
    const derivedKey = await deriveVaultKey(parsed.passphrase, existingEnvelope.envelope.kdf);
    try {
      await decryptJson(existingEnvelope.envelope, derivedKey);
    } catch (err) {
      if (err instanceof VaultCryptoError && err.code === 'DECRYPTION_FAILED') {
        throw new Error('Incorrect master passphrase for this existing vault.', { cause: err });
      }
      throw err;
    }

    mode = 'unlocked';
    keyRecord = {
      key: derivedKey,
      kdf: existingEnvelope.envelope.kdf,
      createdAt: new Date().toISOString(),
    };
  } else {
    mode = 'initialized';
    const now = new Date().toISOString();
    keyRecord = await initializeVaultKey(parsed.passphrase);
    const initialEnvelope = await encryptJson(
      createEmptyGraphDocument(now),
      keyRecord.key,
      keyRecord.kdf,
    );
    const written = await client.writeGraphEnvelope(
      initialEnvelope,
      undefined,
      'chore(vault): initialize encrypted graph vault',
    );
    initialGraphCache = {
      envelope: initialEnvelope,
      sha: written.sha,
      updatedAt: now,
    };
  }

  await deps.vault.saveVaultKey(keyRecord);
  await deps.vault.saveCredentials({
    repoOwner: parsed.repoOwner,
    repoName: parsed.repoName,
    branch: resolvedBranch,
    pat: parsed.pat,
    ...(parsed.llmApiKey ? { llmApiKey: parsed.llmApiKey } : {}),
    updatedAt: new Date().toISOString(),
  });
  if (initialGraphCache) {
    await deps.vault.saveCachedDoc({
      kind: 'graph',
      envelope: initialGraphCache.envelope,
      remoteSha: initialGraphCache.sha,
      dirty: false,
      updatedAt: initialGraphCache.updatedAt,
    });
  }
  const settings = await deps.vault.getOrCreateSettings();
  const queuedCount = await deps.vault.countQueuedCaptures();

  return { mode, repo, settings, queuedCount };
}
