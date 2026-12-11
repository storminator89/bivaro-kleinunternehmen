import { quoteReleaseGraphFromBackup, validateQuoteReleaseOriginalManifest } from '@/lib/quote-release-backup';
import { readQuoteReleaseOriginal } from '@/lib/quote-release-original';
import { validateManualRecordOriginalManifest } from '@/lib/manual-financial-record-backup';
import { validateQuoteOriginalManifest } from '@/lib/quote-create-backup';
import { isUnrenderedServiceBillingDraft } from '@/lib/service-billing';
import { NextResponse } from 'next/server';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import JSZip from 'jszip';
import { readPurchaseOriginal } from '@/lib/purchase-documents/original';
import { PurchaseDocumentError } from '@/lib/purchase-documents/errors';
import { loadZipWithinLimits, ZipResourceLimitError } from '@/lib/zip-limits';
import { MAX_BACKUP_ZIP_ENTRIES, MAX_BACKUP_ZIP_ENTRY_BYTES, MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES } from '@/lib/resource-limits';
import { findTenantUploadedFile, isSafeLegacyFileName, isSafeStoredFileName } from '@/lib/upload-path';
import { findOwnedUploadedFile } from '@/lib/upload-ownership';
import { auditSecurityEvent } from '@/lib/audit-log';
import { createBackupManifest, CURRENT_BACKUP_VERSION, CURRENT_SCHEMA_VERSION } from '@/lib/backup-manifest';
import { BackupFileConsistencyError, BackupFileSizeError, getBackupFileVersion, readBackupSnapshot, readStableBackupFile } from '@/lib/backup-snapshot';
import { acquireBackupProcessingSlot } from '@/lib/backup-processing-limit';
import { ProcessingCapacityError } from '@/lib/processing-limit';

// GET: Export all user data as ZIP including files
export async function GET() {
  let release: (() => void) | undefined;
  try {
    const userId = await requireUserId();
    release = acquireBackupProcessingSlot();

    const snapshot = await readBackupSnapshot(userId);
    const { data } = snapshot;
    const count = (key: string) => Array.isArray(data[key]) ? data[key].length : 0;
    const invoices = Array.isArray(data.invoices) ? data.invoices as Array<{ storedFileName?: string | null }> : [];
    const expenses = Array.isArray(data.expenses) ? data.expenses as Array<{ storedReceiptFileName?: string | null }> : [];
    const purchaseDocuments = Array.isArray(data.purchaseDocuments)
      ? data.purchaseDocuments as Array<{ storedFileName: string; originalSha256: string; originalByteCount: number; mediaType: string }> : [];
    const quoteGraph = quoteReleaseGraphFromBackup(data, CURRENT_SCHEMA_VERSION);
    const directoryReserve = quoteGraph.releases.length > 0 ? 5 : 4;
    const settings = data.settings as { logoUrl?: string | null } | null;
    const exportedAt = snapshot.info.endedAt;

    // Create ZIP archive
    const zip = new JSZip();
    const missingFiles: string[] = [];

    // Add files first; backup.json is written after its file manifest is complete.
    let totalBytes = 0;
    let fileCount = 1;
    const fileManifest: import('@/lib/backup-manifest').BackupFileManifestEntry[] = [];
    const packedFiles: Array<{ path: string; sourceVersion: string; sourceName: string }> = [];

    const addOwnedFile = async (kind: 'invoices' | 'receipts' | 'logos' | 'purchase-documents', storedName: string | null | undefined, original?: { originalSha256: string; originalByteCount: number; mediaType: string }) => {
      if (!storedName || !(isSafeStoredFileName(storedName) || isSafeLegacyFileName(storedName))) {
        missingFiles.push(`${kind}/${storedName || '(leer)'}`);
        return;
      }
      if (zip.file(`${kind}/${storedName}`)) {
        if (original) {
          const packed = fileManifest.find((entry) => entry.kind === 'purchase-document' && entry.sourceName === storedName);
          if (!packed || packed.sha256 !== original.originalSha256 || packed.bytes !== original.originalByteCount) throw new BackupFileConsistencyError('Mehrdeutige Originalreferenz eines Eingangsbelegs');
        }
        return;
      }
      // Incoming originals never consult an unowned legacy shared directory.
      const filePath = kind === 'purchase-documents'
        ? findTenantUploadedFile(userId, storedName)
        : await findOwnedUploadedFile(userId, storedName);
      if (!filePath) {
        missingFiles.push(`${kind}/${storedName}`);
        return;
      }
      try {
        if (fileCount + directoryReserve + 1 > MAX_BACKUP_ZIP_ENTRIES) throw new ZipResourceLimitError('Der Datenbestand überschreitet die Größenlimits des vollständigen Backups');
        const maxBytes = Math.min(MAX_BACKUP_ZIP_ENTRY_BYTES, MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES - totalBytes);
        const stable = original ? await (async () => {
          if (original.originalByteCount > maxBytes) throw new BackupFileSizeError();
          const before = await getBackupFileVersion(filePath);
          const bytes = await readPurchaseOriginal({ ...original, userId, storedFileName: storedName });
          const after = await getBackupFileVersion(filePath);
          if (!before || before !== after) throw new BackupFileConsistencyError();
          return { bytes, sha256: original.originalSha256, sourceVersion: after! };
        })() : await readStableBackupFile(filePath, maxBytes);
        if (!stable) {
          missingFiles.push(`${kind}/${storedName}`);
          return;
        }
        const size = stable.bytes.byteLength;
        if (original && (stable.sha256 !== original.originalSha256 || size !== original.originalByteCount)) {
          throw new BackupFileConsistencyError('Integritätsprüfung eines Eingangsbeleg-Originals fehlgeschlagen');
        }
        // Reserve all possible directory entries, including immutable quote originals.
        if (size > MAX_BACKUP_ZIP_ENTRY_BYTES || totalBytes + size > MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES) {
          throw new ZipResourceLimitError('Der Datenbestand überschreitet die Größenlimits des vollständigen Backups');
        }
        totalBytes += size;
        fileCount++;
        zip.file(`${kind}/${storedName}`, stable.bytes);
        const manifestKind = kind === 'invoices' ? 'invoice' : kind === 'receipts' ? 'receipt' : kind === 'purchase-documents' ? 'purchase-document' : 'logo';
        fileManifest.push({ kind: manifestKind, sourceName: storedName, zipPath: `${kind}/${storedName}`, bytes: stable.bytes.byteLength, sha256: stable.sha256, sourceVersion: stable.sourceVersion });
        packedFiles.push({ path: filePath, sourceVersion: stable.sourceVersion, sourceName: storedName });
      } catch (error) {
        if (error instanceof PurchaseDocumentError) throw new BackupFileConsistencyError('Integritätsprüfung eines Eingangsbeleg-Originals fehlgeschlagen');
        if (error instanceof ZipResourceLimitError) throw error;
        if (error instanceof BackupFileConsistencyError) throw error;
        if (error instanceof BackupFileSizeError) throw new ZipResourceLimitError(error.message);
        missingFiles.push(`${kind}/${storedName}`);
      }
    };

    // Add invoice PDFs. A full archive must fail visibly if a referenced file
    // cannot be read; otherwise a later restore could only create a broken
    // invoice record.
    for (const invoice of invoices) {
      if (isUnrenderedServiceBillingDraft(invoice)) continue;
      await addOwnedFile('invoices', invoice.storedFileName);
    }

    // Include every archived incoming source, even FAILED and DISMISSED.
    for (const document of purchaseDocuments) {
      await addOwnedFile('purchase-documents', document.storedFileName, document);
    }

    // Add expense receipts
    for (const expense of expenses) {
      if (expense.storedReceiptFileName) {
        const sharedSource = fileManifest.find((entry) => entry.kind === 'purchase-document' && entry.sourceName === expense.storedReceiptFileName);
        if (sharedSource) {
          // One payload, two model references. Restore follows the validated archive path.
          fileManifest.push({ ...sharedSource, kind: 'receipt' });
        } else {
          await addOwnedFile('receipts', expense.storedReceiptFileName);
        }
      }
    }

    // Independent archived versions survive source replacement/deletion. Never
    // use a live source PDF, an unowned legacy path or regenerated bytes here.
    for (const release of quoteGraph.releases) {
      if (fileCount + directoryReserve + 1 > MAX_BACKUP_ZIP_ENTRIES) throw new ZipResourceLimitError('Zu viele unveränderliche Originale im vollständigen Backup');
      if (release.originalBytes > MAX_BACKUP_ZIP_ENTRY_BYTES || totalBytes + release.originalBytes > MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES) throw new ZipResourceLimitError('Freigabeoriginale überschreiten die Backup-Grenze');
      let original: Awaited<ReturnType<typeof readQuoteReleaseOriginal>>;
      try { original = await readQuoteReleaseOriginal(userId, release); }
      catch { throw new BackupFileConsistencyError('Ein gebundenes Freigabeoriginal fehlt oder wurde verändert.'); }
      const zipPath = `quote-release-originals/${release.originalArchiveName}`;
      zip.file(zipPath, original.bytes);
      totalBytes += original.bytes.byteLength;
      fileCount++;
      fileManifest.push({ kind: 'quote-release-original', sourceName: release.originalArchiveName, zipPath, bytes: original.bytes.byteLength, sha256: release.originalSha256, sourceVersion: original.sourceVersion });
      packedFiles.push({ path: original.path, sourceVersion: original.sourceVersion, sourceName: release.originalArchiveName });
    }

    // Add logo if exists
    if (settings?.logoUrl) {
      const logoMatch = settings.logoUrl.match(/(?:file=|\/uploads\/)(.+?)(?:$|&)/);
      if (logoMatch) {
        let logoFileName: string | null = null;
        try { logoFileName = decodeURIComponent(logoMatch[1]); } catch { /* reported below */ }
        await addOwnedFile('logos', logoFileName);
      } else {
        missingFiles.push('logos/(ungültige Referenz)');
      }
    }

    if (missingFiles.length > 0) {
      return NextResponse.json({
        error: 'Vollständiges Backup nicht möglich: referenzierte Dateien fehlen oder sind nicht zugreifbar.',
        missingFiles: missingFiles.slice(0, 100),
        missingCount: missingFiles.length,
      }, { status: 409 });
    }

    // Recheck every source after all file reads and before the archive metadata
    // is finalized. There is no immutable file-version store yet, so this
    // bounds ordinary concurrent mutation but cannot promise a filesystem-wide
    // atomic point beyond the final stat.
    for (const packed of packedFiles) {
      if (await getBackupFileVersion(packed.path) !== packed.sourceVersion) {
        throw new BackupFileConsistencyError(`Datei ${packed.sourceName} wurde während des Backups verändert`);
      }
    }

    validateQuoteReleaseOriginalManifest(quoteGraph, fileManifest, true);
    validateQuoteOriginalManifest(data, fileManifest, true);
    validateManualRecordOriginalManifest(data, fileManifest, true);
    const backup = {
      version: CURRENT_BACKUP_VERSION,
      type: 'full',
      exportedAt,
      manifest: createBackupManifest({ sourceUserId: userId, generatedAt: exportedAt, data, fileManifest, snapshot: snapshot.info }),
      user: data.user,
      data,
      stats: {
        expenses: count('expenses'),
        incomes: count('incomes'),
        paymentJournalEvents: count('paymentJournalEvents'),
        invoices: count('invoices'),
        purchaseDocuments: count('purchaseDocuments'),
        customers: count('customers'),
        suppliers: count('suppliers'),
        serviceArticles: count('serviceArticles'),
        serviceProjects: count('serviceProjects'),
        billingNotes: count('billingNotes'),
        templates: count('templates'),
        recurringExpenses: count('recurringExpenses'),
        serviceBillingPlans: count('serviceBillingPlans'),
        serviceBillingPeriods: count('serviceBillingPeriods'),
        reminders: count('reminders'),
        cashBooks: count('cashBooks'),
        cashTransactions: count('cashTransactions'),
        documentations: count('documentations'),
        apiKeys: count('apiKeys'),
        auditLogs: count('auditLogs'),
        invoiceNumberCounters: count('invoiceNumberCounters'),
        bankMappingProfiles: count('bankMappingProfiles'),
        bankMappingProfileRevisions: count('bankMappingProfileRevisions'),
        documentNumberingPolicies: count('documentNumberingPolicies'),
        quoteCreateReceipts: count('quoteCreateReceipts'),
        quoteReleaseAuthorities: count('quoteReleaseAuthorities'),
        quoteReleases: count('quoteReleases'),
        quoteElectronicResponses: count('quoteElectronicResponses'),
      },
    };
    const metadata = JSON.stringify(backup, null, 2);
    const metadataBytes = Buffer.byteLength(metadata);
    if (metadataBytes > MAX_BACKUP_ZIP_ENTRY_BYTES || totalBytes + metadataBytes > MAX_BACKUP_ZIP_UNCOMPRESSED_BYTES) throw new ZipResourceLimitError('Backup-Metadaten überschreiten die Wiederherstellungsgrenze');
    totalBytes += metadataBytes;
    zip.file('backup.json', metadata);

    // Generate ZIP buffer
    const zipBuffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 }
    });

    // Never emit an archive that our own restore endpoint would reject.
    await loadZipWithinLimits(zipBuffer);

    await auditSecurityEvent(userId, {
      event: 'FULL_BACKUP_EXPORT',
      outcome: 'success',
      severity: 'info',
      metadata: {
        backupType: 'full',
        expensesCount: count('expenses'),
        incomesCount: count('incomes'),
        paymentJournalEventsCount: count('paymentJournalEvents'),
        invoicesCount: count('invoices'),
        purchaseDocumentsCount: count('purchaseDocuments'),
        customersCount: count('customers'),
        suppliersCount: count('suppliers'),
        serviceArticlesCount: count('serviceArticles'),
        serviceProjectsCount: count('serviceProjects'),
        billingNotesCount: count('billingNotes'),
      },
    });

    const filename = `bivaro-full-backup-${new Date().toISOString().split('T')[0]}.zip`;

    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': zipBuffer.length.toString(),
      },
    });
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return unauthorizedResponse();
    }
    if (error instanceof ProcessingCapacityError) return NextResponse.json({ error: error.message, code: 'PROCESSING_BUSY' }, { status: error.status, headers: { 'Retry-After': '1' } });
    if (error instanceof BackupFileSizeError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof BackupFileConsistencyError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ZipResourceLimitError) return NextResponse.json({ error: error.message }, { status: 413 });
    console.error('Full backup error:', error);
    return NextResponse.json({ error: 'Vollständiges Backup fehlgeschlagen' }, { status: 500 });
  } finally {
    release?.();
  }
}
