# Sicherheitsprüfung vom 9. Dezember 2026

Geprüft wurde Bivaro ab `main` bei `095e120f11c9f9cdb4c56f4a9186eba2f58acb66`. Vier parallele Prüfbereiche deckten Anmeldung, Rollen, REST und MCP, Uploads und Wiederherstellung, PDF-Verarbeitung sowie Build- und Veröffentlichungsketten ab. Zusätzlich wurden HTTP-Schutz, KI-Transport, Abhängigkeiten und das veröffentlichte Containerimage geprüft. Dynamische Prüfungen verwendeten synthetische Dateien und temporäre SQLite-Datenbanken.

## Laufzeit und Abhängigkeiten

| Prüfobjekt | Ergebnis |
|---|---|
| Docker-Hub-Image `sha256:89feb1ff08ed6b9fcd82c6c873f1ad6fcc7005cda50d3815048ca63e68bba133`, AMD64 und ARM64 | Je 26 Meldungen für 13 eindeutige CVEs. Vier Meldungen mit Schweregrad High betreffen zwei CVEs, jeweils in beiden OpenSSL-4.0-Bibliotheken. |
| Lokaler AMD64-Kandidat `sha256:254b34897d26809de872a5237118ef1c101a4141add2aa45bf47f924b03a177f` | 0 CVE-Treffer und 0 Secret-Treffer. Beide OpenSSL-4.0-Bibliotheken sind auf `4.0.4-r1` aktualisiert. |
| npm-Lockfile | `minimatch` von `11.0.9` auf `11.0.12` aktualisiert. Danach meldeten der vollständige und der reine Produktionsabgleich 0 Treffer. |
| Node.js | Das Laufzeitimage und die CI nutzen `22.24.0`. Die unterstützte 24er-Linie beginnt bei `24.24.0`. Der Docker-Build prüft die Binärdatei gegen architekturspezifische SHA-256-Werte aus dem verifizierten Release-Manifest. |

Der Vergleich verwendet Trivy 0.77.0 mit der CVE-Datenbank vom 9. Dezember 2026, 13:20 UTC. Die Einstufungen in der Tabelle stammen von Trivy. Für von Trivy als High eingestufte QUIC-Befunde weist OpenSSL eigene Schweregrade aus. [OpenSSL 4.0](https://mirror.openssl-library.org/news/vulnerabilities-4.0/), [Node.js-Sicherheitsrelease](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases), [minimatch-Advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w)

## Korrekturen am Quellcode

- Die Anmeldung bindet neue Sitzungen an die beim Passwortabgleich geprüfte Kontogeneration. Admin-Änderungen an Benutzern und Registrierung prüfen die Berechtigung erneut im Schreibvorgang. Gleichzeitige Kontobearbeitungen übernehmen nur die angeforderten Änderungen.
- Login-Fehler für unbekannte und inaktive Konten durchlaufen einen bcrypt-Abgleich mit vergleichbarer Arbeit. Das Netzwerk-Limit greift vor dem Anlegen des kontobezogenen Limits. REST- und MCP-Schlüsselquoten werden atomar geprüft. Neue Einmalschlüssel werden mit `Cache-Control: no-store` ausgegeben. Browseranfragen verwenden die aktuelle CORS-Freigabe. [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#authentication-responses)
- Große Multipart-Uploads erhalten erst nach Anmeldung einen Verarbeitungsslot und werden bei Auslastung vor dem Einlesen mit `429` beantwortet. Backup-Exporte teilen die Kapazitätsgrenze mit Vorschau und Wiederherstellung.
- ZIP-Backups prüfen die Zahl der Einträge vor der Materialisierung durch JSZip. Die vorhandenen Pfad-, Byte- und Dekompressionsgrenzen bleiben aktiv. Backup- und Dokumentendpunkte geben interne Fehlerdetails nicht an Clients weiter. [ZIP-Dateiformat](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT)
- Eingebettete E-Rechnungs-XML wird in einem Linux-Unterprozess mit Speicher-, CPU-, Zeit- und Ausgabelimits extrahiert. Direkt hochgeladene XML-Dateien funktionieren auch ohne diesen Unterprozess.
- Docker-Buildkontexte schließen alte Rechnungsoriginale, lokale Zugangsdaten und Testartefakte aus. Alle sieben GitHub-Workflows binden externe Actions an verifizierte Commit-SHAs. Checkout speichert keine Git-Zugangsdaten. [GitHub Actions Secure Use](https://docs.github.com/en/actions/reference/security/secure-use)

## Verifikation

- 5.431 Unit- und Integrationstests bestanden, 27 wurden laut Vitest-Konfiguration übersprungen.
- ESLint, TypeScript, `git diff --check`, Compose-Konfiguration und der Next.js-Produktionsbuild bestanden.
- Beide fokussierten Playwright-Tests bestanden. Sie prüfen den Schutz von Browseranfragen und den KI-Belegpfad im Testimage.
- Die nativen AMD64-Prüfungen für eigene und fremde PDFs, PDF/A, Factur-X/XML und SQLite-Migrationen bestanden. Der Fremd-PDF-Test lief nach Korrektur der Dateirechte auf temporären Testkopien erfolgreich durch. Die ursprüngliche Vertrauensprüfung blieb aktiv.
- Die Ghostscript-Sperre war in beiden Images grün. Eine zusätzliche Dateisuche im Produktionsimage fand kein Ghostscript-Programm und keine Ghostscript-Bibliotheken.

## Stand der Auslieferung

Das neue Image wurde lokal für AMD64 gebaut. Die native ARM64-Prüfung des neuen Stands steht aus. GitHub und der Produktivserver sind auf dem vorherigen Stand geblieben.

Beim direkten Next.js-Standalone-Build im vorhandenen Entwicklungsverzeichnis wurden `.env` und lokale SQLite-Kopien im Ausgabeordner gefunden. Das neu gebaute Docker-Image aus dem gefilterten Kontext enthält diese Dateien nicht. Der Secret-Abgleich des versionierten Codes wurde lokal anhand verbreiteter Schlüssel- und Tokenmuster durchgeführt. Netzwerkbetrieb und produktive Zugangsdaten waren außerhalb des Prüfumfangs.
