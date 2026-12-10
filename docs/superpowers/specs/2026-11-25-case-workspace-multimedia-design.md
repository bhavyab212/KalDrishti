# KalDrishti Case Workspace & Adaptive Multi-Media Forensics Design Spec

**Date:** 2026-11-25
**Scope:** Replace the legacy single-pane examination workbench (`screen === 'workbench'`) with an 8-tab Case Workspace (`Overview`, `Evidence`, `Analysis`, `Findings`, `Timeline`, `Team`, `Notes`, `Reports`) supporting multi-evidence selection, live runtime utilization, visual annotation overlays, and adaptive multi-media support (Images, Video via keyframe sampling, Audio, and Documents) with an isolated video/media adapter (`worker/media_forensics.py`) structured for future deep video analysis backends.

---

## 1. Architecture Overview

KalDrishti remains an offline-first Electron + Python desktop workstation. All media files continue to be ingested through `store.ts` with SHA-256 byte preservation inside `<storage>/cases/<caseId>/evidence/<evidenceId>/`.

### Core Architectural Extensions
1. **Multi-Media Contracts (`src/contracts.ts`)**
   - Add `MediaKind = 'image' | 'video' | 'audio' | 'document'`.
   - Extend `Evidence` with optional backward-compatible fields:
     - `mediaKind?: MediaKind`
     - `durationSec?: number`, `fps?: number`, `frameCount?: number`
     - `sampleRate?: number`, `channels?: number`
     - `pageCount?: number`, `codec?: string`
     - `keyFrames?: Array<{ index: number; timeSec: number; label?: string; artifact: Artifact }>`
   - Extend `CaseRecord` with optional `notes?: Array<{ id: string; at: string; author: string; text: string }>`.
   - Extend `Observation` with optional `temporalSegments?: Array<{ index: number; label: string; startSec?: number; endSec?: number; score: number; status: 'clear' | 'caution' | 'flagged' }>` and `regions?: Array<{ id: string; label: string; box: [number, number, number, number]; score: number; kind?: string }>` so Image 4/5/6 overlays and timelines are driven purely by real measurements.
   - Add `WorkspaceAPI.addCaseNote`, `WorkspaceAPI.pickMediaFiles` (with media-kind aware filters), and `WorkspaceAPI.start(caseId, referenceId?, mode?, evidenceIds?)` so examiners can run analysis on all or a chosen subset of attached questioned evidence.

2. **Media Sandbox Protocol (`src/main.ts` & `src/store.ts`)**
   - Register a custom Electron protocol `kaldrishti-media://case/<caseId>/evidence/<evidenceId>/<filename>` backed by strict UUID validation (`readId`), path traversal checks, and serving only files inside the case's preserved evidence directory so `<video>` and `<audio>` HTML5 elements play/seek cleanly without buffering 250 MB into memory.
   - Raise single-file size limit for non-image media in `store.ts` to `250 MB` while keeping `60 MB` for still images.

3. **Modular Python Media Forensics Adapter (`worker/media_forensics.py` + `worker/analyze.py`)**
   - Keep `worker/analyze.py`'s existing offline sandbox (`socket.connect` audit hook) and still-image pipeline (`inspect`, `compare`, `physical`, and all 10 Torch models) intact.
   - Add `worker/media_forensics.py` as a clean, isolated module handling:
     - **Video (`.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`) via bundled `cv2 4.11.0`:**
       - `inspect_video`: reads resolution, FPS, frame count, duration, codec FourCC, generates `preview.jpg`, and extracts up to 5 evenly-spaced keyframes (`keyframe-00.jpg` .. `keyframe-04.jpg`).
       - `analyze_video_physical`: computes frame-to-frame luminance delta maps, Farneback dense optical flow magnitude (`optical-flow.png`), difference heatmap (`difference-map.png`), keyframe anomaly timeline (`temporalSegments[]`), and top localization bounding boxes (`regions[]`).
       - Keyframe routing in `analyze.py`: when a vision detector (`screen`, `swin`, `detectra`, `commfor`, `dima`, `generative`, `tamper`, `mvss`, `faces`, `sbi`) runs on a video evidence item, `analyze.py` evaluates its extracted keyframes, aggregates the peak/mean scores honestly, attaches `frameScores[]` + the highest-signal annotated overlay (`*-overlay.jpg`), and states `"Sampled 5 keyframes via worker/media_forensics.py; deep full-stream video models can plug into analyze_video_stream()."`
     - **Audio (`.wav` via stdlib `wave` + container parsers for `.mp3/.flac/.ogg/.m4a`, with optional offline `ffmpeg` decode when present on system PATH):**
       - `inspect_audio`: extracts sample rate, channels, duration, codec, container tags, and renders a clean waveform + spectral overview image (`preview.jpg`).
       - `analyze_audio_physical`: computes windowed RMS & spectral flux across segments (`temporalSegments[]`) to surface amplitude/spectral discontinuities and splice candidates alongside an energy/spectrogram artifact map (`audio-spectrum.png`). Vision-only neural models cleanly report `inapplicable`.
     - **Documents (`.pdf`, `.docx`, `.txt`, `.md` via Python stdlib `zlib`, `zipfile`, `xml.etree.ElementTree`):**
       - `inspect_document`: extracts page/word/line counts, creator/producer/author metadata, timestamps, incremental EOF trailer markers (PDF), revision/embedded media counts (DOCX), and renders a clean Document Summary Card image (`preview.jpg`).
       - `analyze_document_physical`: audits structural consistency, multiple EOF save counts, creator/producer mismatches, and embedded binary streams. Vision-only neural models cleanly report `inapplicable`.

---

## 2. Case Workspace UI Design (`src/renderer.tsx` & `src/style.css`)

Clicking **Create Case** (from Step 1 quick create or Step 4 Review & Create) or opening any case from **Cases** / **Dashboard** navigates to `screen === 'workbench'`, rendered by `<CaseWorkspaceView>`:

### Persistent Workspace Chrome & Header
- Dismissible **Case Created Successfully** confirmation banner shown immediately after `CreateCaseView` submission (includes copyable `Case ID` and `View All Cases ->` shortcut).
- Case Header: Category icon tile, Case Title (`<h1>`), `KD-CASE-...` code, category pill, priority badge, status pill (`Active` / `Completed` / `On Hold`), created timestamp, and top-right actions (`Compare`, `Export Report`, `Full Report` / `Run Forensic Analysis`).
- **8-Tab Navigation Strip:** `Overview` | `Evidence` | `Analysis` | `Findings` | `Timeline` | `Team` | `Notes` | `Reports`.

### Tab 1: `Overview` (Reference Mockup 1)
- 4 KPI Cards: `Evidence Items`, `Analyses Running`, `Findings` (flagged/completed count), `Investigation Progress %`.
- `Investigation Pipeline` 4-step live tracker: `Evidence Ingestion` → `Forensic Analysis` → `Findings & Correlation` → `Report & Closure`.
- `Evidence` card (list of ingested items with thumbnail, type, size, `Ingested` pill, and `View All ->` tab link).
- `Team` card (member avatars, roles, and `Manage ->` link to `Team` tab).
- `Case Notes` card (lists `CaseRecord.notes` with inline quick `Add Note` drawer/input).
- Right column: `Quick Actions` (`Run Forensic Analysis`, `Add Evidence`, `Manage Team`, `Add Note`, `Generate Report`) + `Case Activity` chronological feed.

### Tab 2: `Evidence`
- Preserves and upgrades full workbench evidence management:
  - Questioned evidence section (`Add questioned images` button + multi-media upload) and Reference evidence section (`Add reference copies` button, selectable comparison toggle).
  - Real SHA-256 digest & copy control, file metadata table, `.c2pa` Content Credentials sidecar validator (`Select and validate sidecar`), and Online Source Verification (`Prepare text search`, `Prepare image search`, consent card, manual source logger).

### Tab 3: `Analysis` (Reference Mockup 2)
- Header status card: Progress ring (`pct%`), `"Forensic Analysis in Progress"` (or Ready/Complete state), live Elapsed Time clock, Estimated Remaining indicator, and `Stop Analysis` / `Run Forensic Analysis` action.
- Left column:
  - `Evidence for Analysis (N)`: Checkboxes per questioned item allowing examiners to include/exclude specific items before launching a run + click any item to preview it in the center pane.
  - `Analysis Scope`: Dynamic list of checks applicable to the selected evidence (`Whole-Image Synthesis`, `Tampering & Localization`, `Face Manipulation`, `Media Integrity (Hash & C2PA)`, `Temporal & Physical Diagnostics`).
- Center column:
  - Active Evidence Player/Viewer with `<- 1 / N ->` multi-evidence pager (`video` HTML5 player via `kaldrishti-media://`, `<audio>` player, high-res `<img>`, or document card) + `"Currently Running"` task card with animated `SegmentedProgress`.
- Right column:
  - Real-time `Analysis Pipeline` stage breakdown mapped from `run.tasks` + `Live Analysis Log` mapped from `run.events`.
- Bottom strip:
  - `System Utilization (Analysis Runtime)` polling real `api.metrics()` for CPU %, GPU/CUDA %, VRAM GB, and RAM GB.

### Tab 4: `Findings` (Reference Mockups 3, 4, 5, 6 — Adaptive Multi-Media)
- **Evidence Switcher Bar** (shown whenever case has questioned/analyzed items; highlights `1 / N` pager + pill strip when multiple items exist so examiners can inspect each item independently).
- **Honest Forensic Verdict Banner**: Displays real status (`Signal Flagged` / `Not Flagged` / `Inconclusive` / `Completed`), composite confidence/score bar, and primary finding summary from the selected evidence's tasks.
- **Top 3-Column Inspection Grid**:
  1. **Evidence Preview (`Mockup 3 + Mockup 4`)**:
     - Layer pills: `Original / Input`, `Annotated / Heatmap` (renders real TruFor/MVSS/DinoLizer overlay + SVG bounding boxes from `regions[]` / `faces[]` with real score pills like `Face 1 · 94.1%` or `Region · 89.2%`), and `Compare` (SIFT reference reveal slider when reference selected).
     - Bottom strip for multi-frame / keyframe media (`Key Frames / Sampled Views` + `<- 1 / K ->` navigation highlighting keyframe timestamps & scores).
  2. **Key Findings Checklist**: Adaptive status rows for `MediaKind`:
     - Image: `Whole-Image Synthesis`, `Local Tampering`, `Generative Edits`, `Face Manipulation`, `Media Integrity (SHA-256)`, `C2PA / Provenance`, `Reference Comparison`.
     - Video: Adds `Temporal Consistency` + `Frame Anomaly Scan`.
     - Audio: `Audio Integrity & Container`, `Spectral / Splice Check`, `C2PA / Metadata`.
     - Document: `File Integrity`, `Incremental Save Check`, `Metadata & Producer Audit`, `Embedded Assets`.
  3. **Right Rail (`Evidence Details`, `Media Integrity`, `Investigation Impact`)**: Adaptive metadata key-values tailored to `mediaKind` (Dimensions/Format for Images; Codec/FPS/Duration/Resolution for Video; Sample Rate/Channels/Duration for Audio; Pages/Producer/Creator for Documents) + copyable SHA-256 + honest coverage limit note.
- **Evidence Timeline Card (`Mockup 5`)**:
  - Visualizes `temporalSegments[]` across duration for Video/Audio (or per-model/per-crop signal distribution for Images) with Green (`< 0.30`), Amber (`0.30–0.49`), and Red (`>= 0.50`) segments and timestamp markers.
- **Detailed Analysis & Tampering Workspace (`Mockup 3 + Mockup 6`)**:
  - Sub-tabs dynamically filtered by `mediaKind`:
    - `Tampering & Maps` (**Mockup 6 style**): artifact selector pills (`Frame Difference`, `Optical Flow`, `TruFor`, `MVSS-Net`, `DinoLizer`, `Local Residual`, `Frequency Spectrum`, `JPEG Recompression`, `Reference Diff`) + side-by-side `Original` vs `Selected Map/Overlay` + right-side **Scored Regions / Metrics** list + click-through inspection.
    - `Face Analysis`: Side-by-side face crop table & visual boxes (`DFD-HR` & `SBI`).
    - `Media Integrity`: Detailed EXIF/container inspection, `.c2pa` sidecar checks, online source verification.
    - `Model Results`: Per-model score cards + examiner observation notes (`Save note` on active task).

### Tabs 5–8: `Timeline`, `Team`, `Notes`, `Reports`
- `Timeline`: Full `<Audit>` lifecycle milestones + filterable `run.events` log.
- `Team`: Add/remove team members, assign roles (`Owner`, `Investigator`, `Analyst`, `Reviewer`), configure `accessLevel` (`Team Only`, `Private`, `Organization`).
- `Notes`: Case-level investigation notes (`CaseRecord.notes`) + per-task examiner notes (`Run.reviews`).
- `Reports`: Case run history + **Full Report**, **Export Report Package**, JSON export, and Print trigger.

---

## 3. Compatibility & Verification Plan
- **Test Anchors Preserved:** Keep exact accessible names/labels relied on by `tests/desktop.mjs`: `Add questioned images`, `Add reference images`, `Compare` + `Reference image reveal` slider, `Run analysis`, `C2PA Content Credentials`, `SIFT reference alignment`, `Examiner notes` + `Save note`, `Export report` + `Include evidence` + `Choose export folder`, and `Cases` navigation. Notice `Quick Actions` and `Evidence` tab expose `Add questioned images` / `Add reference images` / `Compare` / `Run analysis` cleanly, auto-switching to `Analysis` when running and making `Findings` + examiner notes directly accessible upon completion.
- **Automated Tests:** Add unit tests in `tests/` covering `worker/media_forensics.py` (video keyframe extraction via OpenCV, WAV audio inspection & spectral timeline, PDF/DOCX structural checks) alongside `npm test` and `npm run test:desktop`.
