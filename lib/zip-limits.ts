import JSZip, { type JSZipObject } from 'jszip';
import {
  MAX_BACKUP_ZIP_BYTES,
  MAX_BACKUP_ZIP_COMPRESSION_RATIO,
  MAX_BACKUP_ZIP_ENTRIES,
  MAX_BACKUP_ZIP_ENTRY_BYTES,
  MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES,
} from '@/lib/resource-limits';

export class ZipResourceLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipResourceLimitError';
  }
}

type ZipInternalData = {
  compressedSize?: number;
  uncompressedSize?: number;
};

export type ZipReadBudget = {
  readonly maxBytes: number;
  consumedBytes: number;
};

export function createZipReadBudget(maxBytes = MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES): ZipReadBudget {
  return { maxBytes, consumedBytes: 0 };
}

function entrySizes(entry: JSZipObject): ZipInternalData {
  const candidate = entry as JSZipObject & { _data?: ZipInternalData };
  return candidate._data ?? {};
}

function assertSafeEntryName(name: string): void {
  if (
    name.startsWith('/')
    || name.startsWith('\\')
    || name.includes('\0')
    || name.split(/[\\/]/u).some((part) => part === '..')
  ) {
    throw new ZipResourceLimitError('Ungültiger ZIP-Eintrag');
  }
}

function assertEntryNames(entry: JSZipObject): void {
  assertSafeEntryName(entry.name);
  // JSZip normalizes names such as "../backup.json" in `name`, while keeping
  // the original spelling separately. Validate both forms before a caller
  // constructs a path from the normalized name.
  const originalName = (entry as JSZipObject & { unsafeOriginalName?: string }).unsafeOriginalName;
  if (originalName && originalName !== entry.name) assertSafeEntryName(originalName);
}

export function assertZipEntryName(name: string): void {
  assertSafeEntryName(name);
}

const ZIP_END_SIGNATURE = Buffer.from('504b0506', 'hex');
const ZIP64_END_SIGNATURE = Buffer.from('504b0606', 'hex');
const ZIP64_LOCATOR_SIGNATURE = Buffer.from('504b0607', 'hex');

/** Count physical central headers before JSZip allocates one object per entry. */
function assertCentralDirectoryLimit(bytes: Uint8Array): void {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new ZipResourceLimitError('Ungültiges ZIP-Backup');
  const end = zip.lastIndexOf(ZIP_END_SIGNATURE);
  if (end < 0 || end + 22 > zip.length || end + 22 + zip.readUInt16LE(end + 20) > zip.length) throw invalid();

  let directoryEnd = end;
  let directorySize = zip.readUInt32LE(end + 12);
  let directoryOffset = zip.readUInt32LE(end + 16);
  // Match JSZip's ZIP64 selection and locator lookup. The file is already
  // bounded, so any actual directory offsets and sizes fit within this buffer.
  if (directorySize === 0xffffffff || directoryOffset === 0xffffffff ||
      [4, 6, 8, 10].some(offset => zip.readUInt16LE(end + offset) === 0xffff)) {
    const locator = zip.lastIndexOf(ZIP64_LOCATOR_SIGNATURE);
    if (locator < 56 || locator + 20 !== end) throw invalid();
    const readOffset = (offset: number) => {
      const value = zip.readBigUInt64LE(offset);
      if (value > BigInt(zip.length)) throw invalid();
      return Number(value);
    };
    const declaredEnd = readOffset(locator + 8);
    directoryEnd = zip.subarray(declaredEnd, declaredEnd + 4).equals(ZIP64_END_SIGNATURE)
      ? declaredEnd : zip.lastIndexOf(ZIP64_END_SIGNATURE);
    // JSZip supports the fixed, unencrypted ZIP64 record. The current reader
    // cannot consume the extensible data sector correctly.
    if (directoryEnd < 0 || directoryEnd + 56 !== locator || zip.readBigUInt64LE(directoryEnd + 4) !== BigInt(44)) throw invalid();
    directorySize = readOffset(directoryEnd + 40);
    directoryOffset = readOffset(directoryEnd + 48);
  }

  // JSZip adjusts the recorded offset by the prefix length. Derive the same
  // absolute start from the directory size and footer position. The declared
  // entry count alone is insufficient because JSZip reads until the signature changes.
  let offset = directoryEnd - directorySize;
  if (offset < directoryOffset) throw invalid();
  let count = 0;
  while (offset + 4 <= directoryEnd && zip.readUInt32LE(offset) === 0x02014b50) {
    if (++count > MAX_BACKUP_ZIP_ENTRIES) throw new ZipResourceLimitError('Das ZIP-Backup enthält zu viele Einträge');
    if (offset + 46 > directoryEnd) throw invalid();
    const variableSize = zip.readUInt16LE(offset + 28) + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    offset += 46 + variableSize;
    if (offset > directoryEnd) throw invalid();
  }
}

export async function loadZipWithinLimits(bytes: Uint8Array): Promise<JSZip> {
  if (bytes.byteLength > MAX_BACKUP_ZIP_BYTES) {
    throw new ZipResourceLimitError('Das ZIP-Backup ist zu groß');
  }
  assertCentralDirectoryLimit(bytes);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new ZipResourceLimitError('Ungültiges ZIP-Backup');
  }

  const entries = Object.entries(zip.files);
  if (entries.length > MAX_BACKUP_ZIP_ENTRIES) {
    throw new ZipResourceLimitError('Das ZIP-Backup enthält zu viele Einträge');
  }

  let totalUncompressed = 0;
  for (const [name, entry] of entries) {
    assertSafeEntryName(name);
    assertEntryNames(entry);
    if (entry.dir) continue;

    const { compressedSize, uncompressedSize } = entrySizes(entry);
    if (typeof uncompressedSize === 'number') {
      if (uncompressedSize > MAX_BACKUP_ZIP_ENTRY_BYTES) {
        throw new ZipResourceLimitError('Ein ZIP-Eintrag ist zu groß');
      }
      totalUncompressed += uncompressedSize;
      if (totalUncompressed > MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES) {
        throw new ZipResourceLimitError('Das entpackte ZIP-Backup ist zu groß');
      }
    }
    if (
      typeof compressedSize === 'number'
      && typeof uncompressedSize === 'number'
      && compressedSize > 0
      && uncompressedSize / compressedSize > MAX_BACKUP_ZIP_COMPRESSION_RATIO
    ) {
      throw new ZipResourceLimitError('Unzulässiges ZIP-Kompressionsverhältnis');
    }
  }

  return zip;
}

export async function readZipEntryWithinLimit(
  entry: JSZipObject,
  maxBytes = MAX_BACKUP_ZIP_ENTRY_BYTES,
  budget = createZipReadBudget(),
): Promise<Buffer> {
  if (entry.dir) throw new ZipResourceLimitError('Verzeichnisse können nicht gelesen werden');
  assertEntryNames(entry);
  const { uncompressedSize } = entrySizes(entry);
  if (typeof uncompressedSize === 'number' && uncompressedSize > maxBytes) {
    throw new ZipResourceLimitError('Ein ZIP-Eintrag ist zu groß');
  }
  const candidate = entry as JSZipObject & {
    internalStream?: (type: 'nodebuffer') => {
      on: (event: 'data' | 'error' | 'end', callback: (value?: Buffer | Uint8Array | Error) => void) => unknown;
      pause?: () => void;
      resume: () => void;
    };
  };
  if (typeof candidate.internalStream === 'function') {
    const stream = candidate.internalStream('nodebuffer');
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      stream.on('data', (value) => {
        if (settled || !value || value instanceof Error) return;
        const chunk = value instanceof Buffer ? value : Buffer.from(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          settled = true;
          stream.pause?.();
          reject(new ZipResourceLimitError('Ein ZIP-Eintrag ist zu groß'));
          return;
        }
        if (budget.consumedBytes + chunk.byteLength > budget.maxBytes) {
          settled = true;
          stream.pause?.();
          reject(new ZipResourceLimitError('Das entpackte ZIP-Backup ist zu groß'));
          return;
        }
        budget.consumedBytes += chunk.byteLength;
        chunks.push(chunk);
      });
      stream.on('error', () => {
        if (settled) return;
        settled = true;
        reject(new ZipResourceLimitError('ZIP-Eintrag konnte nicht gelesen werden'));
      });
      stream.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks, total));
      });
      stream.resume();
    });
  }

  let bytes: Buffer;
  try { bytes = await entry.async('nodebuffer'); }
  catch { throw new ZipResourceLimitError('ZIP-Eintrag konnte nicht gelesen werden'); }
  if (bytes.byteLength > maxBytes) throw new ZipResourceLimitError('Ein ZIP-Eintrag ist zu groß');
  if (budget.consumedBytes + bytes.byteLength > budget.maxBytes) {
    throw new ZipResourceLimitError('Das entpackte ZIP-Backup ist zu groß');
  }
  budget.consumedBytes += bytes.byteLength;
  return Buffer.from(bytes);
}
