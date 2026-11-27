import { getLedgerDateFilter } from '@/lib/business-date';
import { PAYMENT_ADJUSTMENT_REVIEW_RESPONSE, assertPositiveOnlySnapshot, PaymentAdjustmentConsumerError } from '@/lib/payment-journal/consumer-guard';
import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import JSZip from 'jszip';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import { findOwnedUploadedFile } from '@/lib/upload-ownership';
import { spreadsheetTextCell } from '@/lib/spreadsheet-csv';
import { ProcessingCapacityError, withProcessingSlot } from '@/lib/processing-limit';
import {
  assertDocumentZipTextBudget, DOCUMENT_ZIP_MAX_FILE_BYTES, DOCUMENT_ZIP_MAX_ROWS,
  DocumentZipLimitError, documentZipFilename, readDocumentZipFile,
} from '@/lib/document-zip-export';

type DateRangeParam = 'all' | 'thisMonth' | 'lastMonth' | 'thisYear' | null;

function parseFilters(userId: string, url: URL): Prisma.IncomeWhereInput {
  const search = url.searchParams.get('search') || '';
  const customer = url.searchParams.get('customer') || '';
  const taxRelevant = url.searchParams.get('taxRelevant');
  const dateRange = url.searchParams.get('dateRange') as DateRangeParam;

  const where: Prisma.IncomeWhereInput = { userId, invoice: { is: { userId, storedFileName: { not: '' } } } };

  if (customer) {
    where.customer = { name: customer };
  }

  if (taxRelevant === 'yes') {
    where.taxRelevant = true;
  } else if (taxRelevant === 'no') {
    where.taxRelevant = false;
  }

  const dateFilter = getLedgerDateFilter(dateRange);
  if (dateFilter) where.date = dateFilter;

  if (search) {
    where.OR = [
      { description: { contains: search } },
      { customer: { name: { contains: search } } },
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
    return await withProcessingSlot(userId, () => exportInvoices(userId, new URL(request.url)));
  } catch (error) {
    if (error instanceof PaymentAdjustmentConsumerError) return NextResponse.json(PAYMENT_ADJUSTMENT_REVIEW_RESPONSE, { status: 409 });
    if (error instanceof DocumentZipLimitError) return NextResponse.json({ error: error.message }, { status: 413 });
    if (error instanceof ProcessingCapacityError) return NextResponse.json({ error: error.message }, { status: 429, headers: { 'Retry-After': '1' } });
    if (error instanceof UnauthorizedError) return unauthorizedResponse();
    console.error('Fehler beim Export der Einnahmen:', error);
    return NextResponse.json({ error: 'Fehler beim Export der Einnahmen.' }, { status: 500 });
  }
}

async function exportInvoices(userId: string, url: URL) {
  const where = parseFilters(userId, url);

  const items = await prisma.$transaction(async tx => {
    await assertPositiveOnlySnapshot(tx, userId);
    const rows = await tx.income.findMany({ where, take: DOCUMENT_ZIP_MAX_ROWS + 1, select: { id: true } });
    const ids = rows.map(row => row.id);
    await assertDocumentZipTextBudget(tx, userId, 'income', ids);
    if (!ids.length) return [];
    return tx.income.findMany({
      where: { userId, id: { in: ids } },
      orderBy: { date: 'desc' },
      select: {
        id: true, date: true, description: true, amount: true,
        invoice: { select: { fileName: true, storedFileName: true, invoiceNumber: true } },
        customer: { select: { userId: true, name: true } },
      },
    });
  });

  if (!items.length) {
    return NextResponse.json(
      { error: 'Keine passenden Einnahmen gefunden.' },
      { status: 404 }
    );
  }

  const zip = new JSZip();
  const usedFilenames = new Set(['einnahmen-metadata.csv', 'fehlende-dateien.txt']);
  const metadataLines: string[] = ['"ID";"Datum";"Beschreibung";"Kunde";"Betrag";"Rechnungsnummer";"Dateiname"'];
  const missingFiles: string[] = [];
  let filesAdded = 0;
  let remainingBytes = DOCUMENT_ZIP_MAX_FILE_BYTES;

  for (const income of items) {
    if (!income.invoice || !income.invoice.storedFileName) {
      continue;
    }

    const filePath = await findOwnedUploadedFile(userId, income.invoice.storedFileName);

    if (!filePath) {
      missingFiles.push(`${income.id}: ${income.invoice.storedFileName}`);
      continue;
    }

    try {
      const buffer = await readDocumentZipFile(filePath, remainingBytes);
      remainingBytes -= buffer.byteLength;
      const filename = documentZipFilename(
        income.invoice.fileName,
        `${income.id}_${income.invoice.storedFileName}`,
        usedFilenames
      );
      zip.file(filename, buffer);
      filesAdded += 1;

      metadataLines.push([
        String(income.id),
        income.date.toISOString().split('T')[0],
        spreadsheetTextCell(income.description.replace(/\r\n?|\n/gu, ' '), true),
        spreadsheetTextCell(income.customer?.userId === userId ? income.customer.name.replace(/\r\n?|\n/gu, ' ') : null, true),
        formatCurrency(income.amount),
        spreadsheetTextCell(income.invoice.invoiceNumber?.replace(/\r\n?|\n/gu, ' '), true),
        spreadsheetTextCell(filename, true),
      ].join(';'));
    } catch (error) {
      if (error instanceof DocumentZipLimitError) throw error;
      console.error(`Fehler beim Lesen der Datei ${filePath}:`, error);
      missingFiles.push(`${income.id}: ${income.invoice.storedFileName}`);
    }
  }

  if (!filesAdded) {
    return NextResponse.json(
      { error: 'Für die Auswahl wurden keine Rechnungsdateien gefunden.' },
      { status: 404 }
    );
  }

  if (metadataLines.length > 1) {
    zip.file('einnahmen-metadata.csv', metadataLines.join('\n'));
  }

  if (missingFiles.length) {
    zip.file('fehlende-dateien.txt', missingFiles.join('\n'));
  }

  const zipBuffer = await zip.generateAsync({ type: 'arraybuffer' });
  const dateStamp = new Date().toISOString().split('T')[0];
  const filename = `einnahmen-${dateStamp}.zip`;

  return new NextResponse(zipBuffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
