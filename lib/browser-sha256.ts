import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

/** Identical opaque fingerprints on HTTPS and ordinary HTTP LAN origins. */
export async function browserSha256(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    return bytesToHex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)));
  }
  return bytesToHex(sha256(bytes));
}
