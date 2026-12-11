import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import {
  createZipReadBudget,
  loadZipWithinLimits,
  readZipEntryWithinLimit,
  ZipResourceLimitError,
} from '@/lib/zip-limits';

vi.mock('@/lib/resource-limits', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/resource-limits')>(),
  MAX_BACKUP_ZIP_ENTRIES: 2,
}));

/** Use an ordinary ZIP64 footer for a small archive. Payloads stay unchanged. */
function withZip64Directory(zip: Buffer): Buffer {
  const end = zip.lastIndexOf(Buffer.from('504b0506', 'hex'));
  const classic = Buffer.from(zip.subarray(end));
  const zip64 = Buffer.alloc(56);
  zip64.writeUInt32LE(0x06064b50, 0);
  zip64.writeBigUInt64LE(BigInt(44), 4);
  zip64.writeUInt16LE(45, 12);
  zip64.writeUInt16LE(45, 14);
  zip64.writeBigUInt64LE(BigInt(classic.readUInt16LE(8)), 24);
  zip64.writeBigUInt64LE(BigInt(classic.readUInt16LE(10)), 32);
  zip64.writeBigUInt64LE(BigInt(classic.readUInt32LE(12)), 40);
  zip64.writeBigUInt64LE(BigInt(classic.readUInt32LE(16)), 48);

  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(end), 8);
  locator.writeUInt32LE(1, 16);
  classic.writeUInt16LE(0xffff, 8);
  classic.writeUInt16LE(0xffff, 10);
  classic.writeUInt32LE(0xffffffff, 12);
  classic.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([zip.subarray(0, end), zip64, locator, classic]);
}

describe('ZIP resource limits', () => {
  it.each([false, true])('preserves ordinary archives and comments (ZIP64: %s)', async zip64 => {
    const source = new JSZip();
    source.file('original.txt', 'synthetic original');
    const classic = await source.generateAsync({ type: 'nodebuffer', comment: 'backup comment', streamFiles: true });
    const bytes = zip64 ? withZip64Directory(classic) : classic;
    // JSZip also accepts valid archives whose offsets precede an attached prefix.
    const prefixed = Buffer.concat([Buffer.from('test prefix'), bytes]);
    for (const archive of [bytes, prefixed]) {
      const loaded = await loadZipWithinLimits(archive);
      expect(loaded).toHaveProperty('comment', 'backup comment');
      expect(await readZipEntryWithinLimit(loaded.file('original.txt')!)).toEqual(Buffer.from('synthetic original'));
    }
  });

  it.each([false, true])('enforces the entry count before JSZip parsing (ZIP64: %s)', async zip64 => {
    const source = new JSZip();
    source.file('one.txt', 'normal fixture');
    source.file('two.txt', 'normal fixture');
    source.file('three.txt', 'normal fixture');
    const classic = await source.generateAsync({ type: 'nodebuffer' });
    const load = vi.spyOn(JSZip, 'loadAsync');
    try {
      const bytes = zip64 ? withZip64Directory(classic) : classic;
      await expect(loadZipWithinLimits(bytes)).rejects.toThrow('Das ZIP-Backup enthält zu viele Einträge');
      expect(load).not.toHaveBeenCalled();
    } finally { load.mockRestore(); }
  });

  it('enforces the decompressed budget across multiple entries', async () => {
    const source = new JSZip();
    source.file('one.bin', Buffer.alloc(4, 1));
    source.file('two.bin', Buffer.alloc(4, 2));
    const bytes = await source.generateAsync({ type: 'uint8array' });
    const zip = await loadZipWithinLimits(bytes);
    const budget = createZipReadBudget(6);

    await expect(readZipEntryWithinLimit(zip.file('one.bin')!, 10, budget)).resolves.toHaveLength(4);
    await expect(readZipEntryWithinLimit(zip.file('two.bin')!, 10, budget)).rejects.toBeInstanceOf(ZipResourceLimitError);
  });

  it('rejects traversal in JSZip unsafeOriginalName metadata', async () => {
    const source = new JSZip();
    source.file('../outside.txt', 'blocked');
    const bytes = await source.generateAsync({ type: 'uint8array' });

    await expect(loadZipWithinLimits(bytes)).rejects.toBeInstanceOf(ZipResourceLimitError);
  });

  it('limits actual streamed output even without declared entry sizes', async () => {
    const zip = new JSZip();
    zip.file('stream.bin', Buffer.alloc(100, 1));
    await expect(readZipEntryWithinLimit(zip.file('stream.bin')!, 8)).rejects.toBeInstanceOf(ZipResourceLimitError);
  });

  it('returns a validation error for an unreadable entry without exposing parser details', async () => {
    const zip = new JSZip();
    zip.file('normal.bin', 'fixture');
    let reportFailure: (() => void) | undefined;
    const entry = {
      ...zip.file('normal.bin')!,
      internalStream: () => ({
        on(event: string, callback: (detail: Error) => void) {
          if (event === 'error') reportFailure = () => callback(new Error('unpublished parser detail'));
        },
        resume() { reportFailure?.(); },
      }),
    };
    await expect(readZipEntryWithinLimit(entry)).rejects.toMatchObject({ name: 'ZipResourceLimitError', message: 'ZIP-Eintrag konnte nicht gelesen werden' });
  });

  it('rejects highly compressed archives before extracting their contents', async () => {
    const zip = new JSZip(); zip.file('compressed.bin', Buffer.alloc(1024 * 1024));
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    await expect(loadZipWithinLimits(bytes)).rejects.toBeInstanceOf(ZipResourceLimitError);
  });

});
