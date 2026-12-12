import { connection, native } from './client.js';
import { analysisIndicator } from './toolbar-state.js';

const sizes = [16, 32];
const designs = {
  connected: ['#40dc84', '', 'Desktop connected'],
  disconnected: ['#ffbe52', 'alert', 'Desktop disconnected'],
  working: ['#2563eb', '', 'Analysis running'],
  pulse: ['#5da5ff', '', 'Analysis running'],
  pulsePeak: ['#b1deff', '', 'Analysis running'],
  ai: ['#ff5366', 'flag', 'AI signal flagged'],
  clear: ['#ffffff', 'check', 'No AI signal flagged'],
  review: ['#e19b3d', 'review', 'Review needed'],
  failed: ['#f97078', 'cross', 'Analysis failed'],
};
const pulseFrames = ['working', 'pulse', 'pulsePeak', 'pulse'];
const eyeOutline = new Path2D('M2.5 14C7.2 6.8 14.1 3.2 22 3.2C29.9 3.2 36.8 6.8 41.5 14C36.8 21.2 29.9 24.8 22 24.8C14.1 24.8 7.2 21.2 2.5 14Z');
const iconFrames = new Map();
let lastFrame;
let job;
let timer;
let sequence = 0;
let reduceMotion = false;

// Draw the desktop eye mark on a navy tile, leaving space below for a verdict glyph.
function drawEye(context, withGlyph) {
  context.save();
  context.translate(1.95, withGlyph ? 2.65 : 4.15);
  context.scale(.275, .275);
  context.fillStyle = '#ffffff';
  context.fill(eyeOutline);
  context.beginPath();
  context.arc(22, 14, 7.4, 0, Math.PI * 2);
  context.fillStyle = '#52b6e8';
  context.fill();
  context.beginPath();
  context.arc(22, 14, 3.65, 0, Math.PI * 2);
  context.fillStyle = '#0f172a';
  context.fill();
  context.restore();
}

function drawGlyph(context, kind, color) {
  if (!kind) return;
  context.lineWidth = 1.25;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = kind === 'check' ? '#66b6ff' : color;
  context.fillStyle = color;
  context.beginPath();
  switch (kind) {
    case 'alert':
      context.moveTo(8, 9.8);
      context.lineTo(8, 11.2);
      context.stroke();
      context.beginPath();
      context.arc(8, 12.8, .68, 0, Math.PI * 2);
      context.fill();
      return;
    case 'check':
      context.moveTo(5.7, 11.3);
      context.lineTo(7.4, 12.8);
      context.lineTo(10.3, 10.0);
      break;
    case 'flag':
      context.moveTo(6, 12.7);
      context.lineTo(8, 10.2);
      context.lineTo(10, 12.7);
      break;
    case 'review':
      context.moveTo(6.5, 11.8);
      context.lineTo(9.5, 11.8);
      break;
    case 'cross':
      context.moveTo(6.7, 10.3);
      context.lineTo(9.3, 12.9);
      context.moveTo(9.3, 10.3);
      context.lineTo(6.7, 12.9);
      break;
  }
  context.stroke();
}

function frame(state) {
  if (iconFrames.has(state)) return iconFrames.get(state);
  const [border, glyph] = designs[state];
  const icons = {};
  for (const size of sizes) {
    const context = new OffscreenCanvas(size, size).getContext('2d');
    context.scale(size / 16, size / 16);
    context.beginPath();
    context.roundRect(.25, .25, 15.5, 15.5, 3.5);
    context.fillStyle = '#0b172a';
    context.fill();
    context.beginPath();
    context.roundRect(1.15, 1.15, 13.7, 13.7, 2.6);
    context.strokeStyle = border;
    context.lineWidth = 1.8;
    context.stroke();
    drawEye(context, Boolean(glyph));
    drawGlyph(context, glyph, border);
    icons[size] = context.getImageData(0, 0, size, size);
  }
  iconFrames.set(state, icons);
  return icons;
}

async function render(state, version) {
  if (lastFrame === state || version !== sequence) return;
  const imageData = frame(state);
  lastFrame = state;
  await chrome.action.setIcon({ imageData });
  await chrome.action.setTitle({ title: 'KalDrishti · ' + designs[state][2] });
}

async function advance(version) {
  if (version !== sequence) return;
  if (!job) {
    const status = await connection();
    await render(status.connected ? 'connected' : 'disconnected', version);
    return;
  }

  const current = job;
  const now = Date.now();
  if (!current.until && now >= current.nextPoll) {
    const result = await native('status', { id: current.id }).catch(() => null);
    if (version !== sequence) return;
    current.state = analysisIndicator(result);
    current.nextPoll = Date.now() + 2250;
    if (current.state !== 'working') current.until = Date.now() + 8000;
  }
  if (current.until && Date.now() >= current.until) {
    job = undefined;
    await chrome.storage.session.remove('toolbarJob');
    return;
  }
  const state = current.state === 'working' && !reduceMotion
    ? pulseFrames[Math.floor(Date.now() / 375) % pulseFrames.length] : current.state;
  await render(state, version);
  if (version === sequence) timer = setTimeout(refresh, current.until ? Math.max(0, current.until - Date.now()) : 375);
}

function refresh() {
  clearTimeout(timer);
  void advance(++sequence).catch(error => console.warn('KalDrishti toolbar', error));
}

function track(id) {
  job = id ? { id, state: 'working', nextPoll: 0 } : undefined;
  refresh();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  const motion = changes.toolbarReduceMotion;
  if (motion) reduceMotion = Boolean(motion.newValue);
  if (changes.toolbarJob) track(changes.toolbarJob.newValue);
  else if (motion) refresh();
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'connection' && !job) refresh();
});

void chrome.action.setBadgeText({ text: '' });
void chrome.alarms.create('connection', { periodInMinutes: 1 });
void chrome.storage.session.get(['toolbarJob', 'toolbarReduceMotion']).then(saved => {
  if (sequence) return;
  reduceMotion = Boolean(saved.toolbarReduceMotion);
  track(saved.toolbarJob);
});
