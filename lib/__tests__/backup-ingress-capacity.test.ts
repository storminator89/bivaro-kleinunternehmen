import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import JSZip from 'jszip';
import { acquireBackupProcessingSlot } from '@/lib/backup-processing-limit';

const state = vi.hoisted(() => ({ authorized: true, internalFailure: false }));
vi.mock('@/lib/prisma', () => ({ prisma: new Proxy({}, { get() { throw new Error('No database in ingress tests'); } }) }));
vi.mock('@/lib/request-security', () => ({ protectMutation: (handler: unknown) => handler }));
vi.mock('@/lib/get-user-id', () => {
  class UnauthorizedError extends Error {}
  return { UnauthorizedError, requireUserId: async () => { if (!state.authorized) throw new UnauthorizedError(); return 'synthetic-backup-owner'; }, unauthorizedResponse: () => Response.json({}, { status: 401 }) };
});
vi.mock('@/lib/audit-log', () => ({ auditSecurityEvent: vi.fn(), auditBackup: vi.fn() }));
vi.mock('@/lib/backup-restore', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/backup-restore')>();
  return {
    ...actual,
    restoreBackupData: async (...args: Parameters<typeof actual.restoreBackupData>) => {
      if (state.internalFailure) throw new Error('unpublished database detail');
      return actual.restoreBackupData(...args);
    },
  };
});
import { POST as jsonPreview } from '@/app/api/backup/preview/route';
import { POST as jsonRestore } from '@/app/api/backup/restore/route';
import { POST as zipPreview } from '@/app/api/backup/full/preview/route';
import { POST as zipRestore } from '@/app/api/backup/full/restore/route';
import { GET as jsonExport } from '@/app/api/backup/route';
import { GET as zipExport } from '@/app/api/backup/full/route';

beforeEach(() => { state.authorized = true; state.internalFailure = false; });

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

  it('keeps the active reservation across route module reloads', async () => {
    const release = acquireBackupProcessingSlot();
    try {
      vi.resetModules();
      const separateBundle = await import('@/lib/backup-processing-limit');
      expect(separateBundle.acquireBackupProcessingSlot).not.toBe(acquireBackupProcessingSlot);
      expect(separateBundle.acquireBackupProcessingSlot).toThrow();
    } finally { release(); }
  });
});

it('keeps internal failures out of both restore responses', async () => {
  state.internalFailure = true;
  const zip = new JSZip();
  zip.file('backup.json', JSON.stringify({ type: 'full', data: {} }));
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const form = new FormData();
  form.append('file', new File([bytes], 'synthetic.zip'));
  const responses = [
    await jsonRestore(new NextRequest('http://localhost/api/backup/restore', { method: 'POST', body: '{}' })),
    await zipRestore(new NextRequest('http://localhost/api/backup/full/restore', { method: 'POST', body: form })),
  ];
  for (const response of responses) {
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Wiederherstellung fehlgeschlagen' });
  }
});

describe('backup exports share processing capacity', () => {
  it.each([jsonExport, zipExport])('rejects a busy export before loading the snapshot', async handler => {
    const release = acquireBackupProcessingSlot();
    try {
      const response = await handler();
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBe('1');
      expect(await response.json()).toMatchObject({ code: 'PROCESSING_BUSY' });

      state.authorized = false;
      expect((await handler()).status).toBe(401);
    } finally { release(); }
  });
});
