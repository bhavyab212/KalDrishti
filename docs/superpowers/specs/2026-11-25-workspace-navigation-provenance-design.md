# KalDrishti workspace and provenance design

## Purpose and scope

Extend the existing local Windows desktop image-forensics application with a dashboard, cross-case analysis history, live job monitoring, integration management, and a cross-case evidence inventory. Add C2PA validation and online source verification while keeping the existing case workbench and quick analysis accessible. The app remains an image-first, single-user desktop application. Live Analysis means monitoring analysis jobs, not webcam or screen capture.

## Navigation and workflow

- **Dashboard** is the starting page. Show recent cases, active analysis, evidence totals, and actions to start quick analysis or create a case. Counts come from persisted records and are labelled by what they count.
- **Analysis History** lists runs across cases, with case, date, mode, progress and outcome. Search and filter by case, status and mode. Selecting a run opens the case workbench at the relevant run.
- **Live Analysis** displays active and queued work with per-check progress, current state, elapsed time, cancellation, and eligible retries. Interrupted work remains visible through History. Report failures and unavailable checks explicitly.
- **Integration** centralizes model-library readiness, local runtime and GPU preferences, C2PA validator status, and online-provider configuration. Existing Settings remains accessible for app preferences. Never display stored secrets in plain text after entry.
- **Evidence** lists imported images across cases with filename, case, role, import time, format, dimensions and SHA-256. Search and filter without modifying originals. Selecting an item opens its case and evidence.
- **Cases** retains case creation, search and the current workbench. **Quick Analysis** remains a separate entry and saves runs to the same history.

Use the supplied logo and existing light, navy and teal visual language. Keep navigation legible at smaller window sizes and at Windows scaling, support keyboard operation, visible focus, useful empty and error states, and reduced motion. Dashboard actions and integration controls use concise operational labels.

## C2PA validation

Use an official maintained C2PA SDK or tool compatible with the Windows packaged runtime, with pinned versions, license review, and no uncontrolled execution of downloaded code. Validate original evidence bytes and supported examiner-supplied sidecar manifests. Record the original and sidecar hashes, validator version, policy and trust configuration, validation time, and structured result codes. Preserve any associated manifests as case artifacts where permitted.

For each asset, present distinct states for no manifest found, present and valid, present and trusted, invalid or tampered, unsupported, and incomplete or unavailable validation. Report asset binding, claim signature, trust chain, ingredient and referenced-manifest results when actually supplied by the SDK. Include signer, assertions and scope where present, and clearly show absent or unevaluated checks. Do not infer capture truth or image authenticity from credential presence, absence or trust status.

Local validation is the default. Remote manifest, certificate and revocation lookups require a separate explicit user action with the requested destination and payload shown in advance. If offline or unable to establish revocation or trust, record the limitation. Users can configure a documented trust list and see which trust policy produced a result. Re-running validation creates a new traceable result and preserves earlier runs. Include structured findings and limitations in exported reports.

## Online source verification

Configured integrations are the primary workflow. The implementation must provide at least one real, documented provider adapter for reverse-image search and a separate real provider adapter for text/news search, chosen after checking current availability, pricing, supported input and API terms. The same provider may serve both if it truly supports both. Provider accounts and credentials are supplied by the user. Configuration, connection failure, quota, expiry, unavailable provider, timeout and empty-result states must be explicit. Store credentials using Windows OS-protected storage and keep keys out of exports and logs.

An examiner selects evidence and either reverse-image or text/news search. Before each request, show the provider, exact image or text payload, destination and any cost/quota information available, and obtain an explicit action to send it. Default to offline. Do not upload original evidence implicitly. If a reduced preview or crop is used, display and hash that exact payload and record the transform. Sensitive imagery receives the same explicit handling choice and must not be sent automatically. Results are untrusted candidates, each with provider, query or payload hash, retrieval time, title, URL and available publication date. Persist sufficient metadata to reproduce the lookup, without automatically exporting sensitive payloads.

An examiner can optionally open a selected provider's search page for manual investigation and add a candidate URL with notes. A candidate is an external lead until a local comparison supports a more specific relationship. Allow the examiner to import a reference copy as evidence, run the existing registered comparison, and link its measured results and limitations to the candidate. Record contradictory matches and distinguish an indexed publication date from the date an image was created. No search hit establishes authenticity, provenance or that a depicted event occurred.

## Architecture and persistence

Extend the typed Electron preload API and main-process service boundary. The renderer has no direct filesystem, provider secret or unrestricted networking access. Add dedicated C2PA and provider services with bounded requests, timeouts and structured results. Keep network use out of the existing offline worker. Add persisted records for provider configuration, queries, candidate sources, reference links and C2PA runs using a versioned migration compatible with existing cases and reports. SQLite remains the authoritative index and evidence files remain in the case store. Preserve traceable status, input hashes, relevant versions, attempts and errors. A job remains associated with its case and evidence through restart and cancellation.

Treat provider responses, external URLs, manifest text and filenames as untrusted. Restrict requests to configured provider endpoints and permitted schemes, prevent unsafe navigation, and display external material as data. Apply size and time limits, avoid exposing local paths and secrets in error messages, and hash copied evidence before analysis and export. Online results and C2PA outputs are included in reports with citations, scope, validation policy, timestamps and limitations. Report exports retain the existing include-media choice and manifest verification.

## Validation and acceptance

1. Existing cases and runs open after migration. Dashboard, history and evidence views use real persisted data and link to the correct case, image and run. Empty workspaces and long names remain usable.
2. Active work appears in Live Analysis, progresses through real task states, can be cancelled, and remains recoverable after restart. Unavailable and failed checks are visible.
3. Test C2PA with official or reproducibly generated fixtures for valid signed credentials, trusted and untrusted signers, altered bytes, no credentials, malformed data and supported sidecars. Verify that offline and unavailable revocation states are reported accurately.
4. Test provider adapters using controlled responses and explicit consent, including success, no hits, invalid credentials, quota and timeouts. Verify payload hashes, secret protection, persistence and report output. Perform a live provider test only when usable credentials are available.
5. Test local comparison of an examiner-supplied candidate, contradictory or incomplete evidence, report package hashes, accessible keyboard navigation, desktop scaling and packaged Windows startup.
6. Document installed capabilities, provider prerequisites, licensing restrictions, known gaps, and any live integration tests that could not be performed. Never claim accuracy or authenticity from an unvalidated model score.
