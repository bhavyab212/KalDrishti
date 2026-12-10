import type { CasePriority, MediaKind } from './contracts.js';

export type CaseReportStatus = 'draft' | 'under_review' | 'completed';
export type CaseReportSort = 'newest' | 'oldest' | 'priority' | 'checks';
export type QuickReportSort = 'newest' | 'oldest' | 'signal' | 'checks';
export type QuickVerdictKey = 'flagged' | 'inconclusive' | 'clear';
export type ReportEvidenceKind = MediaKind | 'other';

export interface CaseCategoryDef {
  id: string;
  label: string;
}

export const CASE_REPORT_CATEGORIES: readonly CaseCategoryDef[] = [
  { id: 'all', label: 'All Cases' },
  { id: 'General Forensics', label: 'General' },
  { id: 'Media Verification', label: 'Media' },
  { id: 'CCTV / Video Forensics', label: 'CCTV / Video' },
  { id: 'Deepfake Investigation', label: 'Deepfake' },
  { id: 'Document Tampering', label: 'Document' },
  { id: 'other', label: 'Other' },
] as const;

export const QUICK_REPORT_CATEGORIES: readonly CaseCategoryDef[] = [
  { id: 'all', label: 'All Screenings' },
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'document', label: 'Document' },
  { id: 'flagged', label: 'Flagged' },
  { id: 'clear', label: 'Clear' },
] as const;

const KNOWN_CASE_CATEGORY_IDS = new Set(
  CASE_REPORT_CATEGORIES.map(c => c.id).filter(id => id !== 'all' && id !== 'other'),
);

const PRIORITY_RANK: Record<CasePriority, number> = { high: 3, medium: 2, low: 1 };

export interface CaseReportFilterable {
  id: string;
  caseId: string;
  title: string;
  code: string;
  reportCode: string;
  category: string;
  priority: CasePriority;
  reportStatus: CaseReportStatus;
  evidenceKinds: ReportEvidenceKind[];
  flagged: boolean;
  sortDate: string;
  checksDone: number;
  checksTotal: number;
  searchHaystack?: string;
}

export interface QuickReportFilterable {
  id: string;
  caseId: string;
  title: string;
  reportCode: string;
  primaryKind: ReportEvidenceKind;
  evidenceKinds: ReportEvidenceKind[];
  runState: string;
  verdict: QuickVerdictKey;
  peakScore: number;
  createdAt: string;
  checksDone: number;
  checksTotal: number;
  searchHaystack?: string;
}

/** Classify a case report into Draft, Under Review, or Completed. */
export function resolveCaseReportStatus(input: {
  revState: 'draft' | 'reviewed';
  runState: string;
  findingReviewCount: number;
  hasNote: boolean;
}): CaseReportStatus {
  if (input.revState === 'reviewed') return 'completed';
  if (input.runState === 'running' || input.findingReviewCount > 0 || input.hasNote) return 'under_review';
  return 'draft';
}

function normalizeCaseCategoryId(category: string): string {
  return KNOWN_CASE_CATEGORY_IDS.has(category) ? category : 'other';
}

/** Count case reports per category tile in the strip. */
export function summarizeCaseCategoryCounts(items: readonly CaseReportFilterable[]): Record<string, number> {
  const counts: Record<string, number> = { all: items.length };
  for (const def of CASE_REPORT_CATEGORIES) {
    if (def.id !== 'all') counts[def.id] = 0;
  }
  for (const item of items) {
    const key = normalizeCaseCategoryId(item.category);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/** Filter and sort case reports by category strip, multi-select facets, query, and sort order. */
export function filterCaseReportItems<T extends CaseReportFilterable>(
  items: readonly T[],
  opts: {
    category: string;
    statuses: readonly CaseReportStatus[];
    priorities: readonly CasePriority[];
    evidenceTypes: readonly ReportEvidenceKind[];
    query: string;
    sortBy: CaseReportSort;
  },
): T[] {
  const q = opts.query.trim().toLowerCase();
  const statusSet = new Set(opts.statuses);
  const prioritySet = new Set(opts.priorities);
  const evidenceSet = new Set(opts.evidenceTypes);

  return items
    .filter(item => {
      if (opts.category !== 'all' && normalizeCaseCategoryId(item.category) !== opts.category) return false;
      if (statusSet.size > 0 && !statusSet.has(item.reportStatus)) return false;
      if (prioritySet.size > 0 && !prioritySet.has(item.priority)) return false;
      if (evidenceSet.size > 0 && !item.evidenceKinds.some(k => evidenceSet.has(k))) return false;
      if (!q) return true;
      const haystack = `${item.title} ${item.code} ${item.reportCode} ${item.category} ${item.searchHaystack || ''}`.toLowerCase();
      return haystack.includes(q);
    })
    .sort((a, b) => {
      if (opts.sortBy === 'oldest') return a.sortDate.localeCompare(b.sortDate);
      if (opts.sortBy === 'priority') {
        const diff = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
        return diff !== 0 ? diff : b.sortDate.localeCompare(a.sortDate);
      }
      if (opts.sortBy === 'checks') {
        const pctA = a.checksTotal > 0 ? a.checksDone / a.checksTotal : 0;
        const pctB = b.checksTotal > 0 ? b.checksDone / b.checksTotal : 0;
        return pctB !== pctA ? pctB - pctA : b.sortDate.localeCompare(a.sortDate);
      }
      return b.sortDate.localeCompare(a.sortDate);
    });
}

/** Count quick reports per category tile in the strip. */
export function summarizeQuickCategoryCounts(items: readonly QuickReportFilterable[]): Record<string, number> {
  const counts: Record<string, number> = {
    all: items.length,
    image: 0,
    video: 0,
    audio: 0,
    document: 0,
    flagged: 0,
    clear: 0,
  };
  for (const item of items) {
    if (item.primaryKind === 'image' || item.primaryKind === 'video' || item.primaryKind === 'audio' || item.primaryKind === 'document') {
      counts[item.primaryKind] += 1;
    }
    if (item.verdict === 'flagged') counts.flagged += 1;
    if (item.verdict === 'clear') counts.clear += 1;
  }
  return counts;
}

/** Filter and sort quick reports by category strip, multi-select facets, query, and sort order. */
export function filterQuickReportItems<T extends QuickReportFilterable>(
  items: readonly T[],
  opts: {
    category: string;
    statuses: readonly string[];
    verdicts: readonly QuickVerdictKey[];
    evidenceTypes: readonly ReportEvidenceKind[];
    query: string;
    sortBy: QuickReportSort;
  },
): T[] {
  const q = opts.query.trim().toLowerCase();
  const statusSet = new Set(opts.statuses);
  const verdictSet = new Set(opts.verdicts);
  const evidenceSet = new Set(opts.evidenceTypes);

  return items
    .filter(item => {
      if (opts.category === 'flagged' && item.verdict !== 'flagged') return false;
      else if (opts.category === 'clear' && item.verdict !== 'clear') return false;
      else if (['image', 'video', 'audio', 'document'].includes(opts.category) && item.primaryKind !== opts.category) return false;

      if (statusSet.size > 0) {
        const matchesCancelled = statusSet.has('cancelled') && (item.runState === 'cancelled' || item.runState === 'interrupted');
        if (!statusSet.has(item.runState) && !matchesCancelled) return false;
      }
      if (verdictSet.size > 0 && !verdictSet.has(item.verdict)) return false;
      if (evidenceSet.size > 0 && !item.evidenceKinds.some(k => evidenceSet.has(k))) return false;
      if (!q) return true;
      const haystack = `${item.title} ${item.reportCode} ${item.id} ${item.searchHaystack || ''}`.toLowerCase();
      return haystack.includes(q);
    })
    .sort((a, b) => {
      if (opts.sortBy === 'oldest') return a.createdAt.localeCompare(b.createdAt);
      if (opts.sortBy === 'signal') {
        return b.peakScore !== a.peakScore ? b.peakScore - a.peakScore : b.createdAt.localeCompare(a.createdAt);
      }
      if (opts.sortBy === 'checks') {
        const pctA = a.checksTotal > 0 ? a.checksDone / a.checksTotal : 0;
        const pctB = b.checksTotal > 0 ? b.checksDone / b.checksTotal : 0;
        return pctB !== pctA ? pctB - pctA : b.createdAt.localeCompare(a.createdAt);
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
}

export interface HeroBannerMeta {
  id: string;
  banner: string;
  stampLabel: string;
  panelLabels: readonly string[];
}

export const CASE_REPORT_HERO_BANNERS: readonly HeroBannerMeta[] = [
  {
    id: 'case-overview',
    banner: './brand/case-banner-1.png',
    stampLabel: 'FORGED',
    panelLabels: ['CCTV · TRACKING', 'BIOMETRIC MESH', 'AUDIO SPECTRUM', 'DOCUMENT · FORGED'],
  },
  {
    id: 'case-triage',
    banner: './brand/case-banner-2.png',
    stampLabel: 'IN REVIEW',
    panelLabels: ['ELA HEATMAP', 'PIXEL LOUPE', 'FRAME DIFF', 'TRIAGE LOG · IN REVIEW'],
  },
  {
    id: 'case-custody',
    banner: './brand/case-banner-3.png',
    stampLabel: 'SHA-256',
    panelLabels: ['SIGNAL ANOMALY', 'CUSTODY VAULT', 'LASER SEAL', 'CASE DOSSIER · SHA-256'],
  },
] as const;

export const QUICK_REPORT_HERO_BANNERS: readonly HeroBannerMeta[] = [
  {
    id: 'quick-overview',
    banner: './brand/quick-banner-1.png',
    stampLabel: 'VERIFIED',
    panelLabels: ['AUDIO SYNTH', 'W4 FACE SCAN', 'OPTICAL PROBE', 'W4 SCREEN · VERIFIED'],
  },
  {
    id: 'quick-flagged',
    banner: './brand/quick-banner-2.png',
    stampLabel: 'FLAGGED',
    panelLabels: ['PIXEL GLITCH', 'DEEPFAKE SCAN', 'VOICE ANOMALY', 'W4 ALERT · FLAGGED'],
  },
  {
    id: 'quick-c2pa',
    banner: './brand/quick-banner-3.png',
    stampLabel: 'AUTHENTIC',
    panelLabels: ['LENS PROBE', 'C2PA SHIELD', 'CRYPTO CHAIN', 'C2PA PROOF · AUTHENTIC'],
  },
] as const;
