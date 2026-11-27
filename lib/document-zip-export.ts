import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { Prisma } from '@prisma/client';

export const DOCUMENT_ZIP_MAX_ROWS = 500;
export const DOCUMENT_ZIP_MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SOURCE_TEXT_BYTES = 2 * 1024 * 1024;

export class DocumentZipLimitError extends Error {
  constructor() {
    super('Der Export ist zu groß. Bitte die Auswahl über Zeitraum, Kategorie oder Suche eingrenzen.');
  }
}

/** Archive paths are single, short segments. Keep the original safe extension when possible. */
export function documentZipFilename(original: string | null, fallback: string, used: Set<string>): string {
  const providedName = original || fallback;
  const source = providedName === '.' || providedName === '..' ? fallback : providedName;
  const rawExtension = extname(source);
  const clean = (value: string) => value.normalize('NFKD').replace(/[^\w.\- ()]/gu, '_');
  const extension = clean(rawExtension.slice(0, 17));
  const stem = clean(source.slice(0, Math.min(source.length - rawExtension.length, 220))).slice(0, 220) || 'Original';
  let name = `${stem}${extension}`;
  for (let suffix = 1; used.has(name); suffix++) name = `${stem} (${suffix})${extension}`;
  used.add(name);
  return name;
}

/** Check text sizes in SQLite before transferring the selected rows into Node. */
export async function assertDocumentZipTextBudget(
  tx: Prisma.TransactionClient, userId: string, kind: 'income' | 'expense', ids: number[],
): Promise<void> {
  if (ids.length > DOCUMENT_ZIP_MAX_ROWS) throw new DocumentZipLimitError();
  if (!ids.length) return;
  const query = kind === 'income' ? Prisma.sql`
    SELECT COALESCE(SUM(COALESCE(length(CAST(i."description" AS BLOB)), 0)
      + COALESCE(length(CAST(n."fileName" AS BLOB)), 0)
      + COALESCE(length(CAST(n."storedFileName" AS BLOB)), 0)
      + COALESCE(length(CAST(n."invoiceNumber" AS BLOB)), 0)
      + COALESCE(length(CAST(c."name" AS BLOB)), 0)), 0) AS bytes
    FROM "Income" i LEFT JOIN "Invoice" n ON n.id = i."invoiceId"
    LEFT JOIN "Customer" c ON c.id = i."customerId"
    WHERE i."userId" = ${userId} AND i.id IN (${Prisma.join(ids)})
  ` : Prisma.sql`
    SELECT COALESCE(SUM(COALESCE(length(CAST(e."description" AS BLOB)), 0)
      + COALESCE(length(CAST(e."category" AS BLOB)), 0)
      + COALESCE(length(CAST(e."receiptFileName" AS BLOB)), 0)
      + COALESCE(length(CAST(e."storedReceiptFileName" AS BLOB)), 0)
      + COALESCE(length(CAST(p."storedFileName" AS BLOB)), 0)
      + COALESCE(length(CAST(p."originalSha256" AS BLOB)), 0)
      + COALESCE(length(CAST(p."mediaType" AS BLOB)), 0)
      + COALESCE(length(CAST(m."snapshot" AS BLOB)), 0)), 0) AS bytes
    FROM "Expense" e LEFT JOIN "PurchaseDocument" p ON p."expenseId" = e.id
    LEFT JOIN "ManualFinancialRecordEvent" m ON m."expenseId" = e.id AND m."sequence" = 1
    WHERE e."userId" = ${userId} AND e.id IN (${Prisma.join(ids)})
  `;
  const [result] = await tx.$queryRaw<{ bytes: bigint | number }[]>(query);
  const bytes = Number(result?.bytes);
  if (!Number.isSafeInteger(bytes) || bytes > MAX_SOURCE_TEXT_BYTES) throw new DocumentZipLimitError();
}

export function assertDocumentZipFileBudget(byteCount: number, remainingBytes: number): void {
  if (byteCount > remainingBytes) throw new DocumentZipLimitError();
}

/** Limit the actual read, including when a legacy file grows after fstat. */
export async function readDocumentZipFile(filePath: string, remainingBytes: number): Promise<Buffer> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new Error('Original ist keine reguläre Datei.');
    assertDocumentZipFileBudget(before.size, remainingBytes);
    const buffer = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    assertDocumentZipFileBudget(offset, remainingBytes);
    const after = await handle.stat();
    if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new Error('Original wurde während des Exports verändert.');
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
