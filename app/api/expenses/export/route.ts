import { getLedgerDateFilter } from '@/lib/business-date';
import { finalizedManualRecordOriginal, readManualRecordOriginalBytes, ManualFinancialRecordError } from '@/lib/manual-financial-record-service';
import { readPurchaseOriginal } from '@/lib/purchase-documents/original';
import { PurchaseDocumentError } from '@/lib/purchase-documents/errors';
import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import JSZip from 'jszip';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import { findOwnedUploadedFile } from '@/lib/upload-ownership';
import { spreadsheetTextCell } from '@/lib/spreadsheet-csv';
import { ProcessingCapacityError, withProcessingSlot } from '@/lib/processing-limit';
import {
  assertDocumentZipFileBudget, assertDocumentZipTextBudget, DOCUMENT_ZIP_MAX_FILE_BYTES,
  DOCUMENT_ZIP_MAX_ROWS, DocumentZipLimitError, documentZipFilename, readDocumentZipFile,
} from '@/lib/document-zip-export';

type DateRangeParam = 'all' | 'thisMonth' | 'lastMonth' | 'thisYear' | null;

function parseFilters(url: URL) {
  const search = url.searchParams.get('search') || '';
  const category = url.searchParams.get('category') || '';
  const taxRelevant = url.searchParams.get('taxRelevant');
  const hasReceipt = url.searchParams.get('hasReceipt');
  const dateRange = url.searchParams.get('dateRange') as DateRangeParam;

  const where: Prisma.ExpenseWhereInput = {};

  if (category) {
    where.category = category;
  }

  if (taxRelevant === 'yes') {
    where.taxRelevant = true;
  } else if (taxRelevant === 'no') {
    where.taxRelevant = false;
  }

  if (hasReceipt === 'yes') {
    where.storedReceiptFileName = { not: null };
  } else if (hasReceipt === 'no') {
    where.storedReceiptFileName = null;
  }

  const dateFilter = getLedgerDateFilter(dateRange);
  if (dateFilter) where.date = dateFilter;

  if (search) {
    where.OR = [
      { description: { contains: search } },
      { category: { contains: search } },
    ];
  }

  return where;
}

function formatCurrency(value: number) {
  return value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUserId();
    return await withProcessingSlot(userId, () => exportReceipts(userId, new URL(request.url)));
  } catch (error) {
    if (error instanceof ManualFinancialRecordError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof PurchaseDocumentError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof DocumentZipLimitError) return NextResponse.json({ error: error.message }, { status: 413 });
    if (error instanceof ProcessingCapacityError) return NextResponse.json({ error: error.message }, { status: 429, headers: { 'Retry-After': '1' } });
    if (error instanceof UnauthorizedError) return unauthorizedResponse();
    console.error('Fehler beim Export der Belege:', error);
    return NextResponse.json({ error: 'Fehler beim Export der Belege.' }, { status: 500 });
  }
}

async function exportReceipts(userId: string, url: URL) {
  const where = parseFilters(url);
  where.userId = userId;

  // Sicherstellen, dass nur Einträge mit Belegen exportiert werden
  if (!Object.prototype.hasOwnProperty.call(where, 'storedReceiptFileName')) {
    where.storedReceiptFileName = { not: null };
  }

  const expenses = await prisma.$transaction(async tx => {
    const rows = await tx.expense.findMany({ where, take: DOCUMENT_ZIP_MAX_ROWS + 1, select: { id: true } });
    const ids = rows.map(row => row.id);
    await assertDocumentZipTextBudget(tx, userId, 'expense', ids);
    if (!ids.length) return [];
    return tx.expense.findMany({
      where: { userId, id: { in: ids } },
      orderBy: { date: 'desc' },
      select: {
        id: true, date: true, description: true, category: true, amount: true, manualRecordState: true,
        receiptFileName: true, storedReceiptFileName: true,
        manualRecordEvents: { where: { sequence: 1 }, select: { snapshot: true } },
        purchaseDocument: { select: { id: true, userId: true, storedFileName: true, originalSha256: true, originalByteCount: true, mediaType: true, reviewStatus: true } },
      },
    });
  });

  if (!expenses.length) {
    return NextResponse.json(
      { error: 'Keine passenden Belege gefunden.' },
      { status: 404 }
    );
  }

  const zip = new JSZip();
  const usedFilenames = new Set(['belege-metadata.csv', 'fehlende-dateien.txt']);
  const metadataLines: string[] = ['"ID";"Datum";"Beschreibung";"Kategorie";"Betrag";"Dateiname";"Eingangsbeleg-ID";"Original-SHA256"'];
  const missingFiles: string[] = [];
  let filesAdded = 0;
  let remainingBytes = DOCUMENT_ZIP_MAX_FILE_BYTES;

  for (const expense of expenses) {
    const bound = finalizedManualRecordOriginal(expense, expense.manualRecordEvents);
    if (bound?.status === 'ARCHIVED' && !expense.storedReceiptFileName) throw new ManualFinancialRecordError(409, 'MANUAL_RECORD_ORIGINAL_UNAVAILABLE', 'Das festgeschriebene Original fehlt.');
    if (!expense.storedReceiptFileName) {
      continue;
    }

    const filePath = await findOwnedUploadedFile(userId, expense.storedReceiptFileName);

    const source = expense.purchaseDocument;
    if (source && (source.userId !== userId || source.reviewStatus !== 'BOOKED' || source.storedFileName !== expense.storedReceiptFileName)) throw new PurchaseDocumentError('Quellenverknüpfung ist inkonsistent.', 409, 'SOURCE_STATE');
    if (!filePath && bound?.status === 'ARCHIVED') throw new ManualFinancialRecordError(409, 'MANUAL_RECORD_ORIGINAL_UNAVAILABLE', 'Das festgeschriebene Original fehlt.');
    if (!filePath && !source) {
      missingFiles.push(`${expense.id}: ${expense.storedReceiptFileName}`);
      continue;
    }

    try {
      let fileBuffer: Buffer;
      if (bound?.status === 'ARCHIVED') {
        if (bound.byteCount !== null) assertDocumentZipFileBudget(bound.byteCount, remainingBytes);
        fileBuffer = (await readManualRecordOriginalBytes(userId, expense.storedReceiptFileName, bound)).bytes;
      } else if (source) {
        assertDocumentZipFileBudget(source.originalByteCount, remainingBytes);
        fileBuffer = await readPurchaseOriginal(source);
      } else {
        fileBuffer = await readDocumentZipFile(filePath!, remainingBytes);
      }
      remainingBytes -= fileBuffer.byteLength;
      const filename = documentZipFilename(
        expense.receiptFileName,
        `${expense.id}_${expense.storedReceiptFileName}`,
        usedFilenames
      );
      zip.file(filename, fileBuffer);
      filesAdded += 1;

      metadataLines.push([
        String(expense.id),
        expense.date.toISOString().split('T')[0],
        spreadsheetTextCell(expense.description.replace(/\r\n?|\n/gu, ' '), true),
        spreadsheetTextCell(expense.category?.replace(/\r\n?|\n/gu, ' '), true),
        formatCurrency(expense.amount),
        spreadsheetTextCell(filename, true),
        source ? String(source.id) : '',
        bound?.sha256 ?? source?.originalSha256 ?? '',
      ].join(';'));
    } catch (_error) {
      if (source || bound?.status === 'ARCHIVED' || _error instanceof ManualFinancialRecordError || _error instanceof DocumentZipLimitError) throw _error;
      console.error(`Fehler beim Lesen der Datei ${filePath}:`, _error);
      missingFiles.push(`${expense.id}: ${expense.storedReceiptFileName}`);
    }
  }

  if (!filesAdded) {
    return NextResponse.json(
      { error: 'Für die Auswahl wurden keine Belegdateien gefunden.' },
      { status: 404 }
    );
  }

  if (metadataLines.length > 1) {
    zip.file('belege-metadata.csv', metadataLines.join('\n'));
  }

  if (missingFiles.length) {
    zip.file('fehlende-dateien.txt', missingFiles.join('\n'));
  }

  const zipBuffer = await zip.generateAsync({ type: 'arraybuffer' });
  const dateStamp = new Date().toISOString().split('T')[0];
  const fileName = `belege-${dateStamp}.zip`;

  return new NextResponse(zipBuffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${fileName}"`,
    },
  });
}
