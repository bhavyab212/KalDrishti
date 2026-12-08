import type {
  MeetingAlertCategory,
  MeetingAlertPayload,
  NormalizedBox,
  ParticipantTile,
  TargetStatus,
} from './adapters/types.js';
import type { ManagedTarget } from './capture.js';

export const ALERT_CAVEAT = 'Triage indicator on compressed meeting stream — verify before acting.';
export const DISMISS_COOLDOWN_MS = 20_000;

const PILL_LABELS: Record<TargetStatus, string> = {
  monitoring: 'Monitoring',
  attention: 'Needs Attention',
  high: 'High Attention',
  unavailable: 'Unavailable',
};

const CATEGORY_LABELS: Record<MeetingAlertCategory, string> = {
  face_swap: 'Face swap signal',
  person_swap: 'Person identity shift',
  multiple_faces: 'Multiple faces detected',
  replay_loop: 'Static / replay loop',
  off_screen_gaze: 'Off-screen gaze / reading',
};

export function formatTargetPillLabel(status: TargetStatus): string {
  return PILL_LABELS[status] ?? 'Monitoring';
}

export function formatCategoryLabel(category: MeetingAlertCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

function clampUnit(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function computeRegionBoxPercentages(box: NormalizedBox): {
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
    left: `${Number((x * 100).toFixed(3))}%`,
    top: `${Number((y * 100).toFixed(3))}%`,
    width: `${Number((w * 100).toFixed(3))}%`,
    height: `${Number((h * 100).toFixed(3))}%`,
  };
}

/**
 * Tracks 20-second per-(targetId, category) dismiss cooldowns.
 */
export class AlertCooldownTracker {
  private readonly cooldownMs: number;
  private suppressedUntil = new Map<string, number>();

  constructor(cooldownMs = DISMISS_COOLDOWN_MS) {
    this.cooldownMs = cooldownMs;
  }

  private key(targetId: string, category: MeetingAlertCategory): string {
    return `${targetId}\0${category}`;
  }

  dismiss(targetId: string, category: MeetingAlertCategory, nowMs = Date.now()): void {
    this.suppressedUntil.set(this.key(targetId, category), nowMs + this.cooldownMs);
  }

  isSuppressed(targetId: string, category: MeetingAlertCategory, nowMs = Date.now()): boolean {
    const k = this.key(targetId, category);
    const until = this.suppressedUntil.get(k);
    if (!until) return false;
    if (nowMs >= until) {
      this.suppressedUntil.delete(k);
      return false;
    }
    return true;
  }

  clear(): void {
    this.suppressedUntil.clear();
  }
}

export interface OverlayCallbacks {
  onToggleMonitor: (tile: ParticipantTile) => void;
  onSaveAlert: (alert: MeetingAlertPayload) => void;
  onDismissAlert: (alert: MeetingAlertPayload) => void;
}

const SHADOW_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #f4f4f5;
}
* {
  box-sizing: border-box;
}
.kd-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
}
.kd-tile-anchor {
  position: fixed;
  pointer-events: none;
}
.kd-controls {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: auto;
}
.kd-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  background: rgba(15, 23, 42, 0.86);
  color: #f8fafc;
  backdrop-filter: blur(8px);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  transition: background 120ms ease, border-color 120ms ease;
}
.kd-btn:hover {
  background: rgba(30, 41, 59, 0.96);
  border-color: rgba(148, 163, 184, 0.55);
}
.kd-btn--active {
  background: rgba(14, 116, 144, 0.9);
  border-color: rgba(56, 189, 248, 0.55);
}
.kd-pill {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: rgba(15, 23, 42, 0.88);
  color: #e2e8f0;
  backdrop-filter: blur(8px);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
  cursor: default;
}
.kd-pill--clickable {
  cursor: pointer;
}
.kd-pill--monitoring {
  border-color: rgba(45, 212, 191, 0.45);
  color: #99f6e4;
}
.kd-pill--attention {
  background: rgba(120, 53, 15, 0.92);
  border-color: rgba(251, 191, 36, 0.7);
  color: #fef3c7;
}
.kd-pill--high {
  background: rgba(127, 29, 29, 0.94);
  border-color: rgba(248, 113, 113, 0.75);
  color: #fee2e2;
}
.kd-pill--unavailable {
  background: rgba(30, 41, 59, 0.82);
  border-color: rgba(148, 163, 184, 0.35);
  color: #94a3b8;
}
.kd-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}
.kd-card {
  position: fixed;
  width: 316px;
  background: #0f172a;
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 12px;
  padding: 12px;
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.55);
  pointer-events: auto;
  color: #f1f5f9;
  font-size: 12px;
}
.kd-card-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 8px;
}
.kd-card-title {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
}
.kd-card-meta {
  font-size: 11px;
  color: #94a3b8;
  margin-top: 2px;
}
.kd-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.kd-badge--attention {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
  border: 1px solid rgba(245, 158, 11, 0.45);
}
.kd-badge--high {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
  border: 1px solid rgba(239, 68, 68, 0.45);
}
.kd-preview {
  position: relative;
  width: 100%;
  border-radius: 8px;
  overflow: hidden;
  background: #020617;
  border: 1px solid rgba(148, 163, 184, 0.25);
  margin-bottom: 8px;
}
.kd-preview img {
  display: block;
  width: 100%;
  height: auto;
}
.kd-spotlight {
  position: absolute;
  border: 2px solid #f59e0b;
  box-shadow: 0 0 0 9999px rgba(2, 6, 23, 0.34);
  border-radius: 4px;
  pointer-events: none;
}
.kd-spotlight--high {
  border-color: #ef4444;
}
.kd-reason {
  font-size: 12px;
  line-height: 1.45;
  color: #e2e8f0;
  margin: 0 0 6px 0;
}
.kd-caveat {
  font-size: 10.5px;
  line-height: 1.35;
  color: #94a3b8;
  background: rgba(30, 41, 59, 0.65);
  border-radius: 6px;
  padding: 6px 8px;
  margin-bottom: 10px;
}
.kd-actions {
  display: flex;
  gap: 8px;
}
.kd-action-btn {
  flex: 1;
  appearance: none;
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid transparent;
}
.kd-action-save {
  background: #0284c7;
  color: #ffffff;
}
.kd-action-save:hover {
  background: #0369a1;
}
.kd-action-save:disabled {
  background: #1e293b;
  color: #94a3b8;
  border-color: rgba(148, 163, 184, 0.25);
  cursor: default;
}
.kd-action-dismiss {
  background: rgba(30, 41, 59, 0.9);
  color: #cbd5e1;
  border-color: rgba(148, 163, 184, 0.35);
}
.kd-action-dismiss:hover {
  background: rgba(51, 65, 85, 0.95);
}
.kd-toast {
  position: fixed;
  top: 14px;
  right: 14px;
  background: rgba(15, 23, 42, 0.94);
  border: 1px solid rgba(251, 191, 36, 0.55);
  color: #fef3c7;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 10px 25px rgba(0, 0, 0, 0.45);
  pointer-events: auto;
}
`;

/**
 * Isolated Shadow-DOM overlay manager for participant tile badges, hover toggles, and Alert Cards.
 */
export class MeetingOverlayManager {
  private readonly callbacks: OverlayCallbacks;
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private layer: HTMLElement | null = null;
  private tilesLayer: HTMLElement | null = null;
  private cardLayer: HTMLElement | null = null;
  private hoveredTargetId: string | null = null;
  private openAlertTargetId: string | null = null;
  private renderedAlertId: string | null = null;
  private cardEl: HTMLElement | null = null;
  private cardSaveBtn: HTMLButtonElement | null = null;
  private savedAlerts = new Set<string>();
  private savingAlerts = new Set<string>();
  private toastMessage: string | null = null;
  private toastUntilMs = 0;
  private lastTiles: ParticipantTile[] = [];
  private lastTargets = new Map<string, ManagedTarget>();
  private lastLayoutError: string | undefined;
  private boundPointerMove: ((ev: PointerEvent) => void) | null = null;

  constructor(callbacks: OverlayCallbacks) {
    this.callbacks = callbacks;
  }

  mount(): void {
    if (typeof document === 'undefined' || this.host) return;
    const host = document.createElement('div');
    host.setAttribute('data-kaldrishti-overlay-host', 'true');
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = SHADOW_STYLES;
    shadow.appendChild(style);

    const layer = document.createElement('div');
    layer.className = 'kd-layer';

    const tilesLayer = document.createElement('div');
    tilesLayer.className = 'kd-layer';
    const cardLayer = document.createElement('div');
    cardLayer.className = 'kd-layer';

    layer.appendChild(tilesLayer);
    layer.appendChild(cardLayer);
    shadow.appendChild(layer);

    (document.documentElement || document.body).appendChild(host);
    this.host = host;
    this.shadow = shadow;
    this.layer = layer;
    this.tilesLayer = tilesLayer;
    this.cardLayer = cardLayer;

    this.boundPointerMove = (ev: PointerEvent) => {
      const nextHovered = this.hitTestTile(ev.clientX, ev.clientY);
      if (nextHovered !== this.hoveredTargetId) {
        this.hoveredTargetId = nextHovered;
        this.render(this.lastTiles, this.lastTargets, this.lastLayoutError);
      }
    };
    window.addEventListener('pointermove', this.boundPointerMove, { passive: true });
  }

  unmount(): void {
    if (this.boundPointerMove && typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.boundPointerMove);
      this.boundPointerMove = null;
    }
    this.host?.remove();
    this.host = null;
    this.shadow = null;
    this.layer = null;
    this.tilesLayer = null;
    this.cardLayer = null;
    this.cardEl = null;
    this.cardSaveBtn = null;
    this.renderedAlertId = null;
  }

  showNotice(message: string, durationMs = 3500): void {
    this.toastMessage = message;
    this.toastUntilMs = Date.now() + durationMs;
    this.render(this.lastTiles, this.lastTargets, this.lastLayoutError);
  }

  markAlertSaved(alertId: string): void {
    this.savingAlerts.delete(alertId);
    this.savedAlerts.add(alertId);
    this.render(this.lastTiles, this.lastTargets, this.lastLayoutError);
  }

  markAlertSaveFailed(alertId?: string): void {
    if (alertId) {
      this.savingAlerts.delete(alertId);
    } else {
      this.savingAlerts.clear();
    }
    this.render(this.lastTiles, this.lastTargets, this.lastLayoutError);
  }

  closeAlertCard(): void {
    this.openAlertTargetId = null;
    this.render(this.lastTiles, this.lastTargets, this.lastLayoutError);
  }

  closeAlertCardIfTarget(targetId: string): void {
    if (this.openAlertTargetId === targetId) {
      this.closeAlertCard();
    }
  }

  private hitTestTile(x: number, y: number): string | null {
    for (const tile of this.lastTiles) {
      const rect = tile.element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height) {
        return tile.targetId;
      }
    }
    return null;
  }

  render(
    tiles: ParticipantTile[],
    targets: Map<string, ManagedTarget>,
    layoutError?: string,
  ): void {
    this.lastTiles = tiles;
    this.lastTargets = targets;
    this.lastLayoutError = layoutError;

    if (!this.tilesLayer || !this.cardLayer || typeof document === 'undefined') return;
    this.tilesLayer.textContent = '';

    const now = Date.now();
    if (this.toastMessage && now < this.toastUntilMs) {
      const toast = document.createElement('div');
      toast.className = 'kd-toast';
      toast.textContent = this.toastMessage;
      this.tilesLayer.appendChild(toast);
    } else if (layoutError) {
      const toast = document.createElement('div');
      toast.className = 'kd-toast';
      toast.textContent = layoutError;
      this.tilesLayer.appendChild(toast);
    }

    let openCardTarget: ManagedTarget | null = null;
    let openCardRect: { left: number; top: number; width: number; height: number } | null = null;

    for (const tile of tiles) {
      const rect = tile.element.getBoundingClientRect();
      if (!rect || rect.width < 40 || rect.height < 40) continue;

      const target = targets.get(tile.targetId);
      const isActive = Boolean(target);
      const isHovered = this.hoveredTargetId === tile.targetId;

      if (isActive && target?.activeAlert && this.openAlertTargetId === tile.targetId) {
        openCardTarget = target;
        openCardRect = rect;
      }

      if (!isActive && !isHovered) continue;

      const anchor = document.createElement('div');
      anchor.className = 'kd-tile-anchor';
      anchor.style.left = `${Math.round(rect.left)}px`;
      anchor.style.top = `${Math.round(rect.top)}px`;
      anchor.style.width = `${Math.round(rect.width)}px`;
      anchor.style.height = `${Math.round(rect.height)}px`;

      const controls = document.createElement('div');
      controls.className = 'kd-controls';

      if (isActive && target) {
        const pill = document.createElement('button');
        pill.type = 'button';
        const hasFlag = (target.status === 'attention' || target.status === 'high') && target.activeAlert;
        pill.className = `kd-pill kd-pill--${target.status}${hasFlag ? ' kd-pill--clickable' : ''}`;
        pill.title = target.note || formatTargetPillLabel(target.status);

        const dot = document.createElement('span');
        dot.className = 'kd-dot';
        pill.appendChild(dot);

        const txt = document.createElement('span');
        txt.textContent = formatTargetPillLabel(target.status);
        pill.appendChild(txt);

        if (hasFlag) {
          pill.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this.openAlertTargetId =
              this.openAlertTargetId === tile.targetId ? null : tile.targetId;
            this.render(this.lastTiles, this.lastTargets, this.lastLayoutError);
          });
        }
        controls.appendChild(pill);
      }

      if (isHovered || (isActive && this.openAlertTargetId === tile.targetId)) {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = `kd-btn${isActive ? ' kd-btn--active' : ''}`;
        toggleBtn.textContent = isActive ? 'Stop' : 'Monitor';
        toggleBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.openAlertTargetId === tile.targetId && isActive) {
            this.openAlertTargetId = null;
          }
          this.callbacks.onToggleMonitor(tile);
        });
        controls.appendChild(toggleBtn);
      }

      anchor.appendChild(controls);
      this.tilesLayer.appendChild(anchor);
    }

    this.syncPersistentAlertCard(openCardTarget?.activeAlert ?? null, openCardRect);
  }

  private positionAlertCard(card: HTMLElement, tileRect: { left: number; top: number; width: number; height: number }): void {
    const cardWidth = 316;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 720;
    const spaceRight = viewportW - (tileRect.left + tileRect.width);
    const left =
      spaceRight >= cardWidth + 16
        ? tileRect.left + tileRect.width + 10
        : Math.max(12, tileRect.left - cardWidth - 10);
    const top = Math.min(Math.max(12, tileRect.top), Math.max(12, viewportH - 380));
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  private updateSaveButtonState(btn: HTMLButtonElement, alertId: string): void {
    if (this.savedAlerts.has(alertId)) {
      btn.disabled = true;
      btn.textContent = 'Saved to Case';
    } else if (this.savingAlerts.has(alertId)) {
      btn.disabled = true;
      btn.textContent = 'Saving...';
    } else {
      btn.disabled = false;
      btn.textContent = 'Save to KalDrishti Case';
    }
  }

  private syncPersistentAlertCard(
    alert: MeetingAlertPayload | null,
    tileRect: { left: number; top: number; width: number; height: number } | null,
  ): void {
    if (!this.cardLayer) return;

    if (!alert || !tileRect) {
      if (this.renderedAlertId !== null || this.cardEl) {
        this.cardLayer.textContent = '';
        this.renderedAlertId = null;
        this.cardEl = null;
        this.cardSaveBtn = null;
      }
      return;
    }

    if (this.renderedAlertId === alert.alertId && this.cardEl && this.cardSaveBtn) {
      this.positionAlertCard(this.cardEl, tileRect);
      this.updateSaveButtonState(this.cardSaveBtn, alert.alertId);
      return;
    }

    this.cardLayer.textContent = '';
    const { card, saveBtn } = this.buildAlertCard(alert, tileRect);
    this.cardEl = card;
    this.cardSaveBtn = saveBtn;
    this.renderedAlertId = alert.alertId;
    this.cardLayer.appendChild(card);
  }

  private buildAlertCard(
    alert: MeetingAlertPayload,
    tileRect: { left: number; top: number; width: number; height: number },
  ): { card: HTMLElement; saveBtn: HTMLButtonElement } {
    const card = document.createElement('div');
    card.className = 'kd-card';
    this.positionAlertCard(card, tileRect);

    const head = document.createElement('div');
    head.className = 'kd-card-head';

    const titleWrap = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'kd-card-title';
    title.textContent = formatCategoryLabel(alert.category);
    const meta = document.createElement('div');
    meta.className = 'kd-card-meta';
    meta.textContent = `${alert.participantLabel} · ${new Date(alert.timestampMs).toLocaleTimeString()}`;
    titleWrap.appendChild(title);
    titleWrap.appendChild(meta);

    const badge = document.createElement('span');
    badge.className = `kd-badge kd-badge--${alert.severity}`;
    badge.textContent = alert.severity === 'high' ? 'High' : 'Attention';

    head.appendChild(titleWrap);
    head.appendChild(badge);
    card.appendChild(head);

    if (alert.frameJpegBase64) {
      const preview = document.createElement('div');
      preview.className = 'kd-preview';

      const img = document.createElement('img');
      img.alt = `${alert.participantLabel} captured frame`;
      img.src = `data:image/jpeg;base64,${alert.frameJpegBase64}`;
      preview.appendChild(img);

      if (alert.regionBox) {
        const boxStyle = computeRegionBoxPercentages(alert.regionBox);
        const box = document.createElement('div');
        box.className = `kd-spotlight${alert.severity === 'high' ? ' kd-spotlight--high' : ''}`;
        box.style.left = boxStyle.left;
        box.style.top = boxStyle.top;
        box.style.width = boxStyle.width;
        box.style.height = boxStyle.height;
        preview.appendChild(box);
      }

      card.appendChild(preview);
    }

    const reason = document.createElement('p');
    reason.className = 'kd-reason';
    reason.textContent = alert.reason;
    card.appendChild(reason);

    const caveat = document.createElement('div');
    caveat.className = 'kd-caveat';
    caveat.textContent = alert.caveat || ALERT_CAVEAT;
    card.appendChild(caveat);

    const actions = document.createElement('div');
    actions.className = 'kd-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'kd-action-btn kd-action-save';
    this.updateSaveButtonState(saveBtn, alert.alertId);
    saveBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.savingAlerts.add(alert.alertId);
      this.updateSaveButtonState(saveBtn, alert.alertId);
      this.callbacks.onSaveAlert(alert);
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'kd-action-btn kd-action-dismiss';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.openAlertTargetId = null;
      this.callbacks.onDismissAlert(alert);
    });

    actions.appendChild(saveBtn);
    actions.appendChild(dismissBtn);
    card.appendChild(actions);

    return { card, saveBtn };
  }
}
