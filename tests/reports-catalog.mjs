import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CASE_REPORT_CATEGORIES,
  CASE_REPORT_HERO_BANNERS,
  QUICK_REPORT_CATEGORIES,
  QUICK_REPORT_HERO_BANNERS,
  filterCaseReportItems,
  filterQuickReportItems,
  resolveCaseReportStatus,
  summarizeCaseCategoryCounts,
  summarizeQuickCategoryCounts,
} from '../dist-main/reports-catalog-helpers.js';

function makeCaseItem(overrides = {}) {
  return {
    id: 'run-1',
    caseId: 'case-1',
    title: 'Sample Case',
    code: 'KD-CASE-01',
    reportCode: 'KD-RPT-RUN1',
    category: 'Deepfake Investigation',
    priority: 'high',
    reportStatus: 'draft',
    evidenceKinds: ['image'],
    flagged: false,
    createdAt: '2026-12-06T10:00:00.000Z',
    sortDate: '2026-12-06T10:00:00.000Z',
    checksDone: 10,
    checksTotal: 10,
    ...overrides,
  };
}

function makeQuickItem(overrides = {}) {
  return {
    id: 'q-1',
    caseId: 'case-q1',
    title: 'portrait.png',
    reportCode: 'KD-RPT-Q1',
    primaryKind: 'image',
    evidenceKinds: ['image'],
    runState: 'complete',
    verdict: 'clear',
    peakScore: 0.12,
    createdAt: '2026-12-07T10:00:00.000Z',
    checksDone: 2,
    checksTotal: 2,
    ...overrides,
  };
}

test('resolveCaseReportStatus classifies completed, under_review, and draft deterministically', () => {
  assert.equal(resolveCaseReportStatus({ revState: 'reviewed', runState: 'complete', findingReviewCount: 0, hasNote: false }), 'completed');
  assert.equal(resolveCaseReportStatus({ revState: 'draft', runState: 'running', findingReviewCount: 0, hasNote: false }), 'under_review');
  assert.equal(resolveCaseReportStatus({ revState: 'draft', runState: 'complete', findingReviewCount: 1, hasNote: false }), 'under_review');
  assert.equal(resolveCaseReportStatus({ revState: 'draft', runState: 'complete', findingReviewCount: 0, hasNote: true }), 'under_review');
  assert.equal(resolveCaseReportStatus({ revState: 'draft', runState: 'complete', findingReviewCount: 0, hasNote: false }), 'draft');
});

test('summarizeCaseCategoryCounts and filterCaseReportItems apply category, multi-facet checkboxes, search, and sort', () => {
  const items = [
    makeCaseItem({ id: 'r1', category: 'Deepfake Investigation', priority: 'high', reportStatus: 'draft', evidenceKinds: ['video'], sortDate: '2026-12-05T10:00:00.000Z', checksDone: 18, checksTotal: 24 }),
    makeCaseItem({ id: 'r2', category: 'Document Tampering', priority: 'medium', reportStatus: 'completed', evidenceKinds: ['document', 'image'], sortDate: '2026-12-08T10:00:00.000Z', checksDone: 12, checksTotal: 12 }),
    makeCaseItem({ id: 'r3', category: 'Custom Lab Category', priority: 'low', reportStatus: 'under_review', evidenceKinds: ['audio'], sortDate: '2026-12-04T10:00:00.000Z', checksDone: 6, checksTotal: 10 }),
  ];

  assert.equal(CASE_REPORT_CATEGORIES.length, 7);
  const catCounts = summarizeCaseCategoryCounts(items);
  assert.equal(catCounts.all, 3);
  assert.equal(catCounts['Deepfake Investigation'], 1);
  assert.equal(catCounts['Document Tampering'], 1);
  assert.equal(catCounts.other, 1);

  const filtered = filterCaseReportItems(items, {
    category: 'all',
    statuses: ['draft', 'under_review'],
    priorities: ['high', 'low'],
    evidenceTypes: ['video', 'audio'],
    query: '',
    sortBy: 'priority',
  });
  assert.deepEqual(filtered.map(i => i.id), ['r1', 'r3']);

  const byChecks = filterCaseReportItems(items, {
    category: 'all',
    statuses: [],
    priorities: [],
    evidenceTypes: [],
    query: 'KD-RPT-RUN1',
    sortBy: 'checks',
  });
  assert.deepEqual(byChecks.map(i => i.id), ['r2', 'r1', 'r3']);
});

test('summarizeQuickCategoryCounts and filterQuickReportItems filter by media/verdict category, facets, and sort', () => {
  const items = [
    makeQuickItem({ id: 'q1', primaryKind: 'image', evidenceKinds: ['image'], verdict: 'flagged', peakScore: 0.91, runState: 'complete', createdAt: '2026-12-06T10:00:00.000Z' }),
    makeQuickItem({ id: 'q2', primaryKind: 'audio', evidenceKinds: ['audio'], verdict: 'inconclusive', peakScore: 0.45, runState: 'partial', createdAt: '2026-12-08T10:00:00.000Z' }),
    makeQuickItem({ id: 'q3', primaryKind: 'video', evidenceKinds: ['video'], verdict: 'clear', peakScore: 0.05, runState: 'cancelled', createdAt: '2026-12-07T10:00:00.000Z' }),
  ];

  assert.equal(QUICK_REPORT_CATEGORIES.length, 7);
  const counts = summarizeQuickCategoryCounts(items);
  assert.equal(counts.all, 3);
  assert.equal(counts.image, 1);
  assert.equal(counts.audio, 1);
  assert.equal(counts.video, 1);
  assert.equal(counts.flagged, 1);
  assert.equal(counts.clear, 1);

  const flaggedOnly = filterQuickReportItems(items, {
    category: 'flagged',
    statuses: ['complete'],
    verdicts: ['flagged'],
    evidenceTypes: ['image'],
    query: '',
    sortBy: 'newest',
  });
  assert.deepEqual(flaggedOnly.map(i => i.id), ['q1']);

  const bySignal = filterQuickReportItems(items, {
    category: 'all',
    statuses: [],
    verdicts: [],
    evidenceTypes: [],
    query: '',
    sortBy: 'signal',
  });
  assert.deepEqual(bySignal.map(i => i.id), ['q1', 'q2', 'q3']);

  const cancelled = filterQuickReportItems(items, {
    category: 'all',
    statuses: ['cancelled'],
    verdicts: [],
    evidenceTypes: [],
    query: '',
    sortBy: 'oldest',
  });
  assert.deepEqual(cancelled.map(i => i.id), ['q3']);
});

test('Case Reports and Quick Reports hero banners define 3 distinct wide panoramic PNG assets with embedded forensic labels', () => {
  assert.equal(CASE_REPORT_HERO_BANNERS.length, 3);
  assert.equal(QUICK_REPORT_HERO_BANNERS.length, 3);

  const allBanners = [...CASE_REPORT_HERO_BANNERS, ...QUICK_REPORT_HERO_BANNERS];
  assert.equal(new Set(allBanners.map(b => b.banner)).size, 6);
  assert.equal(new Set(allBanners.map(b => b.id)).size, 6);

  for (const slide of allBanners) {
    assert.ok(slide.stampLabel.trim().length >= 4, `Missing stampLabel on ${slide.id}`);
    assert.equal(slide.panelLabels.length, 4, `Expected 4 panel labels on ${slide.id}`);
    assert.ok(slide.panelLabels.every(lbl => lbl.trim().length > 0), `Empty panel label on ${slide.id}`);

    const relPath = slide.banner.replace(/^\.\//, '');
    const filePath = path.resolve(process.cwd(), 'public', relPath);
    const buf = readFileSync(filePath);
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `Expected valid PNG header for ${filePath}`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.ok(width >= 1200 && height >= 180, `Unexpected dimensions ${width}x${height} on ${slide.banner}`);
    assert.ok(width / height >= 5.0, `Expected ultra-wide panoramic banner (>=5:1), got ${(width / height).toFixed(2)}:1 on ${slide.banner}`);
  }
});
