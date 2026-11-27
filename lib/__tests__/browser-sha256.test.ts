import { createHash, webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { browserSha256 } from '@/lib/browser-sha256';

afterEach(() => vi.unstubAllGlobals());

it.each(['', 'Opaque tenant fingerprint: Ä €', new Uint8Array([0, 1, 255, 0])])('retains the exact SHA256 identity on both native and HTTP fallback paths (%s)', async value => {
  const expected = createHash('sha256').update(value).digest('hex');
  vi.stubGlobal('crypto', webcrypto);
  expect(await browserSha256(value)).toBe(expected);
  vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
  expect(await browserSha256(value)).toBe(expected);
  vi.stubGlobal('crypto', undefined);
  expect(await browserSha256(value)).toBe(expected);
});
