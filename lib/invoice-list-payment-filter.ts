export const INVOICE_PAYMENT_FILTERS = ['all', 'unpaid', 'partial', 'paid', 'review'] as const;

export type InvoiceListPaymentFilter = typeof INVOICE_PAYMENT_FILTERS[number];

export function invoiceListPaymentFilter(value: string | null): InvoiceListPaymentFilter {
  return INVOICE_PAYMENT_FILTERS.find(filter => filter === value) ?? 'all';
}

export function invoiceListHref(filter: InvoiceListPaymentFilter): string {
  return filter === 'all' ? '/dashboard?tab=invoices' : `/dashboard?tab=invoices&paidStatus=${filter}`;
}
