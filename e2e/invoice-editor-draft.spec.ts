import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hashPassword } from '../lib/password';
import { prisma } from '../lib/prisma';
import type { InvoiceEditorDraftSnapshot } from '../lib/invoice-editor-draft';
import { e2eDatabasePath } from '../scripts/e2e-fixture.mjs';
import { isolateSyntheticLoginIpBudget } from './helpers/synthetic-login';

const editorPath = '/dashboard/invoices/new';
const draftPath = '/api/invoice-editor-draft';
const buyer = 'Synthetischer Entwurfskunde\nTestweg 2\n10115 Berlin';

async function login(page: Page, email: string, password: string) {
  await isolateSyntheticLoginIpBudget();
  await page.goto('/login');
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(password);
  await page.getByRole('main').getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function saveDraft(page: Page, action = 'Entwurf speichern'): Promise<InvoiceEditorDraftSnapshot> {
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === draftPath && response.request().method() === 'PUT');
  await page.getByRole('button', { name: action, exact: true }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(page.getByText('Entwurf gespeichert.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(`${editorPath}?resume=1`);
  return (await response.json()).draft;
}

async function confirmAction(page: Page, button: Locator, decision: 'accept' | 'dismiss' = 'accept') {
  await Promise.all([
    page.waitForEvent('dialog').then(async dialog => {
      const type = dialog.type();
      const message = dialog.message();
      await dialog[decision]();
      expect(type).toBe('confirm');
      expect(message).toMatch(/entwurf/iu);
    }),
    button.click(),
  ]);
}

async function invoiceEffects(userId: string) {
  const where = { userId };
  return {
    invoices: await prisma.invoice.findMany({ where, orderBy: { id: 'asc' } }),
    counters: await prisma.invoiceNumberCounter.findMany({ where, orderBy: [{ type: 'asc' }, { year: 'asc' }] }),
    incomes: await prisma.income.count({ where }),
    expenses: await prisma.expense.count({ where }),
    payments: await prisma.paymentJournalEvent.count({ where }),
    cash: await prisma.cashTransaction.count({ where }),
    messages: await prisma.emailOutbox.count({ where }),
  };
}

test('ordinary invoice draft survives reload and is consumed by XML creation', async ({ browser, page, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
  expect(process.env.DATABASE_URL).toBe(`file:${e2eDatabasePath()}`);

  const password = 'SyntheticInvoiceDraftOnly123!';
  const passwordHash = await hashPassword(password);
  const user = await prisma.user.create({ data: { email: `draft-owner-${randomUUID()}@example.test`, password: passwordHash } });
  const other = await prisma.user.create({ data: { email: `draft-other-${randomUUID()}@example.test`, password: passwordHash } });
  await prisma.settings.create({ data: {
    userId: user.id, companyName: 'Synthetischer Rechnungsaussteller', companyAddress: 'Testweg 1\n10115 Berlin',
    email: 'issuer@example.test', telephone: '+49 000 000', taxNumber: '123/456/78901',
    iban: 'DE89370400440532013000', bic: 'COBADEFFXXX', bankName: 'Synthetische Bank',
  } });
  const history = await prisma.invoice.create({ data: {
    userId: user.id, invoiceNumber: 'SYNTHETIC-DRAFT-HISTORY', invoiceDate: new Date('2025-01-15T12:00:00Z'),
    fileName: 'synthetic-history.xml', storedFileName: '', status: 'SENT', parsedData: {}, totalAmount: 19,
  } });
  const before = await invoiceEffects(user.id);
  try {
    await login(page, user.email, password);
    await page.goto(editorPath);
    const form = page.getByRole('group', { name: 'Rechnungsangaben', exact: true });
    await expect(form.locator('#invoice-tax-mode')).toHaveValue('');
    await expect(form.getByRole('button', { name: 'PDF erstellen', exact: true })).toBeDisabled();
    await form.locator('#customer').fill(buyer);
    await form.locator('#date').fill('2026-10-25');
    await form.locator('#invoice-item-description-0').fill('Synthetische Entwurfsleistung');
    await form.locator('#notes').fill('Vom Browser gespeicherte Anmerkung');
    await expect(form.locator('#invoice-number')).not.toHaveValue('');
    await form.locator('#invoice-number').fill('VORLAEUFIG-TEST');
    const interceptFirstSave = async (route: import('@playwright/test').Route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      const committed = await route.fetch();
      expect(committed.ok()).toBe(true);
      await route.abort('failed');
    };
    await page.route('**/api/invoice-editor-draft', interceptFirstSave);
    await page.getByRole('button', { name: 'Entwurf speichern', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Speicherung nicht bestätigt' })).toBeVisible();
    await page.unroute('**/api/invoice-editor-draft', interceptFirstSave);
    const initial = await saveDraft(page, 'Speicherung prüfen');
    expect(initial).toMatchObject({ revision: 1, fields: { customerAddress: buyer, taxMode: '', date: '2026-10-25' } });
    expect(initial.fields).not.toHaveProperty('invoiceNumber');
    expect(await invoiceEffects(user.id)).toEqual(before);

    const isolated = await browser.newContext({ baseURL });
    try {
      const otherPage = await isolated.newPage();
      await login(otherPage, other.email, password);
      const response = await otherPage.request.get(draftPath);
      expect(response.ok()).toBe(true);
      expect(await response.json()).toEqual({ draft: null });
      await otherPage.goto(`${editorPath}?resume=1`);
      await expect(otherPage.getByText('Kein offener Rechnungsentwurf vorhanden.', { exact: true })).toBeVisible();
    } finally { await isolated.close(); }

    await page.reload();
    await expect(form.locator('#customer')).toHaveValue(buyer);
    await expect(form.locator('#invoice-item-description-0')).toHaveValue('Synthetische Entwurfsleistung');
    await expect(form.locator('#notes')).toHaveValue('Vom Browser gespeicherte Anmerkung');
    await expect(form.locator('#invoice-number')).toHaveValue(/^2026-\d{2,}$/u);
    await page.getByRole('button', { name: 'Zu den Rechnungen', exact: true }).click();
    await expect(page).toHaveURL('/dashboard?tab=invoices');
    await page.getByRole('button', { name: 'Rechnung erstellen', exact: true }).click();
    await expect(page).toHaveURL(editorPath);
    await expect(form.locator('#customer')).toHaveValue('');
    await confirmAction(page, page.getByRole('button', { name: 'Entwurf fortsetzen', exact: true }));
    await expect(page).toHaveURL(`${editorPath}?resume=1`);
    await expect(form.locator('#customer')).toHaveValue(buyer);

    const taxAcknowledgement = form.getByRole('checkbox', { name: 'Steuerbehandlung für dieses Dokument bestätigen.', exact: true });
    await form.locator('#invoice-tax-mode').selectOption('small-business');
    await taxAcknowledgement.check();
    await form.locator('#invoice-buyer-email').fill('buyer@example.test');
    await form.locator('#invoice-buyer-reference').fill('SYNTHETIC-DRAFT-REF');
    await form.locator('#invoice-item-quantity-0').fill('2');
    await form.locator('#invoice-item-price-0').fill('39.50');
    await form.locator('#due-date').fill('2026-11-18');
    await form.getByRole('combobox', { name: 'Rechnungsformat', exact: true }).selectOption('xml-only');
    const updated = await saveDraft(page);
    expect(updated).toMatchObject({ id: initial.id, revision: 2, fields: { taxMode: 'small-business', outputMode: 'xml-only', dueDate: '2026-11-18' } });
    expect(updated.fields).not.toHaveProperty('taxAcknowledged');
    expect(await invoiceEffects(user.id)).toEqual(before);

    await page.reload();
    await expect(form.locator('#invoice-item-price-0')).toHaveValue('39.5');
    await expect(form.locator('#date')).toHaveValue('2026-10-25');
    await expect(form.locator('#due-date')).toHaveValue('2026-11-18');
    await expect(form.locator('#invoice-tax-mode')).toHaveValue('small-business');
    await expect(taxAcknowledgement).toBeVisible();
    await expect(taxAcknowledgement).not.toBeChecked();
    const createXml = form.getByRole('button', { name: 'XML erstellen', exact: true });
    await expect(createXml).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('rechnungsentwurf.png'), animations: 'disabled' });
    await taxAcknowledgement.check();
    await expect(createXml).toBeEnabled();
    await expect(form.locator('#invoice-number')).toHaveValue(/^2026-\d{2,}$/u);
    const invoiceNumber = await form.locator('#invoice-number').inputValue();
    const [response, download] = await Promise.all([
      page.waitForResponse(value => new URL(value.url()).pathname === '/api/invoices/upload' && value.request().method() === 'POST'),
      page.waitForEvent('download'),
      createXml.click(),
    ]);
    expect(response.ok(), await response.text()).toBe(true);
    const invoice = await response.json();
    expect(invoice).toMatchObject({ userId: user.id, invoiceNumber, totalAmount: 79 });
    expect(download.suggestedFilename()).toBe(`Rechnung_${invoiceNumber}.xml`);
    const bytes = await readFile(await download.path());
    expect(bytes.toString('utf8')).toContain('SYNTHETIC-DRAFT-REF');
    await expect(page).toHaveURL('/dashboard?tab=invoices');
    expect(await (await page.request.get(draftPath)).json()).toEqual({ draft: null });
    const after = await invoiceEffects(user.id);
    expect(after.invoices).toHaveLength(2);
    expect(after.invoices).toContainEqual(history);
    expect(after.counters).toEqual([expect.objectContaining({ type: 'INVOICE', year: 2026, value: 1 })]);
    expect({ ...after, invoices: before.invoices, counters: before.counters }).toEqual(before);

    await page.getByRole('button', { name: 'Rechnung erstellen', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Entwurf fortsetzen', exact: true })).toHaveCount(0);
    await form.locator('#notes').fill('Zweiter Entwurf zum Verwerfen');
    const second = await saveDraft(page);
    expect(second.id).not.toBe(initial.id);
    const discard = page.getByRole('button', { name: 'Entwurf verwerfen', exact: true });
    await confirmAction(page, discard, 'dismiss');
    await expect(page).toHaveURL(`${editorPath}?resume=1`);
    expect((await (await page.request.get(draftPath)).json()).draft.id).toBe(second.id);
    await confirmAction(page, discard);
    await expect(page).toHaveURL('/dashboard?tab=invoices');
    expect(await (await page.request.get(draftPath)).json()).toEqual({ draft: null });
    expect(await invoiceEffects(user.id)).toEqual(after);
  } finally { await prisma.$disconnect(); }
});
