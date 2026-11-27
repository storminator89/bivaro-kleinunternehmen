# Prüfung von Geschäftslogik und Sicherheit am 27. November 2026

Geprüft wurde Bivaro auf Basis von `e919be63b90db0c9f906ce17081d7c93e737b82b`. Die unabhängige Sicherheitsprüfung untersuchte einen unveränderlichen Quellstand offline und bestätigte vier Befunde mittlerer Schwere. Die Korrekturen wurden anschließend im Arbeitsbaum umgesetzt. Für Daybreak lag keine Freigabe vor. Die Befunde beruhen auf lokaler Quellcodeprüfung und gezielten Regressionstests.

## Korrigierte Geschäftslogik

| Bereich | Korrektur und Beleg |
| --- | --- |
| EÜR und Steuersimulation | EÜR und Steuersimulation runden mit derselben Cent-Logik. Die Simulation verwendet die korrekte Jahresbasis für Abschreibungen und berücksichtigt teilweise abzugsfähige Beträge. Die Kleinunternehmer-Übertragungshilfe gibt für vereinnahmte Rechnungen mit Regelbesteuerung oder Umsatzsteuer einen fachlichen Konflikt zurück und verweist auf das Kanzleipaket. [EÜR-Route](../../app/api/eur-export/route.ts), [Steuersimulation](../../lib/tax-summary.ts), [Jahres- und Exporttests](../../lib/__tests__/eur-year-route.test.ts). |
| Zahlungen und Bankzuordnung | Datumseingaben ohne Uhrzeit werden bei der Prüfung auf zukünftige Zahlungen am Berliner Geschäftstag gemessen. Explizite Zeitstempel werden als Zeitpunkt verglichen. Bereits gebuchte Zahlungen werden anhand des gesamten UTC-Geschäftstags erkannt, auch wenn ihre Zeitstempel nicht auf Mitternacht liegen. [Zahlungsjournal](../../lib/payment-journal/service.ts), [Bankzuordnung](../../lib/bank-allocation-service.ts), [Banktests](../../lib/__tests__/bank-allocation-service.test.ts). |
| Wiederkehrende Ausgaben | Web- und v1-API validieren neue Beträge centgenau. Fälligkeiten werden über UTC-Kalendertage berechnet, auf kurze Monate begrenzt und einschließlich des Endtags verarbeitet. Unveränderte historische Beträge und erkennbare Alttermine bleiben verwendbar. [Terminlogik](../../lib/recurring-schedule.ts), [Buchhaltungsregressionen](../../lib/__tests__/bookkeeping-integrity.test.ts). |
| Angebote und Rechnungen | Für Angebote mit Positionsdaten und angegebenen Summen prüft der Server Steuerkategorien und berechnet die Gesamtsumme aus den Positionen. Rechnungswiederholungen lösen die bestehende Identität und den Nutzdaten-Fingerabdruck vor der Nummernprüfung auf. Identische Wiederholungen liefern die vorhandene Rechnung. Geänderte Nutzdaten erhalten einen Konflikt. [Angebotsroute](../../app/api/quotes/route.ts), [Rechnungsupload](../../app/api/invoices/upload/route.ts), [Uploadtests](../../lib/__tests__/invoice-upload-idempotency.test.ts). |
| Belege im Eingang und Browserkompatibilität | Der Server liest Anfragekennung und Original-Hash aus demselben Datenbankstand, damit parallele Wiederholungen korrekt erkannt werden. Der Browser berechnet für die Belegfreigabe auf gewöhnlichen HTTP-LAN-Ursprüngen denselben SHA-256-Fingerabdruck wie mit Web Crypto. Die betroffenen Browserabläufe verwenden weiter kryptografisch erzeugte Anfragekennungen. [Belegdienst](../../lib/purchase-documents/service.ts), [SHA-256-Fallback](../../lib/browser-sha256.ts), [Hash-Regression](../../lib/__tests__/browser-sha256.test.ts). |

Der Patch enthält keine Prisma-Schemaänderung und keine neue Datenbankmigration. Die lokalen Datenbanktests nutzten frische temporäre SQLite-Fixtures.

## Korrigierte Sicherheitsbefunde

| Befund | Korrektur und Beleg |
| --- | --- |
| SMTP-Passwort konnte bei Verbindungswechsel an einen anderen SMTP-Server gelangen. CWE-522, mittel. | Gespeicherte und aus der Umgebung stammende Passwörter werden nur bei unverändertem Host, Port, TLS-Modus und Benutzernamen übernommen. Geänderte Zugangsdaten erfordern ein neues Passwort. Der SMTP-Test prüft die abgelehnte Änderung, die erhaltene Konfiguration und den Wechsel mit Ersatzpasswort. [SMTP-Einstellungen](../../lib/smtp-settings.ts), [API-Tests](../../lib/__tests__/smtp-settings.test.ts), [Browsertest](../../e2e/auth-dashboard-invoice.spec.ts). |
| CSV-Text konnte beim Öffnen als Tabellenformel interpretiert werden. CWE-1236, mittel. | Eine gemeinsame Textformatierung neutralisiert Formelpräfixe und schützt CSV-Zellgrenzen in Kassenbuch, Einnahmen, Belegen und EÜR. Echte Beträge behalten ihr Vorzeichen und Zahlenformat. [CSV-Formatierung](../../lib/spreadsheet-csv.ts), [Exporttests](../../lib/__tests__/document-exports.test.ts), [EÜR-Regression](../../lib/__tests__/eur-export-accounting.test.ts). |
| Einnahmen- und Belegarchive konnten den Arbeitsspeicher mit großen Auswahlen überlasten. CWE-400, mittel. | Die Archivjobs begrenzen die Auswahl vor dem Laden auf 500 Datensätze und 2 MiB Quelltext. Maximal 50 MiB Originaldateien werden eingelesen. Zu große Archive werden mit `413` abgewiesen. Die gemeinsame Prozessgrenze greift vor den Datenbankabfragen. Mandanten- und Originalitätsprüfungen bleiben Teil des Exports. [Archivgrenzen](../../lib/document-zip-export.ts), [Exporttests](../../lib/__tests__/document-exports.test.ts). |
| Parallele Backup-Vorschauen und Wiederherstellungen konnten vor der Kapazitätskontrolle große Anfragekörper puffern. CWE-400, mittel. | Die vier JSON- und ZIP-Routen belegen einen gemeinsamen Platz pro Prozess, bevor sie den Anfragekörper lesen. Eine weitere Anfrage erhält `429`. Die bestehenden Dateigrößen- und ZIP-Grenzen gelten weiter. [Kapazitätsgrenze](../../lib/backup-processing-limit.ts), [Regressionen der vier Routen](../../lib/__tests__/backup-ingress-capacity.test.ts). |

Die Quellprüfung bezog außerdem Sitzungen und Rollen, Mandantenbezüge, REST-/MCP-Schlüssel, Datei- und XML-Grenzen sowie den KI-Provider-Transport ein. In den konkret verfolgten Pfaden ergab sich kein zusätzlicher bestätigter Befund. Die explizite MCP-HTTP-Ausnahme im privaten LAN überträgt Token und Daten unverschlüsselt. Der SHA-256-Browserfallback ändert diese Transporteigenschaft nicht. [MCP-LAN-Konfiguration](../mcp.md).

## Abhängigkeiten und Container

- Laufzeitstand des Kandidaten ist Node.js **22.23.5**, Next.js **16.4.6** und PDF.js **6.5.438**. Das Laufzeitimage enthält keine npm-/Yarn-Installer. Der angepasste PDF.js-Worker ist an den aktualisierten Upstream-Stand gebunden. [Dockerfile](../../Dockerfile), [Paketmanifest](../../package.json), [Worker-Prüfung](../../scripts/ai-pdf/prepare-worker.mjs).
- `npm audit` meldete vorher **13** Einträge (3 hoch, 10 mittel), nach dem Update **0**. `npm audit --omit=dev` meldete für den Kandidaten ebenfalls **0**.
- Trivy meldete im bisherigen Image **494 Treffer**, davon **2 kritisch** und **132 hoch**. Im Kandidaten waren es **349 Treffer**, davon **0 kritisch** und **60 hoch**, mit **0 als behebbar gemeldeten Treffern**. Die übrigen Einträge enthalten vom Anbieter noch nicht behobene oder zurückgestellte Befunde. Die Zahlen beziehen sich auf die jeweiligen Scanstände und Image-Inhalte.

## Lokale Prüfnachweise

| Prüfung | Ergebnis | Lokales Protokoll unter `/tmp/bivaro-audit-20261127/` |
| --- | --- | --- |
| Gesamter Vitest-Lauf | 353 Suiten bestanden, 3 übersprungen. 5.392 Tests bestanden, 27 übersprungen. | `unit-accepted.log` |
| ESLint und TypeScript | `npm run lint` mit null Warnungen und Typprüfung erfolgreich. | `lint-accepted.log`, `types-accepted.log` |
| PDF-Lizenz-, Herkunfts- und Manipulationsprüfungen | 3 Suiten, 41 Tests bestanden. | `notice-accepted.log` |
| npm- und Produktionsabhängigkeiten | 13 Meldungen vorher, 0 danach, 0 für Produktionsabhängigkeiten. | `npm-audit-before.json`, `npm-audit-after.json`, `npm-production-audit.json` |

Die lokalen Protokolle sind flüchtig. Der gezielte Chromium-Lauf, die nativen PDF- und Containerprüfungen sowie die Serverabnahme werden separat mit ihren tatsächlichen Ergebnissen ergänzt. Ein lokaler Linux-x64-Lauf deckt die native Linux-arm64-Matrix nicht ab. Die vollständige Browser-/Bildmatrix ist separat von den fokussierten Prüfungen zu bewerten. Die Kapazitätsgrenzen gelten pro App-Prozess. Verhalten bei mehreren Instanzen und die Übertragung fertiger Archive an langsame Clients wurden nicht unter Last geprüft.
