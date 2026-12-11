import { acquireBackupProcessingSlot } from '@/lib/backup-processing-limit';
import { ProcessingCapacityError } from '@/lib/processing-limit';
import { protectMutation } from '@/lib/request-security';
import { NextRequest, NextResponse } from 'next/server';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import { auditBackup, auditSecurityEvent } from '@/lib/audit-log';
import { restoreBackupData, BackupValidationError, type RestoreFileResolver } from '@/lib/backup-restore';
import { CURRENT_BACKUP_VERSION, hashBytes, validateBackupManifest } from '@/lib/backup-manifest';
import { createZipReadBudget, loadZipWithinLimits, readZipEntryWithinLimit, ZipResourceLimitError } from '@/lib/zip-limits';
import {
  MAX_BACKUP_ZIP_BYTES,
  MAX_JSON_BACKUP_BYTES,
  readRequestBodyWithinLimit,
  requestWithBody,
  RequestBodyLimitError,
} from '@/lib/resource-limits';

/** Restore a full ZIP backup with bounded decompression and atomic DB import. */
async function postHandler(request: NextRequest) {
  let release: (() => void) | undefined;
  try {
    const userId = await requireUserId();
    release = acquireBackupProcessingSlot();
    const { searchParams } = new URL(request.url);
    const overwrite = searchParams.get('confirmOverwrite') === 'true';
    const boundedBody = await readRequestBodyWithinLimit(request, MAX_BACKUP_ZIP_BYTES + 128 * 1024);
    const formData = await requestWithBody(request, boundedBody).formData();
    const file = formData.get('file');

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Keine Datei hochgeladen' }, { status: 400 });
    }
    if (file.size > MAX_BACKUP_ZIP_BYTES) {
      return NextResponse.json({ error: 'Das ZIP-Backup ist zu groß' }, { status: 413 });
    }

    const zip = await loadZipWithinLimits(new Uint8Array(await file.arrayBuffer()));
    const zipReadBudget = createZipReadBudget();
    const backupFile = zip.file('backup.json');
    if (!backupFile) {
      return NextResponse.json({ error: 'Ungültiges Backup: backup.json fehlt' }, { status: 400 });
    }
    let backup: Record<string, unknown>;
    try {
      backup = JSON.parse((await readZipEntryWithinLimit(backupFile, MAX_JSON_BACKUP_BYTES, zipReadBudget)).toString('utf8')) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof ZipResourceLimitError) throw error;
      return NextResponse.json({ error: 'Ungültiges JSON-Backup im ZIP' }, { status: 400 });
    }
    if (backup?.type !== 'full') {
      return NextResponse.json({ error: 'Das ZIP-Backup enthält keinen vollständigen Export' }, { status: 400 });
    }

    let manifest: ReturnType<typeof validateBackupManifest> | null = null;
    if (backup.version === CURRENT_BACKUP_VERSION) {
      try {
        manifest = validateBackupManifest(backup.manifest, backup.data as Record<string, unknown>);
      } catch (error) {
        throw new BackupValidationError(error instanceof Error ? error.message : 'Backup-Manifest ist ungültig');
      }
    }

    const resolveFile: RestoreFileResolver = async (kind, sourceName) => {
      const prefix = kind === 'invoice' ? 'invoices' : kind === 'receipt' ? 'receipts' : kind === 'purchase-document' ? 'purchase-documents' : kind === 'quote-release-original' ? 'quote-release-originals' : 'logos';
      const expected = manifest?.fileManifest.find((file) => file.kind === kind && file.sourceName === sourceName);
      const entry = zip.file(expected?.zipPath ?? `${prefix}/${sourceName}`);
      if (!entry) return null;
      const bytes = await readZipEntryWithinLimit(entry, undefined, zipReadBudget);
      if (manifest && !expected) throw new BackupValidationError(`Datei ${sourceName} fehlt im Backup-Manifest`);
      if (expected && expected.bytes !== bytes.byteLength) throw new BackupValidationError(`Größe der Datei ${sourceName} stimmt nicht mit dem Backup-Manifest überein`);
      if (expected && hashBytes(bytes) !== expected.sha256) throw new BackupValidationError(`Hash der Datei ${sourceName} stimmt nicht mit dem Backup-Manifest überein`);
      return bytes;
    };

    const results = await restoreBackupData({
      userId,
      backup,
      overwrite,
      resolveFile,
    });

    await auditBackup(userId, 'RESTORE', {
      overwriteMode: overwrite,
      backupType: 'full',
      results,
    });
    await auditSecurityEvent(userId, {
      event: 'FULL_BACKUP_RESTORE',
      outcome: 'success',
      severity: overwrite ? 'critical' : 'warning',
      metadata: {
        backupType: 'full',
        overwriteMode: overwrite,
        importedCustomers: results.customers.imported,
        importedSuppliers: results.suppliers.imported,
        importedServiceArticles: results.serviceArticles.imported,
        importedBillingNotes: results.billingNotes.imported,
        importedExpenses: results.expenses.imported,
        importedIncomes: results.incomes.imported,
        importedPaymentJournalEvents: results.paymentJournalEvents.imported,
        importedInvoices: results.invoices.imported,
        importedPurchaseDocuments: results.purchaseDocuments.imported,
        importedFiles: results.files.imported,
      },
    });

    return NextResponse.json({
      success: true,
      message: overwrite
        ? 'Vollständiges Backup erfolgreich wiederhergestellt (Daten überschrieben)'
        : 'Vollständiges Backup erfolgreich wiederhergestellt',
      results,
    });
  } catch (error) {
    if (error instanceof UnauthorizedError) return unauthorizedResponse();
    if (error instanceof ProcessingCapacityError) return NextResponse.json({ error: error.message, code: 'PROCESSING_BUSY' }, { status: error.status, headers: { 'Retry-After': '1' } });
    if (error instanceof RequestBodyLimitError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof BackupValidationError) {
      return NextResponse.json({ error: error.message, issues: error.issues, truncated: error.truncated }, { status: error.status });
    }
    if (error instanceof ZipResourceLimitError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('Full backup restore failed:', error instanceof Error ? error.name : 'UnknownError');
    return NextResponse.json({ error: 'Wiederherstellung fehlgeschlagen' }, { status: 500 });
  } finally {
    release?.();
  }
}

export const POST = protectMutation(postHandler);
