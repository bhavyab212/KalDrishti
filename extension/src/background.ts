import type { MeetingAlertPayload, MeetingPlatform } from './adapters/types.js';

declare const chrome: {
  storage: {
    local: {
      get(keys: string[] | Record<string, unknown>): Promise<Record<string, any>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
    session?: {
      get(keys: string[] | Record<string, unknown>): Promise<Record<string, any>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
  runtime: {
    onInstalled: { addListener(cb: () => void): void };
    onStartup?: { addListener(cb: () => void): void };
    onMessage: {
      addListener(
        cb: (
          message: any,
          sender: { tab?: { id?: number; url?: string } },
          sendResponse: (response?: any) => void,
        ) => boolean | void,
      ): void;
    };
  };
  tabs: {
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<Array<{ id?: number; url?: string }>>;
    sendMessage(tabId: number, message: unknown): Promise<any>;
    onRemoved?: { addListener(cb: (tabId: number) => void): void };
    onUpdated?: {
      addListener(
        cb: (tabId: number, changeInfo: { status?: string; url?: string }, tab?: { id?: number; url?: string }) => void,
      ): void;
    };
  };
  scripting: {
    executeScript(injection: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  };
};

export type ConnectionStatus = 'unpaired' | 'connecting' | 'connected' | 'offline' | 'auth_error';

const DEFAULT_PORT = 47832;
const MAX_GLOBAL_TARGETS = 3;
const MIN_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15_000;
const MAX_AUTO_SAVED_CACHE = 200;

interface TabSessionInfo {
  tabId: number;
  sessionId: string;
  platform: MeetingPlatform;
  url?: string;
  targets: Array<{ targetId: string; participantLabel: string; status?: string }>;
}

let bridgePort = DEFAULT_PORT;
let pairingToken = '';
let autoSave = false;
let connectionStatus: ConnectionStatus = 'unpaired';
let needsRepairing = false;
let lastError = '';

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let backoffMs = MIN_BACKOFF_MS;
let initializedPromise: Promise<void> | null = null;
let lastRegisterTabId: number | null = null;

const tabSessions = new Map<number, TabSessionInfo>();
const sessionToTab = new Map<string, number>();
const autoSavedAlerts = new Set<string>();

function countGlobalTargetsExcludingTab(excludeTabId?: number): number {
  let count = 0;
  for (const [id, session] of tabSessions.entries()) {
    if (excludeTabId !== undefined && id === excludeTabId) continue;
    count += session.targets.length;
  }
  return count;
}

function sanitizePort(raw: unknown): number {
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1024 && num <= 65535) {
    return num;
  }
  return DEFAULT_PORT;
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function releaseTabSession(tabId: number): void {
  const session = tabSessions.get(tabId);
  if (!session) return;
  tabSessions.delete(tabId);
  sessionToTab.delete(session.sessionId);
  if (lastRegisterTabId === tabId) {
    lastRegisterTabId = null;
  }
  if (session.targets.length > 0) {
    sendBridgeJson({
      op: 'register_targets',
      sessionId: session.sessionId,
      platform: session.platform,
      targets: [],
    });
  }
}

function hasNavigatedAway(prevUrl: string | undefined, nextUrl: string): boolean {
  if (!prevUrl) return true;
  try {
    const a = new URL(prevUrl);
    const b = new URL(nextUrl);
    return a.origin !== b.origin || a.pathname !== b.pathname;
  } catch {
    return prevUrl !== nextUrl;
  }
}

async function broadcastToTrackedTabs(message: unknown): Promise<void> {
  const tabIds = Array.from(tabSessions.keys());
  for (const tabId of tabIds) {
    try {
      await chrome.tabs.sendMessage(tabId, message);
    } catch {
      releaseTabSession(tabId);
    }
  }
}

async function sendToSessionTab(sessionId: string | undefined, message: unknown): Promise<void> {
  if (sessionId && sessionToTab.has(sessionId)) {
    const tabId = sessionToTab.get(sessionId)!;
    try {
      await chrome.tabs.sendMessage(tabId, message);
      return;
    } catch {
      releaseTabSession(tabId);
    }
  }
  await broadcastToTrackedTabs(message);
}

function sendBridgeJson(payload: Record<string, unknown>): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function scheduleReconnect(): void {
  clearReconnectTimer();
  if (!pairingToken || needsRepairing) return;

  const delay = backoffMs;
  backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

function closeActiveSocket(): void {
  if (!ws) return;
  const old = ws;
  ws = null;
  try {
    old.onopen = null;
    old.onmessage = null;
    old.onerror = null;
    old.onclose = null;
    if (old.readyState === WebSocket.OPEN || old.readyState === WebSocket.CONNECTING) {
      old.close(1000, 'Reconnecting');
    }
  } catch {}
}

function connectWebSocket(): void {
  clearReconnectTimer();
  closeActiveSocket();

  if (!pairingToken.trim()) {
    connectionStatus = 'unpaired';
    lastError = 'Enter pairing token from KalDrishti Desktop.';
    return;
  }

  if (needsRepairing) {
    connectionStatus = 'auth_error';
    return;
  }

  connectionStatus = 'connecting';
  lastError = '';

  const url = `ws://127.0.0.1:${bridgePort}/ws`;
  let socket: WebSocket;
  try {
    socket = new WebSocket(url, ['kaldrishti.v1', `token.${pairingToken.trim()}`]);
  } catch (err) {
    connectionStatus = 'offline';
    lastError = err instanceof Error ? err.message : 'KalDrishti Offline';
    void broadcastToTrackedTabs({ type: 'bridge_status', status: 'offline', stopCapture: true, message: lastError });
    scheduleReconnect();
    return;
  }

  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    connectionStatus = 'connected';
    needsRepairing = false;
    lastError = '';
    backoffMs = MIN_BACKOFF_MS;
    void broadcastToTrackedTabs({ type: 'bridge_status', status: 'connected', stopCapture: false });
  };

  socket.onmessage = (ev) => {
    if (ws !== socket) return;
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }

    if (msg.op === 'result') {
      const alert = msg.alert as MeetingAlertPayload | null | undefined;
      if (autoSave && alert && typeof alert === 'object' && alert.alertId && !autoSavedAlerts.has(alert.alertId)) {
        autoSavedAlerts.add(alert.alertId);
        if (autoSavedAlerts.size > MAX_AUTO_SAVED_CACHE) {
          const oldest = autoSavedAlerts.values().next().value;
          if (oldest) autoSavedAlerts.delete(oldest);
        }
        sendBridgeJson({ op: 'save_alert_request', alert });
      }
      void sendToSessionTab(msg.sessionId, { type: 'bridge_result', result: msg });
      return;
    }

    if (msg.op === 'saved') {
      void broadcastToTrackedTabs({ type: 'bridge_saved', saved: msg });
      return;
    }

    if (msg.op === 'error') {
      if (msg.code === 'TARGET_LIMIT_REACHED' && lastRegisterTabId !== null) {
        const targetTabId = lastRegisterTabId;
        lastRegisterTabId = null;
        void chrome.tabs.sendMessage(targetTabId, { type: 'bridge_error', error: msg }).catch(() => {});
        return;
      }
      void broadcastToTrackedTabs({ type: 'bridge_error', error: msg });
    }
  };

  socket.onerror = () => {
    // Wait for onclose to distinguish 4401 vs network disconnect.
  };

  socket.onclose = (ev) => {
    if (ws !== socket) return;
    ws = null;

    if (ev.code === 4401) {
      clearReconnectTimer();
      connectionStatus = 'auth_error';
      needsRepairing = true;
      lastError = 'Pairing token invalid or rotated. Re-pair in KalDrishti.';
      void chrome.storage.local.set({ needsRepairing: true });
      void broadcastToTrackedTabs({
        type: 'bridge_status',
        status: 'auth_error',
        stopCapture: true,
        message: lastError,
      });
      return;
    }

    connectionStatus = 'offline';
    lastError = 'KalDrishti Offline';
    void broadcastToTrackedTabs({
      type: 'bridge_status',
      status: 'offline',
      stopCapture: true,
      message: 'KalDrishti Offline',
    });
    scheduleReconnect();
  };
}

async function ensureInitialized(): Promise<void> {
  if (!initializedPromise) {
    initializedPromise = (async () => {
      const stored = await chrome.storage.local.get({
        bridgePort: DEFAULT_PORT,
        pairingToken: '',
        needsRepairing: false,
      });
      const sessionStored = chrome.storage.session?.get
        ? await chrome.storage.session.get({ autoSave: false })
        : { autoSave: false };
      bridgePort = sanitizePort(stored.bridgePort);
      pairingToken = typeof stored.pairingToken === 'string' ? stored.pairingToken.trim() : '';
      autoSave = sessionStored?.autoSave === true;
      needsRepairing = stored.needsRepairing === true;
      if (needsRepairing) {
        connectionStatus = 'auth_error';
        lastError = 'Pairing token invalid or rotated. Re-pair in KalDrishti.';
      } else if (pairingToken) {
        connectWebSocket();
      } else {
        connectionStatus = 'unpaired';
      }
    })();
  }
  await initializedPromise;
}

async function buildPopupState() {
  await ensureInitialized();
  let activeTabId: number | null = null;
  let activePlatform: MeetingPlatform | null = null;
  const globalTargets: Array<{ tabId: number; targetId: string; participantLabel: string; status?: string }> = [];

  for (const [id, session] of Array.from(tabSessions.entries())) {
    try {
      const tabStatus = await chrome.tabs.sendMessage(id, { type: 'get_tab_status' });
      if (tabStatus && Array.isArray(tabStatus.activeTargets)) {
        session.targets = tabStatus.activeTargets;
      }
      if (tabStatus?.platform) {
        session.platform = tabStatus.platform;
      }
      for (const t of session.targets) {
        globalTargets.push({ tabId: id, ...t });
      }
    } catch {
      releaseTabSession(id);
    }
  }

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) {
      activeTabId = tab.id;
      const session = tabSessions.get(tab.id);
      if (session) {
        activePlatform = session.platform;
      } else if (tab.url) {
        if (tab.url.startsWith('https://meet.google.com/')) activePlatform = 'google_meet';
        else if (/^https:\/\/([^/]+\.)?zoom\.us\//i.test(tab.url)) activePlatform = 'zoom_web';
      }
    }
  } catch {}

  return {
    connectionStatus,
    needsRepairing,
    lastError,
    port: bridgePort,
    hasToken: Boolean(pairingToken),
    autoSave,
    platform: activePlatform,
    activeTargets: globalTargets,
    activeTabId,
  };
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureInitialized();
});

chrome.runtime?.onStartup?.addListener(() => {
  autoSave = false;
  void ensureInitialized().then(() => {
    autoSave = false;
    return chrome.storage.session?.set?.({ autoSave: false });
  });
});

chrome.tabs.onRemoved?.addListener((closedTabId) => {
  releaseTabSession(closedTabId);
});

chrome.tabs.onUpdated?.addListener((updatedTabId, changeInfo) => {
  const session = tabSessions.get(updatedTabId);
  if (!session) return;
  if (
    changeInfo.status === 'loading' ||
    (typeof changeInfo.url === 'string' && hasNavigatedAway(session.url, changeInfo.url))
  ) {
    releaseTabSession(updatedTabId);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  const tabId = sender?.tab?.id;

  if (msg.type === 'content_ready') {
    void ensureInitialized().then(() => {
      if (tabId !== undefined && typeof msg.sessionId === 'string') {
        const prev = tabSessions.get(tabId);
        if (prev && prev.sessionId !== msg.sessionId) {
          releaseTabSession(tabId);
        }
        sessionToTab.set(msg.sessionId, tabId);
        tabSessions.set(tabId, {
          tabId,
          sessionId: msg.sessionId,
          platform: msg.platform || 'generic',
          url: typeof msg.url === 'string' ? msg.url : sender?.tab?.url,
          targets: [],
        });
      }
      sendResponse({
        connectionStatus,
        needsRepairing,
        lastError,
        autoSave,
      });
    });
    return true;
  }

  if (msg.type === 'register_targets') {
    void ensureInitialized().then(() => {
      const rawTargets = Array.isArray(msg.targets) ? msg.targets : [];
      const dedupedTargets: Array<{ targetId: string; participantLabel: string; status?: string }> = [];
      const seen = new Set<string>();
      for (const item of rawTargets) {
        if (!item || typeof item !== 'object') continue;
        const targetId = typeof item.targetId === 'string' ? item.targetId.trim() : '';
        if (!targetId || seen.has(targetId)) continue;
        seen.add(targetId);
        dedupedTargets.push({
          targetId,
          participantLabel: typeof item.participantLabel === 'string' && item.participantLabel.trim()
            ? item.participantLabel.trim()
            : targetId,
        });
      }

      const otherTargetsCount = countGlobalTargetsExcludingTab(tabId);
      if (otherTargetsCount + dedupedTargets.length > MAX_GLOBAL_TARGETS) {
        sendResponse({
          ok: false,
          code: 'TARGET_LIMIT_REACHED',
          message: `Maximum ${MAX_GLOBAL_TARGETS} active targets allowed across tabs.`,
        });
        return;
      }

      if (tabId !== undefined && typeof msg.sessionId === 'string') {
        const prev = tabSessions.get(tabId);
        if (prev && prev.sessionId !== msg.sessionId) {
          releaseTabSession(tabId);
        }
        lastRegisterTabId = tabId;
        sessionToTab.set(msg.sessionId, tabId);
        tabSessions.set(tabId, {
          tabId,
          sessionId: msg.sessionId,
          platform: msg.platform || 'generic',
          url: prev?.url ?? sender?.tab?.url,
          targets: dedupedTargets,
        });
      }
      const ok = sendBridgeJson({
        op: 'register_targets',
        sessionId: msg.sessionId,
        platform: msg.platform,
        targets: dedupedTargets,
      });
      sendResponse({ ok });
    });
    return true;
  }

  if (msg.type === 'frame') {
    void ensureInitialized().then(() => {
      const ok = sendBridgeJson({
        op: 'frame',
        sessionId: msg.sessionId,
        targetId: msg.targetId,
        participantLabel: msg.participantLabel,
        platform: msg.platform,
        timestampMs: msg.timestampMs,
        frameJpegBase64: msg.frameJpegBase64,
      });
      sendResponse({ ok });
    });
    return true;
  }

  if (msg.type === 'reset_target') {
    void ensureInitialized().then(() => {
      const ok = sendBridgeJson({
        op: 'reset_target',
        sessionId: msg.sessionId,
        targetId: msg.targetId,
      });
      sendResponse({ ok });
    });
    return true;
  }

  if (msg.type === 'dismiss') {
    void ensureInitialized().then(() => {
      const ok = sendBridgeJson({
        op: 'dismiss',
        sessionId: msg.sessionId,
        targetId: msg.targetId,
        category: msg.category,
      });
      sendResponse({ ok });
    });
    return true;
  }

  if (msg.type === 'save_alert_request') {
    void ensureInitialized().then(() => {
      const ok = sendBridgeJson({
        op: 'save_alert_request',
        alert: msg.alert,
        ...(msg.caseId ? { caseId: msg.caseId } : {}),
      });
      sendResponse({ ok });
    });
    return true;
  }

  if (msg.type === 'get_popup_state') {
    void buildPopupState().then(sendResponse);
    return true;
  }

  if (msg.type === 'save_pairing') {
    void ensureInitialized().then(async () => {
      bridgePort = sanitizePort(msg.port);
      pairingToken = typeof msg.token === 'string' ? msg.token.trim() : '';
      needsRepairing = false;
      backoffMs = MIN_BACKOFF_MS;
      await chrome.storage.local.set({
        bridgePort,
        pairingToken,
        needsRepairing: false,
      });
      if (pairingToken) {
        connectWebSocket();
      } else {
        closeActiveSocket();
        connectionStatus = 'unpaired';
      }
      sendResponse(await buildPopupState());
    });
    return true;
  }

  if (msg.type === 'set_auto_save') {
    void ensureInitialized().then(async () => {
      autoSave = msg.autoSave === true;
      await chrome.storage.session?.set?.({ autoSave });
      sendResponse({ autoSave });
    });
    return true;
  }

  if (msg.type === 'reconnect') {
    void ensureInitialized().then(async () => {
      if (msg.port !== undefined) {
        const nextPort = sanitizePort(msg.port);
        if (nextPort !== bridgePort) {
          bridgePort = nextPort;
          await chrome.storage.local.set({ bridgePort });
        }
      }
      if (needsRepairing) {
        sendResponse(await buildPopupState());
        return;
      }
      backoffMs = MIN_BACKOFF_MS;
      connectWebSocket();
      sendResponse(await buildPopupState());
    });
    return true;
  }

  if (msg.type === 'stop_target') {
    void ensureInitialized().then(async () => {
      const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
      if (!targetId) {
        sendResponse(await buildPopupState());
        return;
      }

      let owningTabId: number | undefined =
        typeof msg.tabId === 'number' ? msg.tabId : undefined;
      if (owningTabId === undefined) {
        for (const [id, session] of tabSessions.entries()) {
          if (session.targets.some((t) => t.targetId === targetId)) {
            owningTabId = id;
            break;
          }
        }
      }

      if (owningTabId !== undefined) {
        try {
          await chrome.tabs.sendMessage(owningTabId, { type: 'stop_target', targetId });
        } catch {
          const session = tabSessions.get(owningTabId);
          if (session) {
            session.targets = session.targets.filter((t) => t.targetId !== targetId);
            sendBridgeJson({
              op: 'register_targets',
              sessionId: session.sessionId,
              platform: session.platform,
              targets: session.targets,
            });
          }
        }
      }

      sendResponse(await buildPopupState());
    });
    return true;
  }

  if (msg.type === 'activate_generic_tab') {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) {
          sendResponse({ ok: false, error: 'No active tab.' });
          return;
        }
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js'],
        });
        sendResponse({ ok: true, state: await buildPopupState() });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  return false;
});

void ensureInitialized();
