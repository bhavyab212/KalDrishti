# Unified Case History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge `Analysis History` (`HistoryView`) and `Cases` (`CasesView`) into one unified **Case History** tab (`CaseHistoryView`) under `INVESTIGATION`, with inline expandable case runs and a `Cases` / `All Runs` lens switch.

**Architecture:** Extract pure case/run filtering, sorting, and grouping logic into `src/case-history-helpers.ts` so it is shared by `src/renderer.tsx` and tested directly under `node --test`. Replace the `'history'` screen route with `'cases'` + `caseHistoryLens: 'cases' | 'runs'` in `App`, replace `HistoryView` and `CasesView` with `CaseHistoryView` and supporting CSS in `src/style.css`, and update desktop E2E selectors across `tests/desktop*.mjs`.

**Tech Stack:** React 19, TypeScript 5.9, Vite 7, Electron 42, Lucide React, Node test runner (`node --test`), Playwright (`_electron`).

**Spec:** [2026-12-08-case-history-unified-design.md](file:///D:/KalDrishti-Rebuild/docs/superpowers/specs/2026-12-08-case-history-unified-design.md)

## Global Constraints

- Side panel `ANALYSIS` section removes `Analysis History` and keeps `New Analysis`, `Live Analysis` (with real-time indicator), and `Quick Analysis`.
- Side panel `INVESTIGATION` section renames `Cases` to `Case History` (active on `cases`, `workbench`, and `case-report`).
- Unified screen retains `Verify Report Package`, `Import Case`, and `+ New Case` hero actions without changing main-process IPC, SQLite schema, or `src/contracts.ts`.
- Preserve `Cases` (`All Cases`, `Active`, `Completed`, `On Hold`, `Starred`, `Category`, `Priority`, `Last Updated`/`Date Created`/`Priority`/`Title` sort, list/grid) and `All Runs` (`Time Range`, `Analysis Type`, `Status`, sort, multi-select, list/grid, `Copy Run ID`, `Cancel`, `Open`) feature parity.
- Reuse existing `#2563eb` / `#0f172a` palette, `.panel`, `.cases-seg-tabs`, `.kpi-grid` / `.cases-kpi-grid`, and existing `:focus-visible` outlines.

## Review Focus

- Empty workspace (`records = []`, `runs = []`) renders clean empty states in both `Cases` and `All Runs` lenses without dividing by zero or throwing on missing `record`.
- Standalone Quick Screening runs (`item.mode === 'quick'`) remain visible and openable in `'quick'` mode both via `All Runs` and via inline expansion under their backing case record.
- `runFilter === 'cancelled'` matches both `'cancelled'` and `'interrupted'` run states consistently across KPI counts and filtered rows.
- Orphaned or partial runs whose `caseId` is absent from `records` do not crash `filterAndSortRuns` or `CaseHistoryView`; the `Open` button disables cleanly.
- Pressing `Ctrl+K` / `Cmd+K` focuses the shared search input in both `Cases` and `All Runs` lenses, and clicking an inline run-count toggle (`N runs`) never bubbles up to open the parent case row.

---

### Task 1: Pure `CaseHistory` Filtering, Sorting & Grouping Helpers

**Files:**
- Create: `src/case-history-helpers.ts`
- Modify: `tsconfig.main.json` (`include` array)
- Modify: `package.json` (`test` script)
- Test: `tests/case-history.mjs`

**Interfaces:**
- Produces in `src/case-history-helpers.ts`:
  - `CaseTabFilter = 'all' | 'active' | 'completed' | 'on_hold' | 'starred' | 'high'`
  - `CaseSortBy = 'updated' | 'created' | 'priority' | 'title'`
  - `RunTimeFilter = 'all' | '24h' | '7d' | '30d'`
  - `RunTypeFilter = 'all' | 'forensic' | 'quick' | 'compare' | 'face'`
  - `EnrichedCase`: `{ record: CaseRecord; caseRuns: Run[]; status: CaseStatus; progress: { pct: number; label: string; complete: boolean }; priority: CasePriority; category: string; code: string }`
  - `resolveCaseStatus(record: CaseRecord, caseRuns: Run[]): CaseStatus`
  - `resolveCaseProgress(caseRuns: Run[]): { pct: number; label: string; complete: boolean }`
  - `enrichCases(records: CaseRecord[], runs: Run[]): EnrichedCase[]`
  - `filterAndSortCases(items: EnrichedCase[], opts: { search: string; tab: CaseTabFilter; categoryFilter: string; priorityFilter: 'all' | CasePriority; sortBy: CaseSortBy; sortDir: 'asc' | 'desc' }): EnrichedCase[]`
  - `runsForCase(runs: Run[], caseId: string): Run[]`
  - `filterAndSortRuns(runs: Run[], records: CaseRecord[], opts: { search: string; runFilter: string; typeFilter: RunTypeFilter; timeFilter: RunTimeFilter; sortDesc: boolean; nowMs?: number }): Run[]`
  - `summarizeRunCounts(runs: Run[]): { total: number; completed: number; active: number; cancelled: number }`

- [ ] **Step 1: Write the failing unit tests in `tests/case-history.mjs`**

Create `tests/case-history.mjs` covering:
1. Empty workspace (`enrichCases([], [])`, `filterAndSortRuns([], [], ...)` returns `[]`, `summarizeRunCounts([])` returns all zeroes).
2. `filterAndSortCases` filters by search (`title`, `code`, `tags`), `tab` (`active`, `completed`, `on_hold`, `starred`, `high`), `categoryFilter`, `priorityFilter`, and sorts by `priority` / `updated`.
3. `runsForCase` returns runs matching `caseId` sorted newest-first without mutating input.
4. `filterAndSortRuns` filters `'cancelled'` (matching `'cancelled'` and `'interrupted'`), `typeFilter` (`'quick'`, `'forensic'`, `'compare'`, `'face'`), `timeFilter` (`'24h'`, `'7d'`, `'30d'`), and safely handles a run whose `caseId` is missing from `records`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test D:/KalDrishti-Rebuild/tests/case-history.mjs`
Expected: FAIL with module not found (`../dist-main/case-history-helpers.js`).

- [ ] **Step 3: Implement `src/case-history-helpers.ts` and register it in `tsconfig.main.json` & `package.json`**

1. Create `src/case-history-helpers.ts` with the exact exported types and functions listed in **Interfaces** (reusing `CaseRecord`, `CaseStatus`, `CasePriority`, `Run` from `./contracts.js` with `.js` relative import for Node16 resolution).
2. Add `"src/case-history-helpers.ts"` to `tsconfig.main.json` `"include"`.
3. Add `tests/case-history.mjs` to `package.json` `"test"` script.

- [ ] **Step 4: Build and run `tests/case-history.mjs` to verify it passes**

Run: `npm --prefix "D:/KalDrishti-Rebuild" run build && node --test D:/KalDrishti-Rebuild/tests/case-history.mjs`
Expected: PASS (all 4+ tests green, 0 TypeScript errors).

- [ ] **Step 5: Track/verify files**

Verify `git -C "D:/KalDrishti-Rebuild" status -s` shows expected workspace modifications cleanly.

---

### Task 2: Unified Navigation, Routing & Entry-Point Wiring

**Files:**
- Modify: `src/renderer.tsx` (`SCREEN_LABELS`, `DashboardView`, `LiveView`, `App` state, sidebar `<aside className="rail">`, breadcrumbs, topbar notifications popover, and screen rendering switch)

**Interfaces:**
- Consumes from Task 1 (`src/case-history-helpers.ts` or keeps transition compatible until Task 3):
  - `CaseHistoryLens = 'cases' | 'runs'`
- Produces in `src/renderer.tsx`:
  - `screen` state without `'history'` (`'dashboard' | 'live' | 'integrations' | 'evidence' | 'cases' | 'case-reports-list' | 'new-case' | 'workbench' | 'case-report' | 'settings' | 'quick' | 'quick-reports'`)
  - `caseHistoryLens` state (`'cases' | 'runs'`) and `setCaseHistoryLens`
  - `goCases = () => { setCaseHistoryLens('cases'); setScreen('cases'); void refresh().catch(errorMessage); }`
  - `goRunHistory = (nextRunFilter = 'all') => { setRunFilter(nextRunFilter); setCaseHistoryLens('runs'); setScreen('cases'); void refresh().catch(errorMessage); }`
  - `DashboardView` prop `onNavigate: (target: 'cases' | 'runs' | 'evidence' | 'live') => void`

- [ ] **Step 1: Update `SCREEN_LABELS`, `DashboardView`, and `LiveView` navigation targets in `src/renderer.tsx`**

1. Remove `history` from `SCREEN_LABELS` and change `cases: 'Cases'` to `cases: 'Case History'`.
2. In `DashboardView`:
   - Change `onNavigate` prop type from `'cases' | 'history' | 'evidence' | 'live'` to `'cases' | 'runs' | 'evidence' | 'live'`.
   - Point `Analysis Runs` KPI, `Completed` KPI, and `Recent analysis → View history` button to `onNavigate('runs')`.
3. In `LiveView`:
   - Update empty-state `"Go to Cases"` button label to `"Go to Case History"`.

- [ ] **Step 2: Update `App` state, sidebar, breadcrumbs, and topbar popover in `src/renderer.tsx`**

1. Remove `'history'` from `screen` state; add `const [caseHistoryLens, setCaseHistoryLens] = useState<'cases' | 'runs'>('cases');`.
2. Update `goCases` and add `goRunHistory`.
3. In `<aside className="rail">`:
   - Remove the `Analysis History` button under `ANALYSIS`.
   - Rename `Cases` under `INVESTIGATION` to `Case History` (calling `goCases`, with `title="Case History"`).
4. Update breadcrumb parent buttons on `new-case`, `case-reports-list`, `workbench`, and `case-report` from `Cases` to `Case History`.
5. In topbar `Recent Activity` popover, change `"View all"` `onClick` to `{ setTopPopover(null); goRunHistory(); }`.
6. Update `DashboardView`'s `onNavigate` handler so `target === 'runs'` calls `goRunHistory()`, `target === 'cases'` calls `goCases()`, and `'evidence' | 'live'` call `setScreen(target)`.
7. Temporarily render `CasesView` when `screen === 'cases'` (until Task 3 replaces `HistoryView` + `CasesView` with `CaseHistoryView`).

- [ ] **Step 3: Build to verify TypeScript compilation**

Run: `npm --prefix "D:/KalDrishti-Rebuild" run build`
Expected: PASS (`tsc -p tsconfig.main.json && tsc --noEmit && vite build` succeeds with 0 errors).

---

### Task 3: Unified `CaseHistoryView` Component & Inline Expandable Run Timeline

**Files:**
- Modify: `src/renderer.tsx` (replace `HistoryView` + `CasesView` and duplicate local `resolveCaseStatus` / `resolveCaseProgress` with `CaseHistoryView` importing helpers from `./case-history-helpers`)
- Modify: `src/style.css` (add styles for inline expandable run timeline rows/cards, run-count toggle pill, and responsive stacking)

**Interfaces:**
- Consumes from Task 1 (`./case-history-helpers`): `enrichCases`, `filterAndSortCases`, `filterAndSortRuns`, `runsForCase`, `summarizeRunCounts`, `type CaseTabFilter`, `type CaseSortBy`, `type RunTimeFilter`, `type RunTypeFilter`.
- Consumes from Task 2 (`App` in `src/renderer.tsx`): `caseHistoryLens`, `setCaseHistoryLens`, `runFilter`, `setRunFilter`, `onOpenRun` (`(record, item) => ...`), `onCancelRun` (`item => ...`).
- Produces in `src/renderer.tsx`:
  - `CaseHistoryView({ records, runs, lens, setLens, search, setSearch, runFilter, setRunFilter, busy, onNewCase, onImportCase, onVerifyLegacy, onOpenCase, onOpenRun, onCancelRun, onUpdateMeta })`

- [ ] **Step 1: Replace `HistoryView` and `CasesView` with `CaseHistoryView` in `src/renderer.tsx`**

Implement `CaseHistoryView` per Spec Section 3:
1. Hero (`Case History`, subtitle, `Verify Report Package`, `Import Case`, `+ New Case`).
2. Lens switcher (`Cases` with `records.length`, `All Runs` with `runs.length`) using `role="tablist"` and `.cases-seg-tabs`.
3. Contextual KPI strip (`Cases`: 5 case KPIs; `All Runs`: 4 run KPIs with sparklines).
4. Shared `Ctrl+K` / `Cmd+K` search input + lens-specific filter/sort/viewMode controls.
5. In `Cases` lens:
   - List table & grid cards include a clickable run-count toggle button (`N runs` with chevron when `caseRuns.length > 0`, muted `0 runs` when empty) that calls `e.stopPropagation()` and toggles `expandedCaseIds`.
   - Expanded rows/cards render the case's runs chronologically (newest-first via `runsForCase`) with short run ID (`KD-xxxxxx`), mode (`Forensic` / `Quick`), `classifyRunType` pill, `done / total` checks, `Status`, progress bar, timestamp, `Cancel` (when running), `Copy Run ID`, and `Open` (`onOpenRun(record, run)`).
6. In `All Runs` lens:
   - List table (with multi-select checkboxes + selection bar, `Open`, `Cancel`, `⋮` menu with `Open in Workbench`, `Copy Run ID`, `Cancel Run`) and grid cards, handling missing `record` safely.
7. Remove now-dead `HistoryView`, `CasesView`, and duplicate `resolveCaseStatus` / `resolveCaseProgress` functions from `src/renderer.tsx` (note: remove any unused imports like `History` if no longer referenced elsewhere).

- [ ] **Step 2: Add inline expandable run timeline CSS in `src/style.css`**

Add clean styles scoped under `.cases-page`:
- `.ch-lens-bar` / `.ch-lens-tabs` alignment above or inside `.cases-toolbar`
- `.ch-runs-toggle` pill button (compact count + chevron, hover/expanded state)
- `.ch-inline-runs-row td` and `.ch-inline-runs-drawer` (subtle `#f8fbff` inset drawer with `1px solid #dfe8f2` border, displaying `.ch-inline-run-item` rows cleanly in both table and grid cards)
- Responsive stacking under `@media(max-width:960px)` and `@media(max-width:640px)`.

- [ ] **Step 3: Build and run Node unit tests**

Run: `npm --prefix "D:/KalDrishti-Rebuild" test`
Expected: PASS (TypeScript main + renderer + Vite build + extension build + all Node unit tests green).

---

### Task 4: Desktop E2E Selector Updates & Electron Visual/Interactive Verification

**Files:**
- Modify: `tests/desktop.mjs` (lines 26-30, 96, 193, 247)
- Modify: `tests/desktop-real-audio.mjs` (line 72)
- Modify: `tests/desktop-real-models.mjs` (line 31)
- Modify: `tests/desktop-real-video.mjs` (line 27)
- Scratch verification script (outside repo): `<artifactDir>/scratch/verify_case_history.mjs`

- [ ] **Step 1: Update desktop Playwright test selectors**

1. In `tests/desktop.mjs`:
   - Replace lines 26–30 (`Analysis History` / `Cases` navigation checks) with `Case History` navigation, verifying both `Cases` and `All Runs` lenses (and `Case History` heading).
   - Update lines 96, 193, and 247 from `{ name: 'Cases', exact: true }` to `{ name: 'Case History', exact: true }`.
2. In `tests/desktop-real-audio.mjs`, `tests/desktop-real-models.mjs`, and `tests/desktop-real-video.mjs`:
   - Update `{ name: 'Cases', exact: true }` sidebar clicks to `{ name: 'Case History', exact: true }`.

- [ ] **Step 2: Run the full automated test suite**

Run: `npm --prefix "D:/KalDrishti-Rebuild" test`
Expected: PASS (0 failures across all Node test suites).

- [ ] **Step 3: Run Electron Playwright visual & interactive verification**

Write and run `<artifactDir>/scratch/verify_case_history.mjs` launching the built Electron app with seeded case + forensic/quick run state (or created via UI/IPC):
1. Verify sidebar has `Case History` under `INVESTIGATION` and no `Analysis History` under `ANALYSIS`.
2. Verify `Dashboard → View history` / topbar `Recent Activity → View all` opens `Case History` on the `All Runs` lens.
3. Verify `Cases` lens renders case dossiers, clicking `N runs` expands the inline run timeline without opening the case, and `Open` opens the run.
4. Verify `Ctrl+K` focuses search in both lenses.
5. Save and inspect screenshots of `Cases` (with inline expanded runs) and `All Runs` lenses via `read_file`.

---

## Self-Review Check
- **Spec Coverage:** Covers Section 2 (Navigation & Entry Points → Task 2), Section 3 (`CaseHistoryView` hero, lens switcher, KPIs, `Ctrl+K` search, filters, inline run timeline → Tasks 1 & 3), Section 4 (Styling/A11y → Task 3), and Section 5 (Tests & Electron verification → Tasks 1 & 4).
- **Type Consistency:** `CaseHistoryView`, `enrichCases`, `filterAndSortCases`, `filterAndSortRuns`, `runsForCase`, `summarizeRunCounts`, `goCases`, and `goRunHistory` use identical names and signatures across Tasks 1–3.
- **Review Focus Coverage:** Empty workspace, quick runs, `'cancelled'`/`'interrupted'` matching, orphan `caseId`, `Ctrl+K`, and event bubbling stop-propagation are explicitly pinned to Tasks 1, 3, and 4.
