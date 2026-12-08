export type MeetingPlatform = 'google_meet' | 'zoom_web' | 'generic';
export type MeetingAlertCategory =
  | 'face_swap'
  | 'person_swap'
  | 'multiple_faces'
  | 'replay_loop'
  | 'off_screen_gaze';
export type MeetingAlertSeverity = 'attention' | 'high';
export type MeetingSensitivity = 'conservative' | 'balanced' | 'strict';
export type TargetStatus = 'monitoring' | 'attention' | 'high' | 'unavailable';

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MeetingAlertPayload {
  alertId: string;
  sessionId: string;
  targetId: string;
  participantLabel: string;
  platform: MeetingPlatform;
  timestampMs: number;
  severity: MeetingAlertSeverity;
  category: MeetingAlertCategory;
  reason: string;
  caveat: string;
  frameJpegBase64: string;
  regionBox: NormalizedBox;
  modelVersions: Record<string, string>;
  sensitivity: MeetingSensitivity;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DOMRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
  right?: number;
  bottom?: number;
}

export interface ElementLike {
  tagName?: string;
  textContent?: string | null;
  getAttribute(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  getBoundingClientRect(): DOMRectLike;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): ArrayLike<ElementLike>;
  closest?(selector: string): ElementLike | null;
}

export interface VideoElementLike extends ElementLike {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
}

export interface Canvas2DContextLike {
  drawImage(
    image: unknown,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}

export interface CanvasElementLike extends ElementLike {
  width: number;
  height: number;
  getContext(type: '2d'): Canvas2DContextLike | null;
  toDataURL(type?: string, quality?: number): string;
}

export interface DocumentLike {
  readonly hidden?: boolean;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): ArrayLike<ElementLike>;
  createElement(tagName: string): ElementLike;
}

export interface ParticipantTile {
  targetId: string;
  participantLabel: string;
  element: ElementLike;
  video?: VideoElementLike;
  canvas?: CanvasElementLike;
  cropRect?: Rect;
  cameraOff: boolean;
}

export interface TileListResult {
  platform: MeetingPlatform;
  tiles: ParticipantTile[];
  layoutError?: string;
}

export interface FrameExtractSuccess {
  ok: true;
  frameJpegBase64: string;
  width: number;
  height: number;
  byteLength: number;
}

export interface FrameExtractFailure {
  ok: false;
  reason: 'camera_off' | 'invalid_rect' | 'frame_too_large' | 'layout_unavailable' | 'capture_error';
  message?: string;
}

export type FrameExtractResult = FrameExtractSuccess | FrameExtractFailure;

export interface MeetingPlatformAdapter {
  readonly platform: MeetingPlatform;
  matches(url: string): boolean;
  listParticipantTiles(doc: DocumentLike): TileListResult;
  extractTileFrame(
    tile: ParticipantTile,
    doc: DocumentLike,
    maxWidth?: number,
    quality?: number,
  ): FrameExtractResult;
}

export const MAX_FRAME_WIDTH = 640;
export const DEFAULT_JPEG_QUALITY = 0.82;
export const MAX_FRAME_BYTES = 512 * 1024;

/**
 * Normalizes and trims extracted participant label strings.
 */
export function cleanLabel(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  return trimmed || fallback;
}

/**
 * Clamps a crop rectangle into [0..boundsWidth, 0..boundsHeight]; returns null if zero-area or invalid.
 */
export function clampCropRect(rect: Rect, boundsWidth: number, boundsHeight: number): Rect | null {
  if (
    !rect ||
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.w) ||
    !Number.isFinite(rect.h) ||
    !Number.isFinite(boundsWidth) ||
    !Number.isFinite(boundsHeight) ||
    boundsWidth <= 0 ||
    boundsHeight <= 0 ||
    rect.w <= 0 ||
    rect.h <= 0
  ) {
    return null;
  }

  const x1 = Math.max(0, Math.min(boundsWidth, rect.x));
  const y1 = Math.max(0, Math.min(boundsHeight, rect.y));
  const x2 = Math.max(0, Math.min(boundsWidth, rect.x + rect.w));
  const y2 = Math.max(0, Math.min(boundsHeight, rect.y + rect.h));

  const w = x2 - x1;
  const h = y2 - y1;
  if (w <= 0 || h <= 0) {
    return null;
  }

  return { x: x1, y: y1, w, h };
}

/**
 * Computes proportional target dimensions capped at maxWidth.
 */
export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth = MAX_FRAME_WIDTH,
): { width: number; height: number } | null {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
    return null;
  }
  const effectiveMax = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : MAX_FRAME_WIDTH;
  if (srcWidth <= effectiveMax) {
    return {
      width: Math.max(1, Math.round(srcWidth)),
      height: Math.max(1, Math.round(srcHeight)),
    };
  }
  const scale = effectiveMax / srcWidth;
  return {
    width: Math.max(1, Math.round(effectiveMax)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function decodedBase64Bytes(b64: string): number {
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

/**
 * Draws a region of a video or canvas element into a scratch canvas and encodes JPEG <= 512 KB.
 */
export function extractCanvasRegionJpeg(
  doc: DocumentLike,
  source: VideoElementLike | CanvasElementLike,
  srcRect: Rect,
  maxWidth = MAX_FRAME_WIDTH,
  quality = DEFAULT_JPEG_QUALITY,
): FrameExtractResult {
  const scaled = computeScaledDimensions(srcRect.w, srcRect.h, maxWidth);
  if (!scaled) {
    return { ok: false, reason: 'invalid_rect' };
  }

  const scratch = doc.createElement('canvas') as unknown as CanvasElementLike;
  if (!scratch || typeof scratch.getContext !== 'function' || typeof scratch.toDataURL !== 'function') {
    return { ok: false, reason: 'capture_error', message: 'Canvas creation failed.' };
  }

  scratch.width = scaled.width;
  scratch.height = scaled.height;

  const ctx = scratch.getContext('2d');
  if (!ctx) {
    return { ok: false, reason: 'capture_error', message: '2D canvas context unavailable.' };
  }

  try {
    ctx.drawImage(
      source,
      srcRect.x,
      srcRect.y,
      srcRect.w,
      srcRect.h,
      0,
      0,
      scaled.width,
      scaled.height,
    );
    const dataUrl = scratch.toDataURL('image/jpeg', quality);
    const commaIdx = dataUrl.indexOf(',');
    const base64 = (commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl).replace(/\s+/g, '');
    if (!base64) {
      return { ok: false, reason: 'capture_error', message: 'Empty JPEG payload.' };
    }
    const byteLength = decodedBase64Bytes(base64);
    if (byteLength > MAX_FRAME_BYTES) {
      return {
        ok: false,
        reason: 'frame_too_large',
        message: 'Encoded JPEG exceeds 512 KB limit.',
      };
    }
    return {
      ok: true,
      frameJpegBase64: base64,
      width: scaled.width,
      height: scaled.height,
      byteLength,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'capture_error',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Checks whether a HTMLVideoElement has active decoded video frames.
 */
export function isVideoReady(video: VideoElementLike | undefined | null): video is VideoElementLike {
  if (!video) return false;
  return (
    Number(video.readyState ?? 0) >= 2 &&
    Number(video.videoWidth ?? 0) > 0 &&
    Number(video.videoHeight ?? 0) > 0
  );
}

/**
 * Extracts a scaled JPEG frame from an active <video> element.
 */
export function extractVideoFrame(
  video: VideoElementLike | undefined,
  doc: DocumentLike,
  maxWidth = MAX_FRAME_WIDTH,
  quality = DEFAULT_JPEG_QUALITY,
): FrameExtractResult {
  if (!isVideoReady(video)) {
    return { ok: false, reason: 'camera_off' };
  }
  return extractCanvasRegionJpeg(
    doc,
    video,
    { x: 0, y: 0, w: video.videoWidth, h: video.videoHeight },
    maxWidth,
    quality,
  );
}
