# Workspace Navigation and Provenance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax.

**Goal:** Provide a usable Windows investigation workspace, offline C2PA verification, and consent-based online source discovery.

**Architecture:** Extend the existing Electron main process and typed preload API. Persist new records with versioned SQLite migrations, keep evidence in the existing case store, and expose narrow services for C2PA validation and external provider requests. Keep provider credentials in Windows-protected storage and preserve existing cases and runs.

**Tech Stack:** Electron, React, TypeScript, SQLite, Python image worker, official C2PA Node SDK, Google Cloud Vision Web Detection, Brave Search API, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-25-workspace-navigation-provenance-design.md`

## Global Constraints

- Image-first, single-user Windows application with original evidence preservation and SHA-256 verification.
- Offline by default. Require an explicit request-specific action before sending image or text to an online provider.
- Existing case, quick analysis, worker, export and tray flows continue working.
- Distinguish model results, measured differences, C2PA validation, and external leads. Do not make a global authenticity claim.
- Keep the existing light, navy and teal design, accessibility and reduced-motion support.
- Review dependency licenses and compatible Windows builds before packaging.

## Review Focus

- Existing database has runs in old JSON format. Migration must preserve records and reopen them unchanged. Test in Task 1.
- Missing, malformed or untrusted C2PA manifests must not appear trusted. Test in Task 3.
- Failed or interrupted jobs must remain visible and retry only eligible work. Test in Task 2.
- No network request may run before the examiner approves the exact payload. Test in Task 4.
- Search results may contain hostile URLs, absent dates or contradictory candidates. Validate URLs, render text safely and retain ambiguity. Test in Task 5.

## File map

- `src/contracts.ts`, `src/preload.ts`, `src/main.ts` define and expose typed operations.
- `src/store.ts` manages current cases and runs. Add migrations and a separate `src/provenance-store.ts` for provenance records if necessary.
- `src/c2pa-service.ts` owns validation and trust configuration.
- `src/source-service.ts` owns provider requests, payload descriptions and normalization.
- `src/renderer.tsx`, focused components under `src/components/`, and `src/style.css` implement navigation and case workflows.
- `tests/workspace.mjs`, `tests/desktop.mjs`, and focused service tests cover persistence, cases and verification.
- `README.md` and package configuration describe runtime, privacy, installation and integration prerequisites.

### Task 1: Cross-case data and migrations

**Files:** Modify `src/contracts.ts`, `src/store.ts`, `src/main.ts`, `src/preload.ts`; test `tests/workspace.mjs`.

**Interfaces:** Add `WorkspaceAPI.overview(): Promise<Overview>` returning cases, evidence summaries and runs. Add `WorkspaceAPI.history(): Promise<Run[]>`. Define versioned schema migrations in the store without altering existing case JSON. Overview evidence links include case and evidence IDs.

- [ ] Add tests loading a pre-migration workspace containing a case, image and run. Assert overview/history return the same IDs and data after migration and reopen.
- [ ] Implement the migration and typed IPC operations, with pagination or bounded reads suitable for a local workspace.
- [ ] Run `npm test` and verify the migration, case import, cancellation, retry and report tests pass.

### Task 2: Desktop navigation and job monitoring

**Files:** Modify `src/renderer.tsx`, `src/style.css`; create focused components under `src/components/`; test `tests/desktop.mjs`.

**Interfaces:** Consume `overview`, `history`, existing `onRun`, `cancel` and `resume`. Selecting an evidence or history item calls the existing workbench flow with its case, evidence and run IDs.

- [ ] Extend desktop tests to cover dashboard counts and shortcuts, searchable history and evidence, case links, running progress, cancellation, interrupted runs, keyboard navigation and a narrow window.
- [ ] Implement Dashboard, Analysis History, Live Analysis, Integration and Evidence tabs in the approved order. Preserve Cases and Quick Analysis.
- [ ] Refresh lists from persisted state and run events, including after restart. Display inactive, empty, error and loading states.
- [ ] Run `npm run test:desktop` and inspect screenshots at standard and narrow desktop sizes.

### Task 3: Offline C2PA verification

**Files:** Create `src/c2pa-service.ts`; modify contracts, store, IPC, renderer, package configuration and `README.md`; create `tests/c2pa.mjs`.

**Interfaces:** `validateCredentials(input: { assetPath: string; mime: string; sidecarPath?: string; trustPolicyId: string }): Promise<C2paResult>`. Persist an immutable record with evidence and sidecar hashes, validator version, trust policy, structured status codes, time and completeness. Expose UI operations by case/evidence IDs only.

- [ ] Evaluate and pin a Windows x64-compatible `@contentauth/c2pa-node` release with compatible Electron packaging and reviewed license. Use an explicit Context with verification enabled and remote-manifest and OCSP fetch disabled. See `https://github.com/contentauth/c2pa-js/blob/main/packages/c2pa-node/README.md`.
- [ ] Add tests using official or generated fixtures for valid signatures, altered asset bytes, trusted and untrusted signer, absent and malformed credentials, sidecar, unsupported input and offline revocation. Assert correct states and no outbound request.
- [ ] Implement asset and optional sidecar selection, validation, isolated trust-list configuration and persistence. Record unexamined checks as incomplete, rather than inferring trust.
- [ ] Surface details per evidence and include them in both report formats and the verified export manifest. Verify historic records survive repeated validation.
- [ ] Run service tests and `npm test`. Run the C2PA fixture suite in the packaged Windows executable.

### Task 4: Provider services and request consent

**Files:** Create `src/source-service.ts`; modify contracts, main, preload, store and settings components; create `tests/source-service.mjs`.

**Interfaces:** `prepareSearch(caseId: string, evidenceId: string, request: SearchRequest): Promise<PreparedSearch>` returns an opaque short-lived ID and exact provider, destination, payload preview/hash and any known charges. `submitSearch(preparedId: string): Promise<SearchRecord>` consumes that prepared request once after the user action. `SearchRequest` discriminates image and text searches.

- [ ] Implement Google Cloud Vision Web Detection image search using the documented endpoint and user-supplied credentials. Treat full and partial matching image/page results as candidate leads. Reference `https://docs.cloud.google.com/vision/docs/detecting-web`.
- [ ] Implement Brave Web Search for examiner-provided text, with optional time filters. Reference `https://api-dashboard.search.brave.com/app/documentation/web-search/get-started`. Surface account, availability and costs; avoid Google Custom Search JSON API, which is closed to new customers.
- [ ] Protect provider secrets with Electron `safeStorage`; fail clearly if encryption is unavailable. Do not include keys in logs, renderer responses or exported reports.
- [ ] Test a mock HTTP transport for consent, exact payload and SHA-256, offline default, endpoint restrictions, redirect handling, secret leakage, expiry, one-time request IDs, missing credentials, 401, 429, timeout and zero hits.
- [ ] Run focused service tests and verify that no requests occur during page load or analysis without the user submitting a prepared search.

### Task 5: Source review and report integration

**Files:** Modify provenance store, contracts, IPC, report export, case workbench and integration/evidence components; test service and desktop workflows.

**Interfaces:** `listSearches(caseId: string, evidenceId: string): Promise<SearchRecord[]>`; `addManualCandidate(caseId: string, evidenceId: string, input: ManualCandidate): Promise<Candidate>`; `linkReference(candidateId: string, referenceEvidenceId: string, comparisonTaskId?: string): Promise<Candidate>`.

- [ ] Add tests for sanitized external URLs, missing dates, conflicting matches, manual candidate entry, reference linking, stored query metadata and report regeneration.
- [ ] Present provider configuration and readiness under Integration. Offer image upload preview and text review before submission. Present candidates as leads, with provider, date and source URL.
- [ ] Support optional user-initiated browser search, manual URL and notes, then import an examiner-supplied reference and link a registered comparison. Preserve the evidence and limitations for each link.
- [ ] Add C2PA and source records to structured JSON and escaped HTML exports, honouring the include-media setting. Hash and verify included artifacts.
- [ ] Run `npm test`, provider tests and `npm run test:desktop`.

### Task 6: Packaged application and final review

**Files:** Modify `package.json`, `build/`, runtime preparation and `README.md`; use existing desktop and fixture tests.

- [ ] Document provider signup, key handling, data sent, C2PA trust configuration, license restrictions and unavailable-live-test conditions.
- [ ] Build using `npm run package:win`; run the desktop and C2PA tests against the unpacked Windows executable. Exercise the installer, tray and Explorer handoff in an isolated user profile without overwriting existing evidence.
- [ ] Perform live provider smoke tests only if usable credentials exist, otherwise report that coverage gap. Check runtime and packaging logs for secrets, verify export hashes and visually inspect the five tabs and case workspace.
- [ ] Record test outcomes and remaining limitations for the user.
