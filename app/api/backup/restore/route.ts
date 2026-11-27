import { ProcessingCapacityError } from '@/lib/processing-limit';
import { acquireBackupProcessingSlot } from '@/lib/backup-processing-limit';
import { protectMutation } from '@/lib/request-security';
import { NextRequest, NextResponse } from 'next/server';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import { auditBackup, auditSecurityEvent } from '@/lib/audit-log';
import { restoreBackupData, BackupValidationError } from '@/lib/backup-restore';
import {
  readRequestBodyWithinLimit,
  RequestBodyLimitError,
  MAX_JSON_BACKUP_BYTES,
} from '@/lib/resource-limits';

/** Restore a JSON backup atomically after complete validation. */
async function postHandler(request: NextRequest) {
  let release: (() => void) | undefined;
  try {
    const userId = await requireUserId();
    release = acquireBackupProcessingSlot();
    const body = await readRequestBodyWithinLimit(request, MAX_JSON_BACKUP_BYTES);
    let backup: unknown;
    try {
      backup = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return NextResponse.json({ error: 'Ungültiges JSON-Backup' }, { status: 400 });
    }
    const overwrite = isRecordWithBoolean(backup, 'confirmOverwrite');
    const results = await restoreBackupData({ userId, backup, overwrite });

    await auditBackup(userId, 'RESTORE', {
      overwriteMode: overwrite,
      backupType: 'json',
      results,
    });
    await auditSecurityEvent(userId, {
      event: 'BACKUP_RESTORE',
      outcome: 'success',
      severity: overwrite ? 'critical' : 'warning',
      metadata: {
        backupType: 'json',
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
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Backup erfolgreich wiederhergestellt',
      results,
    });
  } catch (error) {
    if (error instanceof ProcessingCapacityError) return NextResponse.json({ error: error.message, code: 'PROCESSING_BUSY' }, { status: error.status, headers: { 'Retry-After': '1' } });
    if (error instanceof UnauthorizedError) return unauthorizedResponse();
    if (error instanceof RequestBodyLimitError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const status = error instanceof BackupValidationError ? error.status : 500;
    console.error('Restore error:', error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Wiederherstellung fehlgeschlagen',
        ...(error instanceof BackupValidationError ? { issues: error.issues, truncated: error.truncated } : {}),
      },
      { status },
    );
  } finally {
    release?.();
  }
}

function isRecordWithBoolean(value: unknown, key: string): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (value as Record<string, unknown>)[key] === true;
}

export const POST = protectMutation(postHandler);
