import type { AudioCheck, Check, MediaKind, Observation, PlanRow, ProfileStatus, ScreeningBlend, Task } from './contracts.js';

export const audioModels = {
  audioSpeech: { name: 'Pella v2', scope: 'Synthetic or voice-converted speech', method: 'Center crop in Quick Analysis or mean of up to eight Silero VAD-selected windows in Forensic Analysis' },
  audioPartial: { name: 'PartialSpoof A3', scope: 'Partial speech replacement leads', method: 'Speech-gated multi-resolution response with hysteresis and candidate timestamp spans' },
  audioEdits: { name: 'A4 edit diagnostics', scope: 'Recording discontinuity leads', method: 'Spectral transitions, silence, channel coherence and repeated-segment cues' },
  audioMusic: { name: 'Spectral Fakeprint', scope: 'Synthetic music screening', method: 'Spectral residual features with a logistic classifier' },
  audioSinging: { name: 'CtrSVDD LFCC (Research)', scope: 'Synthetic singing screening', method: 'Four-second LFCC vocal classifier with benchmarked score orientation' },
  audioSound: { name: 'EnvSDD ATA', scope: 'Synthetic environmental sound screening', method: 'BEATs-AASIST classifier on the opening four-second excerpt' },
} satisfies Record<AudioCheck, { name: string; scope: string; method: string }>;

export const isAudioCheck = (check: Check): check is AudioCheck => Object.hasOwn(audioModels, check);

export const models = {
  ...audioModels,
  screen: { name: 'Smaug', scope: 'Whole-image synthesis', method: 'Three 528 px crops and mean logit', source: 'https://huggingface.co/abacusai/Smaug-AI-Image-Detector' },
  swin: { name: 'Haywood Sloan SwinV2', scope: 'Whole-image synthesis', method: '256 px classifier with hierarchical image patches', source: 'https://huggingface.co/haywoodsloan/ai-image-detector-deploy' },
  openfake: { name: 'OpenFake SwinV2', scope: 'Whole-image synthesis', method: '256 px SwinV2 classifier with the benchmark checkpoint' },
  spai: { name: 'SPAI', scope: 'Whole-image synthesis', method: 'Spectral restoration and patch attention over the image' },
  detectra: { name: 'Detectra', scope: 'Whole-image synthesis', method: 'ViT inference on a 384 px center crop', source: 'https://huggingface.co/TensorFold/detectra-v1' },
  commfor: { name: 'Community Forensics', scope: 'Whole-image synthesis', method: 'ViT inference on a 384 px center crop', source: 'https://huggingface.co/OwensLab/commfor-model-384' },
  dima: { name: 'dima806 ViT', scope: 'Whole-image synthesis', method: '224 px image classifier', source: 'https://huggingface.co/dima806/ai_vs_real_image_detection' },
  generative: { name: 'DinoLizer', scope: 'Generative edit regions', method: 'Diffusion-channel response on the image grid, using overlapping windows for current Forensic runs', source: 'https://github.com/anonyme610/dinolizer' },
  tamper: { name: 'TruFor', scope: 'Local manipulation', method: 'RGB, noise fingerprint and confidence maps', source: 'https://github.com/grip-unina/TruFor' },
  mvss: { name: 'MVSS-Net CASIA', scope: 'Local manipulation', method: 'Edge and noise features with a localization map', source: 'https://github.com/dong03/MVSS-Net' },
  sbi: { name: 'Self-Blended Images (SBI)', scope: 'Face manipulation', method: 'EfficientNet-B4 on the same YuNet face proposals as DFD-HR', source: 'https://github.com/mapooon/SelfBlendedImages' },
  gend: { name: 'GenD', scope: 'Face manipulation', method: 'CLIP ViT-L/14 and a normalized classifier on proposed face crops' },
  faces: { name: 'DFD-HR', scope: 'Face manipulation', method: 'Still-image scoring of detected YuNet face proposals' },
  mars: { name: 'MARS (R01)', scope: 'Native video synthesis', method: '64-frame multi-stream residual + semantic native video network', source: 'https://github.com/VectorInstitute/mars' },
  ftcn: { name: 'FTCN (R04b)', scope: 'Video facial manipulation', method: '32-frame 3D temporal convolution over tracked YuNet face crops', source: 'https://github.com/yinglinzheng/FTCN' },
  syncnet: { name: 'SyncNet (R12)', scope: 'AV speech sync lead', method: 'Confidence-gated (>= 1.5) face mouth vs 16 kHz MFCC lag correlation', source: 'https://github.com/joonson/syncnet_python' },
} satisfies Partial<Record<Check, { name: string; scope: string; method: string; source?: string }>>;

export const techniques = {
  scene: { name: 'Local scene review', scope: 'Scene and caption plausibility', method: 'Structured observations with Qwen3-VL 4B' },
  inspect: { name: 'SHA-256 and media inspection', scope: 'File integrity', method: 'Rehash preserved bytes and decode media stream metadata / PTS' },
  credentials: { name: 'C2PA Content Credentials', scope: 'Signed provenance', method: 'Validate available manifests with the offline trust policy' },
  compare: { name: 'Reference alignment comparison', scope: 'Reference comparison', method: 'Register the selected reference (SIFT / temporal PTS overlap) and measure differences' },
  physical: { name: 'Physical & continuity diagnostics', scope: 'Physical & temporal leads', method: 'Inspect residuals, optical flow, A5 freeze/splice leads, or audio/document structure' },
  synthesis: { name: 'Whole-image generation assessment', scope: 'Whole-image synthesis', method: 'Saved ensemble recipe and operating cutoff for this run' },
  aasist: { name: 'AASIST synthetic speech (Held)', scope: 'Synthetic speech', method: 'Held pending codec-matched AAC domain-shift calibration' },
  ...models,
} satisfies Record<Check, { name: string; scope: string; method: string }>;

export const quickChecks: Check[] = ['inspect', 'credentials', 'screen', 'swin', 'synthesis'];
export const forensicChecks: Check[] = [...quickChecks.slice(0, -1), 'detectra', 'commfor', 'dima', 'synthesis', 'generative', 'tamper', 'mvss', 'faces', 'sbi', 'mars', 'ftcn', 'syncnet', 'aasist', 'physical', 'compare'];

export function checksForMedia(kind: MediaKind, mode: 'quick' | 'case'): Check[] {
  if (kind === 'audio') {
    return mode === 'quick' ? ['inspect', 'credentials', 'audioSpeech']
      : ['inspect', 'credentials', 'audioSpeech', 'audioPartial', 'audioEdits', 'audioMusic', 'audioSinging', 'audioSound', 'physical', 'compare'];
  }
  if (kind === 'video' && mode === 'case') return [...forensicChecks, 'audioSpeech'];
  return mode === 'quick' ? quickChecks : forensicChecks;
}

export function synthesisFlagged(task: Task | undefined): boolean {
  if (task?.state !== 'completed' || !Number.isFinite(task.observation?.score)) return false;
  const cutoff = task.observation?.metadata?.cutoff;
  return task.observation!.score! >= (typeof cutoff === 'number' && Number.isFinite(cutoff) ? cutoff : 0.5);
}

export function combineSynthesis(tasks: Task[], forensic: boolean): Observation & { state: 'completed' | 'inconclusive' } {
  const definitions = [
    { id: 'W4', label: 'Smaug + SwinV2', weights: { screen: 0.7, swin: 0.3 } },
    ...(forensic ? [{ id: 'W1', label: 'Four-model synthesis cross-check', weights: { swin: 1 / 6, detectra: 1 / 6, commfor: 1 / 6, dima: 0.5 } }] : []),
  ];
  const blends: ScreeningBlend[] = definitions.map(({ id, label, weights }) => {
    const inputs = Object.entries(weights).map(([check, weight]) => {
      const task = tasks.find(t => t.check === check);
      return { check: check as Check, taskId: task?.id, state: task?.state, weight,
        score: task?.state === 'completed' && Number.isFinite(task.observation?.score) ? task.observation?.score : undefined };
    });
    const score = inputs.every(input => input.score != null) ? inputs.reduce((sum, input) => sum + input.score! * (input.weight ?? 0), 0) : undefined;
    return { id, label, score, inputs };
  });
  const primary = blends[0].score;
  const secondary = blends[1]?.score;
  const scores = blends[0].inputs.map(input => input.score);
  const disagreement = scores[0] != null && scores[1] != null && (scores[0] >= 0.5) !== (scores[1] >= 0.5);
  const crossCheckDisagrees = primary != null && secondary != null && (primary >= 0.5) !== (secondary >= 0.5);
  const summary = primary == null ? 'Synthesis assessment unavailable. W4 requires completed Smaug and SwinV2 scores.'
    : disagreement || crossCheckDisagrees ? 'Synthesis checks disagree. Review the model outputs.'
    : primary >= 0.5 ? 'The tested models flagged a whole-image synthesis signal.'
    : 'The tested models did not flag whole-image synthesis at the screening cutoff.';
  const detail = 'W4 uses 70% Smaug and 30% SwinV2. ' +
    (forensic ? 'W1 averages SwinV2, Detectra and Community Forensics, then blends that mean equally with dima806 ViT. ' : '') +
    'The screening cutoff is 0.50. A blend requires every named input. The score is uncalibrated.';
  return { state: primary == null || disagreement || crossCheckDisagrees ? 'inconclusive' : 'completed', summary, detail,
    score: primary, semantics: 'W4 screening score on a 0–1 scale', coverage: 'Whole-image synthesis only. Local edits and face manipulation require their own checks.',
    blends, metadata: { profile: forensic ? 'Phase B W4 / W1' : 'Phase B W4', policy: 'synthesis-blends-v1', cutoff: 0.5, disagreement, crossCheckDisagrees, w1Available: secondary != null } };
}

export function comparedFaces(tasks: Task[]) {
  const dfd = tasks.find(task => task.check === 'faces')?.observation?.faces || [];
  const sbi = tasks.find(task => task.check === 'sbi')?.observation?.faces || [];
  const gend = tasks.find(task => task.check === 'gend')?.observation?.faces || [];
  const regions = dfd.length ? dfd : sbi.length ? sbi : gend;
  return regions.map(region => {
    const sameRegion = (face: typeof region) => face.id === region.id && face.box.every((value, i) => value === region.box[i]);
    return { ...region, dfd: dfd.find(sameRegion)?.score, sbi: sbi.find(sameRegion)?.score, gend: gend.find(sameRegion)?.score };
  });
}

const UNIVERSAL_CHECKS = new Set<Check>(['inspect', 'credentials', 'physical', 'scene']);
const VISUAL_MODEL_CHECKS = new Set<Check>(['screen', 'swin', 'openfake', 'spai', 'detectra', 'commfor', 'dima', 'generative', 'tamper', 'mvss', 'faces', 'sbi', 'gend']);
const VIDEO_ONLY_CHECKS = new Set<Check>(['mars', 'ftcn', 'syncnet']);

export function evaluateCheckCompatibility(
  check: Check,
  evidenceKind: MediaKind,
  referenceKind: MediaKind | undefined,
  hasReference: boolean,
  selfReference: boolean,
  profiles: ProfileStatus[],
): { readiness: PlanRow['readiness']; status: NonNullable<PlanRow['status']>; reason?: string } {
  if (UNIVERSAL_CHECKS.has(check)) {
    return { readiness: 'ready', status: 'ready' };
  }
  if (check === 'compare') {
    if (!hasReference) {
      return { readiness: 'inapplicable', status: 'inapplicable', reason: 'No reference selected.' };
    }
    if (selfReference) {
      return { readiness: 'inapplicable', status: 'inapplicable', reason: 'Select a separate reference item.' };
    }
    if (evidenceKind === 'audio' && referenceKind === 'audio') {
      const profile = profiles.find(p => p.check === 'audioEdits');
      return profile?.available ? { readiness: 'ready', status: 'ready' }
        : { readiness: 'unavailable', status: 'unavailable', reason: profile?.reason || 'Audio reference runtime is unavailable.' };
    }
    const visualPair = (evidenceKind === 'image' && referenceKind === 'image')
      || (evidenceKind === 'video' && (referenceKind === 'video' || referenceKind === 'image'));
    if (!visualPair) {
      return {
        readiness: 'inapplicable',
        status: 'inapplicable',
        reason: `Reference alignment supports image, video, or audio-to-audio pairs (${evidenceKind} vs ${referenceKind || 'unknown'} is not supported).`,
      };
    }
    return { readiness: 'ready', status: 'ready' };
  }
  if (isAudioCheck(check)) {
    if (evidenceKind !== 'audio' && !(evidenceKind === 'video' && check === 'audioSpeech')) {
      return { readiness: 'inapplicable', status: 'inapplicable', reason: 'Requires compatible audio evidence.' };
    }
    const profile = profiles.find(p => p.check === check);
    return profile?.available ? { readiness: 'ready', status: 'ready' }
      : { readiness: 'unavailable', status: 'unavailable', reason: profile?.reason || 'Audio profile is unavailable.' };
  }
  if (check === 'aasist') {
    if (evidenceKind !== 'video' && evidenceKind !== 'audio') {
      return { readiness: 'inapplicable', status: 'inapplicable', reason: 'Speech authenticity applies only to audio or video streams.' };
    }
    return {
      readiness: 'unavailable',
      status: 'unavailable',
      reason: 'Held pending codec-matched AAC domain-shift calibration (automatic synthetic-speech verdicts disabled).',
    };
  }
  if (VIDEO_ONLY_CHECKS.has(check)) {
    if (evidenceKind !== 'video') {
      return { readiness: 'inapplicable', status: 'inapplicable', reason: 'Native video adapter applies to video evidence only.' };
    }
    const profile = profiles.find(p => p.check === check);
    if (!profile?.available) {
      return { readiness: 'unavailable', status: 'unavailable', reason: profile?.reason || 'Video model profile is unavailable.' };
    }
    return { readiness: 'ready', status: 'ready' };
  }
  if (evidenceKind === 'audio' || evidenceKind === 'document') {
    return {
      readiness: 'inapplicable',
      status: 'inapplicable',
      reason: `Applies to visual media (${evidenceKind} uses integrity, provenance & structural checks).`,
    };
  }
  if (check === 'synthesis') {
    const screenProfile = profiles.find(p => p.check === 'screen');
    const swinProfile = profiles.find(p => p.check === 'swin');
    if (!screenProfile?.available || !swinProfile?.available) {
      const missing: string[] = [];
      if (!screenProfile?.available) missing.push('Smaug (screen)');
      if (!swinProfile?.available) missing.push('SwinV2 (swin)');
      return {
        readiness: 'unavailable',
        status: 'unavailable',
        reason: `Requires available ${missing.join(' and ')} model profile${missing.length > 1 ? 's' : ''}.`,
      };
    }
    return { readiness: 'ready', status: 'ready' };
  }
  if (VISUAL_MODEL_CHECKS.has(check)) {
    const profile = profiles.find(p => p.check === check);
    if (!profile?.available) {
      return {
        readiness: 'unavailable',
        status: 'unavailable',
        reason: profile?.reason || 'Model profile is unavailable.',
      };
    }
    return { readiness: 'ready', status: 'ready' };
  }
  return { readiness: 'ready', status: 'ready' };
}
