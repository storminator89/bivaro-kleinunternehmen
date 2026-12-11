'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { ArrowDownLeft, ArrowLeft, ArrowRight, Ban, CheckCircle2, ChevronDown, Download, FilePlus2, History, ListFilter, Loader2, RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AUDIT_ACTION_LABELS } from '@/lib/audit-presentation';
import { HISTORY_ACTIONS, historyStatusLabel, historyLifecycle, type HistoryDetail, type HistoryDocument, type HistoryEvent, type HistoryList, type HistoryPagination } from '@/lib/invoice-history-contract';
import { displayPaymentAmount } from '@/lib/full-payment-form';
import { PAYMENT_DASHBOARD_REFRESH_EVENT } from '@/lib/payment-dashboard-refresh';
import { amount, day, instant, changeLabel, changeValue, paymentAmount } from '@/lib/invoice-history-display';
import styles from './history-workspace.module.css';

function Pager({ pagination, onPage }: { pagination: HistoryPagination; onPage: (page: number) => void }) {
  if (pagination.totalPages <= 1 && pagination.page === 1) return null;
  return <nav aria-label="Historie blättern" className={styles.pager}>
    <span>Seite {pagination.page} · {pagination.total} {pagination.total === 1 ? 'Eintrag' : 'Einträge'}</span>
    <div className="flex gap-2"><Button variant="outline" disabled={pagination.page <= 1} onClick={() => onPage(pagination.page - 1)}><ArrowLeft aria-hidden="true" className="size-4" />Zurück</Button><Button variant="outline" disabled={pagination.page >= pagination.totalPages} onClick={() => onPage(pagination.page + 1)}>Weiter<ArrowRight aria-hidden="true" className="size-4" /></Button></div>
  </nav>;
}
function Status({ document }: { document: HistoryDocument }) {
  const title = historyStatusLabel(document.status);
  return <span className={styles.status} data-state={document.status}>
    <span className="sr-only">Dokumentstatus </span>
    {document.status === 'PAID' ? <><CheckCircle2 aria-hidden="true" size={15} />Bezahlt</> : title ?? 'Unbekannt'}
  </span>;
}

function Documents({ detail }: { detail: HistoryDetail }) {
  const multiple = detail.documents.length > 1;
  return <section className={styles.panel} aria-labelledby="document-relationship-title">
    <h2 className={multiple ? styles.heading : 'sr-only'} id="document-relationship-title">
      {multiple ? detail.documents.some(doc => doc.type === 'CREDIT_NOTE') ? 'Original und Korrektur' : 'Verknüpfte Rechnungen' : 'Dokument'}
    </h2>
    {detail.missingOriginal && <p className={styles.warning} role="status">Ursprungsrechnung nicht verfügbar</p>}
    <ol aria-label="Dokumentbeziehungen">
      {detail.documents.map(doc => {
        const credit = doc.type === 'CREDIT_NOTE';
        const number = doc.invoiceNumber || `#${doc.id}`;
        const lifecycle = historyLifecycle(doc);
        return <li className={styles.document} key={doc.id} aria-current={multiple && doc.id === detail.selectedId ? 'true' : undefined}>
          <div className={styles.docMain}>
            <div className={styles.identity}>
              <h3>{credit ? 'Gutschrift' : 'Rechnung'} <span>{number}</span></h3>
              <Status document={doc} />
            </div>
            <div className={styles.meta}>
              <span>{doc.invoiceDate && (credit ? 'Belegdatum ' : 'Rechnungsdatum ')}{day(doc.invoiceDate)}</span>
              {lifecycle !== 'Storniert' && lifecycle !== 'Ausgestellt' && <span>{lifecycle}</span>}
              {doc.originalInvoiceId && <span>Zu Rechnung {detail.documents.find(item => item.id === doc.originalInvoiceId)?.invoiceNumber || `#${doc.originalInvoiceId}`}</span>}
            </div>
          </div>
          <div className={styles.total}><span>{credit ? 'Gutschrift' : 'Rechnungsbetrag'}</span><strong>{amount(doc)}</strong></div>
          <Button variant="outline" asChild className={styles.download}>
            <a href={`/api/invoices/download?id=${doc.id}&download=true`} aria-label={`Gespeicherte Datei herunterladen · ${number}`}>
              <Download aria-hidden="true" size={16} />Herunterladen
            </a>
          </Button>
          {doc.cancellationReason && <p className={styles.reason}>Stornogrund · <span>{doc.cancellationReason}</span></p>}
          <details className={styles.more}>
            <summary><ChevronDown size={16} aria-hidden="true" />Dokumentdetails</summary>
            <dl className={styles.facts}>
              {(lifecycle === 'Storniert' || lifecycle === 'Ausgestellt') && <div><dt>Ausstellung</dt><dd>{lifecycle}</dd></div>}
              <div><dt>Steuerart</dt><dd>{doc.taxMode === 'small-business' ? 'Kleinunternehmer' : doc.taxMode === 'standard' ? 'Regelbesteuerung' : 'Nicht dokumentiert / Altbestand'}</dd></div>
              <div><dt>Gespeichert</dt><dd>{instant(doc.uploadedAt)}</dd></div>
            </dl>
          </details>
        </li>;
      })}
    </ol>
  </section>;
}
export function InvoiceAdjustmentEvidence({ adjustments, adjustmentCount }: Pick<HistoryDetail, 'adjustments' | 'adjustmentCount'>) {
  if (adjustments === undefined) return <p className="mt-4 text-sm text-muted-foreground">Korrektur- und Erstattungsbelege sind in diesem Datenstand nicht enthalten. Daraus folgt keine Aussage über erfolgte Erstattungen.</p>;
  if (!adjustments.length && !adjustmentCount) return <p className="sr-only">Keine Korrektur- oder Erstattungsbelege im Journal</p>;
  return <section aria-label="Original-verknüpfte Zahlungsfolgebelege" className="mt-4 space-y-3 border-t border-border pt-4">
    <h3 className="font-semibold">Korrektur- und Erstattungsbelege · {adjustmentCount ?? adjustments.length}</h3>
    <p className="text-sm text-muted-foreground">Gespeicherte Folgebelege · Keine Überweisung · Steuerlich ungeprüft.</p>
    {adjustments.length ? <ol className="divide-y divide-border">{adjustments.map(adjustment => <li key={adjustment.id} className="space-y-1 py-3 text-sm">
      <p className="font-semibold">{adjustment.kind === 'PAYMENT_CORRECTION' ? 'Korrektur: nie erhalten' : adjustment.kind === 'CUSTOMER_REFUND' ? 'Erstattung: tatsächlich zurückgezahlt' : 'Finanzbeleg prüfen'} · {/^[1-9]\d{0,15}$/u.test(adjustment.amountCents) ? displayPaymentAmount(adjustment.amountCents) : 'Betrag prüfen'}</p>
      <p>Folgebeleg #{adjustment.id} → Original-Zahlungsnachweis #{adjustment.originalPaymentId}</p>{adjustment.originInvoiceId && <p>Original auf Rechnung #{adjustment.originInvoiceId} · Zuordnung bei Erfassung: Rechnung #{adjustment.invoiceId ?? adjustment.allocatedInvoiceId}</p>}
      <p>{adjustment.kind === 'CUSTOMER_REFUND' ? 'Tatsächliche Auszahlung' : 'Fehlbuchung entdeckt'}: {day(adjustment.actionDate)}</p>
      <p>Buchungszuordnung: {instant(adjustment.accountingEffectiveOn)}</p><p>Protokolliert: {instant(adjustment.recordedAt)}</p>
      {adjustment.cancellationInvoiceId && <p>Vollständiger Stornobeleg #{adjustment.cancellationInvoiceId}</p>}
      <p className="break-words">Grund: {adjustment.reason}</p>
    </li>)}</ol> : <p className="text-sm">Keine Korrektur- oder Erstattungsbelege im Journal</p>}
    {(adjustmentCount ?? adjustments.length) > adjustments.length && <p className="text-sm text-muted-foreground">Gezeigt: die neuesten {adjustments.length} von {adjustmentCount} Folgebelegen. Vollständigen Verlauf in den Rechnungsaktionen prüfen; aus diesem Ausschnitt keine Zahlungsbilanz ableiten.</p>}
  </section>;
}
function Payments({ detail }: { detail: HistoryDetail }) {
  const multipleInvoices = detail.documents.some(doc => doc.type === 'INVOICE' && doc.id !== detail.originalId);
  const cancelled = detail.documents.some(doc => doc.status === 'CANCELLED' || doc.type === 'CREDIT_NOTE');
  return <section className={styles.paymentPanel} aria-labelledby="history-payments-title">
    <h2 id="history-payments-title" className={styles.heading}>Zahlungsnachweise</h2>
    {cancelled && <p className={styles.warning}>Storno bedeutet nicht zurückgezahlt.</p>}
    {detail.paymentReviewRequired && <p role="status" className={styles.warning}>Zuordnung prüfen. Historische Nachweise zeigen keinen aktuellen Saldo.</p>}
    {detail.payments.length ? <ol aria-label="Gespeicherte Zahlungsnachweise">
      {detail.payments.map(payment => {
        const reallocated = payment.originInvoiceId && payment.originInvoiceId !== payment.allocatedInvoiceId;
        return <li key={payment.id} className={styles.payment}>
          <div className={styles.paymentLine}>
            <strong>{paymentAmount(payment.amountCents, payment.currency)}</strong>
            <span>{day(payment.paidAt)}</span>
          </div>
          {payment.dateCertainty !== 'ACTUAL' && <p className={styles.caution}>{payment.dateCertainty === 'UNKNOWN' ? 'Datumsnachweis unbekannt' : 'Historischer Datumsnachweis'}</p>}
          {reallocated && <p>Original auf Rechnung #{payment.originInvoiceId} · {payment.allocatedInvoiceId ? `Aktuell Rechnung #${payment.allocatedInvoiceId}` : 'Aktuelle Zuordnung prüfen'}</p>}
          <p className={styles.source}>
            {payment.source === 'MANUAL' ? 'Manuell erfasst' : payment.source === 'LEGACY_IMPORT' ? 'Historische Übernahme' : payment.source === 'LEGACY_STATUS' ? 'Historischer Status' : 'Quelle unbekannt'}
            {' · '}Nachweis #{payment.id}
            {!reallocated && multipleInvoices && payment.originInvoiceId && ` · Rechnung #${payment.originInvoiceId}`}
          </p>
        </li>;
      })}
    </ol> : <p className={styles.payment}>Keine Zahlungsjournal-Einträge vorhanden. Status allein ist kein Zahlungsnachweis.</p>}
    {detail.paymentCount > detail.payments.length && <p className={styles.caution}>Neueste {detail.payments.length} von {detail.paymentCount} Nachweisen. Alle in den Rechnungsaktionen.</p>}
    {detail.allocationHistory && detail.allocationHistory.length > 0 && <section aria-label="Rechnungszuordnungen ohne Geldfluss" className="space-y-3 border-t py-4">
      <h3 className="font-semibold">Rechnungszuordnung geändert</h3>
      <p>Kein zusätzlicher Geldeingang und keine Rückzahlung.</p>
      <ol className="divide-y">{detail.allocationHistory.map(change => <li key={change.stableKey} className="space-y-1 py-3">
        <p className="font-medium"><Link className="text-primary underline underline-offset-4" href={`/history?invoiceId=${change.fromInvoiceId}`}>Rechnung #{change.fromInvoiceId}</Link> → <Link className="text-primary underline underline-offset-4" href={`/history?invoiceId=${change.toInvoiceId}`}>Rechnung #{change.toInvoiceId}</Link> · {paymentAmount(change.amountCents, change.currency)}</p>
        <p>Entdeckt {day(change.actionDate)} · Stand {change.revision}</p><p>{change.reason}</p>
      </li>)}</ol>
    </section>}
    <InvoiceAdjustmentEvidence adjustments={detail.adjustments} adjustmentCount={detail.adjustmentCount} />
    <Link className={styles.actionsLink} href="/dashboard?tab=invoices">Zu den Rechnungsaktionen <ArrowRight size={16} aria-hidden="true" /></Link>
  </section>;
}
function EventRow({ event, document, multiple }: { event: HistoryEvent; document?: HistoryDocument; multiple: boolean }) {
  const change = (field: string) => event.changes.find(item => item.field === field);
  const movement = change('amountCents')?.after;
  const paidAt = change('paidAt')?.after;
  const status = change('status');
  const received = event.action === 'PAYMENT_RECEIVED';
  const Icon = received ? ArrowDownLeft : event.action === 'CREATE' ? FilePlus2 : event.action === 'CANCELLED' ? Ban : History;
  const format = (field: string, value: string | null) => changeValue(field, value, document?.currency ?? null);
  return <li className={styles.event} data-action={event.action}>
    <Icon className={styles.marker} size={16} aria-hidden="true" />
    <details>
      <summary>
        <span className={styles.eventBody}>
          <span className={styles.eventTitle}>{AUDIT_ACTION_LABELS[event.action]}</span>
          {multiple && <span className={styles.eventContext}>{document?.invoiceNumber || `Dokument #${event.documentId}`}</span>}
          {movement && <strong>{format('amountCents', movement)}</strong>}
          {received && paidAt && <span className={styles.eventContext}>Eingang am {day(paidAt)}</span>}
          {!movement && status?.after && <span className={styles.eventContext}>{status.before && `${status.before} → `}{status.after}</span>}
        </span>
        <time dateTime={event.createdAt} title={instant(event.createdAt)}>Erfasst {day(event.createdAt)}</time>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className={styles.record}>
        <div className={styles.logMeta}>
          <span>{event.actor === 'ACCOUNT_RECORDED' ? 'Dein Konto (im Protokoll zugeordnet)' : 'Konto nicht eindeutig protokolliert'}</span>
          <time dateTime={event.createdAt}>{instant(event.createdAt)}</time>
        </div>
        {event.changes.length ? <dl>{event.changes.map(item => <div key={item.field}>
          <dt>{changeLabel(item)}</dt>
          <dd>
            {item.before !== null && <><span className="sr-only">Vorher </span>{format(item.field, item.before)} <span aria-hidden="true">→ </span></>}
            <span className="sr-only">{item.before === null ? 'Vorwert nicht protokolliert. ' : 'Nachher '}</span>{format(item.field, item.after)}
          </dd>
        </div>)}</dl> : <p>Keine Vergleichswerte</p>}
      </div>
    </details>
  </li>;
}

type Navigate = (values: Record<string, string | null>) => void;

function Timeline({ detail, navigate }: { detail: HistoryDetail; navigate: Navigate }) {
  const params = useSearchParams();
  const action = params.get('action'), from = params.get('from'), to = params.get('to');
  const filterCount = [action, from, to].filter(Boolean).length;
  const [expanded, setExpanded] = useState(filterCount > 0);
  const docs = new Map(detail.documents.map(doc => [doc.id, doc]));
  return <section className={styles.panel} aria-labelledby="history-events-title">
    <div className={styles.timelineHeader}>
      <h2 id="history-events-title">Verlauf <span>{detail.pagination.total}</span></h2>
      <Button variant="ghost" aria-expanded={expanded} aria-controls="history-filters" onClick={() => setExpanded(!expanded)}>
        <ListFilter aria-hidden="true" size={16} />Filter{filterCount > 0 && ` (${filterCount})`}
      </Button>
    </div>
    <form hidden={!expanded} id="history-filters" aria-label="Protokoll filtern" className={styles.filters} onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      navigate({ action: String(form.get('action')) || null, from: String(form.get('from')) || null, to: String(form.get('to')) || null, page: null });
    }}>
      <div><Label htmlFor="history-action">Protokollierte Aktion</Label>
        <select className={styles.control} name="action" id="history-action" defaultValue={action ?? ''}>
          <option value="">Alle Aktionen</option>
          {HISTORY_ACTIONS.map(value => <option key={value} value={value}>{AUDIT_ACTION_LABELS[value]}</option>)}
        </select>
      </div>
      <div><Label htmlFor="history-from">Protokolliert ab (UTC)</Label><Input type="date" lang="de" name="from" id="history-from" defaultValue={from ?? ''} max="9998-12-31" min="1900-01-01" /></div>
      <div><Label htmlFor="history-to">Protokolliert bis (UTC)</Label><Input type="date" lang="de" name="to" id="history-to" defaultValue={to ?? ''} max="9998-12-31" min="1900-01-01" /></div>
      <div className={styles.filterActions}>
        <Button type="submit">Filter anwenden</Button>
        <Button variant="ghost" type="button" onClick={() => navigate({ action: null, from: null, to: null, page: null })}>Filter zurücksetzen</Button>
      </div>
    </form>
    {detail.events.length ? <ol aria-label="Protokollierte Dokumentereignisse" className={styles.timeline}>
      {detail.events.map(event => <EventRow key={event.id} event={event} document={docs.get(event.documentId)} multiple={docs.size > 1} />)}
    </ol> : <div className={styles.empty}>
      <History size={22} aria-hidden="true" /><h3>Keine protokollierten Ereignisse für diese Auswahl</h3>
    </div>}
    <Pager pagination={detail.pagination} onPage={page => navigate({ page: String(page) })} />
    <p className={styles.note}>Der Verlauf kann Lücken enthalten.</p>
  </section>;
}

function Detail({ detail, navigate }: { detail: HistoryDetail; navigate: Navigate }) {
  return <div className={styles.detail}>
    <Documents detail={detail} />
    <div className={styles.columns}>
      <Payments detail={detail} />
      <Timeline detail={detail} navigate={navigate} />
    </div>
  </div>;
}

function DocumentList({ data, navigate }: { data: HistoryList; navigate: Navigate }) {
  return <section className={styles.panel} aria-labelledby="history-list-title">
    <h2 className={styles.heading} id="history-list-title">Dokument auswählen · {data.pagination.total}</h2>
    {data.documents.length ? <ul aria-label="Dokumente mit Historie">{data.documents.map(doc => <li key={doc.id}>
      <button type="button" className={styles.documentChoice} onClick={() => navigate({ invoiceId: String(doc.id), page: null })}>
        <span><strong>{doc.invoiceNumber || `Dokument #${doc.id}`}</strong>
          <span className={styles.meta}>{doc.type === 'CREDIT_NOTE' ? 'Gutschrift' : 'Rechnung'} · {day(doc.invoiceDate)} · {historyLifecycle(doc)}</span>
        </span>
        <Status document={doc} /><strong>{amount(doc)}</strong><ArrowRight size={17} aria-hidden="true" />
        <span className="sr-only">Historie ansehen</span>
      </button>
    </li>)}</ul> : <div className={styles.empty}><h3>Keine passenden Dokumente</h3><p>Suche oder Seite ändern.</p></div>}
    <Pager pagination={data.pagination} onPage={page => navigate({ page: String(page) })} />
  </section>;
}
export function InvoiceHistoryWorkspace() {
  const { data: session } = useSession();
  return <HistoryContent key={session?.user?.id ?? 'signed-out'} />;
}
function HistoryContent() {
  const router = useRouter(), pathname = usePathname(), params = useSearchParams();
  const query = params.toString(), selected = params.has('invoiceId');
  const { status } = useSession();
  const [data, setData] = useState<HistoryList | HistoryDetail | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [retry, setRetry] = useState(0);
  const [search, setSearch] = useState(params.get('search') ?? '');
  useEffect(() => {
    const refreshPayments = () => setRetry(value => value + 1);
    window.addEventListener(PAYMENT_DASHBOARD_REFRESH_EVENT, refreshPayments);
    return () => window.removeEventListener(PAYMENT_DASHBOARD_REFRESH_EVENT, refreshPayments);
  }, []);
  useEffect(() => setSearch(params.get('search') ?? ''), [params]);
  useEffect(() => {
    if (status !== 'authenticated') return;
    const controller = new AbortController();
    setLoading(true); setError(null); setData(null);
    fetch(`/api/change-history?${query}`, { signal: controller.signal, cache: 'no-store', headers: { 'X-Bivaro-Payment-Contract': '3' } }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Historie konnte nicht geladen werden.');
      if (!controller.signal.aborted) setData(body);
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Historie konnte nicht geladen werden.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, retry, status]);
  function navigate(values: Record<string, string | null>) {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(values)) { if (value === null) next.delete(key); else next.set(key, value); }
    router.push(`${pathname}${next.size ? `?${next}` : ''}`, { scroll: false });
  }
  return <div className={styles.workspace}>
    <PageHeader title="Rechnungshistorie" actions={<div className="flex flex-wrap items-center gap-2">{selected && <Button variant="ghost" onClick={() => navigate({ invoiceId: null, page: null, action: null, from: null, to: null })}><ArrowLeft className="size-4" aria-hidden="true" />Alle Dokumente</Button>}<Button variant="outline" size="icon" title="Aktualisieren" aria-label="Aktualisieren" disabled={loading} onClick={() => setRetry(value => value + 1)}><RefreshCw className="size-4" aria-hidden="true" /></Button></div>} />
    {!selected && <form role="search" aria-label="Rechnungen für die Historie suchen" className={styles.search} onSubmit={event => { event.preventDefault(); navigate({ search: search.trim() || null, page: null }); }}><div className="min-w-0 flex-1 space-y-2"><Label htmlFor="history-search">Rechnungs- oder Gutschriftnummer</Label><Input id="history-search" type="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} placeholder="Dokumentnummer suchen" /></div><Button variant="outline" type="submit">Suchen</Button>{params.has('search') && <Button variant="ghost" type="button" onClick={() => navigate({ search: null, page: null })}>Suche zurücksetzen</Button>}</form>}
    <div aria-live="polite" aria-busy={loading}>
      {loading ? <div role="status" className={styles.loading}><p className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Rechnungshistorie wird geladen…</p><div className={styles.skeletonRows} aria-hidden="true"><span /><span /><span /></div></div> : error ? <div role="alert" className={styles.error}><p>{error}</p><Button variant="outline" onClick={() => setRetry(value => value + 1)}>Erneut versuchen</Button><Button variant="ghost" onClick={() => router.push('/history')}>Zur Dokumentübersicht</Button></div> : data?.kind === 'list' ? <DocumentList data={data} navigate={navigate} /> : data?.kind === 'detail' ? <Detail detail={data} navigate={navigate} /> : null}
    </div>
  </div>;
}
