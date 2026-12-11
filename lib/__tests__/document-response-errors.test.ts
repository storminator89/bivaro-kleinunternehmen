import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findUnique = vi.hoisted(() => vi.fn());
vi.mock('@/lib/prisma', () => ({ prisma: { invoice: { findUnique }, expense: { findUnique } } }));
vi.mock('@/lib/get-user-id', () => ({
  requireUserId: async () => 'synthetic-owner',
  UnauthorizedError: class extends Error {},
  unauthorizedResponse: () => new Response(null, { status: 401 }),
}));

import { GET as downloadInvoice } from '@/app/api/invoices/download/route';
import { GET as viewInvoice } from '@/app/api/invoices/viewer/route';
import { GET as downloadReceipt } from '@/app/api/expenses/download/route';

beforeEach(() => { findUnique.mockReset(); });

describe.each([
  ['/api/invoices/download', downloadInvoice, 'Fehler beim Herunterladen der Rechnung'],
  ['/api/invoices/viewer', viewInvoice, 'Fehler beim Anzeigen der E-Rechnung'],
  ['/api/expenses/download', downloadReceipt, 'Fehler beim Laden des Belegs'],
] as const)('document route %s', (route, handler, message) => {
  it('rejects invalid IDs before the repository lookup', async () => {
    const response = await handler(new NextRequest(`http://localhost${route}?id=not-a-number`));
    expect(response.status).toBe(400);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('returns a generic server error when the repository fails', async () => {
    findUnique.mockRejectedValueOnce(new Error('unpublished database detail'));
    const response = await handler(new NextRequest(`http://localhost${route}?id=17`));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: message });
  });
});
