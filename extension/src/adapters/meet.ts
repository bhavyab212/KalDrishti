import {
  cleanLabel,
  DEFAULT_JPEG_QUALITY,
  extractVideoFrame,
  isVideoReady,
  MAX_FRAME_WIDTH,
  type DocumentLike,
  type ElementLike,
  type FrameExtractResult,
  type MeetingPlatformAdapter,
  type ParticipantTile,
  type TileListResult,
  type VideoElementLike,
} from './types.js';

const MEET_TILE_SELECTORS = [
  '[data-participant-id]',
  '[data-requested-participant-id]',
  '[data-self-name]',
];

const MEET_LABEL_SELECTORS = [
  '[data-self-name]',
  '[data-participant-name]',
  '.zWGUib',
  '.ZjFb7c',
  '[jsname="YSxPC"]',
];

function extractMeetLabel(tile: ElementLike, video: VideoElementLike, index: number): string {
  for (const sel of MEET_LABEL_SELECTORS) {
    const badge = tile.querySelector(sel);
    if (badge) {
      const attrName = badge.getAttribute('data-self-name') || badge.getAttribute('data-participant-name');
      if (attrName && attrName.trim()) {
        return cleanLabel(attrName, `Participant ${index + 1}`);
      }
      if (badge.textContent && badge.textContent.trim()) {
        return cleanLabel(badge.textContent, `Participant ${index + 1}`);
      }
    }
  }

  const rawAttr =
    tile.getAttribute('data-self-name') ||
    tile.getAttribute('data-participant-name') ||
    tile.getAttribute('aria-label') ||
    video.getAttribute('aria-label');

  return cleanLabel(rawAttr, `Participant ${index + 1}`);
}

function resolveMeetTargetId(tile: ElementLike, video: VideoElementLike, index: number): string {
  const id =
    tile.getAttribute('data-kaldrishti-target-id') ||
    tile.getAttribute('data-participant-id') ||
    tile.getAttribute('data-requested-participant-id') ||
    tile.getAttribute('data-target-id') ||
    tile.getAttribute('id') ||
    video.getAttribute('data-participant-id') ||
    video.getAttribute('id');

  if (id && id.trim()) {
    return id.trim();
  }
  const fallback = `meet-tile-${index + 1}`;
  tile.setAttribute?.('data-kaldrishti-target-id', fallback);
  return fallback;
}

/**
 * Google Meet participant tile discovery and frame extractor.
 */
export const meetAdapter: MeetingPlatformAdapter = {
  platform: 'google_meet',

  matches(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && parsed.hostname === 'meet.google.com';
    } catch {
      return false;
    }
  },

  listParticipantTiles(doc: DocumentLike): TileListResult {
    const tiles: ParticipantTile[] = [];
    const seenIds = new Set<string>();
    const seenVideos = new Set<VideoElementLike>();
    const candidateNodes: ElementLike[] = [];

    for (const sel of MEET_TILE_SELECTORS) {
      const matched = doc.querySelectorAll(sel);
      for (let i = 0; i < matched.length; i += 1) {
        candidateNodes.push(matched[i]);
      }
    }

    for (const node of candidateNodes) {
      const video = (node.tagName === 'VIDEO' ? node : node.querySelector('video')) as VideoElementLike | null;
      if (!video || seenVideos.has(video)) continue;

      const targetId = resolveMeetTargetId(node, video, tiles.length);
      if (seenIds.has(targetId)) continue;

      seenIds.add(targetId);
      seenVideos.add(video);

      tiles.push({
        targetId,
        participantLabel: extractMeetLabel(node, video, tiles.length),
        element: node,
        video,
        cameraOff: !isVideoReady(video),
      });
    }

    // Fallback: capture any standalone Meet <video> elements not wrapped in known selectors.
    const allVideos = doc.querySelectorAll('video');
    for (let i = 0; i < allVideos.length; i += 1) {
      const video = allVideos[i] as VideoElementLike;
      if (seenVideos.has(video)) continue;
      const container = video.closest?.('[data-participant-id]') ?? video;
      const targetId =
        container.getAttribute('data-kaldrishti-target-id') ||
        resolveMeetTargetId(container, video, tiles.length);
      if (seenIds.has(targetId)) continue;

      seenIds.add(targetId);
      seenVideos.add(video);
      tiles.push({
        targetId,
        participantLabel: extractMeetLabel(container, video, tiles.length),
        element: container,
        video,
        cameraOff: !isVideoReady(video),
      });
    }

    return { platform: 'google_meet', tiles };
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
    return extractVideoFrame(tile.video, doc, maxWidth, quality);
  },
};
