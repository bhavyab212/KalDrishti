import type {
  MeetingAlertCategory,
  MeetingMonitorState,
  MeetingPlatform,
  NormalizedBox,
} from './contracts.js';

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function formatPercent(unit: number): string {
  const pct = Number((clampUnit(unit) * 100).toFixed(4));
  return `${pct}%`;
}

/**
 * Formats the live status badge text for the Browser Meeting Monitor bridge.
 */
export function formatMeetingBridgeBadge(state: MeetingMonitorState): string {
  if (state.status === 'listening') {
    return `Listening · 127.0.0.1:${state.port}`;
  }
  if (state.status === 'connected') {
    const count = state.activeTargets.length;
    return `Connected · ${count} ${count === 1 ? 'target' : 'targets'}`;
  }
  return 'Stopped';
}

/**
 * Converts a normalized [0, 1] bounding box into clamped CSS percentage coordinates.
 */
export function regionBoxStyle(box: NormalizedBox): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  const x = clampUnit(box.x);
  const y = clampUnit(box.y);
  const w = Math.min(1 - x, clampUnit(box.w));
  const h = Math.min(1 - y, clampUnit(box.h));

  return {
    left: formatPercent(x),
    top: formatPercent(y),
    width: formatPercent(w),
    height: formatPercent(h),
  };
}

const categoryLabels: Record<MeetingAlertCategory, string> = {
  face_swap: 'Face swap signal',
  person_swap: 'Person identity shift',
  multiple_faces: 'Multiple faces detected',
  replay_loop: 'Static / replay loop',
  off_screen_gaze: 'Off-screen gaze / reading',
};

/**
 * Maps a meeting triage alert category to a concise operational label.
 */
export function meetingCategoryLabel(category: MeetingAlertCategory): string {
  return categoryLabels[category] || category;
}

const platformLabels: Record<MeetingPlatform, string> = {
  google_meet: 'Google Meet',
  zoom_web: 'Zoom Web',
  generic: 'Browser Video',
};

/**
 * Maps a meeting platform identifier to a human-readable label.
 */
export function meetingPlatformLabel(platform: MeetingPlatform): string {
  return platformLabels[platform] || platform;
}
