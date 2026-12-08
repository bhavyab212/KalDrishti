import type { MeetingPlatform } from './adapters/types.js';

declare const chrome: {
  runtime: {
    sendMessage(message: unknown): Promise<any>;
  };
};

interface PopupState {
  connectionStatus: 'unpaired' | 'connecting' | 'connected' | 'offline' | 'auth_error';
  needsRepairing: boolean;
  lastError: string;
  port: number;
  hasToken: boolean;
  autoSave: boolean;
  platform: MeetingPlatform | null;
  activeTargets: Array<{ tabId?: number; targetId: string; participantLabel: string; status?: string }>;
}

const STATUS_LABELS: Record<PopupState['connectionStatus'], string> = {
  connected: 'Connected',
  connecting: 'Connecting...',
  offline: 'KalDrishti Offline',
  auth_error: 'Re-pairing Required',
  unpaired: 'Not Paired',
};

const PLATFORM_LABELS: Record<MeetingPlatform, string> = {
  google_meet: 'Google Meet',
  zoom_web: 'Zoom Web',
  generic: 'Browser Video',
};

function renderPopup(state: PopupState): void {
  const badge = document.getElementById('status-badge');
  if (badge) {
    badge.textContent = STATUS_LABELS[state.connectionStatus] || state.connectionStatus;
    badge.className = `status-pill status-${state.connectionStatus}`;
  }

  const platformEl = document.getElementById('platform-value');
  if (platformEl) {
    platformEl.textContent = state.platform ? PLATFORM_LABELS[state.platform] : 'No meeting detected';
  }

  const countEl = document.getElementById('targets-count');
  if (countEl) {
    countEl.textContent = `${state.activeTargets.length} / 3`;
  }

  const listEl = document.getElementById('target-list');
  if (listEl) {
    listEl.textContent = '';
    for (const target of state.activeTargets) {
      const li = document.createElement('li');
      li.className = 'target-item';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = target.participantLabel;
      const metaWrap = document.createElement('div');
      metaWrap.className = 'target-meta';
      const stSpan = document.createElement('span');
      stSpan.className = 'label';
      stSpan.textContent = target.status || 'monitoring';
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'btn-stop';
      stopBtn.textContent = 'Stop';
      stopBtn.addEventListener('click', () => {
        void chrome.runtime
          .sendMessage({
            type: 'stop_target',
            targetId: target.targetId,
            tabId: target.tabId,
          })
          .then((nextState) => {
            if (nextState) renderPopup(nextState as PopupState);
          });
      });
      metaWrap.appendChild(stSpan);
      metaWrap.appendChild(stopBtn);
      li.appendChild(nameSpan);
      li.appendChild(metaWrap);
      listEl.appendChild(li);
    }
  }

  const portInput = document.getElementById('port-input') as HTMLInputElement | null;
  if (portInput && document.activeElement !== portInput) {
    portInput.value = String(state.port || 47832);
  }

  const tokenInput = document.getElementById('token-input') as HTMLInputElement | null;
  if (tokenInput && state.hasToken && !tokenInput.value) {
    tokenInput.placeholder = 'Paired (enter new token to replace)';
  }

  const autoSaveToggle = document.getElementById('auto-save-toggle') as HTMLInputElement | null;
  if (autoSaveToggle) {
    autoSaveToggle.checked = state.autoSave === true;
  }

  const notice = document.getElementById('error-notice');
  if (notice) {
    if (state.lastError) {
      notice.hidden = false;
      notice.textContent = state.lastError;
    } else {
      notice.hidden = true;
      notice.textContent = '';
    }
  }
}

async function refresh(): Promise<void> {
  const state = (await chrome.runtime.sendMessage({ type: 'get_popup_state' })) as PopupState;
  if (state) renderPopup(state);
}

document.addEventListener('DOMContentLoaded', () => {
  void refresh();

  const form = document.getElementById('pairing-form');
  form?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const portInput = document.getElementById('port-input') as HTMLInputElement | null;
    const tokenInput = document.getElementById('token-input') as HTMLInputElement | null;
    const port = Number(portInput?.value || 47832);
    const token = tokenInput?.value.trim() || '';

    if (!token) {
      void chrome.runtime.sendMessage({ type: 'reconnect', port }).then((state) => {
        if (state) renderPopup(state);
        setTimeout(() => void refresh(), 500);
      });
      return;
    }

    void chrome.runtime
      .sendMessage({ type: 'save_pairing', port, token })
      .then((state) => {
        if (tokenInput) tokenInput.value = '';
        if (state) renderPopup(state);
        setTimeout(() => void refresh(), 500);
      });
  });

  const autoSaveToggle = document.getElementById('auto-save-toggle') as HTMLInputElement | null;
  autoSaveToggle?.addEventListener('change', () => {
    void chrome.runtime.sendMessage({
      type: 'set_auto_save',
      autoSave: autoSaveToggle.checked,
    });
  });

  const scanBtn = document.getElementById('scan-tab-btn');
  scanBtn?.addEventListener('click', () => {
    void chrome.runtime.sendMessage({ type: 'activate_generic_tab' }).then((resp) => {
      if (resp?.state) {
        renderPopup(resp.state);
      } else if (resp?.error) {
        const notice = document.getElementById('error-notice');
        if (notice) {
          notice.hidden = false;
          notice.textContent = resp.error;
        }
      }
    });
  });
});
