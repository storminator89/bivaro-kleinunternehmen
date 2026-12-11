'use client';

import { useEffect, useState } from 'react';
import { Loader2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { IncomingDocument } from '@/lib/purchase-documents/types';
import { errorMessage, incomingResponseError } from './incoming-document-ui';
import styles from './document-workspace.module.css';

/** Authenticated bytes live only in a short-lived object URL, never local/session storage. */
export function IncomingPhotoPreview({ document }: { document: IncomingDocument }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setUrl(null); setError(null); setZoom(1);
    fetch(document.originalRef.downloadUrl, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw incomingResponseError(response.status, await response.json().catch(() => null));
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        if (blob.type !== document.originalRef.mediaType || blob.size !== document.originalRef.bytes) throw new Error('Die Fotoantwort stimmt nicht mit dem Original überein. Bitte erneut laden.');
        objectUrl = URL.createObjectURL(blob); setUrl(objectUrl);
      }).catch(caught => { if (!controller.signal.aborted) setError(errorMessage(caught)); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [document.originalRef.downloadUrl, document.originalRef.mediaType, document.originalRef.bytes, refresh]);
  const scale = `${zoom * 100}%`;
  return <section aria-label="Foto-Original Vorschau" className="mt-4">
    <div className="mb-2 flex items-center justify-end gap-1">
      <Button size="icon" variant="outline" aria-label="Foto verkleinern" disabled={!url || zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 0.5))}><ZoomOut className="size-4" aria-hidden="true" /></Button>
      <span className="w-12 text-center text-xs tabular-nums" aria-live="polite">{scale}</span>
      <Button size="icon" variant="outline" aria-label="Foto vergrößern" disabled={!url || zoom === 3} onClick={() => setZoom(value => Math.min(3, value + 0.5))}><ZoomIn className="size-4" aria-hidden="true" /></Button>
    </div>
    {error ? <div role="alert" className="space-y-2 text-sm"><p>{error}</p><Button variant="outline" onClick={() => setRefresh(value => value + 1)}><RotateCcw className="size-4" aria-hidden="true" />Vorschau erneut laden</Button></div> : !url ? <p role="status" className="flex items-center gap-2 py-8 text-sm"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Foto wird geladen…</p> : <div tabIndex={0} role="region" aria-label="Zoombare Fotoansicht. Mit Pfeiltasten verschieben." className={styles.photoPreviewViewport}>
      <div style={{ width: scale, height: scale }}>
        {/* Native image avoids an optimizer/public URL and preserves the authenticated source. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={`Unverändertes Foto-Original: ${document.originalRef.fileName}`} className={`block size-full object-contain ${zoom > 1 ? 'object-left-top' : ''}`} onError={() => setError('Das Foto kann nicht angezeigt werden. Original herunterladen oder Vorschau erneut laden.')} />
      </div>
    </div>}
    <p className="mt-2 text-xs text-muted-foreground">Weitere Seiten separat hinzufügen.</p>
  </section>;
}
