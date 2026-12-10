import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, AlertTriangle, Eye, FileImage, Hand, Images, Info,
  Layers, LoaderCircle, Maximize, RotateCcw, ScanFace, ScanLine,
  SplitSquareHorizontal, ZoomIn, ZoomOut,
} from 'lucide-react';
import { techniques } from './analysis-catalog';
import type { Artifact, Evidence, Face, MediaKind, Task, TaskState, WorkspaceAPI } from './contracts';
import './evidence-inspector.css';

export interface EvidenceInspectorExhibit {
  task: Task;
  artifact?: Artifact;
  face?: Face;
}

export interface EvidenceInspectorProps {
  api: Pick<WorkspaceAPI, 'preview'>;
  caseId: string;
  evidence?: Evidence;
  reference?: Evidence;
  comparison?: Task;
  exhibit?: EvidenceInspectorExhibit;
  onAnalyzeWithReference?: () => void | Promise<void>;
  busy?: boolean;
}

export interface RegisteredComparisonMetadata {
  version: number;
  alignment: string;
  alignedGrid: [number, number];
  referenceGrid?: [number, number];
  overlapRatio: number;
  meanDifference?: number;
  maxDifference?: number;
  questionedArtifact: string;
  referenceArtifact: string;
  coverageArtifact?: string;
  differenceMapArtifact?: string;
  overlayArtifact?: string;
  differenceArrayArtifact?: string;
  transform?: number[][];
  inliers?: number | null;
  candidateMatches?: number | null;
  spread?: number | null;
  colorOffset?: number[];
  questionedSha256?: string;
  referenceSha256?: string;
}

export type ComparisonResolution =
  | { status: 'empty'; reason: string }
  | { status: 'no_reference'; reason: string }
  | { status: 'out_of_scope'; reason: string }
  | { status: 'unaligned'; reason: string; canAnalyze: boolean }
  | { status: 'pair_mismatch'; reason: string; canAnalyze: boolean }
  | { status: 'pending'; reason: string; state: TaskState }
  | {
      status: 'failed';
      reason: string;
      detail?: string;
      state: TaskState;
      inliers?: number;
      candidateMatches?: number;
      canAnalyze: boolean;
    }
  | { status: 'missing_registration'; reason: string; detail?: string; canAnalyze: boolean }
  | {
      status: 'registered';
      comparison: Task;
      registered: RegisteredComparisonMetadata;
      questionedArtifact: Artifact;
      referenceArtifact: Artifact;
      coverageArtifact?: Artifact;
      differenceMapArtifact?: Artifact;
      overlayArtifact?: Artifact;
    };

export type ExhibitResolution =
  | { status: 'none' }
  | { status: 'mismatch'; reason: string }
  | { status: 'unavailable'; task: Task; reason: string }
  | {
      status: 'ready';
      task: Task;
      artifact?: Artifact;
      face?: Face;
      faces: Face[];
    };

type InspectionLayer = 'default' | 'exhibit' | 'questioned' | 'reference' | 'difference' | 'overlap';
type ZoomMode = 'fit' | 'actual' | 'custom';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 6;
const ZOOM_STEP = 1.25;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function inferEvidenceKind(item?: Evidence): MediaKind | undefined {
  if (!item) return undefined;
  if (item.mediaKind) return item.mediaKind;
  const ext = (item.name.split('.').pop() || item.format || '').toLowerCase();
  if (['mp4', 'mov', 'webm', 'mkv', 'avi'].includes(ext)) return 'video';
  if (['wav', 'mp3', 'm4a', 'flac', 'ogg', 'aac'].includes(ext)) return 'audio';
  if (['pdf', 'docx', 'txt', 'md'].includes(ext)) return 'document';
  if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) return 'image';
  if (item.width > 0 && item.height > 0 && item.durationSec == null && item.sampleRate == null && item.pageCount == null) {
    return 'image';
  }
  return undefined;
}

const isLoadableImageArtifact = (artifact?: Artifact): artifact is Artifact =>
  Boolean(artifact && artifact.kind !== 'original' && artifact.mime.startsWith('image/'));

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteGrid = (value: unknown): value is [number, number] =>
  Array.isArray(value)
  && value.length === 2
  && typeof value[0] === 'number' && Number.isFinite(value[0]) && value[0] > 0
  && typeof value[1] === 'number' && Number.isFinite(value[1]) && value[1] > 0;

export function parseRegisteredComparison(value: unknown): RegisteredComparisonMetadata | null {
  if (!isPlainRecord(value)) return null;
  if (value.version !== 1) return null;
  if (typeof value.alignment !== 'string' || !value.alignment.trim()) return null;
  if (!isFiniteGrid(value.alignedGrid)) return null;
  if (typeof value.overlapRatio !== 'number' || !Number.isFinite(value.overlapRatio) || value.overlapRatio < 0 || value.overlapRatio > 1) {
    return null;
  }
  if (typeof value.questionedArtifact !== 'string' || !value.questionedArtifact) return null;
  if (typeof value.referenceArtifact !== 'string' || !value.referenceArtifact) return null;

  return {
    version: 1,
    alignment: value.alignment,
    alignedGrid: value.alignedGrid,
    referenceGrid: isFiniteGrid(value.referenceGrid) ? value.referenceGrid : undefined,
    overlapRatio: value.overlapRatio,
    meanDifference: typeof value.meanDifference === 'number' && Number.isFinite(value.meanDifference) ? value.meanDifference : undefined,
    maxDifference: typeof value.maxDifference === 'number' && Number.isFinite(value.maxDifference) ? value.maxDifference : undefined,
    questionedArtifact: value.questionedArtifact,
    referenceArtifact: value.referenceArtifact,
    coverageArtifact: typeof value.coverageArtifact === 'string' ? value.coverageArtifact : undefined,
    differenceMapArtifact: typeof value.differenceMapArtifact === 'string' ? value.differenceMapArtifact : undefined,
    overlayArtifact: typeof value.overlayArtifact === 'string' ? value.overlayArtifact : undefined,
    differenceArrayArtifact: typeof value.differenceArrayArtifact === 'string' ? value.differenceArrayArtifact : undefined,
    transform: Array.isArray(value.transform) ? value.transform as number[][] : undefined,
    inliers: typeof value.inliers === 'number' && Number.isFinite(value.inliers) ? value.inliers : value.inliers === null ? null : undefined,
    candidateMatches: typeof value.candidateMatches === 'number' && Number.isFinite(value.candidateMatches)
      ? value.candidateMatches
      : value.candidateMatches === null ? null : undefined,
    spread: typeof value.spread === 'number' && Number.isFinite(value.spread) ? value.spread : value.spread === null ? null : undefined,
    colorOffset: Array.isArray(value.colorOffset) ? value.colorOffset.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)) : undefined,
    questionedSha256: typeof value.questionedSha256 === 'string' ? value.questionedSha256 : undefined,
    referenceSha256: typeof value.referenceSha256 === 'string' ? value.referenceSha256 : undefined,
  };
}

export function resolveRegisteredComparison({
  evidence,
  reference,
  comparison,
}: {
  evidence?: Evidence;
  reference?: Evidence;
  comparison?: Task;
}): ComparisonResolution {
  if (!evidence) {
    return { status: 'empty', reason: 'Select an evidence item to inspect.' };
  }
  const evKind = inferEvidenceKind(evidence);
  if (evKind !== 'image') {
    return {
      status: 'out_of_scope',
      reason: `Registered pixel comparison is scoped to compatible still images (${evKind || 'unsupported'} evidence cannot use image-pair wipe alignment).`,
    };
  }
  if (!reference) {
    return {
      status: 'no_reference',
      reason: 'Select a reference image to inspect registered alignment and measured differences.',
    };
  }
  if (reference.id === evidence.id) {
    return {
      status: 'out_of_scope',
      reason: 'Questioned and reference items are the same file. Select a separate reference image.',
    };
  }
  const refKind = inferEvidenceKind(reference);
  if (refKind !== 'image') {
    return {
      status: 'out_of_scope',
      reason: `Incompatible reference media (${refKind || 'unknown'}). Registered pixel comparison requires a compatible still image.`,
    };
  }

  if (!comparison || comparison.check !== 'compare') {
    return {
      status: 'unaligned',
      reason: 'Unaligned: no registered reference comparison has been run for this image pair.',
      canAnalyze: true,
    };
  }
  if (comparison.evidenceId !== evidence.id || comparison.referenceId !== reference.id) {
    return {
      status: 'pair_mismatch',
      reason: 'Unaligned: the supplied comparison result belongs to a different evidence or reference item.',
      canAnalyze: true,
    };
  }

  const meta = isPlainRecord(comparison.observation?.metadata) ? comparison.observation?.metadata : undefined;
  const metaInputSha = typeof meta?.inputSha256 === 'string' ? meta.inputSha256 : undefined;
  const metaRefSha = typeof meta?.referenceSha256 === 'string' ? meta.referenceSha256 : undefined;
  if ((metaInputSha && metaInputSha !== evidence.sha256) || (metaRefSha && metaRefSha !== reference.sha256)) {
    return {
      status: 'pair_mismatch',
      reason: 'Unaligned: comparison metadata digest does not match the active evidence and reference bytes.',
      canAnalyze: true,
    };
  }

  if (comparison.state === 'queued' || comparison.state === 'running') {
    return {
      status: 'pending',
      state: comparison.state,
      reason: comparison.state === 'running' ? 'Reference alignment comparison is running…' : 'Reference alignment comparison is queued.',
    };
  }

  if (comparison.state !== 'completed') {
    return {
      status: 'failed',
      state: comparison.state,
      reason: comparison.observation?.summary || comparison.reason || `Reference alignment did not complete (${comparison.state}).`,
      detail: comparison.observation?.detail,
      inliers: typeof meta?.inliers === 'number' ? meta.inliers : undefined,
      candidateMatches: typeof meta?.candidateMatches === 'number' ? meta.candidateMatches : undefined,
      canAnalyze: true,
    };
  }

  const registered = parseRegisteredComparison(meta?.registeredComparison);
  if (!registered) {
    return {
      status: 'missing_registration',
      reason: 'Unaligned: this comparison result lacks registeredComparison working-grid metadata.',
      detail: 'Re-run reference comparison to generate an aligned working PNG pair and overlap mask.',
      canAnalyze: true,
    };
  }
  if (
    (registered.questionedSha256 && registered.questionedSha256 !== evidence.sha256)
    || (registered.referenceSha256 && registered.referenceSha256 !== reference.sha256)
  ) {
    return {
      status: 'pair_mismatch',
      reason: 'Unaligned: registeredComparison byte digest does not match the selected pair.',
      canAnalyze: true,
    };
  }

  const artifacts = comparison.observation?.artifacts || [];
  const findImageArtifact = (name?: string) =>
    name ? artifacts.find(item => item.name === name && isLoadableImageArtifact(item)) : undefined;

  const questionedArtifact = findImageArtifact(registered.questionedArtifact);
  const referenceArtifact = findImageArtifact(registered.referenceArtifact);
  if (!questionedArtifact || !referenceArtifact) {
    return {
      status: 'missing_registration',
      reason: 'Unaligned: registered comparison working PNG artifacts are missing from the task outputs.',
      detail: 'Re-run reference comparison to regenerate the aligned working PNG pair.',
      canAnalyze: true,
    };
  }

  return {
    status: 'registered',
    comparison,
    registered,
    questionedArtifact,
    referenceArtifact,
    coverageArtifact: findImageArtifact(registered.coverageArtifact),
    differenceMapArtifact: findImageArtifact(registered.differenceMapArtifact),
    overlayArtifact: findImageArtifact(registered.overlayArtifact),
  };
}

const isValidFaceBox = (face?: Face): face is Face => {
  if (!face || !Array.isArray(face.box) || face.box.length !== 4) return false;
  const [x, y, w, h] = face.box;
  return [x, y, w, h].every(n => typeof n === 'number' && Number.isFinite(n)) && w > 0 && h > 0 && x < 1 && y < 1 && x + w > 0 && y + h > 0;
};

export function resolveExhibit({
  evidence,
  exhibit,
}: {
  evidence?: Evidence;
  exhibit?: EvidenceInspectorExhibit;
}): ExhibitResolution {
  if (!exhibit) return { status: 'none' };
  if (!evidence || exhibit.task.evidenceId !== evidence.id) {
    return { status: 'mismatch', reason: 'Selected exhibit belongs to a different evidence item.' };
  }
  if (exhibit.task.state !== 'completed') {
    return {
      status: 'unavailable',
      task: exhibit.task,
      reason: exhibit.task.observation?.summary || exhibit.task.reason || `Exhibit check is ${exhibit.task.state}.`,
    };
  }
  const taskArtifacts = exhibit.task.observation?.artifacts || [];
  const explicitArtifact = isLoadableImageArtifact(exhibit.artifact) ? exhibit.artifact : undefined;
  const fallbackArtifact = !exhibit.artifact
    ? (taskArtifacts.find(item => item.kind === 'overlay' && isLoadableImageArtifact(item))
      || taskArtifacts.find(item => item.kind === 'map' && isLoadableImageArtifact(item)))
    : undefined;
  const faces = (exhibit.task.observation?.faces || []).filter(isValidFaceBox);
  const face = isValidFaceBox(exhibit.face) ? exhibit.face : undefined;
  return {
    status: 'ready',
    task: exhibit.task,
    artifact: explicitArtifact || fallbackArtifact,
    face,
    faces: face && !faces.some(f => f.id === face.id) ? [face, ...faces] : faces,
  };
}

function useArtifactPreview(
  api: Pick<WorkspaceAPI, 'preview'>,
  caseId: string,
  artifact?: Artifact,
): { id: string; src?: string; error?: string; loading: boolean } | undefined {
  const [state, setState] = useState<{ id: string; src?: string; error?: string }>();
  const validArtifact = isLoadableImageArtifact(artifact) ? artifact : undefined;

  useEffect(() => {
    if (!caseId || !validArtifact) return;
    let live = true;
    api.preview(caseId, validArtifact.id).then(
      src => { if (live) setState({ id: validArtifact.id, src }); },
      error => {
        if (!live) return;
        const message = error instanceof Error ? error.message : 'Unable to load working artifact.';
        setState({ id: validArtifact.id, error: message });
      },
    );
    return () => { live = false; };
  }, [api, caseId, validArtifact?.id]);

  if (!validArtifact) return undefined;
  if (state?.id === validArtifact.id) return { ...state, loading: false };
  return { id: validArtifact.id, loading: true };
}

function formatBoxStyle(box: [number, number, number, number]) {
  const x1 = clamp(box[0], 0, 1);
  const y1 = clamp(box[1], 0, 1);
  const x2 = clamp(box[0] + box[2], 0, 1);
  const y2 = clamp(box[1] + box[3], 0, 1);
  return {
    left: `${x1 * 100}%`,
    top: `${y1 * 100}%`,
    width: `${Math.max(0.5, (x2 - x1) * 100)}%`,
    height: `${Math.max(0.5, (y2 - y1) * 100)}%`,
  };
}

export function EvidenceInspector({
  api,
  caseId,
  evidence,
  reference,
  comparison,
  exhibit,
  onAnalyzeWithReference,
  busy = false,
}: EvidenceInspectorProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const panDragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const wipeDragRef = useRef<boolean>(false);

  const [stageSize, setStageSize] = useState({ width: 640, height: 400 });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit');
  const [customZoom, setCustomZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panEnabled, setPanEnabled] = useState(true);
  const [isPanning, setIsPanning] = useState(false);

  const [wipeEnabled, setWipeEnabled] = useState(true);
  const [wipePercent, setWipePercent] = useState(50);
  const [diffAlpha, setDiffAlpha] = useState(70);
  const [layer, setLayer] = useState<InspectionLayer>('default');

  const evKind = inferEvidenceKind(evidence);
  const comp = useMemo(
    () => resolveRegisteredComparison({ evidence, reference, comparison }),
    [evidence, reference, comparison],
  );
  const exhibitState = useMemo(
    () => resolveExhibit({ evidence, exhibit }),
    [evidence, exhibit],
  );

  const isRegistered = comp.status === 'registered';
  const exhibitHasVisual = exhibitState.status === 'ready' && Boolean(exhibitState.artifact || exhibitState.faces.length);
  const isExplicitExhibit = exhibitHasVisual && exhibitState.status === 'ready' &&
    (exhibitState.task.check !== 'compare' || exhibitState.artifact?.name === 'measured-regions.png');
  const showRegisteredLayers = isRegistered && layer !== 'exhibit' && layer !== 'default';

  // Reset viewport navigation when inspected target changes.
  useEffect(() => {
    setZoomMode('fit');
    setCustomZoom(1);
    setPan({ x: 0, y: 0 });
    setNaturalSize(null);
  }, [evidence?.id, reference?.id, exhibit?.artifact?.id]);

  // Open the exact exhibit when the examiner selects a marked finding.
  useEffect(() => {
    if (isExplicitExhibit) {
      setWipeEnabled(false);
      setLayer('exhibit');
    } else if (exhibitHasVisual && !isRegistered) {
      setWipeEnabled(false);
      setLayer('exhibit');
    } else {
      setWipeEnabled(false);
      setLayer('default');
    }
  }, [isRegistered, isExplicitExhibit, exhibitHasVisual, evidence?.id, reference?.id, exhibit?.task.id, exhibit?.artifact?.id]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Load previews only for verified artifacts.
  const basePreview = useArtifactPreview(api, caseId, evidence?.preview);
  const alignedQPreview = useArtifactPreview(api, caseId, isRegistered ? comp.questionedArtifact : undefined);
  const alignedRPreview = useArtifactPreview(api, caseId, isRegistered ? comp.referenceArtifact : undefined);
  const coveragePreview = useArtifactPreview(api, caseId, isRegistered ? comp.coverageArtifact : undefined);
  const diffArtifact = isRegistered ? (comp.differenceMapArtifact || comp.overlayArtifact) : undefined;
  const diffPreview = useArtifactPreview(api, caseId, diffArtifact);
  const exhibitPreview = useArtifactPreview(
    api,
    caseId,
    exhibitState.status === 'ready' ? exhibitState.artifact : undefined,
  );

  const canWipe = isRegistered && Boolean(alignedQPreview?.src && alignedRPreview?.src);
  const showingWipe = canWipe && wipeEnabled && layer !== 'exhibit';

  // Determine working pixel dimensions for Fit / 100%.
  const gridDimensions = useMemo(() => {
    if (showRegisteredLayers) {
      return { width: comp.registered.alignedGrid[0], height: comp.registered.alignedGrid[1] };
    }
    if (naturalSize && naturalSize.width > 0 && naturalSize.height > 0) {
      return naturalSize;
    }
    if (evidence && evidence.width > 0 && evidence.height > 0) {
      return { width: evidence.width, height: evidence.height };
    }
    return { width: 640, height: 400 };
  }, [showRegisteredLayers, comp, naturalSize, evidence]);

  const fitZoom = useMemo(() => {
    const availW = Math.max(1, stageSize.width - 28);
    const availH = Math.max(1, stageSize.height - 28);
    return clamp(Math.min(availW / gridDimensions.width, availH / gridDimensions.height, 1), MIN_ZOOM, MAX_ZOOM);
  }, [stageSize, gridDimensions]);

  const effectiveZoom = zoomMode === 'fit' ? fitZoom : zoomMode === 'actual' ? 1 : customZoom;

  const setZoomTo = (nextZoom: number) => {
    setZoomMode('custom');
    setCustomZoom(clamp(nextZoom, MIN_ZOOM, MAX_ZOOM));
  };

  const resetToFit = () => {
    setZoomMode('fit');
    setCustomZoom(fitZoom);
    setPan({ x: 0, y: 0 });
  };

  const setActualSize = () => {
    setZoomMode('actual');
    setCustomZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const onStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panEnabled || e.button !== 0 || wipeDragRef.current) return;
    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    setIsPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wipeDragRef.current && frameRef.current) {
      const rect = frameRef.current.getBoundingClientRect();
      if (rect.width > 0) {
        const pct = clamp(Math.round(((e.clientX - rect.left) / rect.width) * 100), 0, 100);
        setWipePercent(pct);
      }
      return;
    }
    if (!panDragRef.current) return;
    const dx = e.clientX - panDragRef.current.startX;
    const dy = e.clientY - panDragRef.current.startY;
    setPan({ x: panDragRef.current.originX + dx, y: panDragRef.current.originY + dy });
  };

  const onStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wipeDragRef.current) {
      wipeDragRef.current = false;
    }
    if (panDragRef.current) {
      panDragRef.current = null;
      setIsPanning(false);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onWipePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    wipeDragRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!evidence) return;
    if (e.deltaY === 0) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    setZoomTo(effectiveZoom * factor);
  };

  const onStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      setZoomTo(effectiveZoom * ZOOM_STEP);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      setZoomTo(effectiveZoom / ZOOM_STEP);
    } else if (e.key === '0') {
      e.preventDefault();
      resetToFit();
    } else if (e.key === '1') {
      e.preventDefault();
      setActualSize();
    } else if (panEnabled && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const step = 28;
      setPan(prev => ({
        x: prev.x + (e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0),
        y: prev.y + (e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0),
      }));
    }
  };

  // Determine truthful status banner.
  const statusBanner = useMemo(() => {
    if (!evidence) {
      return { tone: 'info' as const, text: 'Select an evidence item to inspect.', action: false };
    }
    if (exhibitState.status === 'mismatch') {
      return { tone: 'error' as const, text: exhibitState.reason, action: false };
    }
    if (exhibitState.status === 'unavailable' && !reference) {
      return { tone: 'warn' as const, text: exhibitState.reason, action: false };
    }
    if (layer === 'exhibit' && exhibitState.status === 'ready') {
      const checkName = techniques[exhibitState.task.check]?.name || exhibitState.task.check;
      return {
        tone: 'info' as const,
        text: `Inspecting ${checkName} exhibit${exhibitState.face ? ` · ${exhibitState.face.id}` : ''}.`,
        action: false,
      };
    }
    if (reference) {
      if (comp.status === 'registered') {
        const pct = (comp.registered.overlapRatio * 100).toFixed(1);
        const alignLabel = comp.registered.alignment === 'identity' ? 'Identity match' : 'Affine SIFT registration';
        return {
          tone: 'ok' as const,
          text: `${alignLabel} verified (${pct}% overlap on ${comp.registered.alignedGrid[0]}×${comp.registered.alignedGrid[1]} working grid).`,
          action: false,
        };
      }
      if (comp.status === 'failed') {
        return {
          tone: 'error' as const,
          text: `${comp.reason}${comp.inliers != null ? ` (${comp.inliers} inliers / ${comp.candidateMatches ?? 0} matches)` : ''}`,
          action: comp.canAnalyze && Boolean(onAnalyzeWithReference),
        };
      }
      if (comp.status === 'pending') {
        return { tone: 'info' as const, text: comp.reason, action: false };
      }
      if (comp.status === 'unaligned' || comp.status === 'pair_mismatch' || comp.status === 'missing_registration') {
        return {
          tone: 'warn' as const,
          text: comp.reason,
          action: comp.canAnalyze && Boolean(onAnalyzeWithReference),
        };
      }
      if (comp.status === 'out_of_scope') {
        return { tone: 'info' as const, text: comp.reason, action: false };
      }
    }
    if (evKind && evKind !== 'image') {
      return {
        tone: 'info' as const,
        text: `Showing ${evKind} preview within safe scope. Registered pixel comparison applies only to compatible still images.`,
        action: false,
      };
    }
    if (exhibitState.status === 'ready') {
      const checkName = techniques[exhibitState.task.check]?.name || exhibitState.task.check;
      return {
        tone: 'info' as const,
        text: `Inspecting ${checkName} exhibit${exhibitState.face ? ` · ${exhibitState.face.id}` : ''}.`,
        action: false,
      };
    }
    return null;
  }, [evidence, reference, comp, exhibitState, evKind, onAnalyzeWithReference]);

  // Resolve what image(s) to render on the canvas.
  const canInspectSingleImage = Boolean(
    evidence && (evKind === 'image' || evKind === 'video' || (exhibitState.status === 'ready' && exhibitState.artifact)),
  );

  const stageContent = (() => {
    if (!evidence) {
      return (
        <div className="ei-empty">
          <ScanLine size={32} strokeWidth={1.4} />
          <strong>No evidence selected</strong>
          <p>Choose an evidence item to inspect its preserved preview, localized exhibits, or registered reference comparison.</p>
        </div>
      );
    }

    if (exhibitState.status === 'mismatch') {
      return (
        <div className="ei-empty">
          <AlertCircle size={32} strokeWidth={1.5} />
          <strong>Exhibit mismatch</strong>
          <p>{exhibitState.reason}</p>
        </div>
      );
    }

    // If a reference is selected and the comparison failed or is unaligned, NEVER fabricate an aligned wipe.
    // If the user hasn't switched away, show truthful questioned preview ONLY if safe scope, or if artifacts failed to load show explicit error.
    if (showRegisteredLayers) {
      if (alignedQPreview?.error || alignedRPreview?.error) {
        return (
          <div className="ei-empty">
            <AlertTriangle size={32} strokeWidth={1.5} />
            <strong>Registered working pair could not be loaded</strong>
            <p>{alignedQPreview?.error || alignedRPreview?.error}</p>
          </div>
        );
      }
      if (alignedQPreview?.loading || alignedRPreview?.loading || !alignedQPreview?.src || !alignedRPreview?.src) {
        return (
          <div className="ei-empty">
            <LoaderCircle size={28} className="spin" />
            <strong>Loading registered working PNG pair…</strong>
          </div>
        );
      }
      if (layer === 'difference' && diffPreview?.error) {
        return (
          <div className="ei-empty">
            <AlertTriangle size={30} />
            <strong>Difference map unavailable</strong>
            <p>{diffPreview.error}</p>
          </div>
        );
      }
      if (layer === 'overlap' && coveragePreview?.error) {
        return (
          <div className="ei-empty">
            <AlertTriangle size={30} />
            <strong>Overlap mask unavailable</strong>
            <p>{coveragePreview.error}</p>
          </div>
        );
      }
    }

    if (!canInspectSingleImage && !showRegisteredLayers) {
      return (
        <div className="ei-empty">
          <Info size={32} strokeWidth={1.5} />
          <strong>Outside still-image pixel scope</strong>
          <p>
            {evidence.name} is {evKind || 'non-image'} evidence. Registered pixel inspection and reference wipe comparison are scoped to compatible still images.
          </p>
        </div>
      );
    }

    if (!showRegisteredLayers && exhibitState.status === 'ready' && layer === 'exhibit' && exhibitPreview?.error) {
      return (
        <div className="ei-empty">
          <AlertTriangle size={30} />
          <strong>Exhibit artifact could not be loaded</strong>
          <p>{exhibitPreview.error}</p>
        </div>
      );
    }

    if (!showRegisteredLayers && basePreview?.error) {
      return (
        <div className="ei-empty">
          <AlertTriangle size={30} />
          <strong>Preview unavailable</strong>
          <p>{basePreview.error}</p>
        </div>
      );
    }

    if (!showRegisteredLayers && !basePreview?.src && !(layer === 'exhibit' && exhibitPreview?.src)) {
      return (
        <div className="ei-empty">
          <LoaderCircle size={28} className="spin" />
          <strong>Loading evidence preview…</strong>
        </div>
      );
    }

    const frameW = Math.max(1, Math.round(gridDimensions.width * effectiveZoom));
    const frameH = Math.max(1, Math.round(gridDimensions.height * effectiveZoom));

    const showExhibitBoxes = !showRegisteredLayers && exhibitState.status === 'ready' && (layer === 'exhibit' || !exhibitState.artifact);
    const activeSingleSrc = !showRegisteredLayers
      ? (layer === 'exhibit' && exhibitPreview?.src ? exhibitPreview.src : basePreview?.src)
      : undefined;

    return (
      <div
        ref={frameRef}
        className="ei-frame"
        style={{
          width: `${frameW}px`,
          height: `${frameH}px`,
          transform: `translate(${pan.x}px, ${pan.y}px)`,
        }}
      >
        {showRegisteredLayers && alignedQPreview?.src && alignedRPreview?.src ? (
          showingWipe ? (
            <>
              <img
                className="ei-layer-img"
                src={alignedRPreview.src}
                alt={`Aligned reference ${reference?.name || ''}`}
                style={{ clipPath: `inset(0 ${100 - wipePercent}% 0 0)` }}
                draggable={false}
              />
              <img
                className="ei-layer-img"
                src={alignedQPreview.src}
                alt={`Aligned questioned ${evidence.name}`}
                style={{ clipPath: `inset(0 0 0 ${wipePercent}%)` }}
                draggable={false}
              />
              {layer === 'difference' && diffPreview?.src && (
                <img
                  className="ei-layer-img"
                  src={diffPreview.src}
                  alt="Measured difference map within registered overlap"
                  style={{ opacity: diffAlpha / 100 }}
                  draggable={false}
                />
              )}
              {layer === 'overlap' && coveragePreview?.src && (
                <img
                  className="ei-layer-img"
                  src={coveragePreview.src}
                  alt="Registered overlap coverage mask"
                  style={{ opacity: diffAlpha / 100 }}
                  draggable={false}
                />
              )}
              <span className="ei-wipe-label left">Reference (aligned)</span>
              <span className="ei-wipe-label right">Questioned</span>
              <div
                className="ei-wipe-divider"
                role="slider"
                tabIndex={0}
                aria-label="Comparison wipe divider"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={wipePercent}
                style={{ left: `${wipePercent}%` }}
                onPointerDown={onWipePointerDown}
                onKeyDown={e => {
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    e.stopPropagation();
                    setWipePercent(p => clamp(p - 2, 0, 100));
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    e.stopPropagation();
                    setWipePercent(p => clamp(p + 2, 0, 100));
                  }
                }}
              >
                <span className="ei-wipe-handle" aria-hidden="true">↔</span>
              </div>
            </>
          ) : layer === 'reference' ? (
            <img
              className="ei-layer-img"
              src={alignedRPreview.src}
              alt={`Aligned reference ${reference?.name || ''}`}
              draggable={false}
            />
          ) : layer === 'overlap' && coveragePreview?.src ? (
            <img
              className="ei-layer-img"
              src={coveragePreview.src}
              alt="Registered overlap coverage mask"
              draggable={false}
            />
          ) : (
            <>
              <img
                className="ei-layer-img"
                src={alignedQPreview.src}
                alt={`Aligned questioned ${evidence.name}`}
                draggable={false}
              />
              {layer === 'difference' && diffPreview?.src && (
                <img
                  className="ei-layer-img"
                  src={diffPreview.src}
                  alt="Measured difference map within registered overlap"
                  style={{ opacity: diffAlpha / 100 }}
                  draggable={false}
                />
              )}
            </>
          )
        ) : (
          <>
            {activeSingleSrc && (
              <img
                className="ei-layer-base"
                src={activeSingleSrc}
                alt={layer === 'exhibit' && exhibitState.status === 'ready'
                  ? `${techniques[exhibitState.task.check]?.name || exhibitState.task.check} exhibit for ${evidence.name}`
                  : evidence.name}
                draggable={false}
                onLoad={e => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setNaturalSize(prev =>
                      prev && prev.width === img.naturalWidth && prev.height === img.naturalHeight
                        ? prev
                        : { width: img.naturalWidth, height: img.naturalHeight },
                    );
                  }
                }}
              />
            )}
            {showExhibitBoxes && exhibitState.faces.map(face => {
              const isTarget = exhibitState.face?.id === face.id;
              return (
                <div
                  key={face.id}
                  className={`ei-face-box${isTarget ? ' is-target' : ''}`}
                  style={formatBoxStyle(face.box)}
                >
                  <span>
                    {face.id}
                    {face.score != null ? ` · ${(face.score * 100).toFixed(1)}%` : ''}
                  </span>
                </div>
              );
            })}
          </>
        )}

        {showRegisteredLayers ? (
          <span className="ei-stage-badge">
            {showingWipe
              ? `Registered wipe · ${(comp.registered.overlapRatio * 100).toFixed(0)}% overlap`
              : layer === 'difference'
                ? 'Measured overlap difference'
                : layer === 'overlap'
                  ? 'Registered overlap mask (white = measured)'
                  : layer === 'reference'
                    ? 'Aligned reference (checkerboard = unmapped)'
                    : 'Aligned questioned working PNG'}
          </span>
        ) : exhibitState.status === 'ready' && (layer === 'exhibit' || exhibitState.faces.length > 0) ? (
          <span className="ei-stage-badge">
            {techniques[exhibitState.task.check]?.name || exhibitState.task.check}
            {exhibitState.face ? ` · ${exhibitState.face.id}` : ''}
          </span>
        ) : null}
      </div>
    );
  })();

  return (
    <section className="ei-inspector" aria-label="Evidence inspector">
      <div className="ei-toolbar">
        <div className="ei-identity">
          {exhibitState.status === 'ready' && exhibitState.face ? <ScanFace size={17} /> : <FileImage size={17} />}
          <div className="ei-identity-text">
            <strong title={evidence?.name}>{evidence?.name || 'Evidence Inspector'}</strong>
            <small>
              {showRegisteredLayers
                ? `Registered pair vs ${reference?.name} · ${comp.registered.alignedGrid[0]}×${comp.registered.alignedGrid[1]} px`
                : evidence
                  ? `${evidence.width}×${evidence.height} px · ${evidence.format.toUpperCase()}${reference ? ` · Ref: ${reference.name}` : ''}`
                  : 'No active evidence'}
            </small>
          </div>
        </div>

        <div className="ei-controls">
          {isRegistered && (
            <div className="ei-segmented" role="group" aria-label="Comparison layers">
              <button type="button" className="ei-btn" aria-pressed={layer === 'default'}
                onClick={() => { setWipeEnabled(false); setLayer('default'); }}>
                <FileImage size={14} />
                <span>Original</span>
              </button>
              <button
                type="button"
                className="ei-btn"
                aria-pressed={showingWipe}
                disabled={!canWipe}
                onClick={() => {
                  if (layer === 'exhibit' || layer === 'default') {
                    setLayer('questioned');
                    setWipeEnabled(true);
                  } else {
                    setWipeEnabled(v => !v);
                  }
                }}
                title={canWipe ? 'Toggle registered reference/questioned wipe' : 'Registered aligned pair is still loading'}
              >
                <SplitSquareHorizontal size={14} />
                <span>Wipe</span>
              </button>
              <button
                type="button"
                className="ei-btn"
                aria-pressed={!showingWipe && layer === 'questioned'}
                onClick={() => { setWipeEnabled(false); setLayer('questioned'); }}
              >
                <Images size={14} />
                <span>Questioned</span>
              </button>
              <button
                type="button"
                className="ei-btn"
                aria-pressed={!showingWipe && layer === 'reference'}
                onClick={() => { setWipeEnabled(false); setLayer('reference'); }}
              >
                <Eye size={14} />
                <span>Reference</span>
              </button>
              {diffArtifact && (
                <button
                  type="button"
                  className="ei-btn"
                  aria-pressed={layer === 'difference'}
                  onClick={() => setLayer(prev => prev === 'difference' ? 'questioned' : 'difference')}
                >
                  <Layers size={14} />
                  <span>Difference</span>
                </button>
              )}
              {comp.coverageArtifact && (
                <button
                  type="button"
                  className="ei-btn"
                  aria-pressed={layer === 'overlap'}
                  onClick={() => setLayer(prev => prev === 'overlap' ? 'questioned' : 'overlap')}
                >
                  <ScanLine size={14} />
                  <span>Overlap</span>
                </button>
              )}
              {isExplicitExhibit && (
                <button
                  type="button"
                  className="ei-btn"
                  aria-pressed={!showingWipe && layer === 'exhibit'}
                  onClick={() => { setWipeEnabled(false); setLayer('exhibit'); }}
                >
                  <Layers size={14} />
                  <span>Exhibit</span>
                </button>
              )}
            </div>
          )}

          {!isRegistered && reference && (
            <button
              type="button"
              className="ei-btn"
              aria-pressed={false}
              disabled
              title={comp.reason}
            >
              <SplitSquareHorizontal size={14} />
              <span>Wipe</span>
            </button>
          )}

          {!isRegistered && exhibitState.status === 'ready' && exhibitState.artifact && (
            <div className="ei-segmented" role="group" aria-label="Exhibit layer">
              <button
                type="button"
                className="ei-btn"
                aria-pressed={layer !== 'exhibit'}
                onClick={() => setLayer('default')}
              >
                <Images size={14} />
                <span>Original</span>
              </button>
              <button
                type="button"
                className="ei-btn"
                aria-pressed={layer === 'exhibit'}
                onClick={() => setLayer('exhibit')}
              >
                <Layers size={14} />
                <span>Exhibit</span>
              </button>
            </div>
          )}

          <div className="ei-segmented" role="group" aria-label="Zoom and pan controls">
            <button
              type="button"
              className="ei-btn"
              aria-pressed={zoomMode === 'fit'}
              disabled={!evidence}
              onClick={resetToFit}
              title="Fit image to viewport (0)"
            >
              <Maximize size={13} />
              <span>Fit</span>
            </button>
            <button
              type="button"
              className="ei-btn"
              aria-pressed={zoomMode === 'actual'}
              disabled={!evidence}
              onClick={setActualSize}
              title="Actual 100% working-grid pixels (1)"
            >
              <span>100%</span>
            </button>
            <button
              type="button"
              className="ei-btn ei-btn-icon"
              aria-label="Zoom out"
              disabled={!evidence || effectiveZoom <= MIN_ZOOM + 0.001}
              onClick={() => setZoomTo(effectiveZoom / ZOOM_STEP)}
            >
              <ZoomOut size={14} />
            </button>
            <span className="ei-zoom-readout" aria-live="polite">{Math.round(effectiveZoom * 100)}%</span>
            <button
              type="button"
              className="ei-btn ei-btn-icon"
              aria-label="Zoom in"
              disabled={!evidence || effectiveZoom >= MAX_ZOOM - 0.001}
              onClick={() => setZoomTo(effectiveZoom * ZOOM_STEP)}
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              className="ei-btn"
              aria-pressed={panEnabled}
              disabled={!evidence}
              onClick={() => setPanEnabled(v => !v)}
              title="Toggle drag-to-pan"
            >
              <Hand size={13} />
              <span>Pan</span>
            </button>
            {(pan.x !== 0 || pan.y !== 0) && (
              <button
                type="button"
                className="ei-btn ei-btn-icon"
                aria-label="Reset pan"
                title="Center viewport"
                onClick={() => setPan({ x: 0, y: 0 })}
              >
                <RotateCcw size={13} />
              </button>
            )}
          </div>
        </div>
      </div>

      {statusBanner && (
        <div className={`ei-status-banner tone-${statusBanner.tone}`} role="status">
          <div className="ei-status-copy">
            {statusBanner.tone === 'error' ? <AlertCircle size={15} />
              : statusBanner.tone === 'warn' ? <AlertTriangle size={15} />
                : <Info size={15} />}
            <span>{statusBanner.text}</span>
          </div>
          {statusBanner.action && onAnalyzeWithReference && (
            <button
              type="button"
              className="ei-status-action"
              disabled={busy}
              onClick={() => void onAnalyzeWithReference()}
            >
              {busy ? 'Running comparison…' : 'Analyze with Reference'}
            </button>
          )}
        </div>
      )}

      <div
        ref={stageRef}
        className={`ei-stage${panEnabled ? ' can-pan' : ''}${isPanning ? ' is-panning' : ''}`}
        tabIndex={0}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerUp}
        onWheel={onStageWheel}
        onKeyDown={onStageKeyDown}
      >
        {stageContent}
      </div>

      <div className="ei-footer">
        <div className="ei-sliders">
          {showingWipe && (
            <label className="ei-slider-label">
              <span>Wipe ({wipePercent}%)</span>
              <input
                aria-label="Comparison wipe position"
                type="range"
                min={0}
                max={100}
                value={wipePercent}
                onChange={e => setWipePercent(Number(e.target.value))}
              />
            </label>
          )}
          {showRegisteredLayers && (layer === 'difference' || (showingWipe && layer === 'overlap')) && (
            <label className="ei-slider-label">
              <span>Overlay opacity ({diffAlpha}%)</span>
              <input
                aria-label="Difference overlay opacity"
                type="range"
                min={0}
                max={100}
                value={diffAlpha}
                onChange={e => setDiffAlpha(Number(e.target.value))}
              />
            </label>
          )}
        </div>
        <span>
          {showRegisteredLayers
            ? `Working grid ${comp.registered.alignedGrid[0]}×${comp.registered.alignedGrid[1]} px · Overlap ${(comp.registered.overlapRatio * 100).toFixed(1)}%`
            : evidence
              ? gridDimensions.width === evidence.width && gridDimensions.height === evidence.height
                ? `Original · ${evidence.width} × ${evidence.height} px`
                : `Original ${evidence.width} × ${evidence.height} px · Working view ${gridDimensions.width} × ${gridDimensions.height} px`
              : 'Ready'}
        </span>
      </div>

      {showRegisteredLayers && (
        <div className="ei-meta-bar">
          <span><strong>Alignment:</strong> {comp.registered.alignment}</span>
          {comp.registered.inliers != null && (
            <span><strong>Inliers:</strong> {comp.registered.inliers}{comp.registered.candidateMatches != null ? ` / ${comp.registered.candidateMatches}` : ''}</span>
          )}
          {comp.registered.meanDifference != null && (
            <span><strong>Mean overlap diff:</strong> {(comp.registered.meanDifference * 100).toFixed(2)}%</span>
          )}
          {comp.registered.maxDifference != null && (
            <span><strong>Peak overlap diff:</strong> {(comp.registered.maxDifference * 100).toFixed(2)}%</span>
          )}
          <span className="ei-scope-note">
            Scope: differences are measured only inside the registered overlap after median color-offset removal. Checkerboard areas fall outside the overlap and are unmeasured; measured pixel differences can still arise from recompression, resampling, or perspective.
          </span>
        </div>
      )}
    </section>
  );
}
