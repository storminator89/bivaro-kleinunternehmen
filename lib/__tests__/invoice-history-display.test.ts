import { describe, expect, it } from 'vitest';
import { amount, changeLabel, changeValue, day, instant, paymentAmount } from '@/lib/invoice-history-display';

describe('invoice history display', () => {
  it('distinguishes ledger cents from document amounts without rounding cent strings', () => {
    expect(changeValue('amountCents', '136800', 'EUR')).toBe('1.368,00 €');
    expect(paymentAmount('9007199254740991', 'EUR')).toBe('90.071.992.547.409,91 €');
    expect(changeValue('totalAmount', '1368', 'EUR')).toBe('1.368,00 €');
    expect(changeValue('totalAmount', '-1.5', 'USD')).toBe('-1,50 USD');
    expect(paymentAmount('1', 'CHF')).toBe('0,01 CHF');
    expect(amount({ totalAmount: 0, currency: null })).toBe('0,00 (Währung unbekannt)');
    expect(amount({ totalAmount: null, currency: 'EUR' })).toBe('Betrag unbekannt');
    expect(paymentAmount('oops', 'EUR')).toBe('Betrag prüfen');
  });

  it('keeps German calendar dates and the UTC audit filter aligned through midnight', () => {
    expect(changeValue('paidAt', '2026-11-04T00:00:00.000Z', null)).toBe('04.11.2026');
    expect(instant('2026-10-25T23:59:55.000Z')).toBe('25.10.2026, 23:59 UTC');
    expect(changeValue('accountingEffectiveOn', '2026-10-25T00:00:00Z', null)).toBe('25.10.2026, 00:00 UTC');
    expect(day(null)).toBe('Datum unbekannt');
    expect(day('unavailable')).toBe('Datum unbekannt');
    expect(changeValue('paidAt', null, null)).toBe('Nicht protokolliert');
  });

  it('retains the difference between cash receipts, corrections, refunds and assignments', () => {
    const label = (value: string) => changeLabel({ field: 'amountCents', label: value, before: null, after: '800' });
    expect(label('Eingegangener Betrag (Cent)')).toBe('Eingegangener Betrag');
    expect(label('Nie erhaltener Betrag (Cent)')).toBe('Nie erhaltener Betrag');
    expect(label('Tatsächlich zurückgezahlter Betrag (Cent)')).toBe('Tatsächlich zurückgezahlter Betrag');
    expect(label('Neu zugeordneter Betrag (Cent; keine Geldbewegung)')).toBe('Neu zugeordneter Betrag (keine Geldbewegung)');
    expect(changeValue('reason', '2026-05', null)).toBe('2026-05');
  });
});
