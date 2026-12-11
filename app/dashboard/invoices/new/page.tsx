import type { Metadata } from "next";
import { InvoiceEditorPage } from "@/components/dashboard/editors/invoice-editor-page";

export const metadata: Metadata = {
  title: "Neue Rechnung | Bivaro",
};

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<{ draftId?: string | string[]; resume?: string | string[] }> }) {
  const { draftId, resume } = await searchParams;
  const parsedId = typeof draftId === 'string' ? Number(draftId) : NaN;
  const serviceDraftId = Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : undefined;
  return <InvoiceEditorPage draftId={serviceDraftId} resumeDraft={!serviceDraftId && resume === '1'} />;
}
