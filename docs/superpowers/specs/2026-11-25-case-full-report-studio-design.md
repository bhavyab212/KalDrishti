# KalDrishti Full Forensic Examination Report Studio Design Spec

**Date:** 2026-11-25
**Scope:** Build a dedicated two-mode Case-level **Full Forensic Examination Report** studio (`screen === 'case-report'`) triggered from the **Case Workspace** top-right `Full Report` / `Generate Report` / Case `Reports` view, featuring a printable & natively PDF-exportable 9-section **Documentation** view (Image 2), a rich 8-sub-tab **Inspection** studio (Images 1, 3, 4 across `Viewer`, `Frame Analysis`, `Region Analysis`, `Forensic Layers`, `Comparison`, `Metadata`, `AI Traces`, and `Annotations`), and persistent **Examiner Disposition / Draft** state in SQLite.

---

## 1. Backend & Persistence Extensions

### 1.1 Report Draft & Disposition Contracts (`src/contracts.ts`, `src/store.ts`)
- Add `ReportDisposition = 'not_reviewed' | 'confirm' | 'reject' | 'inconclusive' | 'needs_examination'`.
- Add `CaseReportDraft`:
  - `status: 'draft' | 'reviewed'`
  - `disposition: ReportDisposition`
  - `dispositionNote?: string`
  - `executiveSummary?: string`
  - `updatedAt: string`
  - `updatedBy?: string`
- Store `reportDraft?: CaseReportDraft` inside `CaseRecord` / `CaseMetadataInput` (persisted via existing SQLite `updateCaseMeta` handler — backward-compatible with all existing cases).

### 1.2 Native Electron PDF Export (`src/main.ts`, `src/preload.ts`, `src/contracts.ts`)
- Add `WorkspaceAPI.exportPdf(caseId: string, filenameSuggested: string, htmlDocument: string): Promise<string | null>`.
- Main process handler (`workspace:exportPdf`):
  1. Prompts `dialog.showSaveDialog(window, { title: 'Save Forensic Examination Report PDF', defaultPath: cleanName + '.pdf', filters: [{ name: 'PDF Document', extensions: ['pdf'] }] })`. Returns `null` if canceled.
  2. Creates an offscreen isolated `BrowserWindow` (`show: false`, `webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }`), loads a strict CSP-protected self-contained `data:text/html;charset=utf-8,...` document (`default-src 'none'; img-src data:; style-src 'unsafe-inline';`).
  3. Calls `pdfWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 } })`, writes bytes with `writeFile(savePath, pdfBuffer)`, and closes `pdfWin`. Returns saved path cleanly.

---

## 2. Two-Mode UI Architecture (`src/case-report.tsx` + `src/style.css`)

### 2.1 Top Header & Global Controls
- Breadcrumb: `KalDrishti > Evidence Workstation > Cases > {caseCode} > Full Report`.
- Title bar: `Full Forensic Examination Report`, `{caseRecord.title} · {caseCode}`, live status badge (`DRAFT — REVIEW REQUIRED` in amber or `REVIEWED — {DISPOSITION}` in green/rose/blue), **`← Back to Findings`** (returns to `workbench`), **`Save Draft`** (persists `reportDraft` to SQLite), **`Export PDF`** (generates standalone formal `.pdf`), and `⋮` secondary menu (`Export Verified Package`, `Print Sheet`, `Mark Reviewed / Unlock Draft`).
- Mode Switcher Tabs: **`Documentation`** and **`Inspection`**.

### 2.2 Mode A: `Documentation` (Court-Ready 9-Section Report Sheet — Mockup Image 2)
- **3-Column Layout (`220px | minmax(0, 1fr) | 280px`)**:
  - **Left Rail (`REPORT CONTENTS`)**: Clickable table of contents (Sections 1–9) scrolling cleanly to each section on the formal white report sheet and syncing the active section pill:
    1. `Executive Summary`
    2. `Scope & Questions`
    3. `Evidence Register`
    4. `Acquisition & Chain of Custody`
    5. `Examination Methods`
    6. `Findings & Supporting Exhibits`
    7. `Limitations & Alternative Explanations`
    8. `Examiner Review & Disposition`
    9. `Package Manifest`
  - **Center Toolbar + Formal White Paper Sheet**:
    - Controls: Previous/Next section buttons (`<`, `Section / Page X of 9`, `>`), Zoom (`-`, `90%`, `+`), `Fit to Page`, `Print`.
    - Clean formal white A4/Letter sheet rendered with `KalDrishti · Digital Forensics Platform` letterhead, metadata header table (`Report ID`, `Case ID`, `Case Title`, `Revision`, `Report State`), screening disclaimer box, and all 9 sections populated strictly from stored `CaseRecord`, `Evidence`, `Run.tasks`, `Run.events`, `Run.reviews`, `SidecarChecks`, and `CaseRecord.reportDraft`.
  - **Right Validation Rail**:
    - `REPORT VALIDATION`: Live status badges (`Evidence references`, `Hash records`, `Chain of custody`, `Finding links`, `Examiner disposition`, `Manifest`).
    - `LINKED EVIDENCE`: Every case file with real `Open evidence ->` button switching directly to `Inspection > Viewer` on that item.
    - Draft reminder note cleanly explaining final seal requirements.

### 2.3 Mode B: `Inspection` (8-Sub-Tab Interactive Forensic Studio — Mockups 1, 3, 4)
Sub-tab bar: **`Viewer`**, **`Frame Analysis`**, **`Region Analysis`**, **`Forensic Layers`**, **`Comparison`**, **`Metadata`**, **`AI Traces`**, **`Annotations`**.

1. **`Viewer` (Mockups 1, 3, 4 Combined)**:
   - Left (`275px`): Searchable & type-filterable **Evidence List (`+ Add`)**, adaptive **Evidence Details** (Format, Size, Duration/Resolution/FPS/Dimensions/Pages, copyable SHA-256, `Integrity`, `C2PA`), and **Evidence Actions** (`View Metadata`, `Extract Frames / Maps`, `Generate Hash`, `Verify C2PA`, `Compare`, `Add Annotation`).
   - Center (`minmax(0, 1fr)`): Media player (`kaldrishti-media://` video/audio with playback rate/controls, or image/keyframe canvas with bounding boxes & zoom), **Timeline & Keyframes** strip (flagged/caution marker pins + scrollable keyframe carousel), and bottom 5-tab mini drawer (`Analysis Details`, `Model Results`, `Forensic Visuals`, `Metadata & Hashes`, `Observations`).
   - Right (`310px`): **Forensic Findings** (Confidence Score `%`, Verdict, `Detection Breakdown` horizontal bars from real completed checks), interactive **Examiner Disposition** radio selector + note box (`Not reviewed`, `Confirm`, `Reject`, `Inconclusive`, `Needs further examination`), **Current Frame / Item Quick Analysis**, and **Linked Evidence** shortcuts (`#F-01`, `#F-02`...).
2. **`Frame Analysis`**: Sortable table + SVG **Temporal Consistency Curve** plotting real `temporalSegments` / `frameScores` / model scores across frames or windows, with stream telemetry (`FPS`, `Frame Count`, `Duration`, `Codec`) and click-to-jump keyframe preview.
3. **`Region Analysis`**: Annotated preview + detailed ROI/Face crop grid showing normalized box coordinates, pixel dimensions, per-face `DFD-HR` / `SBI` scores, `YuNet` proposal confidence, and video temporal peak regions.
4. **`Forensic Layers`**: Split-view diagnostic comparator letting the examiner choose any generated artifact (`TruFor Anomaly`, `MVSS-Net`, `DinoLizer`, `Optical Flow`, `Frame Difference`, `Local Residual`, `2D FFT Spectrum`, `JPEG Recompression`, `Audio Spectrum`, `Document Audit`) with opacity blend slider and per-technique interpretation note.
5. **`Comparison`**: Interactive Reference Comparison studio (`+ Add Reference`, reference selector, swipe `Reveal Slider`, Difference Overlay visualization, RANSAC/SIFT inliers & transformation metrics).
6. **`Metadata`**: Complete file, geometry (`storageSize`, `orientedSize`, `exifOrientation`), container/PDF/DOCX/audio headers, copyable full SHA-256, offline C2PA credentials report, and `.c2pa` sidecar validator.
7. **`AI Traces`**: Mathematical synthesis breakdown of `W4 (70% Smaug + 30% SwinV2)` & `W1` cross-check blends, per-crop logits (`Smaug` 3-crop scores), `SwinV2` JPEG-75 stability delta, hardware device (`CPU`/`CUDA`), and pinned model SHA-256 inventory manifest.
8. **`Annotations`**: Unified review & corroboration tab combining Check-level Examiner Notes (`Run.reviews`), Case Notes (`CaseRecord.notes`), saved **Disposition Rationale**, Sidecar checks, and Online Source Verification records.

---

## 3. Navigation & Test Preservation
- In `src/renderer.tsx`, `screen === 'case-report'` renders `<CaseReportView />` whenever triggered from Case Workspace (`Full Report`, `Generate Report`, or Case `Reports` view). Quick Analysis continues to render its streamlined `<FullReportView />`.
- Existing `tests/desktop.mjs` anchors remain 100% untouched and verified alongside new unit tests for `reportDraft` persistence and `CaseReportView` PDF HTML generation / build checks.
