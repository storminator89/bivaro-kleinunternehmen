import { protectMutation, MAX_API_JSON_BODY_BYTES } from '@/lib/request-security';
import { auditCreate, auditUpdate, auditDelete } from '@/lib/audit-log';
/**
 * API v1 - Recurring Expenses Endpoint
 * 
 * GET    /api/v1/recurring-expenses       - List all recurring expenses
 * POST   /api/v1/recurring-expenses       - Create recurring expense
 * PUT    /api/v1/recurring-expenses?id=   - Update recurring expense
 * DELETE /api/v1/recurring-expenses?id=   - Delete recurring expense
 */

import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { calculateNextExecution, firstExecution, parseRecurringAmount, validateRecurringValues } from '@/lib/recurring-schedule';
import {
  withApiAuth,
  apiSuccess,
  apiError,
  handleCors,
} from '@/lib/api-auth';

export async function OPTIONS(request: NextRequest) {
  return handleCors(request);
}

// Helper: Calculate next execution date
// GET /api/v1/recurring-expenses
export async function GET(request: NextRequest) {
  return withApiAuth(request, async ({ userId }) => {
    const url = new URL(request.url);
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1'));
    const pageSize = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '50')));
    const skip = (page - 1) * pageSize;

    // Filters
    const isActive = url.searchParams.get('isActive');
    const interval = url.searchParams.get('interval');
    const category = url.searchParams.get('category');

    const where: Prisma.RecurringExpenseWhereInput = { userId };

    if (isActive === 'true') where.isActive = true;
    if (isActive === 'false') where.isActive = false;
    if (interval) where.interval = interval.toUpperCase();
    if (category) where.category = category;

    const [expenses, total] = await Promise.all([
      prisma.recurringExpense.findMany({
        where,
        orderBy: { nextExecution: 'asc' },
        skip,
        take: pageSize,
        select: {
          id: true,
          description: true,
          amount: true,
          category: true,
          taxRelevant: true,
          taxDeductiblePercentage: true,
          interval: true,
          dayOfMonth: true,
          startDate: true,
          endDate: true,
          lastExecuted: true,
          nextExecution: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      prisma.recurringExpense.count({ where }),
    ]);

    const response = apiSuccess(expenses, {
      page,
      pageSize,
      total,
      hasMore: skip + expenses.length < total,
    });

    return response;
  }, { requiredScopes: ['read'] });
}

// POST /api/v1/recurring-expenses
async function postHandler(request: NextRequest) {
  return withApiAuth(request, async ({ userId }) => {
    let body;
    try {
      body = await request.json();
    } catch {
      return apiError('Invalid JSON body', 400, 'INVALID_JSON');
    }

    const {
      description,
      amount,
      category,
      taxRelevant,
      taxDeductiblePercentage,
      interval,
      dayOfMonth,
      startDate,
      endDate,
    } = body;

    // Validation
    if (!description || typeof description !== 'string' || description.trim().length === 0) {
      return apiError('Description is required', 400, 'VALIDATION_ERROR');
    }

    const parsedAmount = parseRecurringAmount(amount);
    if (parsedAmount === null) return apiError('Valid amount is required', 400, 'VALIDATION_ERROR');
    const day = Number(dayOfMonth ?? 1);
    const validationError = validateRecurringValues({ amount: parsedAmount, interval, dayOfMonth: day, taxDeductiblePercentage, startDate, endDate, taxRelevant });
    if (validationError) return apiError(validationError, 400, 'VALIDATION_ERROR');

    const start = startDate ? new Date(startDate) : new Date();
    const nextExecution = firstExecution(interval.toUpperCase(), day, start);

    const expense = await prisma.recurringExpense.create({
      data: {
        description: description.trim(),
        amount: parsedAmount,
        category: category?.trim() || null,
        taxRelevant: taxRelevant !== undefined ? Boolean(taxRelevant) : true,
        taxDeductiblePercentage: taxDeductiblePercentage == null ? 100 : Number(taxDeductiblePercentage),
        interval: interval.toUpperCase(),
        dayOfMonth: day,
        startDate: start,
        endDate: endDate ? new Date(endDate) : null,
        nextExecution,
        userId,
      },
    });
    await auditCreate(userId, 'RecurringExpense', expense);

    const response = apiSuccess(expense);
    response.headers.set('Location', `/api/v1/recurring-expenses?id=${expense.id}`);
    return new Response(response.body, {
      status: 201,
      headers: response.headers,
    });
  }, { requiredScopes: ['write'] });
}

// PUT /api/v1/recurring-expenses?id=<id>
async function putHandler(request: NextRequest) {
  return withApiAuth(request, async ({ userId }) => {
    const url = new URL(request.url);
    const id = url.searchParams.get('id');

    if (!id || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      return apiError('Recurring expense ID is required', 400, 'MISSING_ID');
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return apiError('Invalid JSON body', 400, 'INVALID_JSON');
    }

    const {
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

    // Check if expense exists and belongs to user
    const existing = await prisma.recurringExpense.findFirst({
      where: { id: parseInt(id), userId },
    });

    if (!existing) {
      return apiError('Recurring expense not found', 404, 'NOT_FOUND');
    }

    // Validation
    if (description !== undefined && (typeof description !== 'string' || description.trim().length === 0)) {
      return apiError('Description cannot be empty', 400, 'VALIDATION_ERROR');
    }

    const amountChanged = amount !== undefined && amount !== existing.amount && amount !== String(existing.amount);
    const parsedAmount = amountChanged ? parseRecurringAmount(amount) : existing.amount;
    if (parsedAmount === null) return apiError('Invalid amount', 400, 'VALIDATION_ERROR');
    const nextDay = dayOfMonth === undefined ? existing.dayOfMonth : Number(dayOfMonth);
    const validationError = validateRecurringValues({ ...existing, ...body, amount: parsedAmount, dayOfMonth: nextDay });
    if (validationError) return apiError(validationError, 400, 'VALIDATION_ERROR');

    // Recalculate next execution if interval or day changed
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

    const expense = await prisma.recurringExpense.update({
      where: { id: parseInt(id) },
      data: {
        ...(description !== undefined && { description: description.trim() }),
        ...(amountChanged && { amount: parsedAmount }),
        ...(category !== undefined && { category: category?.trim() || null }),
        ...(taxRelevant !== undefined && { taxRelevant: Boolean(taxRelevant) }),
        ...(taxDeductiblePercentage !== undefined && { taxDeductiblePercentage: taxDeductiblePercentage == null ? 100 : Number(taxDeductiblePercentage) }),
        ...(interval !== undefined && { interval: interval.toUpperCase() }),
        ...(dayOfMonth !== undefined && { dayOfMonth: nextDay }),
        ...(startDate !== undefined && { startDate: new Date(startDate) }),
        ...(endDate !== undefined && { endDate: endDate ? new Date(endDate) : null }),
        ...(isActive !== undefined && { isActive: Boolean(isActive) }),
        nextExecution,
      },
    });
    await auditUpdate(userId, 'RecurringExpense', existing.id, existing, expense);

    const response = apiSuccess(expense);
    return response;
  }, { requiredScopes: ['write'] });
}

// DELETE /api/v1/recurring-expenses?id=<id>
async function deleteHandler(request: NextRequest) {
  return withApiAuth(request, async ({ userId }) => {
    const url = new URL(request.url);
    const id = url.searchParams.get('id');

    if (!id || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      return apiError('Recurring expense ID is required', 400, 'MISSING_ID');
    }

    // Check if expense exists and belongs to user
    const existing = await prisma.recurringExpense.findFirst({
      where: { id: parseInt(id), userId },
    });

    if (!existing) {
      return apiError('Recurring expense not found', 404, 'NOT_FOUND');
    }

    if (await prisma.expense.findFirst({ where: { recurringExpenseId: Number(id), purchaseDocument: { isNot: null } }, select: { id: true } })) return apiError('Recurring template contains an immutable incoming source expense', 409, 'SOURCE_LINKED');

    await prisma.recurringExpense.delete({
      where: { id: parseInt(id) },
    });
    await auditDelete(userId, 'RecurringExpense', existing);

    const response = apiSuccess({ deleted: true, id: parseInt(id) });
    return response;
  }, { requiredScopes: ['delete'] });
}

export const POST = protectMutation(postHandler, { bearer: true, maxBodyBytes: MAX_API_JSON_BODY_BYTES });
export const PUT = protectMutation(putHandler, { bearer: true, maxBodyBytes: MAX_API_JSON_BODY_BYTES });
export const DELETE = protectMutation(deleteHandler, { bearer: true });
