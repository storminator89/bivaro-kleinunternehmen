import { PAYMENT_ADJUSTMENT_REVIEW_RESPONSE, assertPositiveOnlySnapshot, PaymentAdjustmentConsumerError } from '@/lib/payment-journal/consumer-guard';
/**
 * CSV working paper for an Anlage-EÜR period.
 *
 * This endpoint intentionally does not claim ELSTER compatibility or perform
 * an authenticated submission. The supported year and mapping version are
 * explicit, and an unknown year is rejected instead of receiving today's
 * row numbers by accident.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getUserId } from '@/lib/get-user-id';
import { auditExport, AuditEntityType } from '@/lib/audit-log';
import {
    getEURLineForCategoryForYear,
    getDefaultIncomeLineForKleinunternehmer,
    getDefaultExpenseLineForYear,
    generateElsterCSV,
    getEURLineDefinition,
    getEURYearContract,
    getSupportedEURYears,
    isSupportedEURYear,
} from '@/lib/eur-line-mapping';
import { EURCorrectionDetail, EURLineValue, EURExportData, UnmappedCategory } from '@/types/eur-export';
import {
    calculateAccountingYear,
    calculateExpenseDeductionForYear,
    getBusinessDate,
    getIncomeAccountingDate,
    isIncludedIncome,
    isDateInCalendarYear,
    roundAccountingAmount,
} from '@/lib/accounting';

function parseYear(value: string | null): number | null {
    if (!value || !/^\d{4}$/.test(value)) return null;
    const year = Number(value);
    return Number.isSafeInteger(year) && year >= 1000 ? year : null;
}

export async function GET(request: NextRequest) {
    try {
        const userId = await getUserId();
        if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { searchParams } = new URL(request.url);
        const year = searchParams.getAll('year').length === 1 ? parseYear(searchParams.get('year')) : null;
        const format = searchParams.get('format') || 'csv';
        if (year === null) {
            return NextResponse.json({ error: 'Bitte ein gültiges vierstelliges Veranlagungsjahr angeben.' }, { status: 400 });
        }
        if (!isSupportedEURYear(year)) {
            return NextResponse.json({
                error: `Für ${year} ist keine amtlich belegte EÜR-Zuordnung hinterlegt.`,
                supportedYears: getSupportedEURYears(),
                alternativeExport: {
                    href: `/handoff?year=${year}`,
                    previewUrl: `/api/accountant-export?year=${year}&preview=1`,
                    description: 'Begrenztes Rohdaten-/Kanzleipaket für dieses Kalenderjahr ohne amtliche EÜR-Zeilenzuordnung; Vorschau und Warnungen vor Download prüfen.',
                },
            }, { status: 400 });
        }
        if (format !== 'json' && format !== 'csv') {
            return NextResponse.json({ error: 'Format muss json oder csv sein.' }, { status: 400 });
        }

        const yearContract = getEURYearContract(year);

        // Read all inputs from one database snapshot so the control totals,
        // line rows and metadata cannot describe different moments in time.
        const [incomes, expenses, settings, standardInvoiceIds] = await prisma.$transaction(async (tx) => {
            await assertPositiveOnlySnapshot(tx, userId);
            const [incomes, expenses, settings] = await Promise.all([
            tx.income.findMany({
                where: { userId },
                select: {
                    id: true,
                    invoiceId: true,
                    amount: true,
                    date: true,
                    taxRelevant: true,
                    invoice: { select: { status: true, paidAt: true } },
                    paymentJournalEvent: { select: { id: true, amountCents: true, paidAt: true, dateCertainty: true, source: true } },
                },
            }),
            tx.expense.findMany({
                where: { userId },
                select: {
                    id: true,
                    description: true,
                    amount: true,
                    date: true,
                    category: true,
                    taxRelevant: true,
                    taxDeductiblePercentage: true,
                    depreciationYears: true,
                },
            }),
            tx.settings.findUnique({ where: { userId } }),
        ]);
            // Inspect only explicit indicators in SQLite. Avoid loading every original XML into the export.
            const hasInvoiceIncomeInYear = incomes.some(income => income.invoiceId != null &&
                isIncludedIncome(income) && isDateInCalendarYear(getIncomeAccountingDate(income), year));
            const standardInvoices = hasInvoiceIncomeInYear ? await tx.$queryRaw<{ id: number }[]>`
                SELECT invoice.id FROM "Invoice" invoice
                WHERE invoice."userId" = ${userId}
                  AND EXISTS (
                      SELECT 1 FROM "Income" income
                      WHERE income."invoiceId" = invoice.id AND income."userId" = ${userId} AND income."taxRelevant" = 1
                  )
                  AND CASE WHEN json_valid(invoice."parsedData") THEN (
                      lower(json_extract(invoice."parsedData", '$.taxMode')) = 'standard'
                      OR abs(CAST(json_extract(invoice."parsedData", '$.taxAmount') AS REAL)) > 0
                      OR EXISTS (
                          SELECT 1 FROM json_each(invoice."parsedData", '$.lineItems') item
                          WHERE CASE WHEN item.type = 'object' THEN CAST(json_extract(item.value, '$.taxRate') AS REAL) > 0 ELSE 0 END
                      )
                      OR EXISTS (
                          SELECT 1 FROM json_each(invoice."parsedData", '$.items') item
                          WHERE CASE WHEN item.type = 'object' THEN CAST(json_extract(item.value, '$.taxRate') AS REAL) > 0 ELSE 0 END
                      )
                  ) ELSE 0 END
            ` : [];
            return [incomes, expenses, settings, new Set(standardInvoices.map(invoice => invoice.id))] as const;
        });

        const lineAmounts = new Map<number, number>();
        const unmappedCategories = new Map<string, { amount: number; count: number }>();
        const corrections: EURCorrectionDetail[] = [];
        const warnings: string[] = [];
        const includedIncomes = incomes.filter((income) =>
            isIncludedIncome(income) && isDateInCalendarYear(getIncomeAccountingDate(income), year),
        );
        if (includedIncomes.some(income => income.invoiceId != null && standardInvoiceIds.has(income.invoiceId))) {
            return NextResponse.json({
                error: 'Das Jahr enthält vereinnahmte Rechnungen mit Umsatzsteuer oder Regelbesteuerung. Die EÜR-Übertragungshilfe für Kleinunternehmer kann sie nicht zuordnen. Bitte das Kanzleipaket verwenden.',
                code: 'EUR_VAT_INCOME_UNSUPPORTED',
                alternativeExport: { href: `/handoff?year=${year}`, previewUrl: `/api/accountant-export?year=${year}&preview=1` },
            }, { status: 409 });
        }
        const includedExpenses = expenses
            .map((expense) => ({ expense, amount: calculateExpenseDeductionForYear(expense, year) }))
            .filter(({ amount }) => amount !== 0);

        const addLineAmount = (lineNumber: number, amount: number) => {
            lineAmounts.set(lineNumber, (lineAmounts.get(lineNumber) || 0) + amount);
        };

        const incomeLine = getDefaultIncomeLineForKleinunternehmer(year);
        for (const income of includedIncomes) addLineAmount(incomeLine, income.amount);

        for (const { expense, amount } of includedExpenses) {
            const category = expense.category || 'Sonstiges';
            let lineNumber = getEURLineForCategoryForYear(category, year);
            const mappedDefinition = lineNumber === null ? undefined : getEURLineDefinition(lineNumber, year);
            if (mappedDefinition?.type !== 'expense') lineNumber = null;
            if ((expense.depreciationYears ?? 0) > 0 && amount !== 0) {
                // The current data model does not distinguish land,
                // intangible and movable assets. The year-specific movable row is a
                // provisional working-paper row requiring review.
                lineNumber = yearContract.roles.movableDepreciation;
                warnings.push(`AfA-Buchung ${expense.id} wurde mangels Anlageart vorläufig Zeile ${yearContract.roles.movableDepreciation} (bewegliche Wirtschaftsgüter) zugeordnet; bitte Anlageverzeichnis prüfen.`);
            }

            if (lineNumber === null) {
                const existing = unmappedCategories.get(category) || { amount: 0, count: 0 };
                unmappedCategories.set(category, {
                    amount: existing.amount + amount,
                    count: existing.count + 1,
                });
                lineNumber = getDefaultExpenseLineForYear(year);
            }
            addLineAmount(lineNumber, amount);

            if (amount < 0) {
                corrections.push({
                    expenseId: expense.id,
                    date: getBusinessDate(expense.date),
                    description: expense.description,
                    category,
                    amount: roundAccountingAmount(amount),
                    lineNumber,
                    originalExpenseId: null,
                    correctionReason: 'Negativer Ausgabenbeleg/Korrektur; Vorzeichen übernommen, Ursprungsbeleg nicht dauerhaft verknüpft',
                });
            }
        }

        const eurLines: EURLineValue[] = [];
        for (const [lineNumber, amount] of lineAmounts) {
            const lineDef = getEURLineDefinition(lineNumber, year);
            if (lineDef && amount !== 0) {
                eurLines.push({ lineNumber, name: lineDef.name, amount: roundAccountingAmount(amount), type: lineDef.type });
            }
        }
        eurLines.sort((a, b) => a.lineNumber - b.lineNumber);

        // This is the same pure aggregation used by simulation consumers. It
        // intentionally includes signed corrections and uses UTC year fields.
        const summary = calculateAccountingYear(year, incomes, expenses);
        const totalIncome = roundAccountingAmount(summary.totalIncome);
        const totalExpense = roundAccountingAmount(summary.totalExpense);
        const profit = roundAccountingAmount(totalIncome - totalExpense);
        const lineIncomeTotal = roundAccountingAmount(eurLines.filter((line) => line.type === 'income').reduce((sum, line) => sum + line.amount, 0));
        const lineExpenseTotal = roundAccountingAmount(eurLines.filter((line) => line.type === 'expense').reduce((sum, line) => sum + line.amount, 0));
        if (lineIncomeTotal !== totalIncome || lineExpenseTotal !== totalExpense) {
            warnings.push(`Kontrollsummenabweichung: Zeilen Einnahmen ${lineIncomeTotal.toFixed(2)} / ${totalIncome.toFixed(2)}, Ausgaben ${lineExpenseTotal.toFixed(2)} / ${totalExpense.toFixed(2)}. Export vor Übertragung prüfen.`);
        }
        const resultLine = getEURLineDefinition(yearContract.roles.intermediateResult, year);
        eurLines.push({
            lineNumber: yearContract.roles.intermediateResult,
            name: resultLine?.name || 'Berechneter Überschuss (Übertrag)',
            amount: profit,
            type: 'result',
        });

        const unmappedCategoriesArray: UnmappedCategory[] = Array.from(unmappedCategories.entries()).map(([category, data]) => ({
            category,
            amount: roundAccountingAmount(data.amount),
            count: data.count,
        }));
        if (unmappedCategoriesArray.length > 0) {
            warnings.push(`${unmappedCategoriesArray.length} Kategorie(n) ohne belastbare Zuordnung; vor Übertragung bitte prüfen (vorläufig Zeile ${yearContract.roles.fallbackExpense}).`);
        }
        if (corrections.length > 0) {
            warnings.push(`${corrections.length} negative Korrektur(en) wurden mit Originalvorzeichen übernommen; Erstattungsgrund und Ursprungsbeleg prüfen.`);
        }
        warnings.push(yearContract.resultCaveat);

        const mappingVersion = yearContract.mappingVersion;
        const exportData: EURExportData = {
            year,
            mappingVersion,
            exportKind: 'csv-working-paper',
            companyName: settings?.companyName || undefined,
            taxNumber: settings?.taxNumber || undefined,
            lines: eurLines,
            totalIncome,
            totalExpense,
            profit,
            generatedAt: new Date().toISOString(),
            controlTotals: {
                incomeCount: includedIncomes.length,
                expenseCount: includedExpenses.length,
                correctionCount: corrections.length,
                incomeAmount: totalIncome,
                expenseAmount: totalExpense,
                profit,
            },
            corrections,
            sourceReferences: yearContract.sourceReferences,
            sourceVersion: yearContract.sourceVersion,
            sourceSha256: yearContract.sourceSha256,
            checkedScope: yearContract.checkedScope,
        };

        await auditExport(userId, 'EURExport' as AuditEntityType, {
            year, format, mappingVersion, totalIncome, totalExpense, profit,
            lineCount: eurLines.length,
            correctionCount: corrections.length,
            unmappedCategories: unmappedCategoriesArray.length,
        });

        if (format === 'json') return NextResponse.json({ data: exportData, unmappedCategories: unmappedCategoriesArray, warnings });

        const csvContent = generateElsterCSV(eurLines, year, settings?.companyName || undefined, settings?.taxNumber || undefined, {
            mappingVersion,
            sourceVersion: yearContract.sourceVersion,
            sourceSha256: yearContract.sourceSha256,
            checkedScope: yearContract.checkedScope,
            sourceReferences: yearContract.sourceReferences,
            corrections,
            warnings,
        });
        return new NextResponse(csvContent, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="Anlage-EUER-Uebertragungshilfe-${year}.csv"`,
            },
        });
    } catch (error) {
        if (error instanceof PaymentAdjustmentConsumerError) return NextResponse.json(PAYMENT_ADJUSTMENT_REVIEW_RESPONSE, { status: 409 });
        console.error('Error exporting EÜR:', error);
        return NextResponse.json({ error: 'Fehler beim Export der EÜR' }, { status: 500 });
    }
}
