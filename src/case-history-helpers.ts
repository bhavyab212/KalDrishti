import type { CasePriority, CaseRecord, CaseStatus, Run } from './contracts.js';

export type CaseTabFilter = 'all' | 'active' | 'completed' | 'on_hold' | 'starred' | 'high';
export type CaseSortBy = 'updated' | 'created' | 'priority' | 'title';
export type RunTimeFilter = 'all' | '24h' | '7d' | '30d';
export type RunTypeFilter = 'all' | 'forensic' | 'quick' | 'compare' | 'face';

export interface EnrichedCase {
  record: CaseRecord;
  caseRuns: Run[];
  status: CaseStatus;
  progress: { pct: number; label: string; complete: boolean };
  priority: CasePriority;
  category: string;
  code: string;
}

const PRIORITY_RANK: Record<CasePriority, number> = { high: 3, medium: 2, low: 1 };

function shortId(value: string): string {
  return value.length > 10 ? value.slice(0, 8) : value;
}

/** Resolve effective dossier status from explicit override or associated run states. */
export function resolveCaseStatus(record: CaseRecord, caseRuns: Run[]): CaseStatus {
  if (record.status) return record.status;
  if (caseRuns.some(r => r.state === 'running')) return 'active';
  if (caseRuns.some(r => r.state === 'complete')) return 'completed';
  return 'active';
}

/** Summarize completion percentage and status label from a case's primary run. */
export function resolveCaseProgress(caseRuns: Run[]): { pct: number; label: string; complete: boolean } {
  const latest = caseRuns.find(r => r.mode === 'case') || caseRuns[0];
  if (!latest || !latest.tasks.length) {
    return { pct: 0, label: 'No analysis run yet', complete: false };
  }
  const resolved = latest.tasks.filter(t => !['queued', 'running'].includes(t.state)).length;
  const pct = Math.round((resolved / latest.tasks.length) * 100);
  const complete = latest.state === 'complete';
  return {
    pct,
    label: complete ? 'All checks completed' : `${resolved} of ${latest.tasks.length} checks completed`,
    complete,
  };
}

/** Pair each case record with its chronological runs, derived status, progress, and display code. */
export function enrichCases(records: CaseRecord[], runs: Run[]): EnrichedCase[] {
  return records.map(record => {
    const caseRuns = runsForCase(runs, record.id);
    return {
      record,
      caseRuns,
      status: resolveCaseStatus(record, caseRuns),
      progress: resolveCaseProgress(caseRuns),
      priority: record.priority || 'medium',
      category: record.category || 'General Forensics',
      code: record.code || `KD-CASE-${shortId(record.id)}`,
    };
  });
}

/** Filter and sort enriched case dossiers according to active Case History controls. */
export function filterAndSortCases(
  items: EnrichedCase[],
  opts: {
    search: string;
    tab: CaseTabFilter;
    categoryFilter: string;
    priorityFilter: 'all' | CasePriority;
    sortBy: CaseSortBy;
    sortDir: 'asc' | 'desc';
  },
): EnrichedCase[] {
  const q = opts.search.trim().toLowerCase();
  return items
    .filter(({ record, status, priority, category, code }) => {
      const haystack = `${record.title} ${record.id} ${code} ${record.description || ''} ${(record.tags || []).join(' ')}`.toLowerCase();
      const matchesQ = !q || haystack.includes(q);
      const matchesTab =
        opts.tab === 'all' ||
        (opts.tab === 'starred' ? !!record.starred : opts.tab === 'high' ? priority === 'high' : status === opts.tab);
      const matchesCat = opts.categoryFilter === 'all' || category === opts.categoryFilter;
      const matchesPri = opts.priorityFilter === 'all' || priority === opts.priorityFilter;
      return matchesQ && matchesTab && matchesCat && matchesPri;
    })
    .sort((a, b) => {
      let cmp = 0;
      if (opts.sortBy === 'updated') cmp = a.record.updatedAt.localeCompare(b.record.updatedAt);
      else if (opts.sortBy === 'created') cmp = a.record.createdAt.localeCompare(b.record.createdAt);
      else if (opts.sortBy === 'title') cmp = a.record.title.localeCompare(b.record.title);
      else cmp = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      return opts.sortDir === 'desc' ? -cmp : cmp;
    });
}

/** Return runs belonging to a case, sorted newest-first without mutating input. */
export function runsForCase(runs: Run[], caseId: string): Run[] {
  return runs
    .filter(item => item.caseId === caseId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Filter and sort all analysis runs across forensic and quick modes. */
export function filterAndSortRuns(
  runs: Run[],
  records: CaseRecord[],
  opts: {
    search: string;
    runFilter: string;
    typeFilter: RunTypeFilter;
    timeFilter: RunTimeFilter;
    sortDesc: boolean;
    nowMs?: number;
  },
): Run[] {
  const now = opts.nowMs ?? Date.now();
  const q = opts.search.trim().toLowerCase();
  const recordById = new Map(records.map(r => [r.id, r]));

  return runs
    .filter(item => {
      const record = recordById.get(item.caseId);
      const matchesStatus =
        opts.runFilter === 'all' ||
        (opts.runFilter === 'finished'
          ? item.state === 'complete' || item.state === 'partial'
          : opts.runFilter === 'cancelled'
            ? item.state === 'cancelled' || item.state === 'interrupted'
            : item.state === opts.runFilter);

      const haystack = `${record?.title || ''} ${record?.code || ''} ${(record?.tags || []).join(' ')} ${item.id} ${shortId(item.id)} kd-${shortId(item.id).slice(0, 6)} ${item.mode}`.toLowerCase();
      const matchesSearch = !q || haystack.includes(q);

      const matchesType =
        opts.typeFilter === 'all' ||
        (opts.typeFilter === 'quick' && item.mode === 'quick') ||
        (opts.typeFilter === 'forensic' && item.mode === 'case') ||
        (opts.typeFilter === 'compare' && item.tasks.some(t => t.check === 'compare' && t.state !== 'inapplicable')) ||
        (opts.typeFilter === 'face' &&
          item.tasks.some(
            t =>
              (t.check === 'faces' || t.check === 'sbi') &&
              ((t.observation?.faces?.length || 0) > 0 || t.state === 'completed'),
          ));

      let matchesTime = true;
      if (opts.timeFilter !== 'all') {
        const ageMs = now - new Date(item.createdAt).getTime();
        const limit =
          opts.timeFilter === '24h' ? 86_400_000 : opts.timeFilter === '7d' ? 7 * 86_400_000 : 30 * 86_400_000;
        matchesTime = ageMs <= limit;
      }
      return matchesStatus && matchesSearch && matchesType && matchesTime;
    })
    .sort((a, b) => (opts.sortDesc ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt)));
}

/** Aggregate run counts for KPI summary cards. */
export function summarizeRunCounts(runs: Run[]): { total: number; completed: number; active: number; cancelled: number } {
  return {
    total: runs.length,
    completed: runs.filter(r => r.state === 'complete' || r.state === 'partial').length,
    active: runs.filter(r => r.state === 'running').length,
    cancelled: runs.filter(r => r.state === 'cancelled' || r.state === 'interrupted').length,
  };
}
