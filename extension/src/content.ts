import { genericAdapter } from './adapters/generic.js';
import { meetAdapter } from './adapters/meet.js';
import type {
  DocumentLike,
  MeetingAlertPayload,
  MeetingPlatformAdapter,
  ParticipantTile,
} from './adapters/types.js';
import { zoomAdapter } from './adapters/zoom.js';
import { CaptureManager, type ManagedTarget } from './capture.js';
import { AlertCooldownTracker, MeetingOverlayManager } from './overlay.js';

declare const chrome: {
  runtime: {
    sendMessage(message: unknown, callback?: (response: any) => void): Promise<any>;
    onMessage: {
      addListener(
        listener: (
          message: any,
          sender: unknown,
          sendResponse: (response?: any) => void,
        ) => boolean | void,
      ): void;
    };
  };
};

declare global {
  interface Window {
    __kaldrishtiMeetingMonitorLoaded?: boolean;
  }
}

function selectAdapter(url: string): MeetingPlatformAdapter {
  if (meetAdapter.matches(url)) return meetAdapter;
  if (zoomAdapter.matches(url)) return zoomAdapter;
  return genericAdapter;
}

function sendToBackground(message: unknown): Promise<any> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (resp) => {
        resolve(resp);
      });
    } catch {
      resolve(undefined);
    }
  });
}

function initMeetingContentScript(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__kaldrishtiMeetingMonitorLoaded) return;
  window.__kaldrishtiMeetingMonitorLoaded = true;

  const adapter = selectAdapter(window.location.href);
  const sessionId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `sess-${crypto.randomUUID()}`
      : `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const capture = new CaptureManager({
    sessionId,
    isTabHidden: () => document.hidden,
  });
  const cooldown = new AlertCooldownTracker();

  let bridgeConnected = false;
  let captureStoppedReason: string | null = null;
  let latestTiles: ParticipantTile[] = [];
  let latestLayoutError: string | undefined;
  let lastAddedTargetId: string | null = null;
  let samplingInProgress = false;

  const getTargetsMap = (): Map<string, ManagedTarget> => {
    const map = new Map<string, ManagedTarget>();
    for (const t of capture.listTargets()) {
      map.set(t.targetId, t);
    }
    return map;
  };

  const syncTargetRegistration = (): Promise<any> => {
    const targets = capture.listTargets().map((t) => ({
      targetId: t.targetId,
      participantLabel: t.participantLabel,
    }));
    return sendToBackground({
      type: 'register_targets',
      sessionId,
      platform: adapter.platform,
      targets,
    });
  };

  const overlay = new MeetingOverlayManager({
    onToggleMonitor(tile) {
      if (capture.hasTarget(tile.targetId)) {
        capture.removeTarget(tile.targetId);
        if (lastAddedTargetId === tile.targetId) lastAddedTargetId = null;
        void syncTargetRegistration();
        overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
        return;
      }

      if (!bridgeConnected) {
        overlay.showNotice(captureStoppedReason || 'Connect KalDrishti Desktop in extension popup first.');
        return;
      }

      const added = capture.addTarget(tile.targetId, tile.participantLabel);
      if (!added.ok) {
        overlay.showNotice(added.message || 'Maximum 3 monitored participants reached.');
        return;
      }

      lastAddedTargetId = tile.targetId;
      overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
      void syncTargetRegistration().then((resp) => {
        if (resp && resp.ok === false && resp.code === 'TARGET_LIMIT_REACHED') {
          capture.removeTarget(tile.targetId);
          if (lastAddedTargetId === tile.targetId) lastAddedTargetId = null;
          overlay.showNotice(resp.message || 'Maximum 3 active targets allowed.');
          overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
        }
      });
    },

    onSaveAlert(alert: MeetingAlertPayload) {
      void sendToBackground({
        type: 'save_alert_request',
        alert,
      });
    },

    onDismissAlert(alert: MeetingAlertPayload) {
      cooldown.dismiss(alert.targetId, alert.category, Date.now());
      capture.setTargetStatus(alert.targetId, 'monitoring');
      void sendToBackground({
        type: 'dismiss',
        sessionId,
        targetId: alert.targetId,
        category: alert.category,
      });
      overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
    },
  });

  overlay.mount();

  const refreshTiles = () => {
    const listed = adapter.listParticipantTiles(document as unknown as DocumentLike);
    latestTiles = listed.tiles;
    latestLayoutError = listed.layoutError;

    const presentIds = new Set(latestTiles.map((t) => t.targetId));
    const pruned = capture.pruneMissingTargets(presentIds, Date.now());
    if (pruned.length > 0) {
      for (const id of pruned) {
        overlay.closeAlertCardIfTarget(id);
        if (lastAddedTargetId === id) lastAddedTargetId = null;
      }
      void syncTargetRegistration();
    }

    overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
  };

  const stopCaptureCleanly = (reason: string) => {
    bridgeConnected = false;
    captureStoppedReason = reason;
    capture.markAllUnavailable(reason);
    overlay.closeAlertCard();
    overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'get_tab_status') {
      sendResponse({
        sessionId,
        platform: adapter.platform,
        tileCount: latestTiles.length,
        layoutError: latestLayoutError,
        activeTargets: capture.listTargets().map((t) => ({
          targetId: t.targetId,
          participantLabel: t.participantLabel,
          status: t.status,
          note: t.note,
        })),
      });
      return false;
    }

    if (msg.type === 'bridge_status') {
      if (msg.stopCapture) {
        stopCaptureCleanly(msg.message || 'KalDrishti Offline');
      } else if (msg.status === 'connected') {
        bridgeConnected = true;
        captureStoppedReason = null;
        for (const t of capture.listTargets()) {
          if (t.status === 'unavailable') {
            capture.setTargetStatus(t.targetId, 'monitoring');
          }
        }
        if (capture.listTargets().length > 0) {
          syncTargetRegistration();
        }
        overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
      }
      return false;
    }

    if (msg.type === 'bridge_result' && msg.result) {
      const res = msg.result;
      if (res.sessionId && res.sessionId !== sessionId) return false;

      const now = Date.now();
      const incomingAlert = res.alert as MeetingAlertPayload | null | undefined;
      const suppressed =
        incomingAlert && cooldown.isSuppressed(incomingAlert.targetId, incomingAlert.category, now);

      capture.handleBridgeResult(
        {
          op: 'result',
          sessionId: res.sessionId,
          targetId: res.targetId,
          burstRecommended: res.burstRecommended,
          alert: suppressed ? null : incomingAlert,
        },
        now,
      );
      overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
      return false;
    }

    if (msg.type === 'bridge_saved' && msg.saved) {
      if (msg.saved.alertId) {
        overlay.markAlertSaved(msg.saved.alertId);
      }
      overlay.showNotice('Saved flagged frame to KalDrishti case.');
      return false;
    }

    if (msg.type === 'stop_target' && typeof msg.targetId === 'string') {
      const removed = capture.removeTarget(msg.targetId);
      if (lastAddedTargetId === msg.targetId) lastAddedTargetId = null;
      overlay.closeAlertCardIfTarget(msg.targetId);
      if (removed) {
        void syncTargetRegistration();
        overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
      }
      sendResponse({ ok: removed });
      return false;
    }

    if (msg.type === 'bridge_error' && msg.error) {
      const err = msg.error;
      if (err.code === 'TARGET_LIMIT_REACHED') {
        if (lastAddedTargetId && capture.removeTarget(lastAddedTargetId)) {
          overlay.closeAlertCardIfTarget(lastAddedTargetId);
          lastAddedTargetId = null;
          void syncTargetRegistration();
          overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
        }
        overlay.showNotice('Maximum 3 active targets allowed.');
      } else if (err.code === 'SAVE_FAILED') {
        overlay.markAlertSaveFailed();
        overlay.showNotice(String(err.message || 'Failed to save alert to KalDrishti case.'));
      } else if (err.message) {
        overlay.showNotice(String(err.message));
      }
      return false;
    }

    return false;
  });

  // Initial tile scan & bridge readiness handshake
  refreshTiles();
  void sendToBackground({
    type: 'content_ready',
    sessionId,
    platform: adapter.platform,
    url: window.location.href,
  }).then((resp) => {
    if (resp && resp.connectionStatus === 'connected') {
      bridgeConnected = true;
      captureStoppedReason = null;
    } else if (resp && resp.lastError) {
      captureStoppedReason = resp.lastError;
    }
  });

  const handleVisibilityChange = () => {
    capture.setTabHidden(Boolean(document.hidden), Date.now());
    if (!document.hidden) {
      refreshTiles();
    }
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Periodic tile & geometry refresh (1000 ms)
  setInterval(() => {
    if (!document.hidden) {
      refreshTiles();
    }
  }, 1000);
  window.addEventListener('resize', refreshTiles, { passive: true });
  window.addEventListener('scroll', refreshTiles, { passive: true, capture: true });

  // Sampling tick (125 ms) drives 500 ms baseline and 250 ms burst cadence
  const tickSample = () => {
    if (!bridgeConnected || samplingInProgress || document.hidden) return;
    const targets = capture.listTargets();
    if (targets.length === 0) return;

    samplingInProgress = true;
    void (async () => {
      try {
        const tileById = new Map<string, ParticipantTile>();
        for (const tile of latestTiles) {
          tileById.set(tile.targetId, tile);
        }

        const now = Date.now();
        let changedStatus = false;

        for (const target of targets) {
          if (document.hidden) break;
          if (!capture.hasTarget(target.targetId)) continue;
          const prevStatus = target.status;
          const tile = tileById.get(target.targetId);
          const step = capture.stepTarget(
            target.targetId,
            tile,
            document as unknown as DocumentLike,
            adapter,
            now,
          );

          if (target.status !== prevStatus) {
            changedStatus = true;
          }

          if (step.kind === 'frame') {
            if (step.resetTargetBeforeFrame) {
              await sendToBackground({
                type: 'reset_target',
                sessionId,
                targetId: target.targetId,
              });
            }
            await sendToBackground({
              type: 'frame',
              ...step.frame,
            });
          }
        }

        if (changedStatus) {
          overlay.render(latestTiles, getTargetsMap(), latestLayoutError);
        }
      } finally {
        samplingInProgress = false;
      }
    })();
  };

  setInterval(tickSample, 125);
}

initMeetingContentScript();
