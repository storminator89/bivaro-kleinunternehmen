'use client';

import { ChevronRight, History, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ManualFinancialRecordKind, ManualFinancialRecordState } from '@/lib/manual-financial-record-contract';
import styles from './manual-record.module.css';
import { manualRecordOpenerKey } from './manual-record-focus';

export type ManualRecordOpener = (kind: ManualFinancialRecordKind, id: number, opener: HTMLButtonElement) => void;
export const manualRecordStateLabel = (state?: ManualFinancialRecordState) => state === 'FINALIZED' ? 'Festgeschrieben' : state === 'RECORDED' ? 'Erfasst · bereits berücksichtigt' : state === 'LEGACY_UNREVIEWED' ? 'Altbestand · noch nicht geprüft' : 'Status frisch prüfen';
export function ManualRecordStatus({ kind, id, description, state, onOpen }: { kind: ManualFinancialRecordKind; id: number; description: string; state?: ManualFinancialRecordState; onOpen?: ManualRecordOpener }) {
  if (kind === 'income' && onOpen) {
    const Icon = state === 'FINALIZED' ? LockKeyhole : History;
    const label = state === 'FINALIZED' ? 'Festgeschrieben' : state === 'RECORDED' ? 'Erfasst' : state === 'LEGACY_UNREVIEWED' ? 'Ungeprüft' : 'Status prüfen';
    return (
      <Button
        data-manual-record-opener={manualRecordOpenerKey(kind, id)}
        type="button" variant="ghost" size="sm"
        className="text-xs font-medium text-muted-foreground"
        title={manualRecordStateLabel(state)}
        aria-label={`${description}: Status, Original und Verlauf`}
        onClick={event => onOpen(kind, id, event.currentTarget)}
      >
        <Icon aria-hidden="true" />{label}<ChevronRight aria-hidden="true" />
      </Button>
    );
  }
  return <div className={styles.rowStatus}>
    <span className={styles.status}>{manualRecordStateLabel(state)}</span>
    {onOpen && <Button data-manual-record-opener={manualRecordOpenerKey(kind, id)} type="button" variant="outline" size="sm" className="min-h-11 whitespace-normal" aria-label={`${description}: Status, Original und Verlauf`} onClick={event => onOpen(kind, id, event.currentTarget)}>{state === 'FINALIZED' ? 'Original, Verlauf / Betrag korrigieren' : 'Status / Festschreibung prüfen'}</Button>}
  </div>;
}
