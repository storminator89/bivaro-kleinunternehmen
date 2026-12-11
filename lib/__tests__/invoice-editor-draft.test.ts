import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, PUT } from '@/app/api/invoice-editor-draft/route';
import { POST as upload } from '@/app/api/invoices/upload/route';
import type { InvoiceEditorDraftFields } from '@/lib/invoice-editor-draft';
import { createTestDatabase } from './helpers/database';

const state = vi.hoisted(() => ({ client: null as unknown, userId: null as string | null }));
const auth = vi.hoisted(() => ({ UnauthorizedError: class extends Error {} }));
const storage = vi.hoisted(() => ({ write: vi.fn(async () => `${crypto.randomUUID()}.xml`), remove: vi.fn(async () => {}) }));
vi.mock('@/lib/prisma', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/get-user-id', () => ({
  UnauthorizedError: auth.UnauthorizedError,
  unauthorizedResponse: () => new Response(null, { status: 401 }),
  requireUserId: async () => {
    if (!state.userId) throw new auth.UnauthorizedError();
    return state.userId;
  },
}));
vi.mock('@/lib/upload-path', () => ({ writeTenantFile: storage.write, deleteTenantFile: storage.remove }));

const lan = 'http://192.168.10.11:7689';
let database: ReturnType<typeof createTestDatabase>;
let owner: string;
let other: string;
const fields: InvoiceEditorDraftFields = {
  customerId: null, customerAddress: 'Synthetischer Entwurf', date: '2026-10-25', dueDate: '', paymentTermManual: false,
  deliveryDate: '', notes: '', items: [{ description: '', quantity: 1, unitPrice: 0, unit: 'Stück', taxRate: 0 }],
  includeQRCode: false, outputMode: 'zugferd-pdf', taxMode: '', taxCase: 'domestic',
  buyerReference: '', buyerEmail: '', buyerCountry: 'DE', sellerCountry: 'DE', buyerPostcode: '', buyerCity: '', sellerPostcode: '', sellerCity: '',
  paymentMeansCode: '30',
};

function saveBody(id = randomUUID(), revision = 0, data = fields) {
  return { id, revision, mutationId: randomUUID(), fields: data };
}

function request(method: 'PUT' | 'DELETE', body: unknown, origin = lan) {
  return new Request(`${lan}/api/invoice-editor-draft`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
  });
}

function uploadRequest(id: string, revision: number | null, number: string) {
  const form = new FormData();
  const xml = `<Invoice><ID>${number}</ID><IssueDate>2026-10-25</IssueDate><DocumentCurrencyCode>EUR</DocumentCurrencyCode><LegalMonetaryTotal><TaxInclusiveAmount currencyID="EUR">25</TaxInclusiveAmount><PayableAmount currencyID="EUR">25</PayableAmount></LegalMonetaryTotal></Invoice>`;
  form.append('file', new File([xml], 'synthetic.xml', { type: 'application/xml' }));
  form.append('generatedRequestId', id);
  if (revision !== null) {
    form.append('editorDraftId', id);
    form.append('editorDraftRevision', String(revision));
  }
  return new NextRequest(`${lan}/api/invoices/upload`, { method: 'POST', headers: { Origin: lan }, body: form });
}

beforeAll(() => {
  database = createTestDatabase();
  state.client = database.client;
}, 40_000);

beforeEach(async () => {
  vi.stubEnv('NEXTAUTH_URL', lan);
  storage.write.mockClear();
  storage.remove.mockClear();
  owner = randomUUID();
  other = randomUUID();
  await database.client.user.createMany({ data: [owner, other].map(id => ({ id, email: `${id}@draft.test.invalid`, password: 'fixture-only' })) });
  state.userId = owner;
});

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => database?.cleanup());

describe('private invoice editor drafts', () => {
  it('stores incomplete work separately from invoices and validates owner, origin, reference and payload bounds', async () => {
    const body = saveBody();
    state.userId = null;
    expect((await GET()).status).toBe(401);
    expect((await PUT(request('PUT', body))).status).toBe(401);
    state.userId = owner;
    expect((await PUT(request('PUT', body, 'http://another-host.test'))).status).toBe(403);
    expect((await PUT(request('PUT', { ...body, fields: { ...body.fields, notes: 'x'.repeat(530_000) } }))).status).toBe(413);
    expect((await PUT(request('PUT', { ...body, fields: { ...body.fields, invoiceNumber: 'NOT-A-DRAFT-FIELD' } }))).status).toBe(400);
    const foreign = await database.client.customer.create({ data: { userId: other, name: 'Fremder Kunde' } });
    expect((await PUT(request('PUT', { ...body, fields: { ...body.fields, customerId: foreign.id } }))).status).toBe(404);
    const saved = await PUT(request('PUT', body));
    expect(saved.status).toBe(200);
    const loaded = await GET();
    expect(loaded.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await loaded.json()).toMatchObject({ draft: { id: body.id, revision: 1, fields } });
    expect(await database.client.invoice.count({ where: { userId: owner } })).toBe(0);
    expect(await database.client.income.count({ where: { userId: owner } })).toBe(0);
    expect(await database.client.invoiceNumberCounter.count({ where: { userId: owner } })).toBe(0);
    expect(storage.write).not.toHaveBeenCalled();

    state.userId = other;
    expect(await (await GET()).json()).toEqual({ draft: null });
    expect((await PUT(request('PUT', saveBody(body.id, 1)))).status).toBe(404);
    expect((await DELETE(request('DELETE', { id: body.id, revision: 1 }))).status).toBe(404);
    expect((await upload(uploadRequest(body.id, 1, 'FOREIGN-DRAFT'))).status).toBe(404);
  });

  it('keeps one active draft, retries exact saves safely and protects against stale writes and delayed creation after discard', async () => {
    const body = saveBody();
    const first = await PUT(request('PUT', body));
    expect(first.status).toBe(200);
    expect(await (await PUT(request('PUT', body))).json()).toEqual(await first.json());
    expect((await PUT(request('PUT', { ...body, fields: { ...fields, notes: 'Changed retry' } }))).status).toBe(409);
    expect((await PUT(request('PUT', saveBody()))).status).toBe(409);

    const a = saveBody(body.id, 1, { ...fields, notes: 'Tab A' });
    const b = saveBody(body.id, 1, { ...fields, notes: 'Tab B' });
    const saves = await Promise.all([PUT(request('PUT', a)), PUT(request('PUT', b))]);
    expect(saves.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = await saves.find(result => result.ok)!.json();
    expect(await (await GET()).json()).toEqual(winner);

    const oldReference = { id: body.id, revision: 1 };
    const reference = { id: body.id, revision: 2 };
    expect((await DELETE(request('DELETE', oldReference))).status).toBe(409);
    expect((await DELETE(request('DELETE', reference))).status).toBe(204);
    expect((await DELETE(request('DELETE', reference))).status).toBe(204);
    expect(await (await GET()).json()).toEqual({ draft: null });
    expect((await PUT(request('PUT', body))).status).toBe(409);
    const row = await database.client.invoiceEditorDraft.findUniqueOrThrow({ where: { userId_id: { userId: owner, id: body.id } } });
    expect(row).toMatchObject({ fields: null, lastMutationId: null, terminalState: 'DISCARDED' });
    expect((await PUT(request('PUT', saveBody()))).status).toBe(200);
  });

  it('claims the current revision atomically and replays successful requests without creating a second invoice', async () => {
    const body = saveBody();
    expect((await PUT(request('PUT', body))).status).toBe(200);
    expect((await PUT(request('PUT', saveBody(body.id, 1, { ...fields, notes: 'Latest' })))).status).toBe(200);
    expect((await upload(uploadRequest(body.id, 1, 'STALE-DRAFT'))).status).toBe(409);
    expect((await upload(uploadRequest(body.id, null, 'MISSING-DRAFT-REFERENCE'))).status).toBe(409);
    expect(await database.client.invoice.count({ where: { userId: owner } })).toBe(0);

    const existing = await database.client.invoice.create({ data: {
      userId: owner, fileName: 'synthetic-existing.xml', storedFileName: 'synthetic-existing.xml', invoiceNumber: 'DRAFT-NUMBER-CONFLICT', parsedData: {},
    } });
    expect((await upload(uploadRequest(body.id, 2, existing.invoiceNumber!))).status).toBe(409);
    expect(await (await GET()).json()).toMatchObject({ draft: { id: body.id, revision: 2, fields: { notes: 'Latest' } } });
    expect(storage.remove).toHaveBeenCalled();

    const replies = await Promise.all([
      upload(uploadRequest(body.id, 2, 'EXPLICIT-DRAFT-INVOICE')),
      upload(uploadRequest(body.id, 2, 'EXPLICIT-DRAFT-INVOICE')),
    ]);
    expect(replies.map(result => result.status)).toEqual([200, 200]);
    const completed = await Promise.all(replies.map(result => result.json()));
    expect(completed[0].id).toBe(completed[1].id);
    expect(completed.filter(result => result.idempotent)).toHaveLength(1);
    expect(await database.client.invoice.count({ where: { userId: owner, invoiceNumber: 'EXPLICIT-DRAFT-INVOICE' } })).toBe(1);
    expect(await (await GET()).json()).toEqual({ draft: null });
    expect((await upload(uploadRequest(body.id, 2, 'CHANGED-RETRY'))).status).toBe(409);
    expect((await PUT(request('PUT', body))).status).toBe(409);
    expect((await DELETE(request('DELETE', { id: body.id, revision: 2 }))).status).toBe(409);
    const row = await database.client.invoiceEditorDraft.findUniqueOrThrow({ where: { userId_id: { userId: owner, id: body.id } } });
    expect(row).toMatchObject({ fields: null, lastMutationId: null, terminalState: 'CONSUMED' });
  });
});
