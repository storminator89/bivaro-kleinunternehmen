import type { HistoryChange, HistoryDocument } from './invoice-history-contract';
import { displayPaymentAmount } from './full-payment-form';

// Calendar dates and inclusive recording-day filters use the same UTC boundary as the history API.
const calendar = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function day(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Datum unbekannt';
  return calendar.format(new Date(value));
}

export function instant(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${calendar.format(date)}, ${clock.format(date)} UTC` : 'Zeitpunkt unbekannt';
}

function currencyLabel(currency: string | null) {
  return currency === 'EUR' ? '€' : currency || '(Währung unbekannt)';
}

export function amount(document: Pick<HistoryDocument, 'totalAmount' | 'currency'>) {
  if (document.totalAmount === null || !Number.isFinite(document.totalAmount)) return 'Betrag unbekannt';
  return `${decimal.format(document.totalAmount)} ${currencyLabel(document.currency)}`;
}

export function paymentAmount(cents: string, currency: string) {
  if (!/^[1-9]\d{0,15}$/u.test(cents)) return 'Betrag prüfen';
  return displayPaymentAmount(cents).replace(/€$/u, currencyLabel(currency));
}

export function changeLabel(change: HistoryChange) {
  if (change.field === 'amountCents') return change.label.replace(' (Cent)', '').replace('(Cent; keine Geldbewegung)', '(keine Geldbewegung)');
  return change.field === 'paidAt' && change.label === 'Gespeicherter Zahlungsdatumswert' ? 'Zahlungsdatum' : change.label;
}

export function changeValue(field: string, value: string | null, currency: string | null) {
  if (value === null) return 'Nicht protokolliert';
  switch (field) {
    // Journal movements are EUR cents. Document amounts use the recorded currency and major units.
    case 'amountCents': return paymentAmount(value, 'EUR');
    case 'totalAmount': return amount({ totalAmount: value.trim() ? Number(value) : null, currency });
    case 'paidAt': return day(value);
    case 'accountingEffectiveOn': return instant(value);
    case 'originalPaymentId':
    case 'fromInvoiceId':
    case 'toInvoiceId': return `#${value}`;
    default: return value;
  }
}
