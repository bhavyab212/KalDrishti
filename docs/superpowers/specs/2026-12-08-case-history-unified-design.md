# Unified Case History Design

**Date:** 2026-12-08
**Scope:** Merge `Analysis History` (`HistoryView`) and `Cases` (`CasesView`) into a single unified **Case History** tab under `INVESTIGATION`.

---

## 1. Purpose & Motivation

Previously, KalDrishti separated **Analysis History** (under `ANALYSIS`, listing `Run[]` executions across forensic and quick runs) from **Cases** (under `INVESTIGATION`, listing `CaseRecord[]` dossiers). Examiners investigating a case had to switch across two separate sidebar sections to connect a case to its chronological runs, while quick screening runs lived only in `Analysis History` or `Quick Reports`.

Merging both views into **Case History** eliminates navigation duplication while preserving full run-level traceability and standalone Quick Screening visibility.

---

## 2. Navigation & Routing Changes

### 2.1 Side Panel (`src/renderer.tsx`)
- **ANALYSIS:** Remove `Analysis History`. Keep:
  - `New Analysis` (elevated highlight)
  - `Live Analysis` (with real-time `LIVE` indicator when runs are active or the meeting monitor is connected)
  - `Quick Analysis` (elevated highlight)
- **INVESTIGATION:** Rename `Cases` → **`Case History`**, keeping the `FolderOpen` icon and active highlight for `cases`, `workbench`, `case-report`, and the unified `Case History` screen.

### 2.2 Screen State & Deep-Link Mapping (`App` in `src/renderer.tsx`)
- Remove `'history'` from the `screen` union type; route all case and run history navigation to `screen === 'cases'`.
- Add `caseHistoryLens: 'cases' | 'runs'` state in `App` (default `'cases'`), passed to `CaseHistoryView`.
- Add helper navigation callbacks:
  - `goCases()` → sets `caseHistoryLens` to `'cases'` and `screen` to `'cases'`.
  - `goRunHistory(nextRunFilter = 'all')` → sets `runFilter`, sets `caseHistoryLens` to `'runs'`, and sets `screen` to `'cases'`.
- **Entry Point Updates:**
  - `DashboardView`:
    - `Total Cases` KPI & `Recent cases → View all` → `goCases()` (`'cases'` lens).
    - `Total Analyses` / `Screened` KPIs & `Recent analysis → View all` → `goRunHistory()` (`'runs'` lens).
  - **Topbar Recent Activity popover:** `"View full history"` → `goRunHistory()` (`'runs'` lens) and closes popover.
  - **Breadcrumbs & `SCREEN_LABELS`:** Update `SCREEN_LABELS.cases` and parent breadcrumb buttons on `new-case`, `case-reports-list`, `workbench`, and `case-report` from `'Cases'` to `'Case History'`.
  - **`LiveView` empty state:** Update `"Go to Cases"` button label to `"Go to Case History"`.

---

## 3. Unified `CaseHistoryView` Architecture (`src/renderer.tsx`, `src/style.css`)

Replace `HistoryView` and `CasesView` with a single `CaseHistoryView` component.

### 3.1 Hero & Shared Actions
- **Title:** `Case History` with `FolderOpen` hero badge.
- **Subtitle:** `"Create, manage forensic case dossiers, and inspect every analysis run from one workspace."`
- **Primary Actions:** `Verify Report Package`, `Import Case`, `+ New Case` (unchanged handlers).

### 3.2 Lens Switcher & Contextual KPI Strip
- **Lens Toggle:** Top-left of the unified toolbar using `.cases-seg-tabs`:
  - `Cases` with `records.length` badge (`lens === 'cases'`)
  - `All Runs` with `runs.length` badge (`lens === 'runs'`)
- **KPI Strip:**
  - When `lens === 'cases'`: 5 case KPI cards (`Total Cases`, `Active Cases`, `Completed`, `On Hold`, `High Priority`) filtering `tab`.
  - When `lens === 'runs'`: 4 run KPI cards with sparklines (`Total Analyses`, `Finished`, `In Progress`, `Cancelled`) filtering `runFilter`.

### 3.3 Shared Search & Lens-Specific Filters
- **`Ctrl+K` / `Cmd+K` Shortcut:** Focuses the shared search input in both lenses.
- **When `lens === 'cases'`:**
  - Case status tabs: `All Cases`, `Active`, `Completed`, `On Hold`, `Starred`.
  - `Filters` popover (`Category`, `Priority`), `Sort` (`Last Updated`, `Date Created`, `Priority`, `Title`), sort direction toggle, and `List` / `Grid` view toggle.
- **When `lens === 'runs'`:**
  - `Time Range` (`All Time`, `Last 24 Hours`, `Last 7 Days`, `Last 30 Days`), `Analysis Type` (`All Analysis Types`, `Forensic Analysis`, `Quick Screening`, `Comparison`, `Face Analysis`), `Status` (`All Statuses`, `Running`, `Finished`, `Limited coverage`, `Cancelled`, `Interrupted`), sort direction toggle (`Newest` / `Oldest`), multi-select checkboxes + selection bar, and `List` / `Grid` view toggle.

### 3.4 Inline Expandable Run Timeline (in `Cases` Lens)
- Each case row (list mode) and card (grid mode) renders a run-count toggle button (`N runs` with chevron when `caseRuns.length > 0`, or muted `0 runs` badge when empty), stopping row-click propagation.
- Expanding a case reveals an inline chronological sub-list (`expandedCaseIds: Set<string>`) directly below that case row (or inside the grid card):
  - Displays each `Run` sorted newest-first: short run ID (`KD-xxxxxx`), mode (`Forensic` / `Quick`), run type badge (`classifyRunType`), `done / total` checks, `Status` pill, progress bar, created timestamp, `Cancel` (when `running`), `Copy Run ID`, and `Open` (`onOpenRun(record, run)` → opens `'quick'` for quick runs or `'workbench'` for forensic runs).
- No changes to main-process IPC, SQLite schema, or `contracts.ts` are required; all data comes from existing `records: CaseRecord[]` and `runs: Run[]`.

---

## 4. Visual Consistency & Accessibility
- Reuse existing `#2563eb` / `#0f172a` palette, `.panel`, `.cases-seg-tabs`, `.kpi-grid` / `.cases-kpi-grid`, and `14px` card / `9px–10px` control radius scale.
- All lens tabs (`role="tab"`, `aria-selected`), expand toggles (`aria-expanded`), row action menus, and `Ctrl+K` search are keyboard-operable with existing `:focus-visible` outlines.
- Responsive breakpoints (`<= 1280px`, `<= 1180px`, `<= 960px`, `<= 640px`) collapse inline run rows cleanly on narrow viewports.

---

## 5. Verification Plan
1. Update existing Playwright desktop E2E selectors in `tests/desktop.mjs`, `tests/desktop-real-audio.mjs`, `tests/desktop-real-models.mjs`, and `tests/desktop-real-video.mjs` (`'Cases'` / `'Analysis History'` → `'Case History'` / `'All Runs'`).
2. Run `npm test` (`tsc` + `vite build` + `build:extension` + 67 Node tests).
3. Run an Electron Playwright UI verification script checking:
   - Sidebar shows `Case History` under `INVESTIGATION` and no `Analysis History` under `ANALYSIS`.
   - `Cases` lens renders dossiers, expands inline runs for a case, and opens a specific run.
   - `All Runs` lens filters forensic & quick runs, supports `Ctrl+K` search, and is reachable directly from `Dashboard` and the topbar `Recent Activity` popover.
   - Visual screenshot audit of both `Cases` (with inline expanded runs) and `All Runs` lenses.
