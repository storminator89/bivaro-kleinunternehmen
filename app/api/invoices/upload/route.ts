import { PaymentTermError, validatePaymentTermSelection, assertPaymentTermDocument, assertCurrentPaymentTerm, type PaymentTermSelection } from '@/lib/payment-terms';
import { ownedServiceBillingDraft } from '@/lib/server/service-billing-draft';
import { ServiceBillingError } from '@/lib/service-billing';
import { quoteConversionBlockReason } from '@/lib/quote-workflow';
import { protectMutation } from '@/lib/request-security';
import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import { deleteTenantFile, writeTenantFile } from '@/lib/upload-path';
import { DocumentNumberingError } from '@/lib/document-numbering-policy';
import { consumeDocumentNumberSelection, getNextDocumentNumber } from '@/lib/invoice-numbers';
import { ProcessingCapacityError, withProcessingSlot } from '@/lib/processing-limit';
import { acquireUploadProcessingSlot } from '@/lib/upload-processing-limit';
import { inTransaction } from '@/lib/db-transaction';
import { createFinancialAuditLog } from '@/lib/audit-log';
import { assertInvoiceEditorDraftReady, assertStandaloneInvoiceRequest, consumeInvoiceEditorDraft, InvoiceEditorDraftError, readUploadEditorDraftReference } from '@/lib/invoice-editor-draft';
import {
  isRequestBodyWithinLimit,
  readRequestBodyWithinLimit,
  requestWithBody,
  RequestBodyLimitError,
  MAX_INVOICE_UPLOAD_BYTES,
  MAX_XML_INPUT_BYTES,
} from '@/lib/resource-limits';
import {
  extractEmbeddedEInvoiceXml,
  getEInvoiceImportRejection,
  parseEInvoiceXml,
  type ParsedEInvoice,
} from '@/lib/e-invoice-parser';
import {
  BillingNoteClaimError,
  BillingNoteInputError,
  MAX_BILLING_NOTES_PER_REQUEST,
  claimBillingNotesForInvoice,
  customerNameMatchesInvoiceBuyer,
  parsePositiveId,
} from '@/lib/billing-notes';

type SupportedInvoiceFileKind = 'pdf' | 'xml';

class QuoteConversionError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'QuoteConversionError';
  }
}

class InvoiceNumberConflictError extends Error {
  readonly status = 409;
}

class UploadIdempotencyConflictError extends Error {
  readonly status = 409;

  constructor() {
    super('Diese Upload-Anfrage wurde bereits mit anderen Rechnungsdaten verarbeitet.');
    this.name = 'UploadIdempotencyConflictError';
  }
}

const XML_MIME_TYPES = new Set([
  'application/xml',
  'text/xml',
  'application/x-xml',
  'application/octet-stream',
]);

function getSupportedFileKind(file: File): SupportedInvoiceFileKind | null {
  const lowerName = file.name.toLowerCase();
  const mimeType = file.type.toLowerCase();

  if (mimeType === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf';
  if (XML_MIME_TYPES.has(mimeType) || lowerName.endsWith('.xml')) return 'xml';
  return null;
}

function parseBillingNoteIds(value: FormDataEntryValue | null): number[] {
  if (value === null || value === '') return [];
  if (typeof value !== 'string') throw new BillingNoteInputError('Ungültige Leistungsnotizen');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new BillingNoteInputError('billingNoteIds muss ein JSON-Array sein');
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_BILLING_NOTES_PER_REQUEST) {
    throw new BillingNoteInputError('Ungültige Leistungsnotizen');
  }
  return parsed.map(item => parsePositiveId(item, 'Leistungsnotiz-ID'));
}

function parseSelectedCustomerId(value: FormDataEntryValue | null): number | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new BillingNoteInputError('Ungültige Kunden-ID');
  return parsePositiveId(value, 'Kunden-ID');
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function parseGeneratedRequestId(value: FormDataEntryValue | null): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new BillingNoteInputError('Ungültige Upload-Anfrage-ID');
  }
  return value.toLowerCase();
}

/** Stable identity for a retry of one generated upload request. */
function buildInvoiceUploadFingerprint(
  rawXml: string,
  customerId: number | null,
  billingNoteIds: number[],
  fromQuoteId: number | null,
  serviceDraftId: number | null = null,
  paymentTermSelection: PaymentTermSelection | null = null,
  editorDraft: { id: string; revision: number } | null = null,
): string {
  const hash = createHash('sha256')
    .update(rawXml)
    .update('\0')
    .update(String(customerId ?? ''))
    .update('\0')
    .update(JSON.stringify([...billingNoteIds].sort((a, b) => a - b)))
    .update('\0')
    .update(String(fromQuoteId ?? ''));
  if (serviceDraftId !== null) hash.update(`\0service-draft:${serviceDraftId}`);
  if (paymentTermSelection !== null) hash.update(`\0payment-term:${JSON.stringify(paymentTermSelection)}`);
  if (editorDraft !== null) hash.update(`\0editor-draft:${editorDraft.id}:${editorDraft.revision}`);
  return hash.digest('hex');
}

type UploadRequestMetadata = { requestId: string; fingerprint: string };

function getUploadRequestMetadata(value: unknown): UploadRequestMetadata | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const metadata = (value as Record<string, unknown>)._uploadRequest;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const requestId = (metadata as Record<string, unknown>).requestId;
  const fingerprint = (metadata as Record<string, unknown>).fingerprint;
  if (typeof requestId !== 'string' || typeof fingerprint !== 'string') return null;
  return { requestId, fingerprint };
}

async function findUploadRequestInvoice(
  db: Pick<Prisma.TransactionClient, 'invoice' | '$queryRaw'>,
  userId: string,
  requestId: string,
  fingerprint: string,
) {
  // Keep this lookup bounded by the tenant and request marker. SQLite's JSON1
  // function is available in the deployed SQLite runtime, while Prisma's
  // SQLite JSON path filter support is version-dependent.
  const matches = await db.$queryRaw<Array<{ id: number }>>(Prisma.sql`
    SELECT "id" FROM "Invoice"
    WHERE "userId" = ${userId}
      AND "type" = 'INVOICE'
      AND json_extract("parsedData", '$._uploadRequest.requestId') = ${requestId}
    LIMIT 1
  `);
  const match = matches[0];
  if (!match) return null;
  const invoice = await db.invoice.findUnique({ where: { id: match.id, userId, type: 'INVOICE' }, include: { incomes: true } });
  if (invoice) {
    const metadata = getUploadRequestMetadata(invoice.parsedData);
    if (metadata?.requestId !== requestId || metadata.fingerprint !== fingerprint) throw new UploadIdempotencyConflictError();
  }
  return invoice;
}

function assertConvertedInvoicePayload(invoice: { parsedData: Prisma.JsonValue }, fingerprint: string | null) {
  if (fingerprint !== null && getUploadRequestMetadata(invoice.parsedData)?.fingerprint !== fingerprint) {
    throw new QuoteConversionError('Für dieses Angebot wurde bereits eine Rechnung gespeichert. Bitte öffnen Sie die vorhandene Rechnung.', 409);
  }
}

function decodeStandaloneXml(buffer: Buffer): string | null {
  const xmlContent = new TextDecoder().decode(buffer).replace(/^\uFEFF/, '').trim();
  return xmlContent.startsWith('<') ? xmlContent : null;
}

async function getInvoiceXmlContent(fileKind: SupportedInvoiceFileKind, buffer: Buffer): Promise<string | null> {
  if (fileKind === 'pdf') {
    return extractEmbeddedEInvoiceXml(buffer);
  }
  return decodeStandaloneXml(buffer);
}

async function findOrCreateCustomer(
  parsedInvoice: ParsedEInvoice,
  userId: string,
  db: Pick<Prisma.TransactionClient, 'customer'> = prisma,
) {
  const customerName = parsedInvoice.customerName;
  if (!customerName) return null;

  const existingCustomer = await db.customer.findFirst({
    where: { name: customerName, userId },
  });

  if (existingCustomer) return existingCustomer;

  return db.customer.create({
    data: {
      name: customerName,
      email: parsedInvoice.buyerInfo.email ?? undefined,
      address: parsedInvoice.buyerInfo.address ?? undefined,
      zipCode: parsedInvoice.buyerInfo.zipCode ?? undefined,
      city: parsedInvoice.buyerInfo.city ?? undefined,
      userId,
    },
  });
}

function toStoredParsedData(parsedInvoice: ParsedEInvoice, uploadRequest?: UploadRequestMetadata, paymentTermSelection?: PaymentTermSelection) {
  return {
    extractionStatus: parsedInvoice.extractionStatus,
    validationStatus: parsedInvoice.validationStatus,
    documentType: parsedInvoice.documentType,
    documentTypeCode: parsedInvoice.documentTypeCode,
    currency: parsedInvoice.currency,
    invoiceNumber: parsedInvoice.invoiceNumber,
    invoiceDate: parsedInvoice.invoiceDate ? parsedInvoice.invoiceDate.toISOString() : null,
    dueDate: parsedInvoice.dueDate ? parsedInvoice.dueDate.toISOString() : null,
    grossAmount: parsedInvoice.grossAmount,
    prepaidAmount: parsedInvoice.prepaidAmount,
    roundingAmount: parsedInvoice.roundingAmount,
    dueAmount: parsedInvoice.dueAmount,
    netAmount: parsedInvoice.netAmount,
    taxAmount: parsedInvoice.taxAmount,
    lineTotalAmount: parsedInvoice.lineTotalAmount,
    chargeTotalAmount: parsedInvoice.chargeTotalAmount,
    allowanceTotalAmount: parsedInvoice.allowanceTotalAmount,
    totalAmount: parsedInvoice.totalAmount,
    customerName: parsedInvoice.customerName,
    lineItems: parsedInvoice.lineItems,
    buyerInfo: parsedInvoice.buyerInfo,
    sellerInfo: parsedInvoice.sellerInfo,
    rawXml: parsedInvoice.rawXml,
    eInvoiceFormat: parsedInvoice.format,
    ...(uploadRequest ? { _uploadRequest: uploadRequest } : {}),
    ...(paymentTermSelection ? { paymentTermSelection } : {}),
  };
}

async function postHandler(request: NextRequest) {
  let releaseUpload: (() => void) | undefined;
  try {
    const userId = await requireUserId();
    if (!isRequestBodyWithinLimit(request, MAX_INVOICE_UPLOAD_BYTES + 128 * 1024)) {
      return NextResponse.json({ error: 'Anfrage ist zu groß' }, { status: 413 });
    }
    releaseUpload = acquireUploadProcessingSlot();
    const boundedBody = await readRequestBodyWithinLimit(request, MAX_INVOICE_UPLOAD_BYTES + 128 * 1024);
    const formData = await requestWithBody(request, boundedBody).formData();
    const file = formData.get('file');
    let numberingSelection: unknown = null;
    const rawNumberingSelection = formData.get('numberingSelection');
    if (rawNumberingSelection !== null) {
      if (typeof rawNumberingSelection !== 'string' || rawNumberingSelection.length > 1024) throw new DocumentNumberingError('Ungültige Nummernvorschau.', 400);
      try { numberingSelection = JSON.parse(rawNumberingSelection); } catch { throw new DocumentNumberingError('Ungültige Nummernvorschau.', 400); }
    }

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Keine Datei hochgeladen' }, { status: 400 });
    }

    let selectedCustomerId: number | null;
    let billingNoteIds: number[];
    let generatedRequestId: string | null;
    try {
      selectedCustomerId = parseSelectedCustomerId(formData.get('selectedCustomerId'));
      billingNoteIds = parseBillingNoteIds(formData.get('billingNoteIds'));
      generatedRequestId = parseGeneratedRequestId(formData.get('generatedRequestId'));
    } catch (error) {
      if (error instanceof BillingNoteInputError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
    const editorDraft = readUploadEditorDraftReference(formData, generatedRequestId);
    const serviceDraftReference = formData.get('serviceDraftId');
    if (serviceDraftReference !== null && serviceDraftReference !== '' && billingNoteIds.length > 0) {
      return NextResponse.json({ error: 'Leistungsnotizen können in Serviceentwürfen nicht übernommen werden. Bitte dafür eine separate neue Rechnung verwenden.', code: 'UNSUPPORTED_SERVICE_BILLING_NOTES' }, { status: 400 });
    }
    if (billingNoteIds.length > 0 && selectedCustomerId === null) {
      return NextResponse.json({ error: 'Leistungsnotizen benötigen einen ausgewählten Kunden' }, { status: 400 });
    }

    const fileKind = getSupportedFileKind(file);
    if (!fileKind) {
      return NextResponse.json({ error: 'Nur PDF- oder XML-E-Rechnungen werden unterstützt' }, { status: 400 });
    }

    const maxFileBytes = fileKind === 'pdf' ? MAX_INVOICE_UPLOAD_BYTES : MAX_XML_INPUT_BYTES;
    if (file.size > maxFileBytes) {
      return NextResponse.json({ error: 'Datei ist zu groß' }, { status: 413 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    if (buffer.byteLength > maxFileBytes) {
      return NextResponse.json({ error: 'Datei ist zu groß' }, { status: 413 });
    }
    let xmlContent: string | null = null;
    let parsedInvoice: ParsedEInvoice;
    try {
      const parsed = await withProcessingSlot(userId, async () => {
        const extracted = await getInvoiceXmlContent(fileKind, buffer);
        if (!extracted) return { extracted, parsed: null };
        return { extracted, parsed: await parseEInvoiceXml(extracted) };
      }, generatedRequestId ?? undefined);
      xmlContent = parsed.extracted;
      if (!parsed.parsed) {
        const message = fileKind === 'pdf'
          ? 'Keine ZUGFeRD-/Factur-X-XML in der PDF-Datei gefunden'
          : 'Die XML-Datei konnte nicht als E-Rechnung gelesen werden';
        return NextResponse.json({ error: message }, { status: 400 });
      }
      parsedInvoice = parsed.parsed;
    } catch (error) {
      if (error instanceof ProcessingCapacityError) {
        const response = NextResponse.json({ error: error.message }, { status: error.status });
        response.headers.set('Retry-After', '1');
        return response;
      }
      if (error instanceof RequestBodyLimitError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      const message = error instanceof Error ? error.message : 'Ungültige E-Rechnungs-XML';
      return NextResponse.json({ error: message }, { status: 400 });
    }

    const importRejection = getEInvoiceImportRejection(parsedInvoice);
    if (importRejection) {
      return NextResponse.json({ error: importRejection }, { status: 422 });
    }

    // Keep this explicit for type narrowing and to document that only the
    // bounded, parsed XML is persisted below.
    if (!xmlContent) return NextResponse.json({ error: 'Ungültige E-Rechnungs-XML' }, { status: 400 });

    const queryFromQuoteValue = new URL(request.url).searchParams.get('fromQuoteId');
    const formFromQuoteValue = formData.get('fromQuoteId');
    if (queryFromQuoteValue !== null && formFromQuoteValue !== null && String(formFromQuoteValue) !== queryFromQuoteValue) {
      return NextResponse.json({ error: 'Widersprüchliche Angebotsreferenz' }, { status: 400 });
    }
    const fromQuoteValue = queryFromQuoteValue ?? formFromQuoteValue;
    const fromQuoteId = fromQuoteValue === null || fromQuoteValue === '' ? null : Number(fromQuoteValue);
    if (fromQuoteId !== null && (!Number.isSafeInteger(fromQuoteId) || fromQuoteId <= 0)) {
      return NextResponse.json({ error: 'Ungültige Angebotsreferenz' }, { status: 400 });
    }

    const rawServiceDraftId = formData.get('serviceDraftId');
    const serviceDraftId = rawServiceDraftId === null || rawServiceDraftId === '' ? null : Number(rawServiceDraftId);
    const serviceDraftToken = formData.get('serviceDraftToken');
    if (serviceDraftId !== null && (!Number.isSafeInteger(serviceDraftId) || serviceDraftId <= 0 || !generatedRequestId || typeof serviceDraftToken !== 'string' || !/^[0-9a-f]{64}$/.test(serviceDraftToken))) {
      return NextResponse.json({ error: 'Ungültige Serviceentwurfsreferenz. Bitte den Entwurf neu laden.' }, { status: 400 });
    }
    if (serviceDraftId !== null && fromQuoteId !== null) return NextResponse.json({ error: 'Ein Serviceentwurf kann nicht zugleich ein Angebot umwandeln.' }, { status: 400 });
    if (editorDraft && (serviceDraftId !== null || fromQuoteId !== null)) {
      throw new InvoiceEditorDraftError('Dieser Entwurf kann nur als neue gewöhnliche Rechnung erstellt werden.', 400, 'INVALID_EDITOR_DRAFT');
    }
    let paymentTermSelection: PaymentTermSelection | null = null;
    const rawPaymentTermSelection = formData.get('paymentTermSelection');
    if (rawPaymentTermSelection !== null) {
      if (!generatedRequestId || serviceDraftId !== null || typeof rawPaymentTermSelection !== 'string' || rawPaymentTermSelection.length > 1024) throw new PaymentTermError('Zahlungszielherkunft ist nur für neue, gewöhnliche Rechnungen zulässig.');
      let value: unknown;
      try { value = JSON.parse(rawPaymentTermSelection); }
      catch { throw new PaymentTermError('Ungültige Zahlungszielherkunft.'); }
      paymentTermSelection = validatePaymentTermSelection(value);
      assertPaymentTermDocument(paymentTermSelection, { invoiceDate: parsedInvoice.invoiceDate, dueDate: parsedInvoice.dueDate, customerId: selectedCustomerId });
    }

    // An omitted selectedCustomerId remains null even if the first request
    // created a customer. Resolve the request before checking the source link.
    const uploadFingerprint = generatedRequestId
      ? buildInvoiceUploadFingerprint(parsedInvoice.rawXml, selectedCustomerId, billingNoteIds, fromQuoteId, serviceDraftId, paymentTermSelection, editorDraft)
      : null;
    if (generatedRequestId && uploadFingerprint) {
      const existing = await findUploadRequestInvoice(prisma, userId, generatedRequestId, uploadFingerprint);
      if (existing) return NextResponse.json({ ...existing, idempotent: true });
    }
    if (editorDraft && uploadFingerprint) {
      try {
        await assertInvoiceEditorDraftReady(userId, editorDraft);
      } catch (error) {
        // A matching request may have committed between the first lookup and
        // this preflight. Compare its fingerprint before reporting a conflict.
        if (error instanceof InvoiceEditorDraftError && error.status === 409) {
          const existing = await findUploadRequestInvoice(prisma, userId, editorDraft.id, uploadFingerprint);
          if (existing) return NextResponse.json({ ...existing, idempotent: true });
        }
        throw error;
      }
    }

    let sourceQuote: { id: number; status: string; validUntil: Date | null; convertedInvoice?: { id: number } | null } | null = null;
    if (fromQuoteId !== null) {
      sourceQuote = await prisma.invoice.findFirst({
        where: { id: fromQuoteId, userId, type: 'QUOTE' },
        select: { id: true, status: true, validUntil: true, convertedInvoice: { select: { id: true } } },
      });
      if (!sourceQuote) return NextResponse.json({ error: 'Angebot nicht gefunden' }, { status: 404 });
      if (sourceQuote.convertedInvoice) {
        const existing = await prisma.invoice.findFirst({ where: { id: sourceQuote.convertedInvoice.id, userId, type: 'INVOICE' }, include: { incomes: true } });
        if (!existing) throw new QuoteConversionError('Die Angebotsumwandlung ist inkonsistent', 409);
        assertConvertedInvoicePayload(existing, uploadFingerprint);
        return NextResponse.json({ ...existing, idempotent: true });
      }
      const blockReason = quoteConversionBlockReason(sourceQuote);
      if (blockReason) return NextResponse.json({ error: blockReason }, { status: 409 });
    }

    const invoiceDate = parsedInvoice.invoiceDate || new Date();
    if (Number.isNaN(invoiceDate.getTime()) || (parsedInvoice.dueDate && Number.isNaN(parsedInvoice.dueDate.getTime()))) {
      return NextResponse.json({ error: 'Ungültiges Rechnungsdatum' }, { status: 400 });
    }
    if (parsedInvoice.totalAmount !== null && !Number.isFinite(parsedInvoice.totalAmount)) {
      return NextResponse.json({ error: 'Ungültiger Rechnungsbetrag' }, { status: 400 });
    }

    let selectedCustomer: { id: number; name: string } | null = null;
    if (selectedCustomerId !== null) {
      selectedCustomer = await prisma.customer.findFirst({
        where: { id: selectedCustomerId, userId },
        select: { id: true, name: true },
      });
      if (!selectedCustomer) return NextResponse.json({ error: 'Kunde nicht gefunden' }, { status: 404 });
      if (!customerNameMatchesInvoiceBuyer(selectedCustomer.name, parsedInvoice.customerName)) {
        return NextResponse.json({ error: 'Der ausgewählte Kunde entspricht nicht dem Rechnungsempfänger' }, { status: 409 });
      }
    }

    if (serviceDraftId !== null) {
      await inTransaction(tx => ownedServiceBillingDraft(tx, userId, serviceDraftId, serviceDraftToken));
    }

    let storedFileName: string | null = null;
    try {
      storedFileName = await writeTenantFile(userId, file.name, buffer);
      const transactionResult = await inTransaction(async (tx) => {
        if (generatedRequestId && uploadFingerprint) {
          const existing = await findUploadRequestInvoice(tx, userId, generatedRequestId, uploadFingerprint);
          if (existing) return { invoice: existing, idempotent: true };
        }
        // Consume under the same transaction as numbering, invoice creation,
        // note claims and the audit log. A failure leaves the draft editable.
        if (editorDraft) await consumeInvoiceEditorDraft(tx, userId, editorDraft);
        else if (generatedRequestId) await assertStandaloneInvoiceRequest(tx, userId, generatedRequestId);

        // Re-read and claim the quote in the same transaction as invoice
        // creation. The preflight check above is only an early response; it
        // must never authorize a stale status or conversion relation.
        const currentQuote = sourceQuote
          ? await tx.invoice.findFirst({
            where: { id: sourceQuote.id, userId, type: 'QUOTE' },
            select: { id: true, status: true, validUntil: true, convertedInvoice: { select: { id: true } } },
          })
          : null;
        if (sourceQuote && !currentQuote) {
          throw new QuoteConversionError('Angebot nicht gefunden', 404);
        }
        if (currentQuote?.convertedInvoice) {
          const existing = await tx.invoice.findUnique({
            where: { id: currentQuote.convertedInvoice.id, userId, type: 'INVOICE' },
            include: { incomes: true },
          });
          if (!existing) throw new QuoteConversionError('Die Angebotsumwandlung ist inkonsistent', 409);
          assertConvertedInvoicePayload(existing, uploadFingerprint);
          return { invoice: existing, idempotent: true };
        }

        // Resolve replays before checking whether a document number is taken.
        if (parsedInvoice.invoiceNumber) {
          const existingInvoice = await tx.invoice.findFirst({
            where: { invoiceNumber: parsedInvoice.invoiceNumber, userId },
          });
          if (existingInvoice) {
            throw new InvoiceNumberConflictError(`Eine Rechnung mit der Nummer ${parsedInvoice.invoiceNumber} existiert bereits.`);
          }
        }

        if (currentQuote) {
          const blockReason = quoteConversionBlockReason(currentQuote);
          if (blockReason) throw new QuoteConversionError(blockReason, 409);
        }
        const conversionQuoteId = currentQuote?.id ?? null;
        if (conversionQuoteId) {
          const claimed = await tx.invoice.updateMany({
            where: {
              id: conversionQuoteId,
              userId,
              type: 'QUOTE',
              status: currentQuote!.status,
              validUntil: currentQuote!.validUntil,
              convertedInvoice: { is: null },
            },
            // A claim is not a customer response. Keep the user's manual state.
            data: { status: currentQuote!.status },
          });
          if (claimed.count !== 1) {
            const racedQuote = await tx.invoice.findFirst({
              where: { id: conversionQuoteId, userId, type: 'QUOTE' },
              select: { status: true, validUntil: true, convertedInvoice: { select: { id: true } } },
            });
            if (racedQuote?.convertedInvoice) {
              const existing = await tx.invoice.findUnique({
                where: { id: racedQuote.convertedInvoice.id, userId, type: 'INVOICE' },
                include: { incomes: true },
              });
              if (!existing) throw new QuoteConversionError('Die Angebotsumwandlung ist inkonsistent', 409);
              assertConvertedInvoicePayload(existing, uploadFingerprint);
              return { invoice: existing, idempotent: true };
            }
            if (racedQuote) {
              const blockReason = quoteConversionBlockReason(racedQuote);
              if (blockReason) throw new QuoteConversionError(blockReason, 409);
            }
            throw new QuoteConversionError('Das Angebot wurde bereits geändert. Bitte erneut versuchen.', 409);
          }
        }

        await consumeDocumentNumberSelection(tx, userId, 'INVOICE', invoiceDate.getFullYear(), parsedInvoice.invoiceNumber || null, numberingSelection, generatedRequestId !== null);

        const customerRecord = selectedCustomer
          ? await tx.customer.findFirst({ where: { id: selectedCustomer.id, userId } })
          : await findOrCreateCustomer(parsedInvoice, userId, tx);
        if (selectedCustomer && (!customerRecord || !customerNameMatchesInvoiceBuyer(customerRecord.name, parsedInvoice.customerName))) {
          throw new BillingNoteClaimError('Der ausgewählte Kunde entspricht nicht dem Rechnungsempfänger', 409);
        }
        if (serviceDraftId !== null) {
          const { invoice: draft } = await ownedServiceBillingDraft(tx, userId, serviceDraftId, serviceDraftToken);
          if (!customerRecord) throw new ServiceBillingError('Bitte einen Kunden auswählen.', 400);
          if (!parsedInvoice.invoiceNumber) throw new ServiceBillingError('Bitte eine Rechnungsnummer bewusst im Editor angeben.', 400);
          const changed = await tx.invoice.updateMany({ where: { id: draft.id, userId, status: 'DRAFT', issuanceState: 'UNISSUED', storedFileName: '', customerId: draft.customerId, parsedData: { equals: draft.parsedData as Prisma.InputJsonValue } }, data: {
            fileName: file.name, storedFileName: storedFileName!, invoiceNumber: parsedInvoice.invoiceNumber,
            invoiceDate, dueDate: parsedInvoice.dueDate, totalAmount: parsedInvoice.totalAmount, customerId: customerRecord.id,
            parsedData: toStoredParsedData(parsedInvoice, { requestId: generatedRequestId!, fingerprint: uploadFingerprint! }),
            // Explicit file generation remains a DRAFT, never an issuance claim.
            issuanceState: 'UNKNOWN',
          } });
          if (changed.count !== 1) throw new ServiceBillingError('Der Entwurf wurde geändert. Bitte neu laden.', 409);
          await createFinancialAuditLog({ userId, action: 'UPDATE', entityType: 'Invoice', entityId: draft.id, entityName: parsedInvoice.invoiceNumber,
            oldValues: { status: 'DRAFT', issuanceState: 'UNISSUED', invoiceNumber: null }, newValues: { status: 'DRAFT', issuanceState: 'UNKNOWN', invoiceNumber: parsedInvoice.invoiceNumber },
            metadata: { actorId: userId, tenantId: userId, operation: 'service-plan.render-draft', originalReference: `invoice:${draft.id}`, reason: 'explicit invoice editor file generation replaces same draft; no issuance, email or payment' },
          }, tx);
          return { invoice: await tx.invoice.findUniqueOrThrow({ where: { id: draft.id, userId }, include: { incomes: true } }), idempotent: false };
        }
        let storedPaymentTermSelection: PaymentTermSelection | undefined;
        if (paymentTermSelection) {
          const currentSettings = await tx.settings.findUnique({ where: { userId }, select: { paymentTermDays: true } });
          assertCurrentPaymentTerm(paymentTermSelection, selectedCustomer ? customerRecord?.paymentTermDays : null, currentSettings?.paymentTermDays);
          // A manually addressed invoice may create/match its customer only here.
          // Preserve selected source/dates, binding the frozen snapshot to the saved relation.
          storedPaymentTermSelection = { ...paymentTermSelection, customerId: customerRecord?.id ?? null };
          assertPaymentTermDocument(storedPaymentTermSelection, { invoiceDate, dueDate: parsedInvoice.dueDate, customerId: customerRecord?.id ?? null });
        }
        const invoiceNumber = parsedInvoice.invoiceNumber || await getNextDocumentNumber(tx, userId, 'INVOICE', invoiceDate.getFullYear());
        const created = await tx.invoice.create({
          data: {
            type: 'INVOICE',
            fileName: file.name,
            storedFileName: storedFileName!,
            invoiceNumber,
            invoiceDate,
            dueDate: parsedInvoice.dueDate,
            totalAmount: parsedInvoice.totalAmount ?? undefined,
            parsedData: toStoredParsedData(parsedInvoice, generatedRequestId && uploadFingerprint
              ? { requestId: generatedRequestId, fingerprint: uploadFingerprint }
              : undefined, storedPaymentTermSelection),
            customerId: customerRecord?.id,
            // Uploaded/imported documents have no trusted never-issued proof.
            issuanceState: 'UNKNOWN',
            userId,
            ...(conversionQuoteId ? { convertedFromQuoteId: conversionQuoteId } : {}),
          },
        });
        if (billingNoteIds.length > 0) {
          await claimBillingNotesForInvoice(tx, {
            userId,
            customerId: customerRecord!.id,
            invoiceId: created.id,
            billingNoteIds,
            lineItems: parsedInvoice.lineItems,
          });
        }
        await createFinancialAuditLog({
          userId,
          action: 'CREATE',
          entityType: 'Invoice',
          entityId: created.id,
          entityName: created.invoiceNumber || created.fileName,
          newValues: {
            status: created.status,
            issuanceState: created.issuanceState,
            invoiceNumber: created.invoiceNumber,
            billingNoteIds: billingNoteIds.length > 0 ? billingNoteIds : undefined,
          },
          metadata: {
            actorId: userId,
            tenantId: userId,
            operation: 'invoice.upload',
            originalReference: created.invoiceNumber ?? `invoice:${created.id}`,
            reason: 'invoice draft uploaded',
          },
        }, tx);
        return { invoice: created, idempotent: false };
      });

      if (transactionResult.idempotent && storedFileName) {
        try { await deleteTenantFile(userId, storedFileName); } catch { /* best-effort orphan cleanup */ }
        storedFileName = null;
      }
      return NextResponse.json({ ...transactionResult.invoice, ...(transactionResult.idempotent ? { idempotent: true } : {}) });
    } catch (error) {
      if (storedFileName) {
        try { await deleteTenantFile(userId, storedFileName); } catch { /* best-effort cleanup */ }
      }
      if ((error as { code?: string }).code === 'P2002') {
        if (generatedRequestId && uploadFingerprint) {
          const existing = await findUploadRequestInvoice(prisma, userId, generatedRequestId, uploadFingerprint);
          if (existing) return NextResponse.json({ ...existing, idempotent: true });
        }
        if (sourceQuote) {
          const existing = await prisma.invoice.findFirst({ where: { convertedFromQuoteId: sourceQuote.id, userId, type: 'INVOICE' }, include: { incomes: true } });
          if (existing) {
            assertConvertedInvoicePayload(existing, uploadFingerprint);
            return NextResponse.json({ ...existing, idempotent: true });
          }
        }
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return unauthorizedResponse();
    }
    if (error instanceof ProcessingCapacityError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: { 'Retry-After': '1' } });
    }
    if (error instanceof RequestBodyLimitError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof DocumentNumberingError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof PaymentTermError) return NextResponse.json({ error: error.message, code: error.status === 409 ? 'PAYMENT_TERM_STALE' : 'INVALID_PAYMENT_TERM' }, { status: error.status });
    if (error instanceof ServiceBillingError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof InvoiceEditorDraftError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof QuoteConversionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof BillingNoteClaimError || error instanceof BillingNoteInputError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof UploadIdempotencyConflictError || error instanceof InvoiceNumberConflictError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if ((error as { code?: string }).code === 'P2002') {
      return NextResponse.json({ error: 'Die Rechnungsnummer ist bereits vergeben.' }, { status: 409 });
    }
    console.error('Fehler beim Hochladen der Rechnung:', error);
    return NextResponse.json(
      { error: 'Fehler beim Verarbeiten der Rechnung' },
      { status: 500 }
    );
  } finally {
    releaseUpload?.();
  }
}

export const POST = protectMutation(postHandler);
