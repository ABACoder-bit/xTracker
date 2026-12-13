const CHUNK_SIZE = 0x8000;

/** Encodes bytes to Base64 without blowing the call stack on large payloads. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const slice = bytes.subarray(offset, offset + CHUNK_SIZE);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(''));
}

/** Decodes a non-empty Base64 string into a fresh ArrayBuffer-backed Uint8Array. */
export function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof encoded !== 'string' || encoded.length === 0) {
    throw new Error('Base64 string must be non-empty.');
  }

  let binary: string;
  try {
    binary = atob(encoded);
  } catch (err) {
    throw new Error('Invalid Base64 string.', { cause: err });
  }

  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
