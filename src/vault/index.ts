export {
  AES_GCM_IV_BYTES,
  AES_GCM_KEY_LENGTH,
  DEFAULT_WIP_CAP_PER_DOMAIN,
  ENVELOPE_SCHEMA_VERSION,
  PBKDF2_ALGORITHM,
  PBKDF2_HASH,
  PBKDF2_ITERATIONS,
  VAULT_SALT_BYTES,
  type CachedEncryptedDoc,
  type CachedVaultDocKind,
  type DeviceCredentials,
  type DeviceSettings,
  type EncryptedEnvelope,
  type KdfParams,
  type OfflineCaptureItem,
  type PresentationMode,
  type VaultKeyRecord,
} from './types.ts';

export { base64ToBytes, bytesToBase64 } from './base64.ts';

export {
  VaultCryptoError,
  assertAesGcmKey,
  createKdfParams,
  decryptJson,
  deriveVaultKey,
  encryptJson,
  generateVaultSalt,
  initializeVaultKey,
  validateEnvelope,
  validateKdfParams,
  type VaultCryptoErrorCode,
} from './crypto.ts';

export {
  DEFAULT_VAULT_DB_NAME,
  LocalVault,
  VAULT_DB_VERSION,
  buildInboxPath,
  createLocalVault,
  deleteLocalVaultDatabase,
  generateDeviceId,
  isValidInboxPath,
  sanitizeDeviceId,
} from './localVault.ts';
