import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function resolvePython(options = {}) {
  return options.pythonPath || process.env.KALDRISHTI_TEST_PYTHON || path.join(REPO_ROOT, 'runtime', 'python.exe');
}

function resolveFfmpeg(options = {}) {
  return options.ffmpegPath || process.env.KALDRISHTI_TEST_FFMPEG || 'ffmpeg';
}

function resolveFfprobe(options = {}) {
  return options.ffprobePath || process.env.KALDRISHTI_TEST_FFPROBE || 'ffprobe';
}

// IEEE 802.3 CRC32 table for PNG chunks & PKZIP entries
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(tag, data) {
  const tagBuf = Buffer.from(tag, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([tagBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, tagBuf, data, crcBuf]);
}

function createMinimalBasePng() {
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(16, 0);
  ihdrData.writeUInt32BE(16, 4);
  ihdrData[8] = 8;  // bit depth
  ihdrData[9] = 2;  // RGB
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = makePngChunk('IHDR', ihdrData);

  const rowStride = 1 + 16 * 3;
  const raw = Buffer.alloc(16 * rowStride);
  for (let y = 0; y < 16; y++) {
    const off = y * rowStride;
    raw[off] = 0;
    for (let x = 0; x < 16; x++) {
      raw[off + 1 + x * 3] = (x * 16) & 0xff;
      raw[off + 1 + x * 3 + 1] = (y * 16) & 0xff;
      raw[off + 1 + x * 3 + 2] = 140;
    }
  }
  const idat = makePngChunk('IDAT', deflateSync(raw));
  const iend = makePngChunk('IEND', Buffer.alloc(0));
  return { sig, ihdr, idat, iend };
}

function buildPngWithChunks(chunks) {
  const { sig, ihdr, idat, iend } = createMinimalBasePng();
  return Buffer.concat([sig, ihdr, ...chunks, idat, iend]);
}

function pngTextChunk(key, text) {
  return makePngChunk('tEXt', Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0]),
    Buffer.from(text, 'latin1'),
  ]));
}

function pngZtxtChunk(key, text) {
  return makePngChunk('zTXt', Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0, 0]),
    deflateSync(Buffer.from(text, 'latin1')),
  ]));
}

function pngZtxtRawChunk(key, rawCompressedBytes) {
  return makePngChunk('zTXt', Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0, 0]),
    rawCompressedBytes,
  ]));
}

function pngItxtChunk(key, text, compressed = true) {
  const textBytes = Buffer.from(text, 'utf8');
  return makePngChunk('iTXt', Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0, compressed ? 1 : 0, 0, 0, 0]),
    compressed ? deflateSync(textBytes) : textBytes,
  ]));
}

/**
 * Build a minimal valid PKZIP archive (method=0 stored) for DOCX fixtures.
 */
function buildStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);   // version needed
    local.writeUInt16LE(0, 6);    // flags
    local.writeUInt16LE(0, 8);    // method: stored
    local.writeUInt16LE(0, 10);   // mod time
    local.writeUInt16LE(0x5421, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);   // extra len
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);  // version made by
    central.writeUInt16LE(20, 6);  // version needed
    central.writeUInt16LE(0, 8);   // flags
    central.writeUInt16LE(0, 10);  // method: stored
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, dataBuf);
    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const IMAGE_GEN_PY = `
import os, random, sys
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
include_over_32mp = sys.argv[2] == '1'

# 1. reference.png & questioned.png (680x460, matches tests/fixtures.py)
rng = random.Random(1732)
base = Image.new("RGB", (680, 460), (236, 240, 244))
draw = ImageDraw.Draw(base)
for _ in range(220):
    x1 = rng.randint(18, 620)
    y1 = rng.randint(18, 410)
    x2 = min(668, x1 + rng.randint(12, 84))
    y2 = min(446, y1 + rng.randint(12, 64))
    c = (rng.randint(24, 215), rng.randint(24, 215), rng.randint(24, 215))
    draw.rectangle((x1, y1, x2, y2), fill=c, outline=(25, 32, 40), width=1)
    draw.line((x1, y1, x2, y2), fill=(250, 250, 252), width=2)

ref_path = out / "reference.png"
base.save(ref_path)

questioned = base.copy()
ImageDraw.Draw(questioned).rectangle((305, 192, 370, 242), fill=(238, 38, 17))
q_png_path = out / "questioned.png"
questioned.save(q_png_path)
questioned.save(out / "questioned.jpg", format="JPEG", quality=90)

# 2. blank.png, tiny10x10.png, aspect13x1.png
Image.new("RGB", (680, 460), (255, 255, 255)).save(out / "blank.png")
Image.new("RGB", (10, 10), (120, 140, 160)).save(out / "tiny10x10.png")
Image.new("RGB", (520, 36), (110, 130, 150)).save(out / "aspect13x1.png")

# 3. exifRotated.jpg (480x640 with Orientation=6 -> oriented 640x480)
rot = Image.new("RGB", (480, 640), (230, 236, 242))
rdraw = ImageDraw.Draw(rot)
rdraw.rectangle((20, 20, 220, 180), fill=(30, 110, 200))
rdraw.rectangle((260, 420, 450, 610), fill=(210, 70, 50))
exif = rot.getexif()
exif[274] = 6
rot.save(out / "exifRotated.jpg", format="JPEG", quality=92, exif=exif)

# 4. rgbaAlpha.png (128x128 RGBA)
rgba = Image.new("RGBA", (128, 128), (20, 90, 160, 0))
adraw = ImageDraw.Draw(rgba)
adraw.polygon([(0, 0), (127, 0), (127, 127)], fill=(20, 130, 210, 140))
adraw.rectangle((24, 24, 96, 96), fill=(220, 80, 40, 200))
rgba.save(out / "rgbaAlpha.png")

# 5. facePortrait.png (360x360 YuNet >= 0.90 synthetic portrait)
w, h = 360, 360
img = np.zeros((h, w, 3), dtype=np.uint8)
for y in range(h):
    img[y, :, :] = [int(45 + 25 * (y / h)), int(60 + 20 * (y / h)), int(75 + 15 * (y / h))]
cv2.ellipse(img, (180, 355), (125, 65), 0, 0, 360, (55, 65, 85), -1)
cv2.rectangle(img, (150, 235), (210, 315), (150, 175, 210), -1)
cv2.ellipse(img, (180, 145), (96, 112), 0, 0, 360, (35, 32, 38), -1)
cv2.ellipse(img, (102, 182), (14, 24), 0, 0, 360, (148, 170, 205), -1)
cv2.ellipse(img, (258, 182), (14, 24), 0, 0, 360, (148, 170, 205), -1)
yy, xx = np.ogrid[:h, :w]
dist = np.sqrt(((xx - 180.0) / 76.0) ** 2 + ((yy - 178.0) / 96.0) ** 2)
mask = dist <= 1.0
shade = np.clip(1.0 - 0.32 * (dist ** 1.7), 0.55, 1.0)
for c, base_val in enumerate([165, 192, 230]):
    chan = img[:, :, c].astype(np.float32)
    chan[mask] = np.clip(base_val * shade[mask], 0, 255)
    img[:, :, c] = chan.astype(np.uint8)
cv2.ellipse(img, (180, 102), (82, 46), 0, 180, 360, (32, 28, 34), -1)
cv2.ellipse(img, (132, 118), (45, 25), -20, 180, 360, (32, 28, 34), -1)
cv2.ellipse(img, (228, 118), (45, 25), 20, 180, 360, (32, 28, 34), -1)
cv2.ellipse(img, (148, 148), (22, 6), 5, 190, 350, (42, 36, 34), 4)
cv2.ellipse(img, (212, 148), (22, 6), -5, 190, 350, (42, 36, 34), 4)
for ex in (148, 212):
    cv2.ellipse(img, (ex, 166), (17, 10), 0, 0, 360, (135, 155, 190), -1)
    cv2.ellipse(img, (ex, 166), (14, 8), 0, 0, 360, (242, 244, 248), -1)
    cv2.circle(img, (ex, 166), 6, (75, 55, 42), -1)
    cv2.circle(img, (ex, 166), 3, (18, 18, 20), -1)
    cv2.circle(img, (ex - 2, 164), 1, (255, 255, 255), -1)
cv2.line(img, (180, 164), (178, 202), (145, 168, 202), 5)
cv2.ellipse(img, (180, 204), (14, 7), 0, 0, 180, (132, 152, 188), -1)
cv2.circle(img, (172, 205), 3, (90, 100, 125), -1)
cv2.circle(img, (188, 205), 3, (90, 100, 125), -1)
cv2.ellipse(img, (180, 232), (24, 9), 0, 0, 180, (115, 118, 178), -1)
cv2.ellipse(img, (180, 230), (24, 6), 0, 180, 360, (105, 108, 168), -1)
cv2.line(img, (158, 231), (202, 231), (82, 78, 122), 2)
img = cv2.GaussianBlur(img, (3, 3), 0.7)
cv2.imwrite(str(out / "facePortrait.png"), img)

# 6. noFace.png (360x360 deterministic checker/bar)
nf = np.zeros((360, 360, 3), dtype=np.uint8)
for gy in range(0, 360, 40):
    for gx in range(0, 360, 40):
        col = (40, 90, 150) if ((gx // 40 + gy // 40) % 2 == 0) else (200, 210, 220)
        nf[gy:gy+40, gx:gx+40] = col
cv2.rectangle(nf, (30, 140), (330, 210), (70, 160, 90), -1)
cv2.imwrite(str(out / "noFace.png"), nf)

# 7. webpImage.webp & animatedWebp.webp
w1 = Image.new("RGB", (160, 120), (40, 110, 180))
w2 = Image.new("RGB", (160, 120), (180, 90, 40))
w1.save(out / "webpImage.webp", format="WEBP", quality=85)
w1.save(out / "animatedWebp.webp", format="WEBP", save_all=True, append_images=[w2], duration=100, loop=0)

# 8. Optional >32MP image boundary (5700x5700 = 32,490,000 pixels)
if include_over_32mp:
    Image.new("RGB", (5700, 5700), (240, 240, 240)).save(out / "imageOver32Mp.png", format="PNG", compress_level=1)
`;

const AUDIO_WAV_GEN_PY = `
import math, struct, sys, wave
from pathlib import Path

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
sr = 16000
n_sec = 2
total = sr * n_sec

with wave.open(str(out / "speechLike16k.wav"), "wb") as wf:
    wf.setnchannels(1)
    wf.setsampwidth(2)
    wf.setframerate(sr)
    frames = bytearray()
    for i in range(total):
        t = i / sr
        if t < 1.0:
            val = int(3000 * math.sin(2.0 * math.pi * 220.0 * t))
        else:
            val = int(14000 * math.sin(2.0 * math.pi * 880.0 * t))
        frames.extend(struct.pack("<h", max(-32768, min(32767, val))))
    wf.writeframes(bytes(frames))

with wave.open(str(out / "silent16k.wav"), "wb") as wf:
    wf.setnchannels(1)
    wf.setsampwidth(2)
    wf.setframerate(sr)
    wf.writeframes(b"\\x00\\x00" * total)
`;

const VIDEO_FRAMES_GEN_PY = `
import sys
from pathlib import Path
import cv2
import numpy as np

out = Path(sys.argv[1])
cctv_dir = out / "_frames_cctv"
freeze_dir = out / "_frames_freeze"
cctv_dir.mkdir(parents=True, exist_ok=True)
freeze_dir.mkdir(parents=True, exist_ok=True)

# 1. Static CCTV frames (45 frames = 3.0s @ 15fps, static gray texture + top-left burned clock)
rng = np.random.default_rng(42)
bg = rng.integers(95, 115, size=(240, 320, 3), dtype=np.uint8)
cv2.rectangle(bg, (100, 70), (220, 170), (130, 130, 135), -1)
for idx in range(45):
    frame = bg.copy()
    sec = idx // 15
    sub = idx % 15
    cv2.rectangle(frame, (8, 8), (175, 32), (20, 20, 20), -1)
    cv2.putText(frame, f"CAM-01 12:00:0{sec}.{sub:02d}", (12, 25), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (235, 235, 235), 1, cv2.LINE_AA)
    cv2.imwrite(str(cctv_dir / f"f_{idx:04d}.png"), frame)

# 2. Freeze-drop frames (30 frames @ 15fps: 0..9 moving, 10..19 exact duplicate of 9, 20..29 jumped)
def draw_box_frame(pos_x):
    fr = np.full((240, 320, 3), 215, dtype=np.uint8)
    for gx in range(0, 320, 32):
        cv2.line(fr, (gx, 0), (gx, 240), (195, 200, 205), 1)
    cv2.rectangle(fr, (pos_x, 85), (pos_x + 48, 155), (30, 90, 200), -1)
    return fr

frozen = None
for idx in range(30):
    if idx < 10:
        fr = draw_box_frame(20 + idx * 8)
        if idx == 9:
            frozen = fr.copy()
    elif idx < 20:
        fr = frozen.copy()
    else:
        fr = draw_box_frame(180 + (idx - 20) * 8)
    cv2.imwrite(str(freeze_dir / f"f_{idx:04d}.png"), fr)
`;

export async function createImageFixtures(dir, options = {}) {
  const target = path.join(dir, 'images');
  await mkdir(target, { recursive: true });
  const python = resolvePython(options);
  const includeOver32Mp = options.includeOver32Mp ? '1' : '0';
  execFileSync(python, ['-s', '-B', '-c', IMAGE_GEN_PY, target, includeOver32Mp], {
    windowsHide: true,
    stdio: 'pipe',
  });

  const result = {
    referencePng: path.join(target, 'reference.png'),
    questionedPng: path.join(target, 'questioned.png'),
    questionedJpg: path.join(target, 'questioned.jpg'),
    blankPng: path.join(target, 'blank.png'),
    tiny10x10Png: path.join(target, 'tiny10x10.png'),
    aspect13x1Png: path.join(target, 'aspect13x1.png'),
    exifRotatedJpg: path.join(target, 'exifRotated.jpg'),
    rgbaAlphaPng: path.join(target, 'rgbaAlpha.png'),
    facePortraitPng: path.join(target, 'facePortrait.png'),
    noFacePng: path.join(target, 'noFace.png'),
    webpImage: path.join(target, 'webpImage.webp'),
    animatedWebp: path.join(target, 'animatedWebp.webp'),
  };
  if (options.includeOver32Mp) {
    result.imageOver32MpPng = path.join(target, 'imageOver32Mp.png');
  }
  return result;
}

const TEN_PROFILES = [
  { profile: 'OpenAI GPT Image / ChatGPT', slug: '01_gpt_image', softwareValue: 'GPT Image' },
  { profile: 'OpenAI DALL·E', slug: '02_dalle', softwareValue: 'DALL-E 3' },
  { profile: 'Adobe Firefly', slug: '03_firefly', softwareValue: 'Adobe Firefly' },
  { profile: 'Google Gemini Image / Nano Banana', slug: '04_gemini_nano_banana', softwareValue: 'Nano Banana Pro' },
  { profile: 'Google Imagen', slug: '05_imagen', softwareValue: 'Google Imagen' },
  { profile: 'Google Veo', slug: '06_veo', softwareValue: 'Google Veo 3' },
  { profile: 'Microsoft Image Creator', slug: '07_microsoft_image_creator', softwareValue: 'Bing Image Creator' },
  { profile: 'Midjourney', slug: '08_midjourney', softwareValue: 'Midjourney' },
  { profile: 'Stable Diffusion', slug: '09_stable_diffusion', softwareValue: 'SDXL' },
  { profile: 'Black Forest Labs FLUX', slug: '10_flux', softwareValue: 'flux1-dev.safetensors' },
];

export async function createPngChunkFixtures(dir) {
  const target = path.join(dir, 'png-chunks');
  const allTenProfilesDir = path.join(target, 'all-ten-profiles');
  await mkdir(allTenProfilesDir, { recursive: true });

  const a1111Ztxt = path.join(target, 'a1111Ztxt.png');
  await writeFile(
    a1111Ztxt,
    buildPngWithChunks([pngZtxtChunk('parameters', 'draw an Adobe Firefly poster\nSteps: 20, Model: flux1-dev')]),
  );

  const comfyItxt = path.join(target, 'comfyItxt.png');
  await writeFile(
    comfyItxt,
    buildPngWithChunks([
      pngItxtChunk(
        'prompt',
        JSON.stringify({
          '1': {
            inputs: {
              ckpt_name: 'sdxl_base_1.0.safetensors',
              unet_name: 'flux1-schnell.safetensors',
            },
          },
        }),
        true,
      ),
    ]),
  );

  const fireflyText = path.join(target, 'fireflyText.png');
  await writeFile(fireflyText, buildPngWithChunks([pngTextChunk('software', 'Adobe Firefly')]));

  const promptProseOnly = path.join(target, 'promptProseOnly.png');
  await writeFile(
    promptProseOnly,
    buildPngWithChunks([
      pngTextChunk('parameters', 'Midjourney DALL-E 3 Firefly'),
      pngTextChunk('comment', 'GPT Image'),
    ]),
  );

  const malformedZtxt = path.join(target, 'malformedZtxt.png');
  await writeFile(
    malformedZtxt,
    buildPngWithChunks([
      pngZtxtRawChunk('parameters', Buffer.from([0x78, 0x9c, 0xff, 0x00, 0x01])),
      pngTextChunk('software', 'Midjourney'),
    ]),
  );

  const spoofedFilename = path.join(target, 'midjourney_gpt_image_dall_e.png');
  await writeFile(spoofedFilename, buildPngWithChunks([]));

  const allTenProfiles = [];
  for (const item of TEN_PROFILES) {
    const filePath = path.join(allTenProfilesDir, `${item.slug}.png`);
    await writeFile(filePath, buildPngWithChunks([pngTextChunk('software', item.softwareValue)]));
    allTenProfiles.push({
      profile: item.profile,
      filePath,
      softwareValue: item.softwareValue,
    });
  }

  return {
    a1111Ztxt,
    comfyItxt,
    fireflyText,
    promptProseOnly,
    malformedZtxt,
    spoofedFilename,
    allTenProfilesDir,
    allTenProfiles,
  };
}

/**
 * Parse JPEG APP11 ('JP') JUMBF segments into a standalone .c2pa sidecar
 * and a stripped JPEG copy.
 */
function splitJpegApp11(jpegBuffer) {
  assertSoi(jpegBuffer);
  const nonApp11 = [jpegBuffer.subarray(0, 2)];
  const app11Payloads = [];
  let pos = 2;

  while (pos < jpegBuffer.length) {
    if (jpegBuffer[pos] !== 0xff) {
      nonApp11.push(jpegBuffer.subarray(pos));
      break;
    }
    while (pos < jpegBuffer.length && jpegBuffer[pos] === 0xff) pos++;
    if (pos >= jpegBuffer.length) break;
    const marker = jpegBuffer[pos++];

    if (marker === 0xd9) { // EOI
      nonApp11.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if (marker === 0xda) { // SOS - entropy coded data to end
      nonApp11.push(Buffer.from([0xff, 0xda]), jpegBuffer.subarray(pos));
      break;
    }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      nonApp11.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (pos + 2 > jpegBuffer.length) break;
    const segLen = jpegBuffer.readUInt16BE(pos);
    const segStart = pos - 2;
    const segEnd = pos + segLen;
    const seg = jpegBuffer.subarray(segStart, segEnd);

    if (marker === 0xeb && seg.length >= 12 && seg.subarray(4, 6).toString('ascii') === 'JP') {
      const z = seg.readUInt32BE(8);
      const boxSlice = z === 1 ? seg.subarray(12) : seg.subarray(20);
      app11Payloads.push({ z, boxSlice });
    } else {
      nonApp11.push(seg);
    }
    pos = segEnd;
  }

  app11Payloads.sort((a, b) => a.z - b.z);
  return {
    sidecar: Buffer.concat(app11Payloads.map((p) => p.boxSlice)),
    stripped: Buffer.concat(nonApp11),
  };
}

function assertSoi(buf) {
  if (buf.length < 2 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Source C2PA JPEG fixture is not a valid JPEG');
  }
}

export async function createC2paFixtures(dir, options = {}) {
  const target = path.join(dir, 'c2pa');
  await mkdir(target, { recursive: true });
  const sourceJpg = options.sourceC2paJpg || path.join(REPO_ROOT, 'tests', 'fixtures', 'c2pa-ca.jpg');
  const raw = await readFile(sourceJpg);

  const validCopy = path.join(target, 'validCopy.jpg');
  await writeFile(validCopy, raw);

  const tamperedBytes = Buffer.from(raw);
  tamperedBytes[tamperedBytes.length - 100] ^= 1;
  const tamperedCopy = path.join(target, 'tamperedCopy.jpg');
  await writeFile(tamperedCopy, tamperedBytes);

  const { sidecar, stripped } = splitJpegApp11(raw);
  const sidecarValid = path.join(target, 'sidecarValid.c2pa');
  await writeFile(sidecarValid, sidecar);

  const strippedCopy = path.join(target, 'strippedCopy.jpg');
  await writeFile(strippedCopy, stripped);

  const sidecarMalformed = path.join(target, 'sidecarMalformed.c2pa');
  await writeFile(sidecarMalformed, Buffer.from('invalid manifest'));

  const sidecarOversized = path.join(target, 'sidecarOversized.c2pa');
  await writeFile(sidecarOversized, Buffer.alloc(0));
  await truncate(sidecarOversized, 10_000_001);

  return {
    validCopy,
    tamperedCopy,
    strippedCopy,
    sidecarValid,
    sidecarMalformed,
    sidecarOversized,
  };
}

export async function createAudioFixtures(dir, options = {}) {
  const target = path.join(dir, 'audio');
  await mkdir(target, { recursive: true });
  const python = resolvePython(options);
  const ffmpeg = resolveFfmpeg(options);

  execFileSync(python, ['-s', '-B', '-c', AUDIO_WAV_GEN_PY, target], {
    windowsHide: true,
    stdio: 'pipe',
  });

  const toneM4a = path.join(target, 'tone.m4a');
  execFileSync(
    ffmpeg,
    ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=16000', '-c:a', 'aac', '-b:a', '64k', toneM4a],
    { windowsHide: true, stdio: 'pipe' },
  );

  const rawAdtsAac = path.join(target, 'rawAdts.aac');
  execFileSync(
    ffmpeg,
    ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=16000', '-c:a', 'aac', '-b:a', '64k', rawAdtsAac],
    { windowsHide: true, stdio: 'pipe' },
  );

  return {
    speechLike16kWav: path.join(target, 'speechLike16k.wav'),
    silent16kWav: path.join(target, 'silent16k.wav'),
    toneM4a,
    rawAdtsAac,
  };
}

export async function createVideoFixtures(dir, options = {}) {
  const target = path.join(dir, 'video');
  await mkdir(target, { recursive: true });
  const python = resolvePython(options);
  const ffmpeg = resolveFfmpeg(options);

  // Ensure facePortrait.png and noFace.png exist (use passed imagePaths or generate)
  let faceImg = options.facePortraitPng;
  let noFaceImg = options.noFacePng;
  if (!faceImg || !noFaceImg || !existsSync(faceImg) || !existsSync(noFaceImg)) {
    const imgs = await createImageFixtures(dir, options);
    faceImg = imgs.facePortraitPng;
    noFaceImg = imgs.noFacePng;
  }

  execFileSync(python, ['-s', '-B', '-c', VIDEO_FRAMES_GEN_PY, target], {
    windowsHide: true,
    stdio: 'pipe',
  });

  const runFfmpeg = (args) => execFileSync(ffmpeg, ['-y', ...args], { windowsHide: true, stdio: 'pipe' });

  const cfrMp4 = path.join(target, 'cfr.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=16000',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    cfrMp4,
  ]);

  const vfrMp4 = path.join(target, 'vfr.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=10',
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=30',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]',
    '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    vfrMp4,
  ]);

  const offsetPtsMp4 = path.join(target, 'offsetPts.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=320x240:rate=20',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=16000',
    '-vf', 'setpts=PTS+0.5/TB',
    '-af', 'adelay=200|200,asetpts=PTS+0.25/TB',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-copyts', '-start_at_zero',
    offsetPtsMp4,
  ]);
  // Verify offsetPtsMp4 has non-zero start_pts; fallback using -output_ts_offset if container resets start_pts
  const ffprobe = resolveFfprobe(options);
  try {
    const probeJson = JSON.parse(execFileSync(ffprobe, [
      '-v', 'quiet', '-print_format', 'json', '-show_streams', offsetPtsMp4,
    ], { windowsHide: true, encoding: 'utf8' }));
    const hasOffset = (probeJson.streams || []).some((s) => Number(s.start_pts || 0) > 0);
    if (!hasOffset) {
      runFfmpeg([
        '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=320x240:rate=20',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=16000',
        '-output_ts_offset', '0.5',
        '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k',
        offsetPtsMp4,
      ]);
    }
  } catch {}

  const delayedAudioMp4 = path.join(target, 'delayedAudio.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=16000',
    '-af', 'adelay=300|300',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    delayedAudioMp4,
  ]);

  const staticCctvMp4 = path.join(target, 'staticCctv.mp4');
  runFfmpeg([
    '-framerate', '15',
    '-i', path.join(target, '_frames_cctv', 'f_%04d.png'),
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    staticCctvMp4,
  ]);

  const sceneCutMp4 = path.join(target, 'sceneCut.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=#142850:s=320x240:r=15:d=1',
    '-f', 'lavfi', '-i', 'smptebars=s=320x240:r=15:d=1',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    sceneCutMp4,
  ]);

  const freezeDropMp4 = path.join(target, 'freezeDrop.mp4');
  runFfmpeg([
    '-framerate', '15',
    '-i', path.join(target, '_frames_freeze', 'f_%04d.png'),
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    freezeDropMp4,
  ]);

  const faceMp4 = path.join(target, 'face.mp4');
  runFfmpeg([
    '-loop', '1', '-i', faceImg,
    '-t', '1.5', '-r', '15',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    faceMp4,
  ]);

  const noFaceMp4 = path.join(target, 'noFace.mp4');
  runFfmpeg([
    '-loop', '1', '-i', noFaceImg,
    '-t', '1.5', '-r', '15',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    noFaceMp4,
  ]);

  const silentMp4 = path.join(target, 'silent.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=320x240:rate=15',
    '-an', '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p',
    silentMp4,
  ]);

  const corruptMp4 = path.join(target, 'corrupt.mp4');
  await writeFile(corruptMp4, Buffer.from('not a real video container'));

  return {
    cfrMp4,
    vfrMp4,
    offsetPtsMp4,
    delayedAudioMp4,
    staticCctvMp4,
    sceneCutMp4,
    freezeDropMp4,
    faceMp4,
    noFaceMp4,
    silentMp4,
    corruptMp4,
  };
}

export async function createDocumentFixtures(dir) {
  const target = path.join(dir, 'docs');
  await mkdir(target, { recursive: true });

  const valid1EofPdf = path.join(target, 'valid1Eof.pdf');
  const pdf1 = [
    '%PDF-1.4',
    '1 0 obj',
    '<< /Type /Catalog >>',
    'endobj',
    '2 0 obj',
    '<< /Type /Page >>',
    'endobj',
    '/Producer (KalDrishtiFixture)',
    '/Creator (FixtureWriter)',
    '%%EOF',
    '',
  ].join('\n');
  await writeFile(valid1EofPdf, pdf1, 'utf8');

  const valid2EofPdf = path.join(target, 'valid2Eof.pdf');
  await writeFile(valid2EofPdf, pdf1 + '3 0 obj\n<< >>\nendobj\n%%EOF\n', 'utf8');

  const withJsPdf = path.join(target, 'withJs.pdf');
  await writeFile(
    withJsPdf,
    [
      '%PDF-1.4',
      '1 0 obj',
      '<< /Type /Catalog /Names << /JavaScript (app.alert(1)) >> >>',
      'endobj',
      '2 0 obj',
      '<< /Type /Page >>',
      'endobj',
      '/Producer (KalDrishtiFixture)',
      '%%EOF',
      '',
    ].join('\n'),
    'utf8',
  );

  const makeDocxEntries = (bodyXml) => [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    },
    {
      name: 'docProps/core.xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>KalDrishti Fixture</dc:creator></cp:coreProperties>',
    },
    {
      name: 'word/document.xml',
      data: bodyXml,
    },
  ];

  const validDocx = path.join(target, 'valid.docx');
  await writeFile(
    validDocx,
    buildStoredZip(
      makeDocxEntries('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>KalDrishti clean document fixture.</w:t></w:r></w:p></w:body></w:document>'),
    ),
  );

  const trackedRevDocx = path.join(target, 'trackedRev.docx');
  await writeFile(
    trackedRevDocx,
    buildStoredZip(
      makeDocxEntries('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:ins w:id="1" w:author="Reviewer"><w:r><w:t>Inserted</w:t></w:r></w:ins><w:del w:id="2" w:author="Reviewer"><w:r><w:delText>Removed</w:delText></w:r></w:del></w:p></w:body></w:document>'),
    ),
  );

  const corruptDocx = path.join(target, 'corrupt.docx');
  await writeFile(corruptDocx, Buffer.from('PK\x03\x04corrupt-zip-payload'));

  const corruptPdf = path.join(target, 'corrupt.pdf');
  await writeFile(corruptPdf, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x00, 0xff, 0xfe, 0xfd]));

  return {
    valid1EofPdf,
    valid2EofPdf,
    withJsPdf,
    validDocx,
    trackedRevDocx,
    corruptDocx,
    corruptPdf,
  };
}

export async function createEdgeCaseFixtures(dir, options = {}) {
  const target = path.join(dir, 'edge-cases');
  await mkdir(target, { recursive: true });

  const images = options.images || await createImageFixtures(dir, { ...options, includeOver32Mp: true });
  let cfrMp4 = options.cfrMp4;
  if (!cfrMp4 || !existsSync(cfrMp4)) {
    const ffmpeg = resolveFfmpeg(options);
    cfrMp4 = path.join(target, '_tmp_cfr.mp4');
    execFileSync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=duration=0.5:size=160x120:rate=15',
      '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', cfrMp4,
    ], { windowsHide: true, stdio: 'pipe' });
  }

  const pngAsJpg = path.join(target, 'pngAsJpg.jpg');
  await copyFile(images.questionedPng, pngAsJpg);

  const mp4AsPng = path.join(target, 'mp4AsPng.png');
  await copyFile(cfrMp4, mp4AsPng);

  const textAsMp4 = path.join(target, 'textAsMp4.mp4');
  await writeFile(textAsMp4, 'plain text masquerading as mp4', 'utf8');

  const zeroBytePng = path.join(target, 'zeroByte.png');
  await writeFile(zeroBytePng, Buffer.alloc(0));

  const imageOver60MbPng = path.join(target, 'imageOver60Mb.png');
  await writeFile(imageOver60MbPng, Buffer.alloc(0));
  await truncate(imageOver60MbPng, 60 * 1024 * 1024 + 1);

  const fileOver250MbBin = path.join(target, 'fileOver250Mb.mp4');
  await writeFile(fileOver250MbBin, Buffer.alloc(0));
  await truncate(fileOver250MbBin, 250 * 1024 * 1024 + 1);

  let imageOver32MpPng = images.imageOver32MpPng;
  if (!imageOver32MpPng || !existsSync(imageOver32MpPng)) {
    const python = resolvePython(options);
    imageOver32MpPng = path.join(target, 'imageOver32Mp.png');
    execFileSync(
      python,
      ['-s', '-B', '-c', 'from PIL import Image; import sys; Image.new("RGB",(5700,5700),(240,240,240)).save(sys.argv[1], format="PNG", compress_level=1)', imageOver32MpPng],
      { windowsHide: true, stdio: 'pipe' },
    );
  }

  return {
    pngAsJpg,
    mp4AsPng,
    textAsMp4,
    zeroBytePng,
    imageOver60MbPng,
    fileOver250MbBin,
    imageOver32MpPng,
  };
}

function listFilesSorted(dirPath) {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(dirPath, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Read-only external dataset resolver (custom_dataset, video diagnostic, video blind).
 */
export function resolveExternalDatasets() {
  const customRoot = 'D:\\KalDrishti\\custom_dataset\\kaldrishti';
  const aiDir = path.join(customRoot, 'ai-genrated');
  const realDir = path.join(customRoot, 'original-image');
  const aiFiles = listFilesSorted(aiDir);
  const realFiles = listFilesSorted(realDir);
  const customDataset = {
    available: existsSync(customRoot) && aiFiles.length > 0 && realFiles.length > 0,
    root: customRoot,
    aiFiles,
    realFiles,
    allFiles: [...aiFiles, ...realFiles],
  };

  const diagRoot = 'D:\\KalDrishti\\video_testing_and_scoring\\data\\diagnostic';
  const diagManifestPath = 'D:\\KalDrishti\\video_testing_and_scoring\\configs\\diagnostic_manifest.json';
  let variants = [];
  if (existsSync(diagManifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(diagManifestPath, 'utf8'));
      const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.variants) ? parsed.variants : (Array.isArray(parsed.clips) ? parsed.clips : Object.values(parsed)));
      variants = rawList.map((entry) => {
        if (entry && typeof entry === 'object') {
          const rel = entry.path || entry.file || entry.filename || entry.video_path || '';
          const candidate = rel ? (path.isAbsolute(rel) ? rel : path.join(diagRoot, path.basename(rel))) : '';
          return { ...entry, resolvedPath: candidate };
        }
        return entry;
      });
    } catch {
      variants = [];
    }
  }
  if (!variants.length && existsSync(diagRoot)) {
    variants = listFilesSorted(diagRoot).map((filePath) => ({ id: path.parse(filePath).name, resolvedPath: filePath }));
  }
  const videoDiagnostic = {
    available: existsSync(diagRoot) && variants.length > 0,
    root: diagRoot,
    manifestPath: diagManifestPath,
    variants,
  };

  const blindRoot = 'D:\\KalDrishti\\video_testing_and_scoring\\data\\blind';
  const clips = listFilesSorted(blindRoot);
  const fastNames = ['CLIP_001.mp4', 'CLIP_002.mp4', 'CLIP_003.mp4', 'CLIP_007.mp4'];
  const fastSubset = fastNames
    .map((name) => path.join(blindRoot, name))
    .filter((filePath) => existsSync(filePath));
  const videoBlind = {
    available: existsSync(blindRoot) && clips.length > 0,
    root: blindRoot,
    clips,
    fastSubset,
  };

  return {
    customDataset,
    videoDiagnostic,
    videoBlind,
  };
}

/**
 * Create the complete deterministic E2E fixture set inside tempDir.
 */
export async function createFixtureSet(tempDir, options = {}) {
  await mkdir(tempDir, { recursive: true });
  const includeVideo = options.includeVideo !== false;
  const includeAudio = options.includeAudio !== false;
  const includeDocs = options.includeDocs !== false;
  const includeBoundaries = options.includeBoundaries !== false;

  const images = await createImageFixtures(tempDir, {
    ...options,
    includeOver32Mp: includeBoundaries,
  });
  const pngChunks = await createPngChunkFixtures(tempDir);
  const c2pa = await createC2paFixtures(tempDir, options);
  const audio = includeAudio ? await createAudioFixtures(tempDir, options) : null;
  const video = includeVideo
    ? await createVideoFixtures(tempDir, {
      ...options,
      facePortraitPng: images.facePortraitPng,
      noFacePng: images.noFacePng,
    })
    : null;
  const docs = includeDocs ? await createDocumentFixtures(tempDir) : null;
  const edgeCases = includeBoundaries
    ? await createEdgeCaseFixtures(tempDir, {
      ...options,
      images,
      cfrMp4: video?.cfrMp4,
    })
    : null;

  return {
    root: tempDir,
    images,
    pngChunks,
    c2pa,
    audio,
    video,
    docs,
    edgeCases,
    external: resolveExternalDatasets(),
  };
}
