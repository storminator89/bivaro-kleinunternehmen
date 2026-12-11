/* Hallmark · genre: modern-minimal · macrostructure: Workbench · theme: Bivaro Ledger
 * tone: utilitarian · anchor hue: evergreen · enrichment: none
 * pre-emit critique: P5 H5 E4 S5 R5 V4 · contrast: pass (40–41)
 * honest: pass (46) · chrome: pass (47) · tokens: pass (48) · mobile: pass (34, 49–57)
 */
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { ServiceBillingDraftSeed } from "@/lib/service-billing";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { CreateInvoiceModal } from "@/components/dashboard/create-invoice-modal";
import type { InvoiceEditorDraftSnapshot } from "@/lib/invoice-editor-draft";
import { reviewSessionKey } from "@/components/purchases/incoming-review-history";

type Draft = { id: number; customerId: number | null; parsedData: ServiceBillingDraftSeed; draftToken: string };
export function InvoiceEditorPage({ draftId, resumeDraft }: { draftId?: number; resumeDraft: boolean }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  if (status !== 'authenticated') return null;
  const sessionKey = reviewSessionKey(session, status);
  const close = () => router.push("/dashboard?tab=invoices");
  return draftId ? (
    <ServiceDraftEditor key={`${sessionKey}:${draftId}`} draftId={draftId} onClose={close} />
  ) : (
    <OrdinaryInvoiceEditor
      key={`${sessionKey}:${resumeDraft}`}
      resumeDraft={resumeDraft}
      onResume={() => {
        if (new URLSearchParams(location.search).get('resume') === '1') location.reload();
        else router.push('/dashboard/invoices/new?resume=1');
      }}
      onClose={close}
    />
  );
}

function ServiceDraftEditor({ draftId, onClose }: { draftId: number; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    fetch(`/api/service-billing/drafts/${draftId}`, { cache: 'no-store' }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Entwurf konnte nicht geladen werden.'); return data;
    }).then(data => { if (active) setDraft(data); }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [draftId]);
  if (!draft) return <section className="mx-auto max-w-3xl p-6"><h1 className="text-2xl font-semibold">Serviceentwurf öffnen</h1><p className="my-4" role={error ? 'alert' : 'status'}>{error || 'Entwurf wird geladen …'}</p><Link href="/service-billing" className="underline">Zurück zu den Serviceplänen</Link></section>;
  return <CreateInvoiceModal fromDraft={draft} isOpen presentation="page" onClose={onClose} />;
}

function OrdinaryInvoiceEditor({ resumeDraft, onResume, onClose }: {
  resumeDraft: boolean;
  onResume: () => void;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<InvoiceEditorDraftSnapshot | null | undefined>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/invoice-editor-draft', { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Der Entwurf konnte nicht geladen werden.');
      const { draft } = await response.json() as { draft: InvoiceEditorDraftSnapshot | null };
      if (!controller.signal.aborted) setSnapshot(draft);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Der Entwurf konnte nicht geladen werden.');
    });
    return () => controller.abort();
  }, [attempt]);

  if (resumeDraft && !snapshot) return (
    <section className="mx-auto max-w-3xl rounded-xl border bg-card p-6">
      <h1 className="text-2xl font-semibold">Rechnungsentwurf</h1>
      <p className="my-4" role={error ? 'alert' : 'status'}>
        {error || (snapshot === undefined ? 'Entwurf wird geladen …' : 'Kein offener Rechnungsentwurf vorhanden.')}
      </p>
      <div className="flex flex-wrap gap-4">
        <Link href="/dashboard/invoices/new" className="underline">Neue Rechnung</Link>
        {error && <button type="button" className="underline" onClick={() => { setError(''); setAttempt(current => current + 1); }}>Erneut laden</button>}
      </div>
    </section>
  );

  return <CreateInvoiceModal
    isOpen
    presentation="page"
    onClose={onClose}
    ordinaryDraftControls={{ initial: resumeDraft ? snapshot ?? null : null, available: Boolean(snapshot), onResume }}
  />;
}
