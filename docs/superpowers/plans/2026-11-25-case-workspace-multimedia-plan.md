# KalDrishti Case Workspace & Adaptive Multi-Media Forensics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the multi-media backend (`worker/media_forensics.py` + `store.ts` + `main.ts` + `contracts.ts`) and replace the legacy case workbench with an 8-tab adaptive **Case Workspace** (`Overview`, `Evidence`, `Analysis`, `Findings`, `Timeline`, `Team`, `Notes`, `Reports`) across still images, video (keyframe sampling), audio, and documents.

**Architecture:** Isolate multi-media extraction, waveform/document preview rendering, optical-flow/frame-difference temporal telemetry, and multi-keyframe vision aggregation in `worker/media_forensics.py` called by `worker/analyze.py`. Extend `CaseRecord` / `Evidence` / `Observation` contracts and add a sandboxed `kaldrishti-media://` protocol in `src/main.ts` for streaming preserved video/audio. Implement `<CaseWorkspaceView />` cleanly in `src/case-workspace.tsx` (wired into `src/renderer.tsx`) and style in `src/style.css`.

**Tech Stack:** Electron 42, React 19, TypeScript, Vite, Node SQLite (`node:sqlite`), Python (`runtime/python.exe` with `cv2 4.11.0`, `numpy 1.26.4`, `Pillow 12.3.0`), Playwright desktop suite.

**Spec:** `docs/superpowers/specs/2026-11-25-case-workspace-multimedia-design.md`

## Global Constraints
- Maintain strict offline worker isolation (`socket.connect` blocked by `sys.addaudithook(offline)`).
- Never invent confidence/anomaly scores; every check result, timeline segment, bounding box, and progress bar derives from actual worker outputs or stored records.
- Preserve all Playwright desktop workflow selectors in `tests/desktop.mjs` (`Add questioned images`, `Add reference images`, `Compare`, `Reference image reveal`, `Run analysis`, `C2PA Content Credentials`, `SIFT reference alignment`, `Examiner notes`, `Save note`, `Export report`, `Include evidence`, `Choose export folder`, `Cases`).
- Keep `D:\KalDrishti-Rebuild` and `C:\Users\bhavy\.gemini\antigravity\worktrees\KalDrishti-Rebuild\fix_app_icon` synced.

## Review Focus
1. Corrupted or unsupported video/audio/document uploads fail safely with a clean error message during `inspect` without leaving partial case folders behind.
2. Very short videos (`< 5` frames or 1-frame MP4) extract available frames cleanly without index errors or divide-by-zero in FPS/duration/optical flow.
3. Non-PCM audio formats (MP3/M4A without local decoder) parse header/container metadata and degrade gracefully to waveform energy envelope or explicit coverage limits instead of crashing.
4. Selecting a subset of evidence in Analysis runs ONLY selected questioned items (or all if unspecified), and switching between multiple evidence items in Findings updates verdict, preview, timeline, maps, and examiner notes without stale cross-item state.
5. Clicking **Create Case** in `CreateCaseView` lands directly on the `Overview` tab with the dismissible `"Case Created Successfully"` banner and real Evidence/Team/Activity state.

---

### Task 1: Multi-Media Python Worker (`worker/media_forensics.py` + `worker/analyze.py` + tests)
**Files:**
- Create: `worker/media_forensics.py`
- Modify: `worker/analyze.py`
- Create: `tests/media-forensics.mjs`

**Steps:**
- [ ] Write failing tests in `tests/media-forensics.mjs` verifying video inspection (5 keyframes, duration, FPS, `temporalSegments[]` + optical flow / frame-diff maps), WAV audio inspection (sample rate, channels, duration, waveform preview, spectral flux `temporalSegments[]`), PDF/DOCX structural inspection (EOF save counts / DOCX XML props, `preview.jpg`), and graceful failure on corrupt files.
- [ ] Run `node --test tests/media-forensics.mjs` (expect FAIL since `media_forensics.py` is not written yet).
- [ ] Implement `worker/media_forensics.py` with clean documented hooks (`inspect_media`, `extract_video_frames`, `analyze_video_physical`, `analyze_audio_physical`, `analyze_document_physical`, `aggregate_frame_results`) using `cv2`, `numpy`, `PIL`, `wave`, `zipfile`, `zlib`, `xml.etree`.
- [ ] Wire `worker/media_forensics.py` into `worker/analyze.py` (`inspect`, `physical`, `compare`, and vision model frame aggregation for `mediaKind === 'video'`, returning `inapplicable` for vision models on `audio`/`document`).
- [ ] Run `node --test tests/media-forensics.mjs` and confirm all tests pass.

### Task 2: TypeScript Contracts, Storage, Protocol & IPC (`src/contracts.ts`, `src/store.ts`, `src/main.ts`, `src/preload.ts`)
**Files:**
- Modify: `src/contracts.ts`
- Modify: `src/store.ts`
- Modify: `src/main.ts`
- Modify: `src/preload.ts`

**Steps:**
- [ ] Extend `contracts.ts` with `MediaKind`, `CaseNote`, `TemporalSegment`, `RegionFinding`, `KeyFrameInfo`, extended `Evidence` & `Observation` & `CaseRecord`, and `WorkspaceAPI` methods (`addCaseNote`, `pickMediaFiles`, updated `start` with `evidenceIds?`, `caseMediaUrl`).
- [ ] Update `store.ts`: `add()` detects extension/mediaKind cleanly, persists `keyFrames` + video/audio/document metadata from `inspect`, supports up to 250 MB for non-image media, supports optional `evidenceIds` in `plan`/`start`, adds `addCaseNote()`, and handles keyframe artifacts in `artifactEntries()`.
- [ ] Update `main.ts` & `preload.ts`: register sandboxed `kaldrishti-media://` protocol (streaming/byte-range serving of strictly verified case evidence files), expand upload picker filters to Images + Videos + Audio + Documents (and update `pickImageFiles` -> `pickMediaFiles` alias keeping backwards compatibility), and expose `addCaseNote` + `evidenceIds` in `start`.
- [ ] Add multi-media case lifecycle test coverage in `tests/workspace.mjs` and run `npm test`.

### Task 3: 8-Tab Case Workspace UI (`src/case-workspace.tsx`, `src/renderer.tsx`, `src/style.css`)
**Files:**
- Create: `src/case-workspace.tsx`
- Modify: `src/renderer.tsx`
- Modify: `src/style.css`

**Steps:**
- [ ] Build `<CaseWorkspaceView />` in `src/case-workspace.tsx` implementing:
  - Dismissible `"Case Created Successfully"` banner + Case Header + 8 tabs (`Overview`, `Evidence`, `Analysis`, `Findings`, `Timeline`, `Team`, `Notes`, `Reports`).
  - **Overview** (Image 1): 4 KPI cards, 4-step Investigation Pipeline, Evidence list card, Team list card, Case Notes card, Quick Actions, Case Activity feed.
  - **Evidence**: Questioned/Reference manager, SHA-256 copy, reference selection, `.c2pa` sidecar validator, Online Source Search consent panel (preserving exact test labels/selectors).
  - **Analysis** (Image 2): Multi-evidence checkbox selector + `<- 1 / N ->` pager, `Analysis Scope`, playable `<video>`/`<audio>`/`<img>`/doc viewer + active `SegmentedProgress`, right `Analysis Pipeline` + `Live Analysis Log`, bottom real `System Utilization` via `api.metrics()`.
  - **Findings** (Images 3, 4, 5, 6): Multi-evidence selector + `<- 1 / N ->` pager, honest Forensic Verdict banner, interactive `Evidence Preview` (`Original / Input`, `Annotated / Heatmap` with bounding-box overlays, `Compare` slider, keyframe strip), adaptive `Evidence Details` & `Key Findings` & `Media Integrity` tailored to `mediaKind`, color-coded `Evidence Timeline` (Image 5), and `Tampering & Local Maps` explorer (Image 6) + `Face Analysis`, `Media Integrity`, and `Model Results` tabs + Examiner Notes.
  - **Timeline**, **Team**, **Notes**, **Reports** tabs cleanly integrated.
- [ ] Update `src/renderer.tsx`: wire `<CaseWorkspaceView />` into `screen === 'workbench'`, preserve `createdCaseId` banner trigger on `CreateCaseView` submission, and allow `CreateCaseView` Step 2 (`pickMediaFiles`) to attach videos/audio/documents/images cleanly.
- [ ] Add Ice-Slate/Cobalt-Blue responsive CSS in `src/style.css` covering every Case Workspace tab and media preview component.

### Task 4: Verification, Visual Inspection, Worktree Sync & Installer Packaging
**Files:**
- Verify: `D:\KalDrishti-Rebuild` & `C:\Users\bhavy\.gemini\antigravity\worktrees\KalDrishti-Rebuild\fix_app_icon`

**Steps:**
- [ ] Sync all created/modified `src/`, `worker/`, `tests/`, and `docs/` files to `fix_app_icon`.
- [ ] Run `npm test` (unit tests including `media-forensics.mjs`) and `npm run test:desktop` (Playwright E2E).
- [ ] Capture and inspect Playwright screenshots across **Case Overview** (after creation banner), **Analysis** tab, and **Findings** tab (multi-evidence switcher, annotated preview, timeline bar, and tampering maps explorer).
- [ ] Remove any temporary verification PNGs/scripts, run `npm run package:win`, stop running `KalDrishti` processes, and silently install `KalDrishti Setup 0.1.0.exe /S` (exit code 0).
