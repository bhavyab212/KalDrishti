import { cropPixels, imagePreview, maxBytes, native, submit } from './client.js';
import './toolbar.js';
import { analysisIndicator } from './toolbar-state.js';

const largePayloads = new Map();
const selectedImages = new Map();
const newestHandoff = new Map();
const cardKey = tabId => 'run-card-' + tabId;

async function rememberPreview(id, preview) {
  if (!preview) return;
  const key = 'job-' + id;
  const stored = await chrome.storage.local.get(null);
  const job = stored[key];
  if (!job) return;
  const old = Object.entries(stored).filter(([name, item]) => name.startsWith('job-') && name !== key && item.preview)
    .sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(19);
  await chrome.storage.local.set(Object.fromEntries([[key, { ...job, preview }],
    ...old.map(([name, { preview: _preview, ...item }]) => [name, item])]));
}

async function handoff(tab, { id, mode, preview }) {
  newestHandoff.set(tab.windowId, id);
  const key = cardKey(tab.id);
  try {
    await new Promise(resolve => setTimeout(resolve, 5000));
    if (newestHandoff.get(tab.windowId) !== id) return;
    const current = await chrome.tabs.get(tab.id);
    if (!current.active || current.url !== tab.url || !/^https?:/.test(current.url || '')) return;

    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['run-card.js'] });
    if (newestHandoff.get(tab.windowId) !== id) return;
    await chrome.storage.session.set({ [key]: { id, url: tab.url } });
    const icon = 'data:image/png;base64,' + await blobBytes(await (await fetch(chrome.runtime.getURL('icon-32.png'))).blob());
    const shown = await chrome.tabs.sendMessage(tab.id, { type: 'show-run-card', id, mode, preview, icon }, { frameId: 0 });
    if (shown && newestHandoff.get(tab.windowId) === id && chrome.sidePanel.close) {
      await chrome.sidePanel.close({ windowId: tab.windowId });
    }
  } catch {
    // Keep the sidebar available if the current page cannot show the card.
  } finally {
    if (newestHandoff.get(tab.windowId) === id) newestHandoff.delete(tab.windowId);
  }
}

chrome.tabs.onRemoved.addListener(tabId => { void chrome.storage.session.remove(cardKey(tabId)); });
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || change.url) void chrome.storage.session.remove(cardKey(tabId));
});


function setup() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'kaldrishti', title: 'KalDrishti', contexts: ['page', 'image'] });
    chrome.contextMenus.create({ id: 'quick', parentId: 'kaldrishti', title: 'Quick Analysis', contexts: ['page', 'image'] });
    chrome.contextMenus.create({ id: 'case', parentId: 'kaldrishti', title: 'Forensic Analysis', contexts: ['page', 'image'] });
  });
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);

async function notify(windowId, payload) {
  const nonce = crypto.randomUUID();
  const length = payload.capture?.length || payload.item?.bytes?.length || 0;
  if (length > 7 * 1024 * 1024) {
    largePayloads.set(windowId, { ...payload, nonce });
    setTimeout(() => {
      if (largePayloads.get(windowId)?.nonce === nonce) largePayloads.delete(windowId);
    }, 30_000);
    await chrome.storage.session.set({ ['capture-' + windowId]: { mode: payload.mode, nonce, deferred: true } });
    return;
  }
  await chrome.storage.session.set({ ['capture-' + windowId]: { ...payload, nonce } });
}

function sourcePage(tab) {
  try {
    const url = new URL(tab.url);
    if (['https:', 'http:'].includes(url.protocol)) return { site: url.origin, page: url.origin + url.pathname };
  } catch {}
  return {};
}

async function fetchImage(urlString) {
  const url = new URL(urlString);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Capture required.');
  const response = await fetch(url.href, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(4500) });
  const format = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[response.headers.get('content-type')?.split(';')[0]];
  if (!response.ok || !response.body || !format || Number(response.headers.get('content-length')) > maxBytes) throw new Error('Capture required.');
  const reader = response.body.getReader();
  const parts = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > maxBytes) { await reader.cancel(); throw new Error('Capture required.'); }
    parts.push(value);
  }
  const blob = new Blob(parts);
  const bitmap = await createImageBitmap(blob);
  const supported = bitmap.width * bitmap.height <= 32_000_000;
  bitmap.close();
  if (!supported) throw new Error('Capture required.');
  return { blob, format };
}

async function visibleTab(tab) {
  const [before] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (before?.id !== tab.id || before.url !== tab.url) throw new Error('Return to the original tab and capture the image again.');
  const capture = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const [after] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (after?.id !== tab.id || after.url !== tab.url) throw new Error('The tab changed during capture.');
  return capture;
}

async function bounds(tabId, src) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId }, args: [src],
    func: url => {
      const images = Array.from(document.images).filter(image => image.currentSrc === url);
      if (images.length !== 1) return null;
      const image = images[0];
      const rect = image.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || rect.top < 0 || rect.left < 0
          || rect.right > innerWidth || rect.bottom > innerHeight) return null;
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit !== image) return null;
      return [rect.left, rect.top, rect.width, rect.height, innerWidth, innerHeight];
    },
  });
  return result?.result;
}

async function acquire(tab, mode, src, frameId, allowLargest = false) {
  if (!src && allowLargest) {
    const found = await chrome.tabs.sendMessage(tab.id, { type: 'largest-image' }, { frameId: 0 }).catch(() => null);
    src = found?.url;
  }
  const origin = sourcePage(tab);
  const at = new Date().toISOString();
  let item;
  if (src) {
    const fetched = await fetchImage(src).catch(() => undefined);
    if (fetched) {
      let name;
      try { name = decodeURIComponent(new URL(src).pathname.split('/').pop()); } catch {}
      item = { format: fetched.format, name: name?.slice(0, 120) || 'Browser image',
        bytes: await blobBytes(fetched.blob), acquisition: { method: 'fetched', at, site: origin.site } };
    }
  }
  if (!item) {
    const rect = src && !frameId ? await bounds(tab.id, src).catch(() => null) : null;
    const capture = await visibleTab(tab);
    const after = rect ? await bounds(tab.id, src).catch(() => null) : null;
    if (rect && JSON.stringify(rect) === JSON.stringify(after)) {
      const bitmap = await createImageBitmap(await (await fetch(capture)).blob());
      try {
        const sx = bitmap.width / rect[4];
        const sy = bitmap.height / rect[5];
        const x = Math.ceil(rect[0] * sx);
        const y = Math.ceil(rect[1] * sy);
        const crop = [x, y, Math.floor((rect[0] + rect[2]) * sx) - x, Math.floor((rect[1] + rect[3]) * sy) - y];
        if (crop[2] > 1 && crop[3] > 1 && Math.abs(sx - sy) < .02) {
          const blob = await cropPixels(bitmap, crop);
          if (blob.size <= maxBytes) item = { format: 'png', name: 'Browser crop', bytes: await blobBytes(blob),
            acquisition: { method: 'crop', at, site: origin.site, crop } };
        }
      } finally { bitmap.close(); }
    }
    if (!item) return notify(tab.windowId, { mode, capture, at, origin });
  }
  if (mode === 'quick') {
    const preview = await imagePreview(item).catch(() => undefined);
    const id = crypto.randomUUID();
    try {
      await notify(tab.windowId, { mode, id, preview, progress: 'Starting Quick Analysis…' });
      await submit('quick', [item], { id });
      await notify(tab.windowId, { mode, id, preview });
      void rememberPreview(id, preview).catch(console.error);
      void handoff(tab, { id, mode, preview });
      return;
    } catch (error) {
      return notify(tab.windowId, { mode, item, id, origin, error: error.message });
    }
  }
  return notify(tab.windowId, { mode, item, origin });
}

async function blobBytes(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return bytes.toBase64();
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id || !['quick', 'case'].includes(info.menuItemId)) return;
  void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  const saved = selectedImages.get(tab.id + ':' + (info.frameId || 0));
  selectedImages.delete(tab.id + ':' + (info.frameId || 0));
  const selected = saved && Date.now() - saved.at < 15000 ? saved.url : undefined;
  void notify(tab.windowId, { mode: info.menuItemId, progress: 'Finding the selected image…' });
  void acquire(tab, info.menuItemId, info.srcUrl || selected, info.frameId)
    .catch(error => notify(tab.windowId, { mode: info.menuItemId, error: error.message }));
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type === 'context-image' && sender.tab?.id && sender.frameId !== undefined) {
    selectedImages.set(sender.tab.id + ':' + sender.frameId, { url: typeof message.url === 'string' ? message.url : null, at: Date.now() });
    return;
  }
  if (message.type === 'run-card-status' || message.type === 'run-card-open' || message.type === 'run-card-dismiss') {
    if (sender.frameId !== 0 || !sender.tab?.id) return;
    const key = cardKey(sender.tab.id);
    void chrome.storage.session.get(key).then(async stored => {
      const card = stored[key];
      if (card?.id !== message.id || card.url !== sender.url) return { expired: true };
      if (message.type === 'run-card-dismiss') {
        await chrome.storage.session.remove(key);
        return { ok: true };
      }
      if (message.type === 'run-card-open') return native('open', { id: card.id });
      const result = await native('status', { id: card.id });
      return { ...result, tone: analysisIndicator(result) };
    }).then(reply, () => reply({ error: 'Desktop connection unavailable.' }));
    return true;
  }
  if (sender.url !== chrome.runtime.getURL('panel.html')) return;
  if (message.type === 'run-card-start' && ['quick', 'case'].includes(message.mode)) {
    void chrome.tabs.query({ active: true, windowId: message.windowId }).then(async ([tab]) => {
      const key = 'job-' + message.id;
      const stored = await chrome.storage.local.get(key);
      if (!stored[key] || !tab) return;
      const preview = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(message.preview || '') && message.preview.length < 100_000
        ? message.preview : undefined;
      void rememberPreview(message.id, preview).catch(console.error);
      void handoff(tab, { id: message.id, mode: message.mode, preview });
    }).catch(console.error);
    return;
  }
  if (message.type === 'keep-panel-open') {
    newestHandoff.delete(message.windowId);
    return;
  }
  if (message.type === 'large-capture') {
    const payload = largePayloads.get(message.windowId);
    if (payload?.nonce === message.nonce) {
      largePayloads.delete(message.windowId);
      reply(payload);
    } else reply(null);
    return;
  }
  if (message.type !== 'capture' || !['quick', 'case'].includes(message.mode)) return;
  void chrome.tabs.query({ active: true, windowId: message.windowId }).then(([tab]) => {
    if (!tab) throw new Error('No active tab is available.');
    return acquire(tab, message.mode, undefined, 0, true);
  }).then(() => reply({ ok: true }), error => reply({ ok: false, error: error.message }));
  return true;
});
