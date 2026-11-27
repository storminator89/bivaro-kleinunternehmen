import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './helpers/database';

const { state, resolveFile } = vi.hoisted(() => {
  const state = {
    db: null as ReturnType<typeof createTestDatabase> | null,
    owner: 'document-export-test-owner',
    files: new Map<string, string>(),
  };
  const resolveFile = vi.fn(async (userId: string, name: string) => state.files.get(`${userId}:${name}`) ?? null);
  return { state, resolveFile };
});

vi.mock('@/lib/prisma', () => ({ get prisma() { return state.db!.client; } }));
vi.mock('@/lib/get-user-id', () => ({
  requireUserId: async () => state.owner,
  getUserId: async () => state.owner,
  UnauthorizedError: class extends Error {},
  unauthorizedResponse: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/upload-ownership', () => ({ findOwnedUploadedFile: resolveFile }));

import { GET as exportCashbook } from '@/app/api/cashbook/export/route';
import { GET as exportExpenses } from '@/app/api/expenses/export/route';
import { GET as exportIncomes } from '@/app/api/incomes/export/route';
import { DOCUMENT_ZIP_MAX_FILE_BYTES, DOCUMENT_ZIP_MAX_ROWS } from '@/lib/document-zip-export';
import { withProcessingSlot } from '@/lib/processing-limit';

let directory: string;
const other = 'document-export-test-other';
const date = new Date('2026-08-10T12:00:00Z');
const receipt = 'receipt-fixture.pdf';
const request = (path: string) => new NextRequest(`http://localhost/api/${path}`);

beforeAll(async () => {
  state.db = createTestDatabase();
  directory = await mkdtemp(join(tmpdir(), 'bivaro-document-exports-'));
  await state.db.client.user.createMany({ data: [state.owner, other].map(id => ({ id, email: `${id}@test.invalid`, password: 'synthetic' })) });
}, 40_000);

beforeEach(async () => {
  const client = state.db!.client;
  await client.cashTransaction.deleteMany();
  await client.cashBook.deleteMany();
  await client.income.deleteMany();
  await client.invoice.deleteMany();
  await client.customer.deleteMany();
  await client.expense.deleteMany();
  state.files.clear();
  resolveFile.mockClear();
});

afterAll(async () => {
  await state.db?.cleanup();
  if (directory) await rm(directory, { force: true, recursive: true });
});

async function fileFixture(name: string, content: string) {
  const path = join(directory, name);
  await writeFile(path, content);
  state.files.set(`${state.owner}:${name}`, path);
  return path;
}

describe('secure document exports', () => {
  it('keeps imported customer and invoice data literal in an owned income archive', async () => {
    const client = state.db!.client;
    const customer = await client.customer.create({ data: { userId: state.owner, name: '＝Firmenname' } });
    await fileFixture(receipt, 'Invoice original');
    const invoice = await client.invoice.create({ data: {
      userId: state.owner, fileName: receipt, storedFileName: receipt, invoiceNumber: '@Rechnung', parsedData: {},
    } });
    await client.income.createMany({ data: [
      { userId: state.owner, date, description: '+Gutschrift', amount: -12.5, invoiceId: invoice.id, customerId: customer.id },
      { userId: other, date, description: 'Andere Firma', amount: 12.5, invoiceId: invoice.id },
    ] });

    const response = await exportIncomes(request('incomes/export'));
    expect(response.status).toBe(200);
    const archive = await JSZip.loadAsync(await response.arrayBuffer());
    const csv = await archive.file('einnahmen-metadata.csv')!.async('text');
    expect(csv).toContain(`"'+Gutschrift";"'＝Firmenname";-12,50;"'@Rechnung";"${receipt}"`);
    expect(csv).not.toContain('Andere Firma');
    expect(await archive.file(receipt)!.async('text')).toBe('Invoice original');
  });

  it('keeps expense text literal and excludes other tenants before file reads', async () => {
    await fileFixture(receipt, 'Receipt original');
    await state.db!.client.expense.createMany({ data: [
      { userId: state.owner, date, description: '=Text', category: 'Ware;Material', amount: 4, storedReceiptFileName: receipt, receiptFileName: receipt },
      { userId: other, date, description: 'Andere Firma', amount: 4, storedReceiptFileName: 'other.pdf' },
    ] });
    const response = await exportExpenses(request('expenses/export'));
    expect(response.status).toBe(200);
    const archive = await JSZip.loadAsync(await response.arrayBuffer());
    expect(await archive.file('belege-metadata.csv')!.async('text')).toContain(`"'=Text";"Ware;Material";4,00;"${receipt}"`);
    expect(resolveFile).toHaveBeenCalledExactlyOnceWith(state.owner, receipt);
  });

  it('quotes cashbook delimiters and neutralizes formulas in free text', async () => {
    const client = state.db!.client;
    const book = await client.cashBook.create({ data: { userId: state.owner } });
    await client.cashTransaction.create({ data: {
      userId: state.owner, cashBookId: book.id, date, type: 'EINNAHME', amount: 3.5, runningBalance: 3.5,
      receiptNumber: 'A;1', description: ' +Text', category: 'Ware\nMaterial', notes: 'Notiz "A"',
    } });
    const response = await exportCashbook(request(`cashbook/export?cashBookId=${book.id}`));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`;"A;1";"' +Text";"Ware\nMaterial";3,50;;3,50;Ja;"Notiz ""A"""`);
  });

  it('rejects row and source-text limits before opening any original files', async () => {
    const client = state.db!.client;
    const fixture = { userId: state.owner, storedReceiptFileName: receipt, amount: 4 };
    await client.expense.createMany({ data: Array.from({ length: DOCUMENT_ZIP_MAX_ROWS + 1 }, () => ({ ...fixture, description: 'Row limit' })) });
    await client.expense.create({ data: { ...fixture, description: 'Text limit ' + 'ä'.repeat(1024 * 1024) } });
    expect((await exportExpenses(request('expenses/export?search=Row%20limit'))).status).toBe(413);
    expect((await exportExpenses(request('expenses/export?search=Text%20limit'))).status).toBe(413);
    expect(resolveFile).not.toHaveBeenCalled();
  });

  it('rejects an over-budget archive rather than returning a partial success', async () => {
    const large = await fileFixture('large.pdf', '');
    await truncate(large, DOCUMENT_ZIP_MAX_FILE_BYTES);
    await fileFixture(receipt, 'Receipt original');
    await state.db!.client.expense.createMany({ data: [
      { userId: state.owner, date, description: 'First', amount: 4, storedReceiptFileName: receipt },
      { userId: state.owner, date: new Date('2026-08-01T12:00:00Z'), description: 'Second', amount: 4, storedReceiptFileName: 'large.pdf' },
    ] });
    const response = await exportExpenses(request('expenses/export'));
    expect(response.status).toBe(413);
    expect(response.headers.get('content-type')).toContain('application/json');
  });

  it('rejects concurrent work before loading any rows for the same tenant', async () => {
    let release!: () => void;
    const active = withProcessingSlot(state.owner, () => new Promise<void>(resolve => { release = resolve; }));
    try {
      const response = await exportIncomes(request('incomes/export'));
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('1');
      expect(resolveFile).not.toHaveBeenCalled();
    } finally {
      release();
      await active;
    }
    expect((await exportIncomes(request('incomes/export'))).status).toBe(404);
  });
});
