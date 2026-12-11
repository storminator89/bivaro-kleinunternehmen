"use client";

import { PageHeader } from "@/components/page-header";
import { copyAdminText } from "@/components/settings/copy-admin-text";

import styles from "@/components/settings/admin-workspace.module.css";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Plus,
  Trash2,
  Copy,
  Check,
  AlertTriangle,
  Eye,
  EyeOff,
  Clock,
  Activity,
  ArrowLeft,
  BookOpen,
  Globe,
  ChevronDown,
  X,
} from "lucide-react";
import Link from "next/link";
import { keyExpired as isExpired } from "@/lib/api-key-permissions";

type ApiKey = {
  id: number;
  name: string;
  keyPrefix: string;
  scopes: string[];
  isActive: boolean;
  invalidPermissions?: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
};

type ApiKeyListRead =
  | { status: 'pending' }
  | { status: 'error' }
  | { status: 'success'; keys: ApiKey[] };

function isApiKeyList(value: unknown): value is ApiKey[] {
  const nullableDate = (date: unknown) => date === null || (typeof date === 'string' && Number.isFinite(Date.parse(date)));
  return Array.isArray(value) && value.every(key => key !== null && typeof key === 'object'
    && Number.isSafeInteger(key.id) && key.id > 0
    && typeof key.name === 'string' && typeof key.keyPrefix === 'string'
    && Array.isArray(key.scopes) && key.scopes.every((scope: unknown) => typeof scope === 'string')
    && typeof key.isActive === 'boolean' && nullableDate(key.expiresAt) && nullableDate(key.lastUsedAt)
    && typeof key.createdAt === 'string' && Number.isFinite(Date.parse(key.createdAt)));
}

type NewApiKey = {
  id: number;
  name: string;
  key: string;
  keyPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
  warning: string;
};

export default function ApiKeysPage() {
  const [apiKeyListRead, setApiKeyListRead] = useState<ApiKeyListRead>({ status: 'pending' });
  const apiKeys = apiKeyListRead.status === 'success' ? apiKeyListRead.keys : [];
  const apiKeyReadId = useRef(0);
  const apiKeyReadController = useRef<AbortController | null>(null);
  const isMounted = useRef(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newKeyResult, setNewKeyResult] = useState<NewApiKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [showKey, setShowKey] = useState(false);

  // Form states
  const [keyName, setKeyName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<string[]>(["read", "write"]);
  const [expiresInDays, setExpiresInDays] = useState<string>("");
  const [isCreating, setIsCreating] = useState(false);

  // CORS states
  const [corsOrigins, setCorsOrigins] = useState<string[]>([]);
  const [defaultOrigins, setDefaultOrigins] = useState<string[]>([]);
  const [newOrigin, setNewOrigin] = useState("");
  const [corsLoading, setCorsLoading] = useState(true);
  const [corsError, setCorsError] = useState<string | null>(null);
  const [addingOrigin, setAddingOrigin] = useState(false);

  const fetchApiKeys = useCallback(async () => {
    if (!isMounted.current) return;
    const readId = ++apiKeyReadId.current;
    apiKeyReadController.current?.abort();
    const controller = new AbortController();
    apiKeyReadController.current = controller;
    // A refresh invalidates the prior list, including its counts and actions.
    setApiKeyListRead({ status: 'pending' });
    try {
      const res = await fetch("/api/api-keys", { signal: controller.signal });
      if (!res.ok) throw new Error('API key list unavailable');
      const data: unknown = await res.json();
      if (!isApiKeyList(data)) throw new Error('Invalid API key list');
      if (isMounted.current && readId === apiKeyReadId.current && !controller.signal.aborted) {
        setApiKeyListRead({ status: 'success', keys: data });
      }
    } catch {
      if (isMounted.current && readId === apiKeyReadId.current && !controller.signal.aborted) {
        setApiKeyListRead({ status: 'error' });
      }
    } finally {
      if (readId === apiKeyReadId.current) apiKeyReadController.current = null;
    }
  }, []);

  const fetchCorsSettings = async () => {
    setCorsLoading(true);
    setCorsError(null);
    try {
      const res = await fetch("/api/cors-settings");
      if (res.ok) {
        const data = await res.json();
        setCorsOrigins(data.origins || []);
        setDefaultOrigins(data.defaultOrigins || []);
      }
    } catch (error) {
      console.error("Failed to fetch CORS settings:", error);
      setCorsError("Fehler beim Laden der CORS-Einstellungen");
    } finally {
      setCorsLoading(false);
    }
  };

  useEffect(() => {
    isMounted.current = true;
    fetchApiKeys();
    fetchCorsSettings();
    return () => {
      isMounted.current = false;
      apiKeyReadController.current?.abort();
    };
  }, [fetchApiKeys]);

  const handleCreateKey = async () => {
    if (!keyName.trim()) return;

    setIsCreating(true);
    try {
      const res = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: keyName,
          scopes: selectedScopes,
          expiresInDays: expiresInDays ? parseInt(expiresInDays) : null,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setNewKeyResult(data);
        setIsCreateModalOpen(false);
        fetchApiKeys();
        // Reset form
        setKeyName("");
        setSelectedScopes(["read", "write"]);
        setExpiresInDays("");
      } else {
        const error = await res.json();
        alert(error.error || "Fehler beim Erstellen des API-Keys");
      }
    } catch (error) {
      console.error("Error creating API key:", error);
      alert("Fehler beim Erstellen des API-Keys");
    } finally {
      setIsCreating(false);
    }
  };

  const handleDeleteKey = async (id: number) => {
    if (!confirm("API-Schlüssel endgültig widerrufen?")) {
      return;
    }

    try {
      const res = await fetch(`/api/api-keys?id=${id}`, { method: "DELETE" });
      if (res.ok) {
        fetchApiKeys();
      } else {
        const error = await res.json();
        alert(error.error || "Fehler beim Löschen des API-Keys");
      }
    } catch (error) {
      console.error("Error deleting API key:", error);
      alert("Fehler beim Löschen des API-Keys");
    }
  };

  const handleToggleActive = async (key: ApiKey) => {
    try {
      const res = await fetch("/api/api-keys", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: key.id, isActive: !key.isActive }),
      });

      if (res.ok) {
        fetchApiKeys();
      }
    } catch (error) {
      console.error("Error toggling API key:", error);
    }
  };

  const copyToClipboard = async (text: string) => {
    setCopyError("");
    try {
      await copyAdminText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError("Kopieren nicht möglich. Markieren und kopieren Sie den Schlüssel manuell.");
    }
  };

  const toggleScope = (scope: string) => {
    if (selectedScopes.includes(scope)) {
      setSelectedScopes(selectedScopes.filter(s => s !== scope));
    } else {
      setSelectedScopes([...selectedScopes, scope]);
    }
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "-";
    return new Date(dateStr).toLocaleDateString("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // CORS Handlers
  const handleAddOrigin = async () => {
    if (!newOrigin.trim()) return;

    setAddingOrigin(true);
    setCorsError(null);
    try {
      const res = await fetch("/api/cors-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ origin: newOrigin.trim() }),
      });

      const data = await res.json();
      if (res.ok) {
        setCorsOrigins(data.origins);
        setNewOrigin("");
      } else {
        setCorsError(data.error || "Fehler beim Hinzufügen");
      }
    } catch (error) {
      console.error("Error adding origin:", error);
      setCorsError("Fehler beim Hinzufügen der Origin");
    } finally {
      setAddingOrigin(false);
    }
  };

  const handleRemoveOrigin = async (origin: string) => {
    setCorsError(null);
    try {
      const res = await fetch(`/api/cors-settings?origin=${encodeURIComponent(origin)}`, {
        method: "DELETE",
      });

      const data = await res.json();
      if (res.ok) {
        setCorsOrigins(data.origins);
      } else {
        setCorsError(data.error || "Fehler beim Entfernen");
      }
    } catch (error) {
      console.error("Error removing origin:", error);
      setCorsError("Fehler beim Entfernen der Origin");
    }
  };

  return (
    <div className={styles.workspace}>
      <div className={styles.page}>
        {/* Back Link */}
        <Link
          href="/settings" aria-label="Zurück zu Einstellungen"
          className={styles.back}
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          Einstellungen
        </Link>

        <PageHeader title="API-Schlüssel" actions={<>
<div className={styles.headerActions}>
            <Button variant="outline" asChild>
              <Link href="/settings/api-keys/docs">
                <BookOpen className="h-4 w-4 mr-2" />
                API-Dokumentation
              </Link>
            </Button>
            <Button onClick={() => setIsCreateModalOpen(true)} disabled={apiKeyListRead.status !== 'success'} aria-label="Neuen API-Key erstellen">
              <Plus className="h-4 w-4 mr-2" />
              Schlüssel erstellen
            </Button>
          </div>
</>} />



        {/* API Keys Table */}
        <Card className={styles.surface}>
          <CardHeader>
            <CardTitle>Schlüssel <span className="ml-2 text-sm font-normal text-muted-foreground" aria-live="polite">{apiKeyListRead.status === 'success'
              ? `${apiKeys.length}/10 · ${apiKeys.filter(key => key.isActive && !key.invalidPermissions && !isExpired(key.expiresAt)).length} aktiv`
              : 'Anzahl und Status unbekannt'}</span></CardTitle>
            {apiKeyListRead.status === 'success' && (
              <Button variant="outline" onClick={fetchApiKeys}>Schlüsselliste aktualisieren</Button>
            )}
          </CardHeader>
          <CardContent role="region" aria-label="API-Schlüsselliste" aria-busy={apiKeyListRead.status === 'pending'}>
            {apiKeyListRead.status === 'pending' ? (
              <div role="status" className="text-center py-8 text-muted-foreground">API-Schlüssel werden geladen…</div>
            ) : apiKeyListRead.status === 'error' ? (
              <div className="space-y-3 py-5">
                <p role="alert">Die API-Schlüssel konnten nicht geladen werden. Anzahl und Status sind nicht bestätigt.</p>
                <Button variant="outline" onClick={fetchApiKeys}>Erneut versuchen</Button>
              </div>
            ) : apiKeys.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <h3 className="text-sm text-muted-foreground">Noch keine Schlüssel</h3>
                <Button onClick={() => setIsCreateModalOpen(true)} aria-label="API-Key erstellen">
                  <Plus className="h-4 w-4 mr-2" />
                  Erstellen
                </Button>
              </div>
            ) : (
              <Table className={styles.recordTable}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Key</TableHead>
                    <TableHead>Berechtigungen</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Zuletzt verwendet</TableHead>
                    <TableHead>Läuft ab</TableHead>
                    <TableHead className="text-right">Aktionen</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {apiKeys.map((key) => (
                    <TableRow key={key.id} className={!key.isActive || isExpired(key.expiresAt) ? "opacity-60" : ""}>
                      <TableCell data-label="Name" className="font-medium">{key.name}</TableCell>
                      <TableCell data-label="Key">
                        <code className="text-xs bg-muted px-2 py-1 rounded">{key.keyPrefix}</code>
                      </TableCell>
                      <TableCell data-label="Berechtigungen">
                        <div className="flex gap-1 flex-wrap">
                          {key.scopes.map((scope) => (
                            <span
                              key={scope}
                              className={`text-xs px-2 py-0.5 rounded-full ${
                                scope === 'delete'
                                  ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                                  : scope === 'write'
                                  ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'
                                  : 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                              }`}
                            >
                              {scope}
                            </span>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell data-label="Status">
                        {key.invalidPermissions ? (
                          <span className="text-xs text-destructive">Ungültige Rechte</span>
                        ) : isExpired(key.expiresAt) ? (
                          <span className="inline-flex items-center gap-1 text-xs text-red-600">
                            <Clock className="h-3 w-3" />
                            Abgelaufen
                          </span>
                        ) : key.isActive ? (
                          <span className="inline-flex items-center gap-1 text-xs text-green-600">
                            <Activity className="h-3 w-3" />
                            Aktiv
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                            Deaktiviert
                          </span>
                        )}
                      </TableCell>
                      <TableCell data-label="Zuletzt verwendet" className="text-sm text-muted-foreground">
                        {formatDate(key.lastUsedAt)}
                      </TableCell>
                      <TableCell data-label="Läuft ab" className="text-sm text-muted-foreground">
                        {key.expiresAt ? formatDate(key.expiresAt) : "Nie"}
                      </TableCell>
                      <TableCell data-label="Aktionen" className="text-right">
                        <div className="flex justify-end gap-1">
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-11 w-11"
                                  aria-label={`${key.name} ${key.isActive ? "deaktivieren" : "aktivieren"}`}
                                  disabled={!key.isActive && (key.invalidPermissions || isExpired(key.expiresAt))}
                                  onClick={() => handleToggleActive(key)}
                                >
                                  {key.isActive ? (
                                    <EyeOff className="h-4 w-4" />
                                  ) : (
                                    <Eye className="h-4 w-4" />
                                  )}
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>
                                {key.isActive ? "Deaktivieren" : "Aktivieren"}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>

                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-11 w-11 text-destructive hover:text-destructive"
                                  aria-label={`${key.name} löschen`}
                                  onClick={() => handleDeleteKey(key.id)}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Widerrufen</TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* CORS Settings Card */}
        <Card className={`${styles.surface} mt-6`}>
          <details className="group">
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold"><Globe className="h-5 w-5" aria-hidden="true" />CORS-Einstellungen<ChevronDown className="ml-auto h-4 w-4 shrink-0 group-open:rotate-180" aria-hidden="true" /></summary>
          <CardContent className="px-0 pb-0 pt-3">

            {corsLoading ? (
              <div className="text-center py-4 text-muted-foreground">Laden...</div>
            ) : (
              <div className="space-y-4">
                {/* Default Origins */}
                <div>
                  <Label className="text-sm text-muted-foreground mb-2 block">
                    Standard-Origins (immer erlaubt)
                  </Label>
                  <div className="flex flex-wrap gap-2">
                    {defaultOrigins.map((origin) => (
                      <span
                        key={origin}
                        className="inline-flex max-w-full break-all items-center gap-1 px-3 py-1 bg-muted text-muted-foreground text-sm rounded-full"
                      >
                        <Globe className="h-3 w-3" />
                        {origin}
                      </span>
                    ))}
                  </div>
                </div>

                {/* User Origins */}
                <div>
                  <Label className="text-sm mb-2 block">
                    Ihre erlaubten Origins ({corsOrigins.length}/20)
                  </Label>

                  {corsOrigins.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-2">
                      Keine zusätzlichen Origins konfiguriert.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2 mb-4">
                      {corsOrigins.map((origin) => (
                        <span
                          key={origin}
                          className="inline-flex max-w-full break-all items-center gap-1 px-3 py-1 bg-primary/10 text-primary text-sm rounded-full group"
                        >
                          <Globe className="h-3 w-3" />
                          {origin}
                          <button
                            onClick={() => handleRemoveOrigin(origin)}
                            aria-label={`Origin ${origin} entfernen`}
                            className="ml-1 p-0.5 hover:bg-primary/20 rounded-full transition-colors"
                            title="Entfernen"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Add Origin Form */}
                <div className={styles.inlineForm}>
                  <Input
                    aria-label="Neue erlaubte Origin"
                    placeholder="https://ihre-app.example.com"
                    value={newOrigin}
                    onChange={(e) => setNewOrigin(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAddOrigin()}
                    className="flex-1"
                  />
                  <Button
                    onClick={handleAddOrigin}
                    disabled={addingOrigin || !newOrigin.trim()}
                  >
                    <Plus className="h-4 w-4 mr-2" />
                    {addingOrigin ? "Füge hinzu..." : "Hinzufügen"}
                  </Button>
                </div>

                {/* Error Message */}
                {corsError && (
                  <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm px-4 py-2 rounded-lg">
                    {corsError}
                  </div>
                )}

                {/* Examples */}
                <details className="text-xs text-muted-foreground space-y-1 pt-2">
                  <summary className="min-h-11 cursor-pointer py-3 font-medium">CORS-Hinweise</summary><p>Browser benötigen weiterhin einen API-Schlüssel.</p>
                  <ul className="list-disc list-inside space-y-0.5">
                    <li><code className="bg-muted px-1 rounded">https://meine-app.de</code></li>
                    <li><code className="bg-muted px-1 rounded">https://app.firma.com</code></li>
                    <li><code className="bg-muted px-1 rounded">http://localhost:8080</code> (für Entwicklung)</li>
                  </ul>
                </details>
              </div>
            )}
          </CardContent>
          </details>
        </Card>

        {/* Create Modal */}
        <Dialog open={isCreateModalOpen} onOpenChange={setIsCreateModalOpen}>
          <DialogContent className={styles.dialog}>
            <DialogHeader>
              <DialogTitle>Neuen API-Schlüssel erstellen</DialogTitle>
              <DialogDescription className="sr-only">API-Zugang einrichten.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="keyName">Name *</Label>
                <Input
                  id="keyName"
                  placeholder="z.B. Integration Buchhaltung"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                />

              </div>

              <div className="space-y-2">
                <span id="scope-label" className="text-sm font-medium">Berechtigungen</span>
                <div role="group" aria-labelledby="scope-label" className="flex flex-wrap gap-2">
                  {["read", "write", "delete"].map((scope) => (
                    <Button
                      key={scope}
                      type="button"
                      variant={selectedScopes.includes(scope) ? "default" : "outline"}
                      size="sm"
                      onClick={() => toggleScope(scope)}
                      aria-pressed={selectedScopes.includes(scope)}
                    >
                      {scope === "read" && "Lesen"}
                      {scope === "write" && "Schreiben"}
                      {scope === "delete" && "Löschen"}
                    </Button>
                  ))}
                </div>

              </div>

              <div className="space-y-2">
                <Label htmlFor="expiresInDays">Gültigkeit (optional)</Label>
                <div className="flex gap-2 items-center">
                  <Input
                    id="expiresInDays"
                    type="number"
                    placeholder="Unbegrenzt"
                    value={expiresInDays}
                    onChange={(e) => setExpiresInDays(e.target.value)}
                    className="w-36"
                  />
                  <span className="text-sm text-muted-foreground">Tage</span>
                </div>

              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setIsCreateModalOpen(false)}>
                Abbrechen
              </Button>
              <Button onClick={handleCreateKey} disabled={!keyName.trim() || isCreating}>
                {isCreating ? "Erstelle..." : "API-Key erstellen"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* New Key Result Modal */}
        <Dialog open={!!newKeyResult} onOpenChange={() => setNewKeyResult(null)}>
          <DialogContent className={`${styles.dialog} sm:max-w-lg`}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Check className="h-5 w-5 text-green-600" />
                API-Schlüssel erstellt
              </DialogTitle>
              <DialogDescription className="sr-only">Schlüssel jetzt kopieren. Er ist nur einmal sichtbar.</DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-4">
              <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
                <div className="flex gap-3">
                  <AlertTriangle className="h-5 w-5 text-yellow-600 dark:text-yellow-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                      Jetzt kopieren · nur einmal sichtbar
                    </p>

                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="created-key">API-Schlüssel</Label>
                <div className="flex gap-2">
                  <Input
                    id="created-key"
                    type={showKey ? "text" : "password"}
                    value={newKeyResult?.key || ""}
                    readOnly
                    className="font-mono text-sm"
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => setShowKey(!showKey)}
                    aria-label={showKey ? "API-Schlüssel verbergen" : "API-Schlüssel anzeigen"}
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => copyToClipboard(newKeyResult?.key || "")}
                    aria-label={copied ? "API-Schlüssel kopiert" : "API-Schlüssel kopieren"}
                  >
                    {copied ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />}
                  </Button>
                </div>
              </div>

              <p role="status" className={styles.copyFeedback}>{copyError || (copied ? "API-Schlüssel kopiert." : "")}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-muted-foreground">Name:</span>
                  <p className="font-medium">{newKeyResult?.name}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">Berechtigungen:</span>
                  <p className="font-medium">{newKeyResult?.scopes.join(", ")}</p>
                </div>
              </div>

              <div className="bg-muted rounded-lg p-3 text-sm space-y-2">
                <p className="font-medium">HTTP-Header</p>
                <code className="block text-xs bg-background p-2 rounded overflow-x-auto">
                  Authorization: Bearer {newKeyResult?.keyPrefix}…
                </code>
              </div>
            </div>

            <DialogFooter>
              <Button onClick={() => setNewKeyResult(null)}>
                Verstanden
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
