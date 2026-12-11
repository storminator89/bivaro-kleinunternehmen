import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../lib/password';
import { prisma } from '../lib/prisma';
import { e2eDatabasePath } from '../scripts/e2e-fixture.mjs';
import { allocate } from './helpers/payment-adjustments';
import { isolateSyntheticLoginIpBudget } from './helpers/synthetic-login';

function paymentSnapshot(userId: string) {
  const where = { userId };
  return prisma.$transaction([
    prisma.invoice.findMany({ where, orderBy: { id: 'asc' } }),
    prisma.income.findMany({ where, orderBy: { id: 'asc' } }),
    prisma.paymentJournalEvent.findMany({ where, orderBy: { id: 'asc' } }),
    prisma.paymentOperation.findMany({ where, orderBy: { id: 'asc' } }),
  ]);
}

test('overview payment links open the right invoices and keep status filters in browser history', async ({ page }, testInfo) => {
  expect(process.env.DATABASE_URL).toBe(`file:${e2eDatabasePath()}`);
  const password = 'SyntheticDrilldownPass123!';
  const user = await prisma.user.create({
    data: { email: `drilldown-${randomUUID()}@example.test`, name: 'Synthetic payment overview', password: await hashPassword(password), role: 'USER' },
  });
  const prefix = `SYN-${randomUUID().slice(0, 8)}`;
  const seed = (suffix: string, totalAmount: number, day: number, status: 'SENT' | 'PAID' = 'SENT') => prisma.invoice.create({ data: {
    userId: user.id, invoiceNumber: `${prefix}-${suffix}`, totalAmount,
    fileName: 'synthetic-payment.pdf', storedFileName: 'synthetic-payment.pdf',
    invoiceDate: new Date(Date.UTC(2025, 0, day)), parsedData: { currency: 'EUR' }, status,
    issuanceState: status === 'PAID' ? 'UNKNOWN' : 'ISSUED',
  } });
  try {
    const open = await seed('OFFEN', 100, 1);
    const partial = await seed('TEIL', 120, 2);
    const settled = await seed('BEZAHLT', 70, 3);
    const historical = await seed('HISTORISCH', 310, 4, 'PAID');
    const ambiguous = await seed('UNKLAR', 330, 5);
    await prisma.income.create({ data: {
      userId: user.id, invoiceId: ambiguous.id, amount: 5, date: new Date('2025-01-06T00:00:00.000Z'),
      description: 'Synthetic historical entry without payment journal evidence',
    } });

    await isolateSyntheticLoginIpBudget();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/login');
    await page.getByLabel('E-Mail').fill(user.email);
    await page.getByLabel('Passwort', { exact: true }).fill(password);
    await page.getByRole('main').getByRole('button', { name: 'Anmelden', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await allocate(page, partial.id, '40.00', '2025-01-07', '0');
    await allocate(page, settled.id, '70.00', '2025-01-07', '0');
    const before = await paymentSnapshot(user.id);
    expect(before[2]).toHaveLength(2);
    const financialMutations: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (/^\/(?:api)\/(?:invoices|incomes|cashbook)(?:\/|$)/u.test(pathname) && /^(?:POST|PUT|PATCH|DELETE)$/u.test(request.method())) {
        financialMutations.push(`${request.method()} ${pathname}`);
      }
    });

    await prisma.expense.create({ data: {
      userId: user.id, description: 'Bürobedarf', category: 'Material', amount: 25, date: new Date('2025-01-06T00:00:00.000Z'),
    } });
    await page.goto('/dashboard?tab=expenses');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const row = page.getByRole(width === 390 ? 'article' : 'row').filter({ hasText: 'Bürobedarf' });
      await expect(row.getByRole('button', { name: /Status, Original/ })).toBeVisible();
      await expect(row.getByRole('button', { name: /bearbeiten/i })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`expenses-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto('/dashboard?tab=incomes');
    const ledger = page.locator('.bookkeeping-workspace table');
    await expect(ledger.locator('tbody tr')).toHaveCount(3);
    const quickCreate = page.getByRole('button', { name: 'Neu', exact: true });
    const layout = () => page.evaluate(() => [
      document.body.getBoundingClientRect().right,
      document.querySelector('#income-search')!.getBoundingClientRect().x,
      document.querySelector('button[aria-label="Neu"]')!.getBoundingClientRect().x,
    ]);
    await page.evaluate(() => document.fonts.ready);
    const initial = await layout();
    await quickCreate.click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
    expect(await layout()).toEqual(initial);
    await page.keyboard.press('Escape');
    await expect(quickCreate).toBeFocused();
    expect(await layout()).toEqual(initial);
    expect(await ledger.evaluate(el => el.scrollWidth <= el.parentElement!.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('income-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.bookkeeping-workspace article').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('income-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/dashboard');
    const openMetric = page.getByRole('link', { name: /Offene Rechnungen: 180,00\s*€/u });
    const reviewLink = page.getByRole('link', { name: 'Zahlungsstände prüfen', exact: true });
    await expect(openMetric).toHaveAttribute('href', '/dashboard?tab=invoices&paidStatus=unpaid');
    await expect(reviewLink).toHaveAttribute('href', '/dashboard?tab=invoices&paidStatus=review');
    await expect(page.getByText(/unklarem Zahlungsstand .* im offenen Betrag\./u)).toBeVisible();
    const metrics = page.locator('.dashboard-metric');
    await expect(metrics).toHaveCount(4);
    expect(await metrics.evaluateAll(elements => elements.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('dashboard-desktop.png'), animations: 'disabled' });
    await openMetric.click();

    const list = page.locator('.invoice-workspace');
    const statuses = list.getByRole('group', { name: 'Zahlungsstatus', exact: true });
    const table = list.getByRole('table');
    const tableNumbers = table.locator('[data-invoice-return]');
    await expect(page).toHaveURL(/\/dashboard\?tab=invoices&paidStatus=unpaid$/);
    await expect(statuses.getByRole('button', { name: 'Offen', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(tableNumbers).toHaveText([partial.invoiceNumber!, open.invoiceNumber!]);
    await expect(table.getByRole('row').filter({ hasText: partial.invoiceNumber! })).toContainText(/Offen 80,00\s*€/u);
    await page.screenshot({ path: testInfo.outputPath('rechnungen-desktop.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Dunkles Farbschema aktivieren' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.reload();
    await expect(tableNumbers).toHaveText([partial.invoiceNumber!, open.invoiceNumber!]);
    await expect(statuses.getByRole('button', { name: 'Offen', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.screenshot({ path: testInfo.outputPath('rechnungen-dunkel.png'), animations: 'disabled' });
    await page.goBack();

    await expect(page).toHaveURL(/\/dashboard$/);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(reviewLink).toBeVisible();
    expect(await metrics.evaluateAll(elements => elements.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('dashboard-mobil.png'), animations: 'disabled' });
    await reviewLink.click();
    await expect(page).toHaveURL(/\/dashboard\?tab=invoices&paidStatus=review$/);
    const cards = list.getByRole('article');
    const cardNumbers = cards.locator('[data-invoice-return]');
    const reviewNumbers = [ambiguous.invoiceNumber!, historical.invoiceNumber!];
    await expect(statuses.getByRole('button', { name: 'Unklar', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(cardNumbers).toHaveText(reviewNumbers);
    await expect(cards.getByText('Zahlungsstand prüfen', { exact: true })).toHaveCount(2);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('zahlungsfilter-mobil.png'), animations: 'disabled' });

    await statuses.getByRole('button', { name: 'Bezahlt', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\?tab=invoices&paidStatus=paid$/);
    await expect(cardNumbers).toHaveText([settled.invoiceNumber!]);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\?tab=invoices&paidStatus=review$/);
    await expect(statuses.getByRole('button', { name: 'Unklar', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(cardNumbers).toHaveText(reviewNumbers);

    expect(financialMutations).toEqual([]);
    expect(await paymentSnapshot(user.id)).toEqual(before);
  } finally {
    await prisma.$disconnect();
  }
});
