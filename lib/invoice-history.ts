import type { AuditLog, Invoice, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { loadInvoicePaymentState, type InvoicePaymentState } from '@/lib/payment-journal/allocation-ledger';
import { PaymentJournalError } from '@/lib/payment-journal/contract';
import { HISTORY_ACTIONS, historyStatusLabel, type HistoryAction, type HistoryDocument, type HistoryEvent } from './invoice-history-contract';

export class HistoryInputError extends Error {}
export type HistoryQuery = { invoiceId?: number; page: number; limit: number; search: string; action?: HistoryAction; from?: Date; until?: Date };
function positive(value: string | null, fallback?: number): number {
  if (value === null && fallback !== undefined) return fallback;
  if (!value || !/^[1-9]\d{0,8}$/.test(value) || !Number.isSafeInteger(Number(value))) throw new HistoryInputError('Ungültige Seitennummer oder Dokument-ID.');
  return Number(value);
}
function date(value: string | null): Date | undefined {
  if (value === null) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HistoryInputError('Bitte ein gültiges Datum im Format JJJJ-MM-TT wählen.');
  const result = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(result.getTime()) || result.toISOString().slice(0, 10) !== value || value < '1900-01-01' || value > '9998-12-31') throw new HistoryInputError('Ungültiges Kalenderdatum.');
  return result;
}
export function parseHistoryQuery(params: URLSearchParams): HistoryQuery {
  const keys = new Set(['invoiceId', 'page', 'limit', 'search', 'action', 'from', 'to']);
  for (const key of params.keys()) if (!keys.has(key) || params.getAll(key).length !== 1) throw new HistoryInputError('Nicht unterstützter oder mehrfacher Filter.');
  const page = positive(params.get('page'), 1), limit = positive(params.get('limit'), 20);
  if (page > 100_000 || limit > 50) throw new HistoryInputError('Seite oder Seitengröße zu groß.');
  const search = (params.get('search') ?? '').trim();
  if (search.length > 100 || /[\u0000-\u001f]/u.test(search)) throw new HistoryInputError('Suchbegriff ist zu lang oder ungültig.');
  const action = params.get('action');
  if (action !== null && !HISTORY_ACTIONS.includes(action as HistoryAction)) throw new HistoryInputError('Nicht unterstützte Aktion.');
  const from = date(params.get('from')), to = date(params.get('to'));
  if (from && to && from > to) throw new HistoryInputError('Das Enddatum liegt vor dem Startdatum.');
  return { invoiceId: params.has('invoiceId') ? positive(params.get('invoiceId')) : undefined, page, limit, search,
    action: action === null ? undefined : action as HistoryAction, from, until: to ? new Date(to.getTime() + 86_400_000) : undefined };
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return {}; } }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, limit = 200): string | null {
  return typeof value === 'string' && value.trim() ? value.replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, limit) : null;
}
const docSelect = { id: true, invoiceNumber: true, type: true, status: true, issuanceState: true, invoiceDate: true, uploadedAt: true,
  totalAmount: true, parsedData: true, cancellationReason: true, originalInvoiceId: true } satisfies Prisma.InvoiceSelect;
type DocumentRow = Pick<Invoice, keyof typeof docSelect>;
export function historyDocument(row: DocumentRow, allowedIds: Set<number>): HistoryDocument {
  const parsed = object(row.parsedData);
  return { id: row.id, invoiceNumber: text(row.invoiceNumber), type: row.type, status: row.status, issuanceState: row.issuanceState,
    invoiceDate: row.invoiceDate?.toISOString() ?? null, uploadedAt: row.uploadedAt.toISOString(),
    totalAmount: typeof row.totalAmount === 'number' && Number.isFinite(row.totalAmount) ? row.totalAmount : null,
    currency: typeof parsed.currency === 'string' && /^[A-Z]{3}$/.test(parsed.currency) ? parsed.currency : null,
    taxMode: parsed.taxMode === 'small-business' || parsed.taxMode === 'standard' ? parsed.taxMode : null,
    cancellationReason: text(row.cancellationReason, 1000), originalInvoiceId: row.originalInvoiceId !== null && allowedIds.has(row.originalInvoiceId) ? row.originalInvoiceId : null };
}
const fields: [string, string, (value: unknown) => string | null][] = [
  ['amountCents', 'Finanzbelegbetrag (Cent)', value => typeof value === 'string' && /^[1-9][0-9]*$/u.test(value) ? value : null],
  ['originalPaymentId', 'Unveränderte Originalzahlung', value => Number.isSafeInteger(value) ? String(value) : null],
  ['fromInvoiceId', 'Bisherige Rechnungszuordnung (keine Geldbewegung)', value => Number.isSafeInteger(value) ? String(value) : null],
  ['toInvoiceId', 'Neue Rechnungszuordnung (keine Geldbewegung)', value => Number.isSafeInteger(value) ? String(value) : null],
  ['reason', 'Begründung', value => text(value, 1000)],
  ['accountingEffectiveOn', 'Operatives Wirksamkeitsdatum (keine Steuerfreigabe)', value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null],
  ['status', 'Status', historyStatusLabel],
  ['issuanceState', 'Ausstellungsnachweis', value => value === 'UNKNOWN' ? 'Unbekannt' : value === 'UNISSUED' ? 'Nicht ausgestellt' : value === 'ISSUED' ? 'Ausgestellt' : null],
  ['paidAt', 'Gespeicherter Zahlungsdatumswert', value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null],
  ['totalAmount', 'Dokumentbetrag', value => typeof value === 'number' && Number.isFinite(value) ? String(value) : null],
];
export function historyEvent(row: Pick<AuditLog, 'id' | 'userId' | 'entityId' | 'action' | 'createdAt' | 'oldValues' | 'newValues' | 'metadata'>,
  references?: { invoices: ReadonlySet<number>; payments: ReadonlySet<number> },
): HistoryEvent {
  const before = object(row.oldValues), after = object(row.newValues), metadata = object(row.metadata);
  const changes = fields.flatMap(([field, baseLabel, format]) => {
    // Identical field names do not make receipts, corrections and refunds the
    // same movement. Unknown/legacy actions must remain direction-neutral.
    const label = field === 'amountCents'
      ? row.action === 'PAYMENT_RECEIVED' ? 'Eingegangener Betrag (Cent)'
        : row.action === 'PAYMENT_CORRECTION' ? 'Nie erhaltener Betrag (Cent)'
          : row.action === 'CUSTOMER_REFUND' ? 'Tatsächlich zurückgezahlter Betrag (Cent)' : row.action === 'PAYMENT_ALLOCATION_CHANGED' ? 'Neu zugeordneter Betrag (Cent; keine Geldbewegung)' : baseLabel
      : field === 'paidAt' && row.action === 'PAYMENT_RECEIVED' ? 'Tatsächliches Eingangsdatum' : baseLabel;
    // Historical JSON is not a trusted relationship, even on an owned event.
    const read = (values: Record<string, unknown>) => {
      if (!Object.hasOwn(values, field)) return null;
      const value = values[field];
      if ((field === 'fromInvoiceId' || field === 'toInvoiceId') &&
        (typeof value !== 'number' || !references?.invoices.has(value))) return null;
      if (field === 'originalPaymentId' &&
        (typeof value !== 'number' || !references?.payments.has(value))) return null;
      return format(value);
    };
    const oldValue = read(before);
    const newValue = read(after);
    return oldValue !== newValue ? [{ field, label, before: oldValue, after: newValue }] : [];
  });
  return { id: row.id, documentId: Number(row.entityId), action: row.action as HistoryAction, createdAt: row.createdAt.toISOString(),
    actor: metadata.actorId === undefined || metadata.actorId === row.userId ? 'ACCOUNT_RECORDED' : 'UNKNOWN', changes };
}
const pagination = (query: HistoryQuery, total: number) => ({ page: query.page, pageSize: query.limit, total, totalPages: Math.ceil(total / query.limit) });

/** All reads, including relation traversal, are scoped to the current owner, also for ADMIN. */
export async function readInvoiceHistory(userId: string, query: HistoryQuery) {
  if (!query.invoiceId) {
    const where: Prisma.InvoiceWhereInput = { userId, type: { in: ['INVOICE', 'CREDIT_NOTE'] }, ...(query.search ? { invoiceNumber: { contains: query.search } } : {}) };
    const [rows, total] = await prisma.$transaction([
      prisma.invoice.findMany({ where, select: docSelect, orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }], skip: (query.page - 1) * query.limit, take: query.limit }),
      prisma.invoice.count({ where }),
    ]);
    // List rows are not relationship evidence; details resolve their owner-scoped family.
    return { kind: 'list' as const, documents: rows.map(row => historyDocument(row, new Set())), pagination: pagination(query, total) };
  }
  return prisma.$transaction(async tx => {
    const selected = await tx.invoice.findFirst({ where: { id: query.invoiceId, userId, type: { in: ['INVOICE', 'CREDIT_NOTE'] } }, select: docSelect });
    if (!selected) return null;
    const parent = selected.originalInvoiceId === null ? null : await tx.invoice.findFirst({ where: { id: selected.originalInvoiceId, userId, type: 'INVOICE' }, select: docSelect });
    const root = parent ?? selected;
    let state: InvoicePaymentState | null = null;
    if (root.type === 'INVOICE') {
      try { state = await loadInvoicePaymentState(tx, userId, root.id); }
      catch (error) { if (!(error instanceof PaymentJournalError)) throw error; }
    }
    // Both origin and effective views can discover the same immutable root and
    // its later adjustment. A history view does not manufacture another cash row.
    const linkedInvoiceIds = new Set([root.id]);
    for (const value of state?.rootStates ?? []) {
      linkedInvoiceIds.add(value.root.invoiceId); linkedInvoiceIds.add(value.allocatedInvoiceId);
      for (const change of value.changes) { linkedInvoiceIds.add(change.fromInvoiceId); linkedInvoiceIds.add(change.toInvoiceId); }
      for (const adjustment of value.adjustments) { linkedInvoiceIds.add(adjustment.invoiceId); if (adjustment.cancellationInvoiceId !== null) linkedInvoiceIds.add(adjustment.cancellationInvoiceId); }
    }
    const family = await tx.invoice.findMany({ where: { userId, OR: [{ id: { in: [...linkedInvoiceIds] } }, { originalInvoiceId: root.id, type: 'CREDIT_NOTE' }] }, select: docSelect, orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }], take: 10_001 });
    if (family.length > 10_000) throw new HistoryInputError('Zu umfangreiche Belegverknüpfung.');
    const ids = family.map(row => String(row.id));
    const where: Prisma.AuditLogWhereInput = { userId, entityType: { in: ['Invoice', 'CreditNote'] }, entityId: { in: ids }, action: query.action ?? { in: [...HISTORY_ACTIONS] },
      ...(query.from || query.until ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.until ? { lt: query.until } : {}) } } : {}) };
    const rootIds = state?.rootStates.map(value => value.root.id) ?? [];
    const paymentWhere = { userId, invoice: { userId }, OR: [{ invoiceId: root.id }, { id: { in: rootIds } }] };
    const adjustmentWhere: Prisma.PaymentAdjustmentWhereInput = {
      userId, invoice: { userId }, originalPayment: { userId, invoice: { userId } },
      AND: [{ OR: [{ cancellationInvoiceId: null }, { cancellationInvoice: { userId } }] }],
      OR: [{ invoiceId: root.id }, { originalPayment: { invoiceId: root.id } }, { originalPaymentId: { in: rootIds } }],
    };
    const [events, total, payments, paymentCount, adjustments, adjustmentCount] = await Promise.all([
      tx.auditLog.findMany({ where, select: { id: true, userId: true, entityId: true, action: true, createdAt: true, oldValues: true, newValues: true, metadata: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (query.page - 1) * query.limit, take: query.limit }),
      tx.auditLog.count({ where }),
      tx.paymentJournalEvent.findMany({ where: paymentWhere, select: { id: true, invoiceId: true, amountCents: true, currency: true, paidAt: true, dateCertainty: true, source: true }, orderBy: { id: 'desc' }, take: 50 }),
      tx.paymentJournalEvent.count({ where: paymentWhere }),
      tx.paymentAdjustment.findMany({ where: adjustmentWhere, select: { id: true, invoiceId: true, originalPaymentId: true, originalPayment: { select: { invoiceId: true } }, kind: true, amountCents: true, actionDate: true, accountingEffectiveOn: true, recordedAt: true, reason: true, cancellationInvoiceId: true }, orderBy: { id: 'desc' }, take: 50 }),
      tx.paymentAdjustment.count({ where: adjustmentWhere }),
    ]);
    const allowedIds = new Set(family.map(row => row.id));
    const references = {
      invoices: allowedIds,
      payments: new Set([...rootIds, ...payments.map(row => row.id), ...adjustments.map(row => row.originalPaymentId)]),
    };
    return { kind: 'detail' as const, selectedId: selected.id, originalId: root.id, missingOriginal: selected.type === 'CREDIT_NOTE' && parent === null,
      documents: family.map(row => historyDocument(row, allowedIds)), events: events.map(event => historyEvent(event, references)), pagination: pagination(query, total),
      paymentReviewRequired: root.type === 'INVOICE' && state === null,
      allocationHistory: (state?.allocationHistory ?? [])
        .filter(row => allowedIds.has(row.fromInvoiceId) && allowedIds.has(row.toInvoiceId))
        .map(row => ({ id: row.id, stableKey: row.stableKey, fromInvoiceId: row.fromInvoiceId, toInvoiceId: row.toInvoiceId, amountCents: row.amountCents, currency: row.currency, actionDate: row.actionDate.toISOString(), reason: row.reason, revision: row.revision, recordedAt: row.recordedAt.toISOString() })),
      adjustments: adjustments.map(({ originalPayment, ...row }) => ({ ...row, originInvoiceId: originalPayment.invoiceId, allocatedInvoiceId: row.invoiceId, actionDate: row.actionDate.toISOString(), accountingEffectiveOn: row.accountingEffectiveOn.toISOString(), recordedAt: row.recordedAt.toISOString(), fiscalMappingStatus: 'UNREVIEWED' as const })), adjustmentCount,
      payments: payments.map(row => {
        const allocated = state?.rootStates.find(value => value.root.id === row.id)?.allocatedInvoiceId;
        return { ...row, originInvoiceId: row.invoiceId, allocatedInvoiceId: allocated && allowedIds.has(allocated) ? allocated : null,
          paidAt: row.paidAt?.toISOString() ?? null };
      }), paymentCount };
  });
}
