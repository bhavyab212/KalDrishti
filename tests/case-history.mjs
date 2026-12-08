import test from 'node:test';
import assert from 'node:assert/strict';

import {
  enrichCases,
  filterAndSortCases,
  filterAndSortRuns,
  runsForCase,
  summarizeRunCounts,
} from '../dist-main/case-history-helpers.js';

function makeCase(overrides = {}) {
  return {
    id: 'case-1',
    title: 'Sample Investigation',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
    evidence: [],
    priority: 'medium',
    category: 'General Forensics',
    ...overrides,
  };
}

function makeRun(overrides = {}) {
  return {
    id: 'run-1',
    caseId: 'case-1',
    mode: 'case',
    createdAt: '2026-12-05T11:00:00.000Z',
    state: 'complete',
    tasks: [],
    events: [],
    reviews: [],
    ...overrides,
  };
}

test('empty workspace returns empty lists and zero counts', () => {
  const enriched = enrichCases([], []);
  assert.deepEqual(enriched, []);
  assert.deepEqual(
    filterAndSortCases(enriched, {
      search: '',
      tab: 'all',
      categoryFilter: 'all',
      priorityFilter: 'all',
      sortBy: 'updated',
      sortDir: 'desc',
    }),
    [],
  );
  assert.deepEqual(
    filterAndSortRuns([], [], {
      search: '',
      runFilter: 'all',
      typeFilter: 'all',
      timeFilter: 'all',
      sortDesc: true,
    }),
    [],
  );
  assert.deepEqual(summarizeRunCounts([]), {
    total: 0,
    completed: 0,
    active: 0,
    cancelled: 0,
  });
});

test('filterAndSortCases filters by search, tab, category, priority and sorts by priority', () => {
  const records = [
    makeCase({
      id: 'c1',
      title: 'Airport ID Forgery',
      code: 'KD-CASE-01',
      priority: 'low',
      category: 'Document Verification',
      starred: false,
      updatedAt: '2026-12-02T10:00:00.000Z',
    }),
    makeCase({
      id: 'c2',
      title: 'CEO Video Call',
      code: 'KD-CASE-02',
      priority: 'high',
      category: 'Deepfake Investigation',
      starred: true,
      tags: ['executive', 'meeting'],
      updatedAt: '2026-12-06T10:00:00.000Z',
    }),
    makeCase({
      id: 'c3',
      title: 'Archived Photo',
      code: 'KD-CASE-03',
      status: 'on_hold',
      priority: 'high',
      category: 'Deepfake Investigation',
      updatedAt: '2026-12-04T10:00:00.000Z',
    }),
  ];
  const runs = [
    makeRun({ id: 'r1', caseId: 'c1', state: 'complete', tasks: [{ id: 't1', evidenceId: 'e1', check: 'synthesis', state: 'completed', attempts: 1 }] }),
  ];

  const enriched = enrichCases(records, runs);
  assert.equal(enriched[0].status, 'completed');
  assert.equal(enriched[1].status, 'active');
  assert.equal(enriched[2].status, 'on_hold');

  const starred = filterAndSortCases(enriched, {
    search: 'executive',
    tab: 'starred',
    categoryFilter: 'Deepfake Investigation',
    priorityFilter: 'high',
    sortBy: 'updated',
    sortDir: 'desc',
  });
  assert.deepEqual(starred.map(item => item.record.id), ['c2']);

  const byPriority = filterAndSortCases(enriched, {
    search: '',
    tab: 'all',
    categoryFilter: 'all',
    priorityFilter: 'all',
    sortBy: 'priority',
    sortDir: 'desc',
  });
  assert.equal(byPriority[0].record.id, 'c2');
  assert.equal(byPriority[2].record.id, 'c1');

  assert.deepEqual(
    filterAndSortCases(enriched, { search: '', tab: 'active', categoryFilter: 'all', priorityFilter: 'all', sortBy: 'updated', sortDir: 'desc' }).map(i => i.record.id),
    ['c2'],
  );
  assert.deepEqual(
    filterAndSortCases(enriched, { search: '', tab: 'completed', categoryFilter: 'all', priorityFilter: 'all', sortBy: 'updated', sortDir: 'desc' }).map(i => i.record.id),
    ['c1'],
  );
  assert.deepEqual(
    filterAndSortCases(enriched, { search: '', tab: 'on_hold', categoryFilter: 'all', priorityFilter: 'all', sortBy: 'updated', sortDir: 'desc' }).map(i => i.record.id),
    ['c3'],
  );
  assert.deepEqual(
    filterAndSortCases(enriched, { search: '', tab: 'high', categoryFilter: 'all', priorityFilter: 'all', sortBy: 'updated', sortDir: 'desc' }).map(i => i.record.id),
    ['c2', 'c3'],
  );
});

test('runsForCase returns runs for target case sorted newest-first without mutating input', () => {
  const runs = [
    makeRun({ id: 'old', caseId: 'c1', createdAt: '2026-12-01T10:00:00.000Z' }),
    makeRun({ id: 'other', caseId: 'c2', createdAt: '2026-12-07T10:00:00.000Z' }),
    makeRun({ id: 'new', caseId: 'c1', createdAt: '2026-12-06T10:00:00.000Z' }),
  ];
  const snapshot = runs.map(r => r.id);
  const result = runsForCase(runs, 'c1');
  assert.deepEqual(result.map(r => r.id), ['new', 'old']);
  assert.deepEqual(runs.map(r => r.id), snapshot);
});

test('filterAndSortRuns handles cancelled+interrupted, type/time filters, and orphan runs', () => {
  const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
  const records = [makeCase({ id: 'c1', title: 'Primary Case' })];
  const runs = [
    makeRun({
      id: 'r-quick',
      caseId: 'c1',
      mode: 'quick',
      state: 'complete',
      createdAt: '2026-12-08T06:00:00.000Z',
    }),
    makeRun({
      id: 'r-cancel',
      caseId: 'c1',
      mode: 'case',
      state: 'cancelled',
      createdAt: '2026-12-07T06:00:00.000Z',
    }),
    makeRun({
      id: 'r-interrupt',
      caseId: 'orphan-case',
      mode: 'case',
      state: 'interrupted',
      createdAt: '2026-11-01T06:00:00.000Z',
    }),
    makeRun({
      id: 'r-compare',
      caseId: 'c1',
      mode: 'case',
      state: 'running',
      createdAt: '2026-12-05T06:00:00.000Z',
      tasks: [{ id: 'tc', evidenceId: 'e1', check: 'compare', state: 'completed', attempts: 1 }],
    }),
  ];

  assert.deepEqual(summarizeRunCounts(runs), {
    total: 4,
    completed: 1,
    active: 1,
    cancelled: 2,
  });

  const cancelled = filterAndSortRuns(runs, records, {
    search: '',
    runFilter: 'cancelled',
    typeFilter: 'all',
    timeFilter: 'all',
    sortDesc: true,
    nowMs,
  });
  assert.deepEqual(cancelled.map(r => r.id), ['r-cancel', 'r-interrupt']);

  const quick24h = filterAndSortRuns(runs, records, {
    search: 'Primary',
    runFilter: 'all',
    typeFilter: 'quick',
    timeFilter: '24h',
    sortDesc: true,
    nowMs,
  });
  assert.deepEqual(quick24h.map(r => r.id), ['r-quick']);

  const comparisons = filterAndSortRuns(runs, records, {
    search: '',
    runFilter: 'all',
    typeFilter: 'compare',
    timeFilter: '7d',
    sortDesc: true,
    nowMs,
  });
  assert.deepEqual(comparisons.map(r => r.id), ['r-compare']);

  const partialRun = makeRun({ id: 'r-partial', caseId: 'c1', state: 'partial', createdAt: '2026-12-08T05:00:00.000Z' });
  const finishedRuns = filterAndSortRuns([...runs, partialRun], records, {
    search: '',
    runFilter: 'finished',
    typeFilter: 'all',
    timeFilter: 'all',
    sortDesc: true,
    nowMs,
  });
  assert.deepEqual(finishedRuns.map(r => r.id), ['r-quick', 'r-partial']);
  assert.equal(summarizeRunCounts([...runs, partialRun]).completed, 2);

  // Displayed KD-xxxxxx run ID search, face filter, 30d window, and ascending sort
  const faceRun = makeRun({
    id: 'cc241e99-face-run',
    caseId: 'c1',
    mode: 'case',
    state: 'complete',
    createdAt: '2026-11-20T06:00:00.000Z',
    tasks: [{ id: 'tf', evidenceId: 'e1', check: 'faces', state: 'completed', attempts: 1, observation: { summary: '1 face', faces: [{ id: 'f1', box: [0, 0, 10, 10] }] } }],
  });
  const byDisplayedId = filterAndSortRuns([...runs, faceRun], records, {
    search: 'KD-CC241E',
    runFilter: 'all',
    typeFilter: 'face',
    timeFilter: '30d',
    sortDesc: false,
    nowMs,
  });
  assert.deepEqual(byDisplayedId.map(r => r.id), ['cc241e99-face-run']);

  const ascending = filterAndSortRuns(runs, records, {
    search: '',
    runFilter: 'all',
    typeFilter: 'all',
    timeFilter: 'all',
    sortDesc: false,
    nowMs,
  });
  assert.deepEqual(ascending.map(r => r.id), ['r-interrupt', 'r-compare', 'r-cancel', 'r-quick']);
});
