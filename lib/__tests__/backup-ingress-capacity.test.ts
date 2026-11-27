import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { acquireBackupProcessingSlot } from '@/lib/backup-processing-limit';

const state = vi.hoisted(() => ({ authorized: true }));
vi.mock('@/lib/prisma', () => ({ prisma: new Proxy({}, { get() { throw new Error('No database in ingress tests'); } }) }));
vi.mock('@/lib/request-security', () => ({ protectMutation: (handler: unknown) => handler }));
vi.mock('@/lib/get-user-id', () => {
  class UnauthorizedError extends Error {}
  return { UnauthorizedError, requireUserId: async () => { if (!state.authorized) throw new UnauthorizedError(); return 'synthetic-backup-owner'; }, unauthorizedResponse: () => Response.json({}, { status: 401 }) };
});
vi.mock('@/lib/audit-log', () => ({ auditSecurityEvent: vi.fn(), auditBackup: vi.fn() }));
import { POST as jsonPreview } from '@/app/api/backup/preview/route';
import { POST as jsonRestore } from '@/app/api/backup/restore/route';
import { POST as zipPreview } from '@/app/api/backup/full/preview/route';
import { POST as zipRestore } from '@/app/api/backup/full/restore/route';

beforeEach(() => { state.authorized = true; });

describe('large backup ingress admission before any body buffering', () => {
  it.each([jsonPreview, jsonRestore, zipPreview, zipRestore])('rejects busy requests without reading their body and releases capacity after malformed input', async handler => {
    const release = acquireBackupProcessingSlot();
    const request = new NextRequest('http://localhost/api/backup', { method: 'POST', body: '{invalid', headers: { 'content-type': 'application/json' } });
    try {
      const response = await handler(request);
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBe('1');
      expect(request.bodyUsed).toBe(false);
    } finally { release(); }
    const malformed = new NextRequest('http://localhost/api/backup', { method: 'POST', body: '{invalid', headers: { 'content-type': 'application/json' } });
    expect((await handler(malformed)).status).not.toBe(429);
    expect(malformed.bodyUsed).toBe(true);
    const afterFailure = acquireBackupProcessingSlot();
    afterFailure();
  });

  it('keeps authentication before admission and consumption', async () => {
    state.authorized = false;
    const request = new NextRequest('http://localhost/api/backup', { method: 'POST', body: 'large input not consumed' });
    expect((await jsonRestore(request)).status).toBe(401);
    expect(request.bodyUsed).toBe(false);
    const release = acquireBackupProcessingSlot(); release();
  });

  it('does not let a repeated release free a newer active operation', () => {
    const first = acquireBackupProcessingSlot(); first();
    const second = acquireBackupProcessingSlot();
    first();
    expect(acquireBackupProcessingSlot).toThrow();
    second();
    const third = acquireBackupProcessingSlot(); third();
  });
});
