import { protectMutation, MAX_API_JSON_BODY_BYTES } from '@/lib/request-security';
import { NextResponse } from 'next/server';
import { auditCreate, auditUpdate, auditDelete } from '@/lib/audit-log';
import { prisma } from '@/lib/prisma';
import { calculateNextExecution, firstExecution, parseRecurringAmount, validateRecurringValues } from '@/lib/recurring-schedule';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';

// Hilfsfunktion: Berechnet das nächste Ausführungsdatum
// GET: Alle wiederkehrenden Ausgaben abrufen
export async function GET() {
  try {
    const userId = await requireUserId();
    
    const recurringExpenses = await prisma.recurringExpense.findMany({
      where: { userId },
      orderBy: { nextExecution: 'asc' },
    });
    
    return NextResponse.json(recurringExpenses);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return unauthorizedResponse();
    }
    console.error('Error fetching recurring expenses:', error);
    return NextResponse.json({ error: 'Fehler beim Laden der wiederkehrenden Ausgaben' }, { status: 500 });
  }
}

// POST: Neue wiederkehrende Ausgabe erstellen
async function postHandler(request: Request) {
  try {
    const userId = await requireUserId();
    const body = await request.json();
    
    const {
      description,
      amount,
      category,
      taxRelevant = true,
      taxDeductiblePercentage = 100,
      interval,
      dayOfMonth = 1,
      startDate,
      endDate,
    } = body;
    
    if (typeof description !== 'string' || !description.trim() || !amount || !interval) {
      return NextResponse.json({ error: 'Beschreibung, Betrag und Intervall sind erforderlich' }, { status: 400 });
    }
    
    const parsedAmount = parseRecurringAmount(amount);
    if (parsedAmount === null) return NextResponse.json({ error: 'Ungültiger Betrag' }, { status: 400 });
    const day = Number(dayOfMonth ?? 1);
    const validationError = validateRecurringValues({ amount: parsedAmount, interval, dayOfMonth: day, taxDeductiblePercentage, startDate, endDate, taxRelevant });
    if (validationError) return NextResponse.json({ error: validationError }, { status: 400 });

    const start = startDate ? new Date(startDate) : new Date();
    const nextExecution = firstExecution(interval.toUpperCase(), day, start);
    
    // NICHT zum nächsten Intervall springen - verpasste Ausführungen werden nachgeholt
    
    const recurringExpense = await prisma.recurringExpense.create({
      data: {
        description,
        amount: parsedAmount,
        category,
        taxRelevant,
        taxDeductiblePercentage: taxDeductiblePercentage == null ? 100 : Number(taxDeductiblePercentage),
        interval: interval.toUpperCase(),
        dayOfMonth: day,
        startDate: start,
        endDate: endDate ? new Date(endDate) : null,
        nextExecution,
        userId,
      },
    });
    
    await auditCreate(userId, 'RecurringExpense', recurringExpense);
    return NextResponse.json(recurringExpense);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return unauthorizedResponse();
    }
    console.error('Error creating recurring expense:', error);
    return NextResponse.json({ error: 'Fehler beim Erstellen der wiederkehrenden Ausgabe' }, { status: 500 });
  }
}

// PUT: Wiederkehrende Ausgabe aktualisieren
async function putHandler(request: Request) {
  try {
    const userId = await requireUserId();
    const body = await request.json();
    
    const {
      id,
      description,
      amount,
      category,
      taxRelevant,
      taxDeductiblePercentage,
      interval,
      dayOfMonth,
      startDate,
      endDate,
      isActive,
    } = body;
    
    if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      return NextResponse.json({ error: 'ID ist erforderlich' }, { status: 400 });
    }
    
    // Prüfen ob die wiederkehrende Ausgabe dem Benutzer gehört
    const existing = await prisma.recurringExpense.findFirst({
      where: { id: Number(id), userId },
    });
    
    if (!existing) {
      return NextResponse.json({ error: 'Wiederkehrende Ausgabe nicht gefunden' }, { status: 404 });
    }
    
    if (description !== undefined && (typeof description !== 'string' || !description.trim())) {
      return NextResponse.json({ error: 'Ungültige Beschreibung' }, { status: 400 });
    }
    const amountChanged = amount !== undefined && amount !== existing.amount && amount !== String(existing.amount);
    const parsedAmount = amountChanged ? parseRecurringAmount(amount) : existing.amount;
    if (parsedAmount === null) return NextResponse.json({ error: 'Ungültiger Betrag' }, { status: 400 });
    const nextDay = dayOfMonth === undefined ? existing.dayOfMonth : Number(dayOfMonth);
    const validationError = validateRecurringValues({ ...existing, ...body, amount: parsedAmount, dayOfMonth: nextDay });
    if (validationError) return NextResponse.json({ error: validationError }, { status: 400 });

    // Nächste Ausführung neu berechnen wenn Intervall oder Tag geändert wurde
    let nextExecution = existing.nextExecution;
    if ((interval !== undefined && interval.toUpperCase() !== existing.interval) ||
        nextDay !== existing.dayOfMonth || startDate !== undefined) {
      const nextInterval = interval?.toUpperCase() ?? existing.interval;
      nextExecution = existing.lastExecuted
        ? calculateNextExecution(nextInterval, nextDay, existing.lastExecuted)
        : firstExecution(nextInterval, nextDay, startDate ? new Date(startDate) : existing.startDate);
      const earliest = firstExecution(nextInterval, nextDay, startDate ? new Date(startDate) : existing.startDate);
      if (nextExecution < earliest) nextExecution = earliest;
    }

    const updated = await prisma.recurringExpense.update({
      where: { id: Number(id) },
      data: {
        ...(description && { description }),
        ...(amountChanged && { amount: parsedAmount }),
        ...(category !== undefined && { category }),
        ...(taxRelevant !== undefined && { taxRelevant }),
        ...(taxDeductiblePercentage !== undefined && { taxDeductiblePercentage: taxDeductiblePercentage == null ? 100 : Number(taxDeductiblePercentage) }),
        ...(interval && { interval: interval.toUpperCase() }),
        ...(dayOfMonth !== undefined && { dayOfMonth: nextDay }),
        ...(startDate && { startDate: new Date(startDate) }),
        ...(endDate !== undefined && { endDate: endDate ? new Date(endDate) : null }),
        ...(isActive !== undefined && { isActive }),
        nextExecution,
      },
    });
    
    await auditUpdate(userId, 'RecurringExpense', existing.id, existing, updated);
    return NextResponse.json(updated);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return unauthorizedResponse();
    }
    console.error('Error updating recurring expense:', error);
    return NextResponse.json({ error: 'Fehler beim Aktualisieren der wiederkehrenden Ausgabe' }, { status: 500 });
  }
}

// DELETE: Wiederkehrende Ausgabe löschen
async function deleteHandler(request: Request) {
  try {
    const userId = await requireUserId();
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    
    if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      return NextResponse.json({ error: 'ID ist erforderlich' }, { status: 400 });
    }
    
    // Prüfen ob die wiederkehrende Ausgabe dem Benutzer gehört
    const existing = await prisma.recurringExpense.findFirst({
      where: { id: Number(id), userId },
    });
    
    if (!existing) {
      return NextResponse.json({ error: 'Wiederkehrende Ausgabe nicht gefunden' }, { status: 404 });
    }
    
    if (await prisma.expense.findFirst({ where: { recurringExpenseId: Number(id), purchaseDocument: { isNot: null } }, select: { id: true } })) return NextResponse.json({ error: 'Wiederkehrende Vorlage enthält eine unveränderlich verknüpfte Eingangsquelle.', code: 'SOURCE_LINKED' }, { status: 409 });

    await prisma.recurringExpense.delete({
      where: { id: Number(id) },
    });
    
    await auditDelete(userId, 'RecurringExpense', existing);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return unauthorizedResponse();
    }
    console.error('Error deleting recurring expense:', error);
    return NextResponse.json({ error: 'Fehler beim Löschen der wiederkehrenden Ausgabe' }, { status: 500 });
  }
}

export const POST = protectMutation(postHandler, { maxBodyBytes: MAX_API_JSON_BODY_BYTES });
export const PUT = protectMutation(putHandler, { maxBodyBytes: MAX_API_JSON_BODY_BYTES });
export const DELETE = protectMutation(deleteHandler);
