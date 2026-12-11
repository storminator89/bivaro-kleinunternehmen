'use client';

import { Button } from '@/components/ui/button';
import type { Income } from '@/types/dashboard';
import { Copy, Pencil, Trash2 } from 'lucide-react';
import { ManualRecordStatus, type ManualRecordOpener } from './manual-record-status';

type Props = { income: Income; compact?: boolean; isDeleting: boolean; onEdit: (income: Income) => void; onDuplicate: (income: Income) => void; onDelete: (id: number) => void; onManualRecord?: ManualRecordOpener };
export function IncomeRowActions({ income, isDeleting, onEdit, onDuplicate, onDelete, onManualRecord }: Props) {
  return <div className="flex flex-wrap items-center justify-between gap-x-1 xl:flex-nowrap xl:justify-end">
    <ManualRecordStatus kind="income" id={income.id} description={income.description} state={income.manualRecordState} onOpen={onManualRecord} />
    {income.manualRecordState !== 'FINALIZED' && <div className="flex items-center text-muted-foreground">
      <Button type="button" variant="ghost" size="icon" title="Bearbeiten" aria-label={`${income.description} bearbeiten`} onClick={() => onEdit(income)}><Pencil aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon" title="Duplizieren" aria-label={`${income.description} duplizieren`} onClick={() => onDuplicate(income)}><Copy aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon" title="Löschen" className="hover:text-destructive" aria-label={`${income.description} löschen`} disabled={isDeleting} onClick={() => onDelete(income.id)}><Trash2 aria-hidden="true" /></Button>
    </div>}
  </div>;
}
