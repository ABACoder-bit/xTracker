import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64 } from './base64.ts';
import {
  VaultCryptoError,
  createKdfParams,
  decryptJson,
  deriveVaultKey,
  encryptJson,
  initializeVaultKey,
  validateEnvelope,
} from './crypto.ts';
import {
  AES_GCM_IV_BYTES,
  ENVELOPE_SCHEMA_VERSION,
  PBKDF2_ALGORITHM,
  PBKDF2_HASH,
  PBKDF2_ITERATIONS,
  VAULT_SALT_BYTES,
} from './types.ts';

const TEST_PASSPHRASE = 'test-passphrase-not-real';
const OTHER_PASSPHRASE = 'other-passphrase-not-real';

describe('Web Crypto CSE module', () => {
  it('derives a non-extractable AES-GCM-256 CryptoKey with PBKDF2-SHA256 600k iterations', async () => {
    const record = await initializeVaultKey(TEST_PASSPHRASE);

    expect(record.key.type).toBe('secret');
    expect(record.key.extractable).toBe(false);
    expect(record.key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    expect(record.kdf.alg).toBe(PBKDF2_ALGORITHM);
    expect(record.kdf.hash).toBe(PBKDF2_HASH);
    expect(record.kdf.iterations).toBe(PBKDF2_ITERATIONS);
    expect(base64ToBytes(record.kdf.salt).byteLength).toBe(VAULT_SALT_BYTES);

    await expect(crypto.subtle.exportKey('raw', record.key)).rejects.toThrow();
  });

  it('encrypts and decrypts nested JSON + Unicode payloads with a valid versioned envelope', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const payload = {
      schemaVersion: 1,
      title: 'Deep work compass — 🧭 café',
      nested: { tags: ['work', 'focus'], counts: [1, 2, 3], active: true },
    };

    const envelope = await encryptJson(payload, key, kdf);

    expect(validateEnvelope(envelope)).toBe(true);
    expect(envelope.schemaVersion).toBe(ENVELOPE_SCHEMA_VERSION);
    expect(envelope.kdf).toEqual(kdf);
    expect(base64ToBytes(envelope.iv).byteLength).toBe(AES_GCM_IV_BYTES);
    expect(base64ToBytes(envelope.ciphertext).byteLength).toBeGreaterThanOrEqual(16);

    const decrypted = await decryptJson<typeof payload>(envelope, key);
    expect(decrypted).toEqual(payload);
  });

  it('generates a fresh 12-byte random IV per write', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const payload = { note: 'same plaintext' };

    const first = await encryptJson(payload, key, kdf);
    const second = await encryptJson(payload, key, kdf);

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    await expect(decryptJson(first, key)).resolves.toEqual(payload);
    await expect(decryptJson(second, key)).resolves.toEqual(payload);
  });

  it('supports cross-device key derivation from passphrase + shared envelope KDF', async () => {
    const original = await initializeVaultKey(TEST_PASSPHRASE);
    const payload = { capture: 'cross-device note', minutes: 15 };
    const envelope = await encryptJson(payload, original.key, original.kdf);

    const secondDeviceKey = await deriveVaultKey(TEST_PASSPHRASE, envelope.kdf);
    expect(secondDeviceKey.extractable).toBe(false);

    const decrypted = await decryptJson<typeof payload>(envelope, secondDeviceKey);
    expect(decrypted).toEqual(payload);
  });

  it('fails decryption with DECRYPTION_FAILED for wrong passphrase', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ secret: 'value' }, key, kdf);
    const wrongKey = await deriveVaultKey(OTHER_PASSPHRASE, kdf);

    await expect(decryptJson(envelope, wrongKey)).rejects.toMatchObject({
      name: 'VaultCryptoError',
      code: 'DECRYPTION_FAILED',
    });
  });

  it('fails GCM authentication on tampered ciphertext or IV', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ count: 42 }, key, kdf);

    const ctBytes = base64ToBytes(envelope.ciphertext);
    ctBytes[0] ^= 0xff;
    const tamperedCt = { ...envelope, ciphertext: bytesToBase64(ctBytes) };

    await expect(decryptJson(tamperedCt, key)).rejects.toMatchObject({
      name: 'VaultCryptoError',
      code: 'DECRYPTION_FAILED',
    });

    const ivBytes = base64ToBytes(envelope.iv);
    ivBytes[0] ^= 0x01;
    const tamperedIv = { ...envelope, iv: bytesToBase64(ivBytes) };

    await expect(decryptJson(tamperedIv, key)).rejects.toMatchObject({
      name: 'VaultCryptoError',
      code: 'DECRYPTION_FAILED',
    });
  });

  it('rejects empty passphrases, weak iterations, wrong salt length, and unsupported schemaVersion', async () => {
    await expect(initializeVaultKey('')).rejects.toMatchObject({
      name: 'VaultCryptoError',
      code: 'INVALID_PASSPHRASE',
    });

    const validKdf = createKdfParams();
    await expect(
      deriveVaultKey(TEST_PASSPHRASE, { ...validKdf, iterations: 100_000 }),
    ).rejects.toMatchObject({
      name: 'VaultCryptoError',
      code: 'INVALID_KDF',
    });

    expect(() => createKdfParams(new Uint8Array(8))).toThrow(VaultCryptoError);

    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const envelope = await encryptJson({ ok: true }, key, kdf);
    await expect(
      decryptJson({ ...envelope, schemaVersion: 99 }, key),
    ).rejects.toMatchObject({
      name: 'VaultCryptoError',
      code: 'UNSUPPORTED_SCHEMA_VERSION',
    });
  });

  it('round-trips large JSON payloads (>64 KB) without stack overflow', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);
    const largeItems = Array.from({ length: 1500 }, (_, index) => ({
      id: `node-${index}`,
      text: 'x'.repeat(60),
    }));

    const envelope = await encryptJson({ items: largeItems }, key, kdf);
    const decrypted = await decryptJson<{ items: typeof largeItems }>(envelope, key);

    expect(decrypted.items).toHaveLength(1500);
    expect(decrypted.items[1499]).toEqual(largeItems[1499]);
  });

  it('rejects undefined/circular payloads, non-AES-GCM-256 keys, malformed envelopes, and non-JSON plaintexts', async () => {
    const { key, kdf } = await initializeVaultKey(TEST_PASSPHRASE);

    await expect(encryptJson(undefined, key, kdf)).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD',
    });

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(encryptJson(circular, key, kdf)).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD',
    });

    const aes128Key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 128 },
      false,
      ['encrypt', 'decrypt'],
    );
    await expect(encryptJson({ ok: true }, aes128Key, kdf)).rejects.toMatchObject({
      code: 'INVALID_KEY',
    });

    const validEnvelope = await encryptJson({ ok: true }, key, kdf);
    await expect(
      decryptJson({ ...validEnvelope, iv: bytesToBase64(new Uint8Array(8)) }, key),
    ).rejects.toMatchObject({ code: 'INVALID_ENVELOPE' });

    await expect(
      decryptJson({ ...validEnvelope, ciphertext: bytesToBase64(new Uint8Array(8)) }, key),
    ).rejects.toMatchObject({ code: 'INVALID_ENVELOPE' });

    // Encrypt raw non-JSON bytes directly with the AES key to test INVALID_PAYLOAD on decrypt
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const nonJsonCt = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode('{not valid json'),
    );
    await expect(
      decryptJson(
        {
          ...validEnvelope,
          iv: bytesToBase64(iv),
          ciphertext: bytesToBase64(new Uint8Array(nonJsonCt)),
        },
        key,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });
  });
});
