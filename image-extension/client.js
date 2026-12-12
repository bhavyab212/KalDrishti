export const maxBytes = 16 * 1024 * 1024;
const host = 'com.kaldrishti.images';

export function native(action, fields = {}) {
  return chrome.runtime.sendNativeMessage(host, { version: 1, action, ...fields });
}

export async function asBase64(blob) {
  return new Uint8Array(await blob.arrayBuffer()).toBase64();
}

export async function imagePreview(item) {
  if (!item || !['jpg', 'png', 'webp'].includes(item.format)) return undefined;
  const mime = item.format === 'jpg' ? 'jpeg' : item.format;
  const source = await fetch('data:image/' + mime + ';base64,' + item.bytes);
  const bitmap = await createImageBitmap(await source.blob());
  try {
    const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return 'data:image/jpeg;base64,' + await asBase64(await canvas.convertToBlob({ type: 'image/jpeg', quality: .82 }));
  } finally {
    bitmap.close();
  }
}

export function cropPixels(bitmap, crop) {
  const [x, y, width, height] = crop;
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').drawImage(bitmap, x, y, width, height, 0, 0, width, height);
  return canvas.convertToBlob({ type: 'image/png' });
}

export async function submit(mode, items, options = {}) {
  const { id = crypto.randomUUID(), ...settings } = options;
  if (items.reduce((sum, item) => sum + item.bytes.length, 0) > 22 * 1024 * 1024) {
    throw new Error('The evidence batch exceeds the 16 MB transfer limit.');
  }
  const key = 'job-' + id;
  await chrome.storage.local.set({ [key]: { id, mode, at: new Date().toISOString(), name: items[0]?.name || 'Browser investigation' } });
  const response = await native('submit', { id, mode, items, ...settings });
  if (!response?.ok) throw new Error(response?.error || 'The desktop request failed.');
  await chrome.storage.session.set({ toolbarJob: id });
  return id;
}

export async function connection() {
  const response = await native('ping').catch(() => null);
  return { connected: Boolean(response?.connected), installed: Boolean(response?.ok) };
}
