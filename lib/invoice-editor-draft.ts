import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { inTransaction } from '@/lib/db-transaction';
import { MAX_OWN_INVOICE_ITEMS, MAX_OWN_INVOICE_JSON_BYTES, MAX_OWN_INVOICE_TEXT_LENGTH } from '@/lib/own-invoice-source';
import { prisma } from '@/lib/prisma';

export const MAX_INVOICE_EDITOR_DRAFT_BYTES = MAX_OWN_INVOICE_JSON_BYTES;

const text = z.string().max(MAX_OWN_INVOICE_TEXT_LENGTH);
const day = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]);
const country = z.string().max(2);
const itemSchema = z.strictObject({
  description: text,
  quantity: z.number(),
  unitPrice: z.number(),
  unit: z.string().max(100),
  taxRate: z.number(),
  taxCategory: z.enum(['S', 'E', 'Z']).optional(),
  exemptionReason: text.optional(),
});

// A draft may be incomplete. Final source validation and all fiscal and
// numbering decisions continue through the existing invoice creation path.
const fieldsSchema = z.strictObject({
  customerId: z.number().int().positive().nullable(),
  customerAddress: text,
  date: day,
  dueDate: day,
  paymentTermManual: z.boolean(),
  deliveryDate: day,
  notes: text,
  items: z.array(itemSchema).max(MAX_OWN_INVOICE_ITEMS),
  includeQRCode: z.boolean(),
  outputMode: z.enum(['zugferd-pdf', 'xml-only']),
  taxMode: z.enum(['', 'small-business', 'standard']),
  taxCase: z.enum(['domestic', 'cross-border', 'reverse-charge']),
  buyerReference: text,
  buyerEmail: text,
  buyerCountry: country,
  sellerCountry: country,
  buyerPostcode: text,
  buyerCity: text,
  sellerPostcode: text,
  sellerCity: text,
  paymentMeansCode: z.enum(['30', '10']),
});

export type InvoiceEditorDraftFields = z.infer<typeof fieldsSchema>;
export type InvoiceEditorDraftSnapshot = {
  id: string;
  revision: number;
  fields: InvoiceEditorDraftFields;
  updatedAt: string;
};

const id = z.uuidv4().transform(value => value.toLowerCase());
const revision = z.number().int().min(0).max(2_147_483_646);
const referenceSchema = z.strictObject({ id, revision: revision.min(1) });
const saveSchema = z.strictObject({ id, revision, mutationId: id, fields: fieldsSchema });
type DraftReference = z.infer<typeof referenceSchema>;

export class InvoiceEditorDraftError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string) {
    super(message);
    this.name = 'InvoiceEditorDraftError';
  }
}

function badDraft() {
  return new InvoiceEditorDraftError('Ungültige Entwurfsdaten.', 400, 'INVALID_EDITOR_DRAFT');
}

function staleDraft() {
  return new InvoiceEditorDraftError('Der Entwurf ist inzwischen geändert oder geschlossen. Bitte neu laden.', 409, 'STALE_EDITOR_DRAFT');
}

function missingDraft() {
  return new InvoiceEditorDraftError('Entwurf nicht gefunden.', 404, 'EDITOR_DRAFT_NOT_FOUND');
}

function activeDraftExists() {
  return new InvoiceEditorDraftError('Es gibt bereits einen offenen Entwurf. Bitte diesen zuerst öffnen oder verwerfen.', 409, 'EDITOR_DRAFT_EXISTS');
}

function serializeDraft(row: { id: string; revision: number; fields: unknown; updatedAt: Date }): InvoiceEditorDraftSnapshot {
  return { id: row.id, revision: row.revision, fields: fieldsSchema.parse(row.fields), updatedAt: row.updatedAt.toISOString() };
}

export async function getInvoiceEditorDraft(userId: string): Promise<InvoiceEditorDraftSnapshot | null> {
  const row = await prisma.invoiceEditorDraft.findFirst({ where: { userId, activeSlot: userId } });
  return row ? serializeDraft(row) : null;
}

export async function saveInvoiceEditorDraft(userId: string, body: unknown): Promise<InvoiceEditorDraftSnapshot> {
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) throw badDraft();
  const input = parsed.data;
  const key = { userId, id: input.id };
  const fields: Prisma.InputJsonValue = input.fields;

  try {
    return await inTransaction(async tx => {
      const current = await tx.invoiceEditorDraft.findUnique({ where: { userId_id: key } });
      if (current) {
        if (current.activeSlot !== userId) throw staleDraft();
        if (current.lastMutationId === input.mutationId) {
          const existing = serializeDraft(current);
          if (current.revision !== input.revision + 1 || JSON.stringify(existing.fields) !== JSON.stringify(input.fields)) throw staleDraft();
          return existing;
        }
        if (current.revision !== input.revision) throw staleDraft();
      } else {
        if (input.revision !== 0) throw missingDraft();
        if (await tx.invoiceEditorDraft.findUnique({ where: { activeSlot: userId }, select: { id: true } })) throw activeDraftExists();
      }

      if (input.fields.customerId !== null && !await tx.customer.findFirst({ where: { id: input.fields.customerId, userId }, select: { id: true } })) {
        throw new InvoiceEditorDraftError('Kunde nicht gefunden. Bitte die Kundenauswahl prüfen.', 404, 'EDITOR_DRAFT_CUSTOMER_NOT_FOUND');
      }

      if (!current) {
        const row = await tx.invoiceEditorDraft.create({ data: { ...key, activeSlot: userId, fields, revision: 1, lastMutationId: input.mutationId } });
        return serializeDraft(row);
      }
      const changed = await tx.invoiceEditorDraft.updateMany({
        where: { ...key, activeSlot: userId, revision: input.revision },
        data: { fields, revision: { increment: 1 }, lastMutationId: input.mutationId },
      });
      if (changed.count !== 1) throw staleDraft();
      return serializeDraft(await tx.invoiceEditorDraft.findUniqueOrThrow({ where: { userId_id: key } }));
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw activeDraftExists();
    throw error;
  }
}

async function closeDraft(tx: Prisma.TransactionClient, userId: string, reference: DraftReference, terminalState: 'CONSUMED' | 'DISCARDED') {
  const key = { userId, id: reference.id };
  const result = await tx.invoiceEditorDraft.updateMany({
    where: { ...key, activeSlot: userId, revision: reference.revision },
    data: { activeSlot: null, fields: Prisma.DbNull, revision: { increment: 1 }, lastMutationId: null, terminalState },
  });
  if (result.count === 1) return;
  const current = await tx.invoiceEditorDraft.findUnique({ where: { userId_id: key }, select: { terminalState: true, revision: true } });
  if (!current) throw missingDraft();
  if (terminalState === 'DISCARDED' && current.terminalState === terminalState && current.revision === reference.revision + 1) return;
  throw staleDraft();
}

export async function discardInvoiceEditorDraft(userId: string, body: unknown) {
  const parsed = referenceSchema.safeParse(body);
  if (!parsed.success) throw badDraft();
  await inTransaction(tx => closeDraft(tx, userId, parsed.data, 'DISCARDED'));
}

export function readUploadEditorDraftReference(formData: FormData, generatedRequestId: string | null): DraftReference | null {
  const draftId = formData.get('editorDraftId');
  const rawRevision = formData.get('editorDraftRevision');
  if (draftId === null && rawRevision === null) return null;
  const parsed = referenceSchema.safeParse({ id: draftId, revision: typeof rawRevision === 'string' && /^\d{1,10}$/.test(rawRevision) ? Number(rawRevision) : undefined });
  if (!parsed.success || parsed.data.id !== generatedRequestId) throw badDraft();
  return parsed.data;
}

export function consumeInvoiceEditorDraft(tx: Prisma.TransactionClient, userId: string, reference: DraftReference) {
  return closeDraft(tx, userId, reference, 'CONSUMED');
}

export async function assertStandaloneInvoiceRequest(tx: Prisma.TransactionClient, userId: string, requestId: string) {
  if (await tx.invoiceEditorDraft.findUnique({ where: { userId_id: { userId, id: requestId } }, select: { id: true } })) throw staleDraft();
}

export async function assertInvoiceEditorDraftReady(userId: string, reference: DraftReference) {
  const row = await prisma.invoiceEditorDraft.findUnique({
    where: { userId_id: { userId, id: reference.id } }, select: { revision: true, activeSlot: true },
  });
  if (!row) throw missingDraft();
  if (row.activeSlot !== userId || row.revision !== reference.revision) throw staleDraft();
}
