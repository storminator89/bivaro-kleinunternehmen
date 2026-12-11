import { NextResponse } from 'next/server';
import { requireUserId, UnauthorizedError, unauthorizedResponse } from '@/lib/get-user-id';
import { discardInvoiceEditorDraft, getInvoiceEditorDraft, InvoiceEditorDraftError, MAX_INVOICE_EDITOR_DRAFT_BYTES, saveInvoiceEditorDraft } from '@/lib/invoice-editor-draft';
import { protectMutation } from '@/lib/request-security';

const headers = { 'Cache-Control': 'private, no-store' };

function failure(error: unknown) {
  if (error instanceof UnauthorizedError) return unauthorizedResponse();
  if (error instanceof InvoiceEditorDraftError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers });
  if (error instanceof SyntaxError) return NextResponse.json({ error: 'Ungültiges JSON.' }, { status: 400, headers });
  // The payload contains customer data. Avoid logging errors that might include it.
  return NextResponse.json({ error: 'Der Entwurf konnte nicht verarbeitet werden.' }, { status: 500, headers });
}

export async function GET() {
  try {
    const userId = await requireUserId();
    return NextResponse.json({ draft: await getInvoiceEditorDraft(userId) }, { headers });
  } catch (error) { return failure(error); }
}

export const PUT = protectMutation(async (request: Request) => {
  try {
    const userId = await requireUserId();
    const draft = await saveInvoiceEditorDraft(userId, await request.json());
    return NextResponse.json({ draft }, { headers });
  } catch (error) { return failure(error); }
}, { maxBodyBytes: MAX_INVOICE_EDITOR_DRAFT_BYTES });

export const DELETE = protectMutation(async (request: Request) => {
  try {
    const userId = await requireUserId();
    await discardInvoiceEditorDraft(userId, await request.json());
    return new Response(null, { status: 204, headers });
  } catch (error) { return failure(error); }
}, { maxBodyBytes: 1024 });
