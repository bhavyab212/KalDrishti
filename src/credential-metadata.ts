import { open } from 'node:fs/promises';
import ExifReader from 'exifreader';
import { credentialText, record, safeManifestUrl } from './credential-attribution.js';

const metadataReadLimit = 2 * 1024 * 1024;

function values(value: unknown) {
  const tag = record(value);
  const description = credentialText(tag.description);
  return description ? [description] : (Array.isArray(tag.value) ? tag.value : [tag.value])
    .map(item => credentialText(record(item).value ?? item)).filter(Boolean).slice(0, 16);
}

export async function readUnsignedMetadata(assetPath: string, mimeType: string) {
  const authors = new Set<string>();
  const software = new Set<string>();
  const sourceTypes = new Set<string>();
  let remoteManifestUrl: string | undefined;
  if (!mimeType.startsWith('image/')) return { authors: [], software: [], sourceTypes: [], remoteManifestUrl };
  try {
    const file = await open(assetPath, 'r');
    let bytes: Buffer;
    try {
      bytes = Buffer.alloc(Math.min((await file.stat()).size, metadataReadLimit));
      const { bytesRead } = await file.read(bytes);
      bytes = bytes.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
    const groups = ExifReader.load(bytes, { expanded: true });
    for (const group of [groups.exif, groups.iptc, groups.xmp]) {
      for (const [tag, value] of Object.entries(record(group))) {
        const key = tag.toLowerCase().split(':').at(-1);
        if (['artist', 'creator', 'author', 'by-line'].includes(key || '')) values(value).forEach(v => authors.add(v));
        if (['software', 'creatortool', 'generator', 'model'].includes(key || '') && !(/(^|:)model$/i.test(tag) && group === groups.exif)) {
          values(value).forEach(v => software.add(v));
        }
        if (key === 'digitalsourcetype') values(value).forEach(v => sourceTypes.add(v));
        if (key === 'provenance' && group === groups.xmp) remoteManifestUrl ||= values(value).map(safeManifestUrl).find(Boolean);
      }
    }
  } catch { /* Optional unsigned metadata must never interrupt credential verification. */ }
  return { authors: [...authors].slice(0, 16), software: [...software].slice(0, 16),
    sourceTypes: [...sourceTypes].slice(0, 16), remoteManifestUrl };
}

