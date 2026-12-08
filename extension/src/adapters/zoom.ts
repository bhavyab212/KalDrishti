import {
  clampCropRect,
  cleanLabel,
  DEFAULT_JPEG_QUALITY,
  extractCanvasRegionJpeg,
  extractVideoFrame,
  isVideoReady,
  MAX_FRAME_WIDTH,
  type CanvasElementLike,
  type DocumentLike,
  type ElementLike,
  type FrameExtractResult,
  type MeetingPlatformAdapter,
  type ParticipantTile,
  type Rect,
  type TileListResult,
  type VideoElementLike,
} from './types.js';

export { clampCropRect };

export const ZOOM_LAYOUT_UNAVAILABLE_ERROR = 'Tile capture unavailable on this layout';

const ZOOM_VIDEO_TILE_SELECTORS = [
  '.video-avatar__avatar',
  '.gallery-video-container__video-frame',
  'video-player-container',
  '[data-participant-id]',
];

const ZOOM_CANVAS_SELECTORS = [
  'canvas#video-canvas',
  'canvas.gallery-video-canvas',
  'canvas[data-zoom-gallery]',
  '.gallery-video-container canvas',
  'canvas',
];

const ZOOM_CANVAS_TILE_SELECTORS = [
  '[data-participant-id][data-tile-rect], [data-zoom-tile-rect]',
  '[data-participant-id][data-x][data-y][data-w][data-h]',
  '.gallery-video-container__item',
  '.video-avatar__avatar',
  '[data-participant-id]',
];

const ZOOM_GRID_CONTAINER_SELECTOR =
  '.gallery-video-container, .meeting-client-view, [data-zoom-layout], .video-layout';

const MIN_FALLBACK_CANVAS_WIDTH = 120;
const MIN_FALLBACK_CANVAS_HEIGHT = 90;

function extractZoomLabel(el: ElementLike, index: number): string {
  const badge =
    el.querySelector('.video-avatar__avatar-name') ||
    el.querySelector('.participant-name') ||
    el.querySelector('[data-participant-name]');

  const raw =
    badge?.getAttribute('data-participant-name') ||
    badge?.textContent ||
    el.getAttribute('data-participant-name') ||
    el.getAttribute('aria-label');

  return cleanLabel(raw, `Participant ${index + 1}`);
}

function resolveZoomTargetId(el: ElementLike, index: number, prefix: string): string {
  const id =
    el.getAttribute('data-participant-id') ||
    el.getAttribute('data-user-id') ||
    el.getAttribute('data-target-id') ||
    el.getAttribute('id') ||
    el.getAttribute('data-kaldrishti-target-id');

  if (id && id.trim()) {
    return id.trim();
  }
  const fallback = `${prefix}-${index + 1}`;
  el.setAttribute?.('data-kaldrishti-target-id', fallback);
  return fallback;
}

function parseExplicitTileRect(el: ElementLike): Rect | null {
  const packed = el.getAttribute('data-tile-rect') || el.getAttribute('data-zoom-tile-rect');
  if (packed) {
    const parts = packed.split(',').map((s) => Number(s.trim()));
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
    }
  }

  const dx = el.getAttribute('data-x');
  const dy = el.getAttribute('data-y');
  const dw = el.getAttribute('data-w');
  const dh = el.getAttribute('data-h');
  if (dx !== null && dy !== null && dw !== null && dh !== null) {
    const rect = { x: Number(dx), y: Number(dy), w: Number(dw), h: Number(dh) };
    if ([rect.x, rect.y, rect.w, rect.h].every((n) => Number.isFinite(n))) {
      return rect;
    }
  }

  return null;
}

function projectDomRectOntoCanvas(el: ElementLike, canvas: CanvasElementLike): Rect | null {
  if (canvas.width <= 0 || canvas.height <= 0) return null;
  const elRect = el.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  if (
    !elRect ||
    !canvasRect ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0 ||
    elRect.width <= 0 ||
    elRect.height <= 0
  ) {
    return null;
  }

  const scaleX = canvas.width / canvasRect.width;
  const scaleY = canvas.height / canvasRect.height;
  return {
    x: (elRect.left - canvasRect.left) * scaleX,
    y: (elRect.top - canvasRect.top) * scaleY,
    w: elRect.width * scaleX,
    h: elRect.height * scaleY,
  };
}

function hasMatchingCanvasTileOverlay(doc: DocumentLike): boolean {
  for (const sel of ZOOM_CANVAS_TILE_SELECTORS) {
    const matches = doc.querySelectorAll(sel);
    if (matches.length > 0) return true;
  }
  return false;
}

function findPrimaryGalleryCanvas(doc: DocumentLike): CanvasElementLike | null {
  for (const sel of ZOOM_CANVAS_SELECTORS) {
    const isGenericFallback = sel === 'canvas';
    const matches = doc.querySelectorAll(sel);
    for (let i = 0; i < matches.length; i += 1) {
      const candidate = matches[i] as CanvasElementLike;
      const cw = Number(candidate.width ?? 0);
      const ch = Number(candidate.height ?? 0);
      if (cw <= 0 || ch <= 0) continue;
      if (isGenericFallback) {
        const videoLike = cw >= MIN_FALLBACK_CANVAS_WIDTH && ch >= MIN_FALLBACK_CANVAS_HEIGHT;
        if (!videoLike && !hasMatchingCanvasTileOverlay(doc)) continue;
      }
      return candidate;
    }
  }
  return null;
}

/**
 * Zoom Web client adapter supporting per-tile <video> and composite Gallery <canvas> layouts.
 */
export const zoomAdapter: MeetingPlatformAdapter = {
  platform: 'zoom_web',

  matches(url: string): boolean {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') return false;
      return parsed.hostname === 'zoom.us' || parsed.hostname.endsWith('.zoom.us');
    } catch {
      return false;
    }
  },

  listParticipantTiles(doc: DocumentLike): TileListResult {
    const videoTiles: ParticipantTile[] = [];
    const seenVideoIds = new Set<string>();
    const seenVideos = new Set<VideoElementLike>();

    // 1. Per-tile <video> elements (e.g., Zoom Speaker/Gallery <video> or self-view)
    for (const sel of ZOOM_VIDEO_TILE_SELECTORS) {
      const nodes = doc.querySelectorAll(sel);
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const video = (node.tagName === 'VIDEO' ? node : node.querySelector('video')) as VideoElementLike | null;
        if (!video || seenVideos.has(video)) continue;

        const targetId = resolveZoomTargetId(node, videoTiles.length, 'zoom-video');
        if (seenVideoIds.has(targetId)) continue;

        seenVideoIds.add(targetId);
        seenVideos.add(video);
        videoTiles.push({
          targetId,
          participantLabel: extractZoomLabel(node, videoTiles.length),
          element: node,
          video,
          cameraOff: !isVideoReady(video),
        });
      }
    }

    const standaloneVideos = doc.querySelectorAll('video');
    for (let i = 0; i < standaloneVideos.length; i += 1) {
      const video = standaloneVideos[i] as VideoElementLike;
      if (seenVideos.has(video)) continue;
      const targetId = resolveZoomTargetId(video, videoTiles.length, 'zoom-video');
      if (seenVideoIds.has(targetId)) continue;

      seenVideoIds.add(targetId);
      seenVideos.add(video);
      videoTiles.push({
        targetId,
        participantLabel: extractZoomLabel(video, videoTiles.length),
        element: video,
        video,
        cameraOff: !isVideoReady(video),
      });
    }

    // 2. Composite <canvas> Gallery View — always inspect unless multi-participant <video> tiles already cover the meeting
    const galleryCanvas = findPrimaryGalleryCanvas(doc);
    const canvasTiles: ParticipantTile[] = [];
    if (galleryCanvas && videoTiles.length <= 1) {
      const seenElements = new Set<ElementLike>();
      const seenCanvasIds = new Set<string>();
      for (const sel of ZOOM_CANVAS_TILE_SELECTORS) {
        const overlays = doc.querySelectorAll(sel);
        for (let i = 0; i < overlays.length; i += 1) {
          const overlay = overlays[i];
          if (seenElements.has(overlay) || overlay === galleryCanvas) continue;
          if (overlay.querySelector('video') && seenVideos.has(overlay.querySelector('video') as VideoElementLike)) {
            continue;
          }

          const cropRect = parseExplicitTileRect(overlay) ?? projectDomRectOntoCanvas(overlay, galleryCanvas);
          if (!cropRect) continue;

          const targetId = resolveZoomTargetId(overlay, videoTiles.length + canvasTiles.length, 'zoom-canvas');
          if (seenVideoIds.has(targetId) || seenCanvasIds.has(targetId)) continue;

          seenCanvasIds.add(targetId);
          seenElements.add(overlay);
          const camOffAttr = overlay.getAttribute('data-camera-off') === 'true';

          canvasTiles.push({
            targetId,
            participantLabel: extractZoomLabel(overlay, videoTiles.length + canvasTiles.length),
            element: overlay,
            canvas: galleryCanvas,
            cropRect,
            cameraOff: camOffAttr,
          });
        }
      }
    }

    const tiles = [...videoTiles, ...canvasTiles];
    if (tiles.length > 0) {
      return { platform: 'zoom_web', tiles };
    }

    const hasZoomSurface = galleryCanvas !== null || doc.querySelector(ZOOM_GRID_CONTAINER_SELECTOR) !== null;
    if (hasZoomSurface) {
      return {
        platform: 'zoom_web',
        tiles: [],
        layoutError: ZOOM_LAYOUT_UNAVAILABLE_ERROR,
      };
    }

    return { platform: 'zoom_web', tiles: [] };
  },

  extractTileFrame(
    tile: ParticipantTile,
    doc: DocumentLike,
    maxWidth = MAX_FRAME_WIDTH,
    quality = DEFAULT_JPEG_QUALITY,
  ): FrameExtractResult {
    if (tile.cameraOff) {
      return { ok: false, reason: 'camera_off' };
    }

    if (tile.video) {
      return extractVideoFrame(tile.video, doc, maxWidth, quality);
    }

    if (tile.canvas && tile.cropRect) {
      if (Number(tile.canvas.width ?? 0) <= 0 || Number(tile.canvas.height ?? 0) <= 0) {
        return { ok: false, reason: 'camera_off' };
      }
      const clamped = clampCropRect(tile.cropRect, tile.canvas.width, tile.canvas.height);
      if (!clamped) {
        return { ok: false, reason: 'invalid_rect', message: 'Tile crop rectangle is outside canvas bounds.' };
      }
      return extractCanvasRegionJpeg(doc, tile.canvas, clamped, maxWidth, quality);
    }

    return {
      ok: false,
      reason: 'layout_unavailable',
      message: ZOOM_LAYOUT_UNAVAILABLE_ERROR,
    };
  },
};
