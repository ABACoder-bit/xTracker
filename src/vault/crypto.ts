import { base64ToBytes, bytesToBase64 } from './base64.ts';
import {
  AES_GCM_IV_BYTES,
  AES_GCM_KEY_LENGTH,
  ENVELOPE_SCHEMA_VERSION,
  PBKDF2_ALGORITHM,
  PBKDF2_HASH,
  PBKDF2_ITERATIONS,
  VAULT_SALT_BYTES,
  type EncryptedEnvelope,
  type KdfParams,
  type VaultKeyRecord,
} from './types.ts';

export type VaultCryptoErrorCode =
  | 'INVALID_PASSPHRASE'
  | 'INVALID_KDF'
  | 'INVALID_KEY'
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'DECRYPTION_FAILED'
  | 'INVALID_PAYLOAD';

/** Typed error thrown by Web Crypto CSE operations without leaking secrets. */
export class VaultCryptoError extends Error {
  readonly code: VaultCryptoErrorCode;

  constructor(code: VaultCryptoErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'VaultCryptoError';
    this.code = code;
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const GCM_AUTH_TAG_BYTES = 16;

function getSubtle(): SubtleCrypto {
  if (!globalThis.crypto?.subtle) {
    throw new VaultCryptoError('INVALID_KEY', 'Web Crypto API is unavailable.');
  }
  return globalThis.crypto.subtle;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates KDF parameters, enforcing PBKDF2-SHA256 >= 600k iterations and 16-byte salt. */
export function validateKdfParams(kdf: unknown): kdf is KdfParams {
  if (!isRecord(kdf)) return false;
  if (kdf.alg !== PBKDF2_ALGORITHM || kdf.hash !== PBKDF2_HASH) return false;
  if (
    typeof kdf.iterations !== 'number' ||
    !Number.isInteger(kdf.iterations) ||
    kdf.iterations < PBKDF2_ITERATIONS
  ) {
    return false;
  }
  if (typeof kdf.salt !== 'string' || kdf.salt.length === 0) return false;

  try {
    return base64ToBytes(kdf.salt).byteLength === VAULT_SALT_BYTES;
  } catch {
    return false;
  }
}

/** Validates a versioned encrypted envelope structure and byte lengths. */
export function validateEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== ENVELOPE_SCHEMA_VERSION) return false;
  if (!validateKdfParams(value.kdf)) return false;
  if (typeof value.iv !== 'string' || typeof value.ciphertext !== 'string') return false;

  try {
    const iv = base64ToBytes(value.iv);
    const ciphertext = base64ToBytes(value.ciphertext);
    return iv.byteLength === AES_GCM_IV_BYTES && ciphertext.byteLength >= GCM_AUTH_TAG_BYTES;
  } catch {
    return false;
  }
}

/** Asserts that a CryptoKey is an AES-GCM-256 secret key (optionally non-extractable). */
export function assertAesGcmKey(key: CryptoKey, requireNonExtractable = false): void {
  if (!key || typeof key !== 'object') {
    throw new VaultCryptoError('INVALID_KEY', 'Missing AES-GCM CryptoKey.');
  }
  if (key.type !== 'secret') {
    throw new VaultCryptoError('INVALID_KEY', 'Vault key must be a secret CryptoKey.');
  }
  const algorithm = key.algorithm as Partial<AesKeyAlgorithm> | undefined;
  if (algorithm?.name !== 'AES-GCM' || algorithm.length !== AES_GCM_KEY_LENGTH) {
    throw new VaultCryptoError('INVALID_KEY', 'Vault key must use AES-GCM-256.');
  }
  if (requireNonExtractable && key.extractable !== false) {
    throw new VaultCryptoError('INVALID_KEY', 'Vault key must be non-extractable.');
  }
}

/** Generates a 16-byte random vault salt. */
export function generateVaultSalt(): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(VAULT_SALT_BYTES);
  const salt = new Uint8Array(buffer);
  globalThis.crypto.getRandomValues(salt);
  return salt;
}

/** Creates versioned KDF parameters using an existing or freshly generated 16-byte salt. */
export function createKdfParams(salt?: Uint8Array): KdfParams {
  const resolvedSalt = salt ?? generateVaultSalt();
  if (resolvedSalt.byteLength !== VAULT_SALT_BYTES) {
    throw new VaultCryptoError(
      'INVALID_KDF',
      `Vault salt must be ${VAULT_SALT_BYTES} bytes.`,
    );
  }
  return {
    alg: PBKDF2_ALGORITHM,
    hash: PBKDF2_HASH,
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(resolvedSalt),
  };
}

/** Derives a non-extractable AES-GCM-256 CryptoKey from a passphrase and KDF params. */
export async function deriveVaultKey(
  passphrase: string,
  kdf: KdfParams,
): Promise<CryptoKey> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new VaultCryptoError('INVALID_PASSPHRASE', 'Passphrase must be non-empty.');
  }
  if (!validateKdfParams(kdf)) {
    throw new VaultCryptoError('INVALID_KDF', 'Invalid KDF parameters.');
  }

  const subtle = getSubtle();
  const saltBytes = base64ToBytes(kdf.salt);
  const passphraseBytes = new Uint8Array(textEncoder.encode(passphrase));

  const baseKey = await subtle.importKey(
    'raw',
    passphraseBytes,
    PBKDF2_ALGORITHM,
    false,
    ['deriveKey'],
  );

  return subtle.deriveKey(
    {
      name: PBKDF2_ALGORITHM,
      salt: saltBytes,
      iterations: kdf.iterations,
      hash: PBKDF2_HASH,
    },
    baseKey,
    { name: 'AES-GCM', length: AES_GCM_KEY_LENGTH },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Initializes a brand-new vault with a fresh 16-byte salt and non-extractable key. */
export async function initializeVaultKey(passphrase: string): Promise<VaultKeyRecord> {
  const kdf = createKdfParams();
  const key = await deriveVaultKey(passphrase, kdf);
  return {
    key,
    kdf,
    createdAt: new Date().toISOString(),
  };
}

/** Encrypts a JSON-serializable payload with a fresh 12-byte random IV per write. */
export async function encryptJson<T>(
  payload: T,
  key: CryptoKey,
  kdf: KdfParams,
): Promise<EncryptedEnvelope> {
  if (payload === undefined) {
    throw new VaultCryptoError('INVALID_PAYLOAD', 'Cannot encrypt undefined payload.');
  }
  assertAesGcmKey(key);
  if (!validateKdfParams(kdf)) {
    throw new VaultCryptoError('INVALID_KDF', 'Invalid KDF parameters.');
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch (err) {
    throw new VaultCryptoError('INVALID_PAYLOAD', 'Payload is not JSON-serializable.', {
      cause: err,
    });
  }
  if (typeof serialized !== 'string') {
    throw new VaultCryptoError('INVALID_PAYLOAD', 'Payload did not serialize to JSON.');
  }

  const iv = new Uint8Array(new ArrayBuffer(AES_GCM_IV_BYTES));
  globalThis.crypto.getRandomValues(iv);

  const plaintext = new Uint8Array(textEncoder.encode(serialized));
  const ciphertextBuffer = await getSubtle().encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext,
  );

  return {
    schemaVersion: ENVELOPE_SCHEMA_VERSION,
    kdf: { ...kdf },
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertextBuffer)),
  };
}

/** Decrypts and parses a versioned AES-GCM-256 encrypted JSON envelope. */
export async function decryptJson<T>(
  envelope: EncryptedEnvelope,
  key: CryptoKey,
): Promise<T> {
  if (!isRecord(envelope)) {
    throw new VaultCryptoError('INVALID_ENVELOPE', 'Envelope must be an object.');
  }
  if (typeof envelope.schemaVersion === 'number' && envelope.schemaVersion !== ENVELOPE_SCHEMA_VERSION) {
    throw new VaultCryptoError(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported envelope schemaVersion: ${envelope.schemaVersion}.`,
    );
  }
  if (!validateEnvelope(envelope)) {
    throw new VaultCryptoError('INVALID_ENVELOPE', 'Malformed encrypted envelope.');
  }
  assertAesGcmKey(key);

  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);

  let plaintextBuffer: ArrayBuffer;
  try {
    plaintextBuffer = await getSubtle().decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
  } catch (err) {
    throw new VaultCryptoError('DECRYPTION_FAILED', 'Failed to decrypt envelope.', {
      cause: err,
    });
  }

  try {
    const json = textDecoder.decode(new Uint8Array(plaintextBuffer));
    return JSON.parse(json) as T;
  } catch (err) {
    throw new VaultCryptoError('INVALID_PAYLOAD', 'Decrypted payload is not valid JSON.', {
      cause: err,
    });
  }
}
