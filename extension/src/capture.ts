import {
  DEFAULT_JPEG_QUALITY,
  MAX_FRAME_WIDTH,
  type DocumentLike,
  type MeetingAlertPayload,
  type MeetingPlatform,
  type MeetingPlatformAdapter,
  type ParticipantTile,
  type TargetStatus,
} from './adapters/types.js';

export const MAX_TARGETS = 3;
export const BASELINE_INTERVAL_MS = 500;
export const BURST_INTERVAL_MS = 250;
export const BURST_MAX_DURATION_MS = 3000;
export const VANISHED_TILE_GRACE_MS = 15_000;

export interface ManagedTarget {
  targetId: string;
  participantLabel: string;
  status: TargetStatus;
  wasCameraOff: boolean;
  burstStartedAtMs: number;
  burstUntilMs: number;
  lastSampledAtMs: number;
  missingSinceMs: number | null;
  note?: string;
  activeAlert: MeetingAlertPayload | null;
}

export interface AddTargetResult {
  ok: boolean;
  code?: 'TARGET_LIMIT_REACHED';
  message?: string;
}

export interface BridgeResultMessage {
  op: 'result';
  sessionId?: string;
  targetId: string;
  burstRecommended?: boolean;
  alert?: MeetingAlertPayload | null;
}

export type StepTargetResult =
  | { kind: 'unregistered' }
  | { kind: 'throttled' }
  | {
      kind: 'skipped';
      reason: 'tab_hidden' | 'camera_off' | 'invalid_rect' | 'frame_too_large' | 'layout_unavailable' | 'capture_error';
      message?: string;
    }
  | {
      kind: 'frame';
      resetTargetBeforeFrame: boolean;
      frame: {
        sessionId: string;
        targetId: string;
        participantLabel: string;
        platform: MeetingPlatform;
        timestampMs: number;
        frameJpegBase64: string;
        width: number;
        height: number;
        byteLength: number;
      };
    };

export interface CaptureManagerOptions {
  sessionId: string;
  maxWidth?: number;
  quality?: number;
  isTabHidden?: () => boolean;
}

/**
 * Manages active meeting triage targets (max 3), camera-off reset transitions, and 2 FPS / 4 FPS burst cadence.
 */
export class CaptureManager {
  readonly sessionId: string;
  readonly maxWidth: number;
  readonly quality: number;
  private readonly isTabHidden: () => boolean;
  private tabHidden = false;
  private targets = new Map<string, ManagedTarget>();

  constructor(options: CaptureManagerOptions) {
    this.sessionId = options.sessionId;
    this.maxWidth = options.maxWidth ?? MAX_FRAME_WIDTH;
    this.quality = options.quality ?? DEFAULT_JPEG_QUALITY;
    this.isTabHidden = options.isTabHidden ?? (() => false);
  }

  /** Pauses or resumes target sampling on tab visibility transitions without triggering burst/spam. */
  setTabHidden(hidden: boolean, _nowMs = Date.now()): void {
    this.tabHidden = hidden;
    if (hidden) {
      for (const target of this.targets.values()) {
        target.burstStartedAtMs = 0;
        target.burstUntilMs = 0;
      }
    }
  }

  addTarget(targetId: string, participantLabel: string): AddTargetResult {
    const existing = this.targets.get(targetId);
    if (existing) {
      existing.participantLabel = participantLabel;
      return { ok: true };
    }
    if (this.targets.size >= MAX_TARGETS) {
      return {
        ok: false,
        code: 'TARGET_LIMIT_REACHED',
        message: `Maximum ${MAX_TARGETS} monitored participants reached.`,
      };
    }

    this.targets.set(targetId, {
      targetId,
      participantLabel,
      status: 'monitoring',
      wasCameraOff: false,
      burstStartedAtMs: 0,
      burstUntilMs: 0,
      lastSampledAtMs: 0,
      missingSinceMs: null,
      activeAlert: null,
    });
    return { ok: true };
  }

  removeTarget(targetId: string): boolean {
    return this.targets.delete(targetId);
  }

  pruneMissingTargets(presentTargetIds: Set<string>, nowMs = Date.now(), graceMs = VANISHED_TILE_GRACE_MS): string[] {
    const pruned: string[] = [];
    for (const [targetId, target] of this.targets.entries()) {
      if (presentTargetIds.has(targetId)) {
        target.missingSinceMs = null;
        continue;
      }
      if (target.missingSinceMs === null) {
        target.missingSinceMs = nowMs;
        target.wasCameraOff = true;
        target.status = 'unavailable';
      } else if (nowMs - target.missingSinceMs >= graceMs) {
        this.targets.delete(targetId);
        pruned.push(targetId);
      }
    }
    return pruned;
  }

  hasTarget(targetId: string): boolean {
    return this.targets.has(targetId);
  }

  getTarget(targetId: string): ManagedTarget | undefined {
    return this.targets.get(targetId);
  }

  listTargets(): ManagedTarget[] {
    return Array.from(this.targets.values());
  }

  clear(): void {
    this.targets.clear();
  }

  setTargetStatus(targetId: string, status: TargetStatus, note?: string): void {
    const target = this.targets.get(targetId);
    if (!target) return;
    target.status = status;
    target.note = note;
    if (status === 'monitoring') {
      target.activeAlert = null;
    }
  }

  markAllUnavailable(note?: string): void {
    for (const target of this.targets.values()) {
      target.status = 'unavailable';
      if (note !== undefined) target.note = note;
      target.burstStartedAtMs = 0;
      target.burstUntilMs = 0;
    }
  }

  handleBridgeResult(msg: BridgeResultMessage, nowMs = Date.now()): void {
    const target = this.targets.get(msg.targetId);
    if (!target) return;

    if (msg.burstRecommended === true) {
      const inActiveBurst = target.burstUntilMs > nowMs && target.burstStartedAtMs > 0;
      if (!inActiveBurst) {
        target.burstStartedAtMs = nowMs;
        target.burstUntilMs = nowMs + BURST_MAX_DURATION_MS;
      } else {
        target.burstUntilMs = Math.min(
          nowMs + BURST_MAX_DURATION_MS,
          target.burstStartedAtMs + BURST_MAX_DURATION_MS,
        );
      }
    }

    if (msg.alert && typeof msg.alert === 'object') {
      target.activeAlert = msg.alert;
      target.status = msg.alert.severity === 'high' ? 'high' : 'attention';
      target.note = msg.alert.reason;
      // Once an alert fires, no need to stay in elevated burst.
      target.burstStartedAtMs = 0;
      target.burstUntilMs = 0;
    }
  }

  getTargetIntervalMs(targetId: string, nowMs = Date.now()): number {
    const target = this.targets.get(targetId);
    if (!target) return BASELINE_INTERVAL_MS;
    if (target.burstUntilMs > 0 && nowMs < target.burstUntilMs) {
      return BURST_INTERVAL_MS;
    }
    if (target.burstUntilMs > 0 && nowMs >= target.burstUntilMs) {
      target.burstStartedAtMs = 0;
      target.burstUntilMs = 0;
    }
    return BASELINE_INTERVAL_MS;
  }

  stepTarget(
    targetId: string,
    tile: ParticipantTile | undefined,
    doc: DocumentLike,
    adapter: MeetingPlatformAdapter,
    nowMs = Date.now(),
  ): StepTargetResult {
    const target = this.targets.get(targetId);
    if (!target) {
      return { kind: 'unregistered' };
    }

    if (this.tabHidden || this.isTabHidden() || doc.hidden === true) {
      return { kind: 'skipped', reason: 'tab_hidden' };
    }

    if (!tile || tile.cameraOff) {
      target.wasCameraOff = true;
      target.status = 'unavailable';
      return { kind: 'skipped', reason: 'camera_off' };
    }

    const intervalMs = this.getTargetIntervalMs(targetId, nowMs);
    if (target.lastSampledAtMs > 0 && nowMs - target.lastSampledAtMs < intervalMs) {
      return { kind: 'throttled' };
    }

    const extracted = adapter.extractTileFrame(tile, doc, this.maxWidth, this.quality);
    if (!extracted.ok) {
      if (extracted.reason === 'camera_off') {
        target.wasCameraOff = true;
        target.status = 'unavailable';
      } else {
        target.lastSampledAtMs = nowMs;
      }
      return {
        kind: 'skipped',
        reason: extracted.reason,
        message: extracted.message,
      };
    }

    const resetTargetBeforeFrame = target.wasCameraOff;
    target.wasCameraOff = false;
    target.lastSampledAtMs = nowMs;
    target.participantLabel = tile.participantLabel;
    if (target.status === 'unavailable') {
      target.status = target.activeAlert
        ? target.activeAlert.severity === 'high'
          ? 'high'
          : 'attention'
        : 'monitoring';
    }

    return {
      kind: 'frame',
      resetTargetBeforeFrame,
      frame: {
        sessionId: this.sessionId,
        targetId,
        participantLabel: tile.participantLabel,
        platform: adapter.platform,
        timestampMs: nowMs,
        frameJpegBase64: extracted.frameJpegBase64,
        width: extracted.width,
        height: extracted.height,
        byteLength: extracted.byteLength,
      },
    };
  }
}
