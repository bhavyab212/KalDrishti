# KalDrishti Case Full Report Studio & Cases Reports Nav Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan cleanly and verify every build and test gate.

**Goal:** Build the persisted `CaseReportDraft` + Electron native `exportPdf` backend, add a **`Cases -> Reports`** sidebar dropdown & `CaseReportsView` (separate from `Quick Analysis -> Reports`), and build the 2-mode (`Documentation` 9-section printable/PDF formal sheet + `Inspection` 8-sub-tab forensic studio) `CaseReportView` in `src/case-report.tsx`.

**Architecture:** Persist `reportDraft` (`status`, `disposition`, `dispositionNote`, `executiveSummary`, `updatedAt`) directly on `CaseRecord` in SQLite (`store.ts` `updateCaseMeta`). Expose sandboxed `exportPdf` in `main.ts`/`preload.ts` using an offscreen `BrowserWindow` + `webContents.printToPDF()`. Keep Quick Analysis reports (`mode === 'quick'`, `QuickReportsView` + `FullReportView`) strictly separated from Case forensic examination reports (`mode === 'case'`, `CaseReportsView` + `CaseReportView`).

**Tech Stack:** Electron 42 (`printToPDF`, isolated offscreen `BrowserWindow`), React 19, TypeScript, Vite, Node SQLite (`node:sqlite`), Playwright desktop verification.

**Spec:** `docs/superpowers/specs/2026-11-25-case-full-report-studio-design.md`

---

### Task 1: Persistence & Native PDF Export (`contracts.ts`, `store.ts`, `main.ts`, `preload.ts`, `tests/workspace.mjs`)
- Add `ReportDisposition`, `CaseReportDraft`, and `CaseRecord.reportDraft` in `src/contracts.ts`.
- Add `WorkspaceAPI.exportPdf(caseId, suggestedFilename, htmlDocument): Promise<string | null>` across `contracts.ts`, `main.ts`, and `preload.ts`.
- Verify offline isolated PDF generation (`default-src 'none'; img-src data:; style-src 'unsafe-inline';`) writing A4 PDF bytes via `dialog.showSaveDialog` + `webContents.printToPDF()`.
- Add unit test in `tests/workspace.mjs` verifying `reportDraft` disposition/executiveSummary persistence via `store.updateCaseMeta`.

### Task 2: `Cases -> Reports` Sidebar Dropdown & `CaseReportsView` (`src/renderer.tsx`, `src/style.css`)
- Turn sidebar **Cases** button into `.nav-split` with chevron toggle revealing **Reports** (`screen === 'case-reports-list'`) showing `runs.filter(r => r.mode === 'case').length` badge — preserving `aria-label="Cases"` and `.nav` button semantics so `tests/desktop.mjs` remains unbroken.
- Implement `CaseReportsView` listing strictly `mode === 'case'` runs (searchable by Case Title/ID/Report ID, filterable by Review Status & Assessment, displaying Draft/Reviewed pills, disposition, score, checks, **Open Findings**, and **Full Report ->** opening `screen === 'case-report'`).

### Task 3: `CaseReportView` Two-Mode Studio (`src/case-report.tsx`, `src/renderer.tsx`, `src/style.css`)
- Build `CaseReportView` in `src/case-report.tsx`:
  - Top bar: Draft / Reviewed pill, **← Back to Findings**, **Save Draft**, **Export PDF**, secondary **⋮** menu (`Export Verified Package`, `Print Sheet`, `Mark Reviewed / Unlock Draft`), and **Documentation** vs **Inspection** mode tabs.
  - **Documentation Mode (Image 2)**: 3-column layout with clickable **Report Contents** outline (Sections 1–9), toolbar (`Page X of 9`, Zoom, `Fit to Page`, `Print`), white paper letterhead forensic document populating all 9 sections (real thumbnails, overlays, SHA-256 hashes, methods, caveats, disposition, package manifest), and right **Report Validation** + **Linked Evidence** rail.
  - **Inspection Mode (Images 1, 3, 4 + detailed remaining sub-tabs)**:
    - **`Viewer`**: Evidence List (`+ Add` + search + filter), adaptive Evidence Details, Evidence Actions, playable Video/Audio/Image canvas with ROI/Face overlays, Timeline & Keyframes strip with event pins, bottom 5-tab mini drawer (`Analysis Details` including heatmap/overlay/diff/temporal SVG plot, `Model Results`, `Forensic Visuals`, `Metadata & Hashes`, `Observations`), right **Forensic Findings**, interactive **Examiner Disposition** + notes, **Quick Analysis (Current Frame/Item)**, and **Linked Evidence** jump buttons.
    - **`Frame Analysis`**: Frame/segment consistency SVG chart + stream telemetry + per-frame/segment table.
    - **`Region Analysis`**: Interactive ROI/Face bounding-box crop viewer + scores (`DFD-HR`, `SBI`, temporal region delta).
    - **`Forensic Layers`**: Multi-layer visual diagnostics comparator (`TruFor`, `MVSS-Net`, `DinoLizer`, `Optical Flow`, `Frame Difference`, `Local Residual`, `2D FFT`, `JPEG Recompression`, `Audio Spectrum`, `Document Audit`) with alpha blend slider.
    - **`Comparison`**: SIFT Reference Alignment & swipe reveal slider studio.
    - **`Metadata`**: Deep container, EXIF geometry, codec/PDF/DOCX stats, full SHA-256, offline C2PA validation & `.c2pa` sidecar verifier.
    - **`AI Traces`**: Exact `W4 (70% Smaug + 30% SwinV2)` & `W1` blend breakdown, 3-crop logits, JPEG-75 stability delta, hardware device & model digests.
    - **`Annotations`**: Examiner notes on checks, Case Notes feed, saved Disposition rationale, and Online Source Search leads.

### Task 4: Worktree Sync, Test Suite Verification, Visual Inspection & Packaging
- Sync modified/added files to `C:\Users\bhavy\.gemini\antigravity\worktrees\KalDrishti-Rebuild\fix_app_icon`.
- Run `npm test`, `node --test tests/media-forensics.mjs`, and `npm run test:desktop`.
- Capture Playwright screenshots across `Cases -> Reports`, `Documentation`, and `Inspection` (`Viewer`, `Frame Analysis`, `Region Analysis`, `Forensic Layers`, `Metadata`, `AI Traces`, `Annotations`), inspect with `read_file`, clean up temporary files, and run `npm run package:win` + silent reinstall `KalDrishti Setup 0.1.0.exe /S`.
