# KalDrishti Design System (`DESIGN.md`)

## 1. Visual Direction & Forensic Principles

KalDrishti is a local-first Windows desktop forensic examination workstation. Its interface follows a **clinical, evidence-first light-workbench** aesthetic: crisp white panels on a cool slate-mist canvas (`#f1f5f7`), deep navy-slate ink (`#152e40`), and restrained forensic teal (`#006e68`) as the primary operational accent.

Every surface adheres to **forensic truthfulness**:
- **Evidence-backed assessments**: Image assessments (`assessImage`) aggregate integrity, C2PA provenance, sidecars, synthesis, localization maps, face crops, scene review, reference comparison, and source corroboration. No single uncalibrated logit is presented as a standalone proof of authenticity or manipulation.
- **Honest alignment boundaries**: Registered reference wipe and difference layers appear only when `compare` has produced a verified `registeredComparison` artifact pair on the aligned working grid. Unaligned, failed, mismatched, or non-image items display explicit state banners and never fabricate aligned overlays.
- **Non-image & legacy preservation**: Video, audio, and document evidence retain their native players, keyframe strips, timed transcripts/intervals, and structural inspection views; older runs without `findingReviews` or `registeredComparison` degrade gracefully.
- **Explicit reviewer accountability**: Finding-specific reviews (`FindingReview`) bind each examiner decision (`confirm`, `reject`, `inconclusive`, `needs_examination`) and rationale to operation-specific evidence (`taskId`, `artifactId`, `regionId`, `referenceId`, `sidecarId`, or `sourceUrl`).

---

## 2. Color & Surface Tokens

### Core Tokens (`src/style.css`)
| Token | Value | Role |
|---|---|---|
| Canvas Background | `#f1f5f7` | App background behind workspace cards |
| `--surface` | `#ffffff` | Primary card, rail, and report paper surface |
| `--ink` | `#152e40` | Primary body & heading ink (deep slate-navy) |
| `--muted` | `#526775` | Secondary metadata, labels, and timestamps |
| `--line` | `#d7e2e8` | Panel borders, dividers, and table hairlines |
| `--teal` | `#006e68` | Primary actions, active nav, focus & range accents |
| `--teal-bg` | `#e2f3f0` | Active navigation pill background |
| `--canvas` | `#202a35` | Dark inspection stage viewport backdrop |
| `--radius` | `12px` | Standard panel border radius |

### Semantic Status & Assessment Tones (`examination-workspace.css`, `examination-report.css`, `evidence-inspector.css`)
- **Informational / Neutral (`slate` / `blue`)**:
  - Neutral slate banner: `#f8fafc` -> `#ffffff`, border `#cbd5e1`
  - Active/Running/Info blue: background `#eff6ff`, border `#bfdbfe`, ink `#1d4ed8` / `#1e40af`
- **Caution / Inconclusive / Review Suggested (`amber`)**:
  - Background `#fffbeb` -> `#fefce8`, border `#fde68a`, ink `#b45309` / `#92400e`
- **Flagged / Error (`rose`)**:
  - Background `#fef2f2` -> `#fff5f5`, border `#fecaca`, ink `#b91c1c` / `#dc2626`
- **Verified / Clear (`green`)**:
  - Background `#ecfdf3`, border `#bbf7d0`, ink `#16a34a` / `#166534`

### Inspection Stage Backdrop (`evidence-inspector.css`)
- Dark stage frame (`#202a35`) with subtle 16 px transparency checkerboard for aligned reference regions outside the registered overlap mask, so unmapped pixels are visually unmistakable.

---

## 3. Typography & Hierarchy

- **UI Font Stack**: `'Segoe UI', system-ui, sans-serif` at `14px` base (`line-height: 1.55` for body copy).
- **Monospace Stack**: `Consolas, monospace` for SHA-256 digests, task/artifact/case IDs, and technical JSON records (`overflow-wrap: anywhere` / `word-break: break-all` for full digests).
- **Type Scale**:
  - Page H1: `36px`, weight `640`, tracking `-1.25px`, line-height `1.14`
  - Workbench Header H1: `28px`; Report Topbar H1: `20px`, weight `760`
  - Section H2: `18px`, weight `650`; Report Section H3: `14.5px`, weight `760`
  - Card H3 / Subheading: `15px`, weight `650`
  - Micro labels & uppercase kickers: `10.5px–11.5px`, weight `700–760`, tracking `0.05em–0.12em`

---

## 4. Core Layout Patterns

1. **Application Shell (`src/renderer.tsx`)**:
   - Sticky `80px` left navigation rail (`Workspace`: Dashboard, Analysis [New Analysis, History, Live analysis], Integrations; `Investigation`: Evidence, Cases [Case Reports], Quick analysis [Quick Reports]; Footer: Settings, Help & Support).
   - Sticky `58px` topbar with clickable breadcrumbs, local-workspace status dot, notification popover, and workstation profile popover.
2. **Quick Results (`src/examination-workspace.tsx`, `src/examination-workspace.css`)**:
   - Full-width hero header + assessment banner (`ew-assessment-banner`) + reference pairing strip (`ew-ref-bar`).
   - Asymmetric two-column grid (`ew-grid`): left/main `EvidenceInspector` + collapsible SHA-256 / C2PA sidecar / consented online source verification drawer; right column `ImageFindings` with per-finding `Inspect finding`, `Compare reference`, and inline `Review finding` decision/rationale form.
   - Preserved `audio` and `video`/`document` views for non-image screening.
3. **Case Findings (`src/case-workspace.tsx`)**:
   - Shares `EvidenceInspector` and `ImageFindings` for still-image evidence alongside reference pairing, coverage/abstention callouts, and collapsible technical check inspector & examiner notes.
   - Preserves dedicated multimedia inspection stages for video (HTML5 player, sampled keyframes, timed region overlays, temporal consistency chart), audio (`AudioResults` seekable findings), and documents.
4. **Evidence Inspector (`src/evidence-inspector.tsx`, `src/evidence-inspector.css`)**:
   - Toolbar: evidence identity, registered comparison layer switcher (`Wipe`, `Questioned`, `Reference`, `Difference`, `Overlap`) or exhibit switcher (`Original`, `Exhibit`), and viewport controls (`Fit`, `100%`, Zoom Out/In, `Pan`, `Reset pan`).
   - Interactive stage: pointer drag-to-pan, wheel zoom, keyboard shortcuts (`+`/`-`, `0` Fit, `1` 100%, Arrow keys to pan or adjust wipe), draggable/keyboard-accessible `role="slider"` comparison wipe divider, normalized face-crop overlay boxes, and registered comparison scope/metric footer (`alignment`, `inliers`, `overlapRatio`, `meanDifference`, `maxDifference`).
5. **Canonical Examination Report (`src/case-report.tsx`, `src/examination-report.css`)**:
   - 3-column studio layout (`232px` 9-section outline rail | centered A4-proportioned `er-paper-sheet` with zoom & print | `316px` Examiner Disposition, Evidence Inclusion checkboxes, Report Validation, and Exact Evidence Links).
   - Both on-screen documentation, printed sheet (`@media print`), PDF export (`buildPdfHtml`), and verified folder HTML export (`store.ts` `exportRun`) emit consistent assessment findings, limitations, and finding-specific examiner reviews (with summary exports redacting reviews when `includeOriginals` is false).

---

## 5. Accessibility, Scaling & Motion

- **Focus & Keyboard**: `:focus-visible` uses a `2px solid #118b85` outline with `3px` offset. All tabs, wipe sliders, radio disposition pills, and inspector viewports support full keyboard control.
- **Reduced Motion**: Respects `prefers-reduced-motion: reduce` (skips the opening intro video and avoids distracting motion).
- **Responsive Breakpoints**: Collapses multi-column grids cleanly below `1280px` / `1120px` / `640px`, with `overflow-wrap: anywhere` on long filenames and SHA-256 hashes.
- **Print Fidelity**: `@media print` hides navigation rails, toolbars, sidebars, and `.er-no-print` buttons while preserving `break-inside: avoid` on evidence cards and exhibits.
