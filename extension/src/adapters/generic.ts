import {
  cleanLabel,
  DEFAULT_JPEG_QUALITY,
  extractVideoFrame,
  isVideoReady,
  MAX_FRAME_WIDTH,
  type DocumentLike,
  type FrameExtractResult,
  type MeetingPlatformAdapter,
  type ParticipantTile,
  type TileListResult,
  type VideoElementLike,
} from './types.js';

export const MIN_GENERIC_VIDEO_WIDTH = 120;
export const MIN_GENERIC_VIDEO_HEIGHT = 90;

/**
 * Fallback adapter for arbitrary HTML5 <video> elements (>= 120x90).
 */
export const genericAdapter: MeetingPlatformAdapter = {
  platform: 'generic',

  matches(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  },

  listParticipantTiles(doc: DocumentLike): TileListResult {
    const tiles: ParticipantTile[] = [];
    const videos = doc.querySelectorAll('video');

    for (let i = 0; i < videos.length; i += 1) {
      const video = videos[i] as VideoElementLike;
      const existingId = video.getAttribute('data-kaldrishti-target-id');
      const vw = Number(video.videoWidth ?? 0);
      const vh = Number(video.videoHeight ?? 0);

      // Skip small decorative/preview videos unless already actively tracked for camera-off transition.
      if (!existingId && (vw < MIN_GENERIC_VIDEO_WIDTH || vh < MIN_GENERIC_VIDEO_HEIGHT)) {
        continue;
      }

      const targetId = existingId || video.getAttribute('id') || `video-tile-${tiles.length + 1}`;
      if (!existingId) {
        video.setAttribute?.('data-kaldrishti-target-id', targetId);
      }

      const rawLabel =
        video.getAttribute('data-participant-name') ||
        video.getAttribute('aria-label') ||
        video.getAttribute('title');

      const ready = isVideoReady(video) && vw >= MIN_GENERIC_VIDEO_WIDTH && vh >= MIN_GENERIC_VIDEO_HEIGHT;

      tiles.push({
        targetId,
        participantLabel: cleanLabel(rawLabel, `Video ${tiles.length + 1}`),
        element: video,
        video,
        cameraOff: !ready,
      });
    }

    return { platform: 'generic', tiles };
  },

  extractTileFrame(
    tile: ParticipantTile,
    doc: DocumentLike,
    maxWidth = MAX_FRAME_WIDTH,
    quality = DEFAULT_JPEG_QUALITY,
  ): FrameExtractResult {
    if (tile.cameraOff || !isVideoReady(tile.video)) {
      return { ok: false, reason: 'camera_off' };
    }
    if (tile.video.videoWidth < MIN_GENERIC_VIDEO_WIDTH || tile.video.videoHeight < MIN_GENERIC_VIDEO_HEIGHT) {
      return { ok: false, reason: 'camera_off' };
    }
    return extractVideoFrame(tile.video, doc, maxWidth, quality);
  },
};
