# Security Review: security-source

## Scope

Immutable source baseline of Bivaro app; remediation and dependency/image tests separately recorded in working repository audit report.

- Scan mode: repository
- Target kind: directory\_snapshot
- Target ID: target\_sha256\_91825c1bd46ee56467a0530c81e9dd5c2ee4514ae07f49fab0e62309cfb2695f
- Snapshot digest: codex-security-snapshot/v1:sha256:ee435eee99637efb37256171a8773c6dc5516db1d2d68bd0f8a17be48e88ebf5
- Included paths: .
- Excluded paths: none

Limitations and exclusions:
- Reviewed entry points and supporting controls; not every source line or binary audited.
- Runtime operator secrets, historical commits, binary assets and unsupported platform behavior were not included in offline source baseline.
- Excluded Runtime operator secrets, historical commits and binary assets: Excluded from review
- Excluded Runtime operator secrets, historical commits and binary assets: Excluded from review

### Scan Summary

| Field | Value |
| --- | --- |
| Scan outcome | completed |
| Reportable findings | 4 |
| Severity mix | medium: 4 |
| Confidence mix | high: 4 |
| Validation mode | Independent offline source review plus parent source validation and controlled synthetic regression tests |

Canonical artifacts: `scan-manifest.json` and `findings.json`. This report is a deterministic projection of those files.

## Threat Model

Next.js multi-tenant bookkeeping application with session-authenticated pages/API handlers, role-checked admin functions, bearer API/MCP interfaces and isolated document-processing workers. Baseline is immutable source snapshot; deployment is a private LAN Docker application per user context.

### Assets

- Tenant invoices, original documents, financial ledger and tax/rounding integrity
- User sessions, API/MCP tokens, email/provider credentials
- Consistent database backups and restore boundaries

### Trust Boundaries

- Untrusted browser/HTTP requests cross proxy.ts, lib/auth.ts and per-route session/ownership checks
- Browser mutations cross lib/request-security.ts origin checks; bearer MCP uses lib/mcp/auth.ts independent key scopes and live user checks
- Uploaded documents cross app/api/invoices/upload/route.ts and file/native validation boundaries before persistence

### Attacker Capabilities

- Unauthenticated network requests to exposed LAN application
- Authenticated ordinary tenant controlling its own fields, uploads and scoped tokens
- Source reader for any tracked secrets; no authority to change operator configuration

### Security Objectives

- Protect cross-tenant data and admin authority
- Keep financial postings and idempotent retries correct
- Never expose credentials, arbitrary filesystem/network authority or unvalidated document execution

### Assumptions

- Current production exposure/configuration must be reverified before deployment
- Existing plain HTTP LAN mode is user-authorized; no TLS or firewall weakening is part of task
- Source snapshot stays read-only; fixes and runtime validation occur in original repository

## Findings

| Finding | Severity | Confidence | Detailed write-up |
| --- | --- | --- | --- |
| [Parallel backup requests buffer large bodies before admission](#finding-1) | medium | high | inline below |
| [Bookkeeping CSV exports preserve untrusted spreadsheet formulas](#finding-2) | medium | high | inline below |
| [Legacy document ZIP exports accumulate unbounded original files](#finding-3) | medium | high | inline below |
| [SMTP destination changes reuse the previous endpoint credential](#finding-4) | medium | high | inline below |

### Confidence Scale

| Label | Meaning |
| --- | --- |
| high | Direct evidence supports the finding with no material unresolved blocker. |
| medium | Evidence supports a plausible issue, but material runtime or reachability proof remains. |
| low | Evidence is incomplete and the item is retained only for explicit follow-up. |

<a id="finding-1"></a>

### [1] Parallel backup requests buffer large bodies before admission

| Field | Value |
| --- | --- |
| Severity | medium |
| Confidence | high |
| Confidence rationale | Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. |
| Category | Aggregate request admission |
| CWE | CWE-400 |
| Affected lines | app/api/backup/full/preview/route.ts:20-42 |

#### Summary

Authenticated tenants can submit simultaneous bounded 100MiB-class backup bodies. JSON routes and full restore have no enclosing processing admission; full preview admits only after body buffering and multipart decoding. Chunk retention/copying and decoding accumulate across requests and threaten shared-process availability.

#### Validation

Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. Validation details were not recorded separately.

Assertions:
- Affected entry/control was checked against the frozen source snapshot.
- Remediation regression tests in the working repository passed without disabling original integrity/tenant/restore assertions.

Counterevidence and remaining uncertainty:
- Individual byte, ZIP extraction, authentication and origin bounds hold. The aggregate exhaustion threshold depends on deployment memory; no live OOM was attempted.

Limitations:
- Baseline scan is read-only source review; no live credential disclosure, spreadsheet execution or process exhaustion was performed.

#### Dataflow

The canonical finding records the affected path at app/api/backup/full/preview/route.ts:20-42, but no expanded source-to-sink narrative was recorded.

#### Reachability

Reachability was not recorded beyond the canonical finding summary and affected locations.

#### Severity

**Medium** — The scan assigned medium severity; no separate canonical severity rationale was recorded.

Additional runtime or deployment evidence could raise or lower this severity.

#### Remediation

Acquire bounded backup ingress capacity after authentication and before any body consumption, hold it through processing, and release in finally. Keep the ingress limiter separate from nested document validation.

<a id="finding-2"></a>

### [2] Bookkeeping CSV exports preserve untrusted spreadsheet formulas

| Field | Value |
| --- | --- |
| Severity | medium |
| Confidence | high |
| Confidence rationale | Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. |
| Category | Literal spreadsheet text encoding |
| CWE | CWE-1236 |
| Affected lines | app/api/cashbook/export/route.ts:90-104 |

#### Summary

Imported or entered customer/invoice/record text reaches cashbook, income, expense and EÜR CSV cells. Quoting only delimiters retains formula interpretation; unquoted cashbook categories/receipt numbers also allow row/column corruption. Opening the result in a formula-aware spreadsheet can evaluate that text.

#### Validation

Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. Validation details were not recorded separately.

Assertions:
- Affected entry/control was checked against the frozen source snapshot.
- Remediation regression tests in the working repository passed without disabling original integrity/tenant/restore assertions.

Counterevidence and remaining uncertainty:
- Opening in a spreadsheet is required and external-content behavior depends on that application policy. Authenticated export and CSV delimiter quoting alone do not neutralize formulas.

Limitations:
- Baseline scan is read-only source review; no live credential disclosure, spreadsheet execution or process exhaustion was performed.

#### Dataflow

The canonical finding records the affected path at app/api/cashbook/export/route.ts:90-104, but no expanded source-to-sink narrative was recorded.

#### Reachability

Reachability was not recorded beyond the canonical finding summary and affected locations.

#### Severity

**Medium** — The scan assigned medium severity; no separate canonical severity rationale was recorded.

Additional runtime or deployment evidence could raise or lower this severity.

#### Remediation

Use the same formula-neutralizing quoted text-cell formatter across all four export paths while keeping actual signed amounts numeric.

<a id="finding-3"></a>

### [3] Legacy document ZIP exports accumulate unbounded original files

| Field | Value |
| --- | --- |
| Severity | medium |
| Confidence | high |
| Confidence rationale | Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. |
| Category | Aggregate export budgeting |
| CWE | CWE-400 |
| Affected lines | app/api/incomes/export/route.ts:76-162 |

#### Summary

An active tenant can export an arbitrarily large matching set of its archived documents. The handler retains file buffers in JSZip and generates another whole-archive buffer without aggregate row/text/file-byte or concurrency budgets, allowing one tenant to threaten shared availability.

#### Validation

Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. Validation details were not recorded separately.

Assertions:
- Affected entry/control was checked against the frozen source snapshot.
- Remediation regression tests in the working repository passed without disabling original integrity/tenant/restore assertions.

Counterevidence and remaining uncertainty:
- Tenant ownership and bound-original integrity checks prevent cross-tenant reading. Per-file upload limits do not bound total export memory.

Limitations:
- Baseline scan is read-only source review; no live credential disclosure, spreadsheet execution or process exhaustion was performed.

#### Dataflow

The canonical finding records the affected path at app/api/incomes/export/route.ts:76-162, but no expanded source-to-sink narrative was recorded.

#### Reachability

Reachability was not recorded beyond the canonical finding summary and affected locations.

#### Severity

**Medium** — The scan assigned medium severity; no separate canonical severity rationale was recorded.

Additional runtime or deployment evidence could raise or lower this severity.

#### Remediation

Admit before database reads; bound projected row count and source text before materializing, limit actual file reads and cumulative retained bytes, reject oversized selections rather than silently exporting part.

<a id="finding-4"></a>

### [4] SMTP destination changes reuse the previous endpoint credential

| Field | Value |
| --- | --- |
| Severity | medium |
| Confidence | high |
| Confidence rationale | Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. |
| Category | Credential destination binding |
| CWE | CWE-522 |
| Affected lines | lib/smtp-settings.ts:217-246 |

#### Summary

An authenticated administrator can change SMTP host, port, TLS mode or username without supplying a replacement password. The save path carries an existing encrypted password, or the operator environment password on first override, into the changed endpoint. A later send supplies that credential to the new server.

#### Validation

Independent baseline source trace confirmed by parent control review; focused remediation regressions passed in the original worktree. Validation details were not recorded separately.

Assertions:
- Affected entry/control was checked against the frozen source snapshot.
- Remediation regression tests in the working repository passed without disabling original integrity/tenant/restore assertions.

Counterevidence and remaining uncertainty:
- Active administrator session and an existing stored or operator SMTP password are required. At-rest encryption and TLS do not stop the configured replacement server receiving the password.

Limitations:
- Baseline scan is read-only source review; no live credential disclosure, spreadsheet execution or process exhaustion was performed.

#### Dataflow

The canonical finding records the affected path at lib/smtp-settings.ts:217-246, but no expanded source-to-sink narrative was recorded.

#### Reachability

Reachability was not recorded beyond the canonical finding summary and affected locations.

#### Severity

**Medium** — The scan assigned medium severity; no separate canonical severity rationale was recorded.

Additional runtime or deployment evidence could raise or lower this severity.

#### Remediation

Reuse credentials only when normalized host/port/TLS/user binding is unchanged; require explicit new credentials for authenticated destination changes.
