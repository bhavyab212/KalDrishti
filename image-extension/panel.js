import { analysisIndicator } from './toolbar-state.js';
import { asBase64, connection, cropPixels, imagePreview, maxBytes, native, submit } from './client.js';

const $ = id => document.getElementById(id);
const windowId = (await chrome.windows.getCurrent()).id;
const key = 'capture-' + windowId;
const coords = ['left', 'top', 'width', 'height'].map($);
const canvas = $('canvas');
let mode = 'quick';
let items = [];
let capture;
let bitmap;
let anchor;
let crop;
let selectedJob;
let renderedResult;
let originJob;
let retryId;
let retryItem;
let forensicId;
let latestNonce;
let busy = false;
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
function syncMotionPreference() {
  void chrome.storage.session.set({ toolbarReduceMotion: motionPreference.matches });
}
motionPreference.addEventListener('change', syncMotionPreference);
syncMotionPreference();
function message(text = '') {
  $('status').hidden = !text;
  $('status').textContent = text;
}
function show(view) {
  mode = view;
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  $('heading').textContent = view === 'case' ? 'Forensic Analysis' : 'Quick Analysis';
  $('intro').textContent = view === 'case' ? 'Build an evidence set and choose the focus for the examination.' :
    'Right-click an image and choose KalDrishti to start screening.';
  $('capture-tools').hidden = view === 'history';
  $('case-tools').hidden = view !== 'case';
  $('history').hidden = view !== 'history';
  $('quick-retry').hidden = view !== 'quick' || !retryItem;
  $('result').hidden = !selectedJob;
  if (view === 'history') void history();
}
function drawEvidence() {
  $('evidence').replaceChildren();
  if (originJob) {
    const row = document.createElement('li');
    row.textContent = 'Image already preserved in Quick Analysis';
    $('evidence').append(row);
  }
  for (const [index, item] of items.entries()) {
    const row = document.createElement('li');
    row.className = 'evidence-item';
    const preview = document.createElement(item.acquisition ? 'img' : 'div');
    if (item.acquisition) {
      preview.src = 'data:image/' + (item.format === 'jpg' ? 'jpeg' : item.format) + ';base64,' + item.bytes;
      preview.alt = '';
    }
    const details = document.createElement('div');
    const name = document.createElement('span');
    const method = document.createElement('small');
    name.textContent = item.name;
    method.textContent = item.acquisition?.method === 'crop' ? 'Browser crop' :
      item.acquisition ? 'Fetched image' : 'Local file';
    const role = document.createElement('select');
    role.setAttribute('aria-label', 'Evidence role for ' + item.name);
    role.add(new Option('Questioned', 'questioned'));
    role.add(new Option('Reference', 'reference'));
    role.value = item.role || 'questioned';
    role.onchange = () => {
      forensicId = undefined;
      if (role.value === 'reference') {
        items.forEach(other => { other.role = undefined; });
      }
      item.role = role.value === 'reference' ? 'reference' : undefined;
      drawEvidence();
    };
    details.append(name, method, role);
    const remove = document.createElement('button');
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + item.name);
    remove.onclick = () => { forensicId = undefined; items.splice(index, 1); drawEvidence(); };
    row.append(preview, details, remove);
    $('evidence').append(row);
  }
  for (const id of ['start', 'prepare']) $(id).disabled = busy || (!items.some(item => !item.role) && !originJob);
}
function clearCrop() {
  bitmap?.close();
  bitmap = undefined;
  capture = undefined;
  anchor = undefined;
  crop = undefined;
  canvas.width = canvas.height = 1;
  $('crop-tools').hidden = true;
}
function paint() {
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  if (!crop) return;
  context.strokeStyle = '#168dff';
  context.lineWidth = Math.max(2, canvas.width / 400);
  context.strokeRect(...crop);
}
function point(event) {
  const rect = canvas.getBoundingClientRect();
  return [Math.round(Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) / rect.width * canvas.width))),
    Math.round(Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) / rect.height * canvas.height)))];
}
canvas.onpointerdown = event => {
  if (!bitmap) return;
  canvas.setPointerCapture(event.pointerId);
  anchor = point(event);
};
canvas.onpointermove = event => {
  if (!anchor || !bitmap) return;
  const [x, y] = point(event);
  crop = [Math.min(x, anchor[0]), Math.min(y, anchor[1]), Math.abs(x - anchor[0]), Math.abs(y - anchor[1])];
  crop.forEach((value, index) => { coords[index].value = value; });
  paint();
};
canvas.onpointerup = canvas.onpointercancel = () => { anchor = undefined; };
coords.forEach(input => input.oninput = () => {
  if (!bitmap) return;
  crop = coords.map(field => Number(field.value));
  paint();
});

function displayPreview(preview, name = '') {
  const image = $('run-image');
  if (preview) image.src = preview;
  else image.removeAttribute('src');
  $('run-preview').hidden = !preview;
  $('run-filename').textContent = name;
  $('run-filename').hidden = !name;
}

function handoffRun(id, mode, preview) {
  $('keep-panel').hidden = false;
  void chrome.runtime.sendMessage({ type: 'run-card-start', windowId, id, mode, preview }).catch(() => {});
}

function keepPanelOpen() {
  $('keep-panel').hidden = true;
  void chrome.runtime.sendMessage({ type: 'keep-panel-open', windowId }).catch(() => {});
}
$('keep-panel').onclick = keepPanelOpen;

async function take(event) {
  if (!event || event.nonce === latestNonce) return;
  latestNonce = event.nonce;
  if (event.deferred) {
    const payload = await chrome.runtime.sendMessage({ type: 'large-capture', windowId, nonce: event.nonce });
    if (latestNonce !== event.nonce) return;
    event = payload || { ...event, error: 'Capture expired. Capture the image again.' };
  }
  clearCrop();
  show(event.mode);
  if (event.preview || event.id) displayPreview(event.preview);
  $('keep-panel').hidden = Boolean(event.progress || event.error || !event.id);
  message(event.error || event.progress || '');
  if (event.capture) {
    const image = await createImageBitmap(await (await fetch(event.capture)).blob());
    if (event.nonce !== latestNonce) { image.close(); return; }
    capture = event;
    bitmap = image;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    crop = [0, 0, canvas.width, canvas.height];
    crop.forEach((value, index) => { coords[index].value = value; });
    paint();
    $('crop-tools').hidden = false;
  } else if (event.id && !event.item) {
    selectedJob = event.id;
    retryItem = undefined;
    void refreshResult();
  } else if (event.item && event.mode === 'case') {
    addItems([{ ...event.item, pageCandidate: event.origin?.page }]);
  } else if (event.item) {
    retryItem = event.item;
    retryId = event.id;
    $('quick-retry').hidden = false;
  }
  const stored = (await chrome.storage.session.get(key))[key];
  if (stored?.nonce === event.nonce) await chrome.storage.session.remove(key);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[key]?.newValue) void take(changes[key].newValue).catch(error => message(error.message));
});
void chrome.storage.session.get(key).then(result => take(result[key])).catch(error => message(error.message));

function addItems(newItems) {
  const next = [...items, ...newItems];
  if (next.length > 6 || next.reduce((sum, item) => sum + item.bytes.length, 0) > Math.ceil(maxBytes / 3) * 4) {
    throw new Error('Choose up to six files with a combined size of 16 MB.');
  }
  items = next;
  forensicId = undefined;
  drawEvidence();
}
async function addFiles(files) {
  if (!files.length) return;
  const incoming = Array.from(files);
  if (items.length + incoming.length > 6 || incoming.reduce((sum, file) => sum + file.size, 0) > maxBytes) {
    throw new Error('Choose up to six files with a combined size of 16 MB.');
  }
  const supported = /^(jpg|jpeg|png|webp|mp4|mov|avi|mkv|webm|wav|mp3|flac|ogg|m4a|pdf|docx|txt|md)$/i;
  const newItems = [];
  for (const file of incoming) {
    const extension = file.name.split('.').pop().toLowerCase();
    if (!supported.test(extension) || !file.size) throw new Error('Unsupported or empty evidence file: ' + file.name);
    newItems.push({ name: file.name, format: extension === 'jpeg' ? 'jpg' : extension, bytes: await asBase64(file) });
  }
  addItems(newItems);
}

$('capture').onclick = async () => {
  message('Capturing the active tab…');
  try {
    const result = await chrome.runtime.sendMessage({ type: 'capture', mode, windowId });
    if (!result?.ok) message(result?.error || 'Capture unavailable.');
  } catch (error) { message(error.message); }
};
$('use-crop').onclick = async () => {
  try {
    if (!bitmap || !crop) return;
    const [x, y, width, height] = crop;
    if (!crop.every(Number.isSafeInteger) || x < 0 || y < 0 || width < 2 || height < 2 ||
        x + width > bitmap.width || y + height > bitmap.height || width * height > 32_000_000) {
      throw new Error('Choose a rectangle within the capture.');
    }
    const blob = await cropPixels(bitmap, crop);
    if (blob.size > maxBytes) throw new Error('Choose a smaller crop.');
    const item = { name: 'Browser crop', format: 'png', bytes: await asBase64(blob),
      acquisition: { method: 'crop', at: capture.at, site: capture.origin?.site, crop } };
    if (mode === 'case') addItems([{ ...item, pageCandidate: capture.origin?.page }]);
    else { retryItem = item; retryId = crypto.randomUUID(); await quick(); }
    clearCrop();
  } catch (error) { message(error.message); }
};
$('files').onchange = event => {
  void addFiles(event.target.files).then(() => message(''), error => message(error.message))
    .finally(() => { event.target.value = ''; });
};
$('drop').ondragover = event => { event.preventDefault(); $('drop').dataset.drag = 'true'; };
$('drop').ondragleave = () => { delete $('drop').dataset.drag; };
$('drop').ondrop = event => {
  event.preventDefault();
  delete $('drop').dataset.drag;
  void addFiles(event.dataTransfer.files).then(() => message(''), error => message(error.message));
};

async function quick() {
  try {
    message('Sending image to KalDrishti…');
    const preview = await imagePreview(retryItem).catch(() => undefined);
    displayPreview(preview, retryItem?.name);
    selectedJob = await submit('quick', [retryItem], { id: retryId });
    handoffRun(selectedJob, 'quick', preview);
    retryItem = undefined;
    $('quick-retry').hidden = true;
    message('');
    await refreshResult();
  } catch (error) {
    $('quick-retry').hidden = false;
    message(error.message);
  }
}
$('retry').onclick = quick;
async function forensic(runMode) {
  if (busy) return;
  busy = true;
  drawEvidence();
  try {
    message('Preserving evidence…');
    if (forensicId?.mode !== runMode) forensicId = { id: crypto.randomUUID(), mode: runMode };
    const evidence = items.map(({ pageCandidate, ...item }) => ({
      ...item, acquisition: item.acquisition ? { ...item.acquisition, page: $('include-link').checked ? pageCandidate : undefined } : undefined,
    }));
    selectedJob = await submit(runMode, evidence, {
      id: forensicId.id, fromId: originJob, focus: $('focus').value, caption: $('caption').value,
    });
    if (runMode === 'case') {
      const linked = originJob && (await chrome.storage.local.get('job-' + originJob))['job-' + originJob];
      const preview = linked?.preview || await imagePreview(evidence.find(item => ['jpg', 'png', 'webp'].includes(item.format))).catch(() => undefined);
      displayPreview(preview);
      handoffRun(selectedJob, 'case', preview);
    }
    forensicId = undefined;
    originJob = undefined;
    items = [];
    clearCrop();
    message('');
    await refreshResult();
  } catch (error) { message(error.message); }
  finally { busy = false; drawEvidence(); }
}
$('start').onclick = () => forensic('case');
$('prepare').onclick = () => forensic('prepare');
$('open').onclick = () => {
  if (selectedJob) void native('open', { id: selectedJob }).then(result => {
    if (!result?.ok) message(result?.error || 'Desktop could not open this analysis.');
  }, error => message(error.message));
};
$('extend').onclick = () => {
  originJob = selectedJob;
  forensicId = undefined;
  items = [];
  show('case');
  drawEvidence();
};
for (const button of document.querySelectorAll('[data-view]')) {
  button.onclick = () => {
    keepPanelOpen();
    clearCrop();
    message('');
    if (button.dataset.view === 'history') selectedJob = undefined;
    show(button.dataset.view);
  };
}

async function refreshResult() {
  const id = selectedJob;
  if (!id) return;
  const result = await native('status', { id }).catch(() => null);
  if (id !== selectedJob) return;
  $('result').hidden = false;
  $('run-title').textContent = result?.mode === 'case' ? 'Forensic Analysis' : 'Quick Analysis';
  const filename = result?.assessments?.[0]?.name;
  if (filename) {
    $('run-filename').textContent = filename;
    $('run-filename').hidden = false;
  }
  $('run-state').textContent = !result ? 'Desktop connection unavailable.' : result.error ||
    ({ pending: 'Waiting for desktop…', running: 'Analysis in progress…', complete: 'Analysis complete', partial: 'Analysis finished with limited coverage', prepared: 'Evidence opened in Desktop',
      failed: 'Analysis failed', interrupted: 'Analysis interrupted', cancelled: 'Analysis cancelled' }[result.state] || result.state) +
    (result.total ? ' · ' + result.done + ' of ' + result.total + ' checks' : '') + (result.state === 'running' && result.stage ? ' · ' + result.stage : '');
  const progress = result?.total ? Math.round(100 * result.done / result.total) : 0;
  $('progress-bar').style.width = progress + '%';
  const indicator = result ? analysisIndicator(result) : 'disconnected';
  $('result').dataset.indicator = indicator;
  $('result-indicator').hidden = indicator !== 'working' && Boolean(result?.assessments?.length);
  $('result-indicator').textContent = {
    working: 'Analysis running', ai: 'AI signal flagged', clear: 'No AI signal flagged',
    review: 'Review needed', failed: 'Analysis failed', disconnected: 'Desktop unavailable',
  }[indicator];
  const progressTrack = $('progress-bar').parentElement;
  progressTrack.hidden = indicator !== 'working';
  progressTrack.ariaValueNow = result?.total ? String(progress) : null;
  progressTrack.dataset.indeterminate = String(indicator === 'working' && progress === 0);
  $('open').disabled = !result?.caseId;
  $('extend').hidden = result?.mode !== 'quick' || !result.caseId;
  const signature = JSON.stringify([id, result?.assessments]);
  if (renderedResult === signature) return;
  renderedResult = signature;
  const findings = $('findings');
  findings.replaceChildren();
  for (const item of result?.assessments || []) {
    const section = document.createElement('article');
    section.className = 'finding';
    const title = document.createElement('h3');
    const summary = document.createElement('p');
    title.textContent = item.title;
    summary.textContent = item.summary;
    section.append(title, summary);
    if (item.screening && Number.isFinite(item.screening.score) && Number.isFinite(item.screening.cutoff)) {
      const { score, cutoff, label } = item.screening;
      const scoreCard = document.createElement('div');
      scoreCard.className = 'score-card';
      scoreCard.innerHTML = '<div class="score-head"><div><span>AI generation score</span><strong></strong></div><b></b></div><div class="score-track" role="img"><span></span><i></i></div><p></p>';
      scoreCard.querySelector('strong').textContent = score.toFixed(3);
      scoreCard.querySelector('b').textContent = score >= cutoff ? 'Above cutoff' : 'Below cutoff';
      const track = scoreCard.querySelector('.score-track');
      track.setAttribute('aria-label', 'Score ' + score.toFixed(3) + ' on a zero to one scale');
      track.querySelector('span').style.width = Math.min(100, Math.max(0, score * 100)) + '%';
      track.querySelector('i').style.left = Math.min(100, Math.max(0, cutoff * 100)) + '%';
      scoreCard.querySelector('p').textContent = 'Decision cutoff ' + cutoff.toFixed(3) + (label ? ' · ' + label : '');
      section.append(scoreCard);
    }
    if (item.findings?.length) {
      const group = document.createElement('details');
      group.className = 'finding-group';
      const heading = document.createElement('summary');
      heading.textContent = 'Findings and coverage · ' + item.findings.length;
      group.append(heading);
      for (const entry of item.findings) {
        const row = document.createElement('details');
        const label = document.createElement('summary');
        const detail = document.createElement('p');
        label.textContent = entry.title + ' · ' + entry.status;
        detail.textContent = entry.summary;
        row.append(label, detail);
        group.append(row);
      }
      section.append(group);
    }
    findings.append(section);
  }
}
async function history() {
  const stored = await chrome.storage.local.get(null);
  const jobs = Object.entries(stored).filter(([name]) => name.startsWith('job-')).map(([, value]) => value)
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
  $('jobs').replaceChildren();
  if (!jobs.length) {
    const row = document.createElement('li');
    row.textContent = 'Browser analyses will appear here.';
    $('jobs').append(row);
  }
  for (const job of jobs) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    const title = document.createElement('strong');
    const detail = document.createElement('small');
    title.textContent = job.name;
    title.title = job.name;
    if (job.preview) {
      const thumb = document.createElement('img');
      thumb.src = job.preview;
      thumb.alt = '';
      button.append(thumb);
    }
    detail.textContent = (job.mode === 'quick' ? 'Quick' : 'Forensic') + ' · ' + new Date(job.at).toLocaleString();
    button.append(title, detail);
    button.onclick = () => {
      selectedJob = job.id;
      displayPreview(job.preview, job.name);
      void refreshResult().then(() => $('result').scrollIntoView({ block: 'nearest' }));
    };
    row.append(button);
    $('jobs').append(row);
  }
}
async function refreshConnection() {
  const state = await connection().catch(() => ({}));
  $('connection').dataset.connected = Boolean(state.connected);
  $('connection').textContent = state.connected ? 'Desktop connected' : state.installed ? 'Desktop available on demand' : 'Desktop connector unavailable';
}
show('quick');
drawEvidence();
void refreshConnection();
setInterval(refreshConnection, 7000);
setInterval(refreshResult, 2500);
