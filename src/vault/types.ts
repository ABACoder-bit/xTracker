export const ENVELOPE_SCHEMA_VERSION = 1 as const;
export const PBKDF2_ALGORITHM = 'PBKDF2' as const;
export const PBKDF2_HASH = 'SHA-256' as const;
export const PBKDF2_ITERATIONS = 600_000 as const;
export const VAULT_SALT_BYTES = 16 as const;
export const AES_GCM_IV_BYTES = 12 as const;
export const AES_GCM_KEY_LENGTH = 256 as const;
export const DEFAULT_WIP_CAP_PER_DOMAIN = 2 as const;

export interface KdfParams {
  alg: typeof PBKDF2_ALGORITHM;
  hash: typeof PBKDF2_HASH;
  iterations: number;
  /** Base64-encoded 16-byte vault salt. */
  salt: string;
}

export interface EncryptedEnvelope {
  schemaVersion: number;
  kdf: KdfParams;
  /** Base64-encoded 12-byte random IV generated per write. */
  iv: string;
  /** Base64-encoded AES-GCM ciphertext + 16-byte auth tag. */
  ciphertext: string;
}

export interface VaultKeyRecord {
  key: CryptoKey;
  kdf: KdfParams;
  createdAt: string;
}

export interface DeviceCredentials {
  repoOwner: string;
  repoName: string;
  branch: string;
  pat: string;
  llmApiKey?: string;
  updatedAt: string;
}

export type PresentationMode = 'reroll' | 'quick-win';

export interface DeviceSettings {
  deviceId: string;
  defaultWipCapPerDomain: number;
  presentationMode: PresentationMode;
  updatedAt: string;
}

export interface OfflineCaptureItem {
  id: string;
  path: string;
  envelope: EncryptedEnvelope;
  createdAt: string;
  attempts: number;
  lastError?: string;
}

export type CachedVaultDocKind = 'graph' | 'habits';

export interface CachedEncryptedDoc {
  kind: CachedVaultDocKind;
  envelope: EncryptedEnvelope;
  remoteSha?: string;
  dirty: boolean;
  updatedAt: string;
}
