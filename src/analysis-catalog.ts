import type { Check, MediaKind, Observation, PlanRow, ProfileStatus, ScreeningBlend, Task } from './contracts.js';

export const models = {
  screen: { name: 'Smaug', scope: 'Whole-image synthesis', method: 'Three 528 px crops and mean logit', source: 'https://huggingface.co/abacusai/Smaug-AI-Image-Detector' },
  swin: { name: 'Haywood Sloan SwinV2', scope: 'Whole-image synthesis', method: '256 px classifier with hierarchical image patches', source: 'https://huggingface.co/haywoodsloan/ai-image-detector-deploy' },
  detectra: { name: 'Detectra', scope: 'Whole-image synthesis', method: 'ViT inference on a 384 px center crop', source: 'https://huggingface.co/TensorFold/detectra-v1' },
  commfor: { name: 'Community Forensics', scope: 'Whole-image synthesis', method: 'ViT inference on a 384 px center crop', source: 'https://huggingface.co/OwensLab/commfor-model-384' },
  dima: { name: 'dima806 ViT', scope: 'Whole-image synthesis', method: '224 px image classifier', source: 'https://huggingface.co/dima806/ai_vs_real_image_detection' },
  generative: { name: 'DinoLizer', scope: 'Generative edit regions', method: 'Diffusion-like patch response map', source: 'https://github.com/anonyme610/dinolizer' },
  tamper: { name: 'TruFor', scope: 'Local manipulation', method: 'RGB, noise fingerprint and confidence maps', source: 'https://github.com/grip-unina/TruFor' },
  mvss: { name: 'MVSS-Net CASIA', scope: 'Local manipulation', method: 'Edge and noise features with a localization map', source: 'https://github.com/dong03/MVSS-Net' },
  sbi: { name: 'Self-Blended Images (SBI)', scope: 'Face manipulation', method: 'EfficientNet-B4 on the same YuNet face proposals as DFD-HR', source: 'https://github.com/mapooon/SelfBlendedImages' },
  faces: { name: 'DFD-HR', scope: 'Face manipulation', method: 'Still-image scoring of detected YuNet face proposals' },
} satisfies Partial<Record<Check, { name: string; scope: string; method: string; source?: string }>>;

export const techniques = {
  inspect: { name: 'SHA-256 and image inspection', scope: 'File integrity', method: 'Rehash preserved bytes and decode the image' },
  credentials: { name: 'C2PA Content Credentials', scope: 'Signed provenance', method: 'Validate available manifests with the offline trust policy' },
  compare: { name: 'SIFT reference alignment', scope: 'Reference comparison', method: 'Register the selected reference and measure visible differences' },
  physical: { name: 'Residual, FFT and JPEG diagnostics', scope: 'Physical diagnostics', method: 'Inspect local variation, spectral structure and recompression differences' },
  synthesis: { name: 'Phase B synthesis blends', scope: 'Combined synthesis', method: 'W4 weighted blend and, in Forensic Analysis, W1 cross-check' },
  ...models,
} satisfies Record<Check, { name: string; scope: string; method: string }>;

export const quickChecks: Check[] = ['inspect', 'credentials', 'screen', 'swin', 'synthesis'];
export const forensicChecks: Check[] = [...quickChecks.slice(0, -1), 'detectra', 'commfor', 'dima', 'synthesis', 'generative', 'tamper', 'mvss', 'faces', 'sbi', 'physical', 'compare'];

export function combineSynthesis(tasks: Task[], forensic: boolean): Observation & { state: 'completed' | 'inconclusive' } {
  const definitions = [
    { id: 'W4', label: 'Smaug + SwinV2', weights: { screen: 0.7, swin: 0.3 } },
    ...(forensic ? [{ id: 'W1', label: 'Forensic / semantic cross-check', weights: { swin: 1 / 6, detectra: 1 / 6, commfor: 1 / 6, dima: 0.5 } }] : []),
  ];
  const blends: ScreeningBlend[] = definitions.map(({ id, label, weights }) => {
    const inputs = Object.entries(weights).map(([check, weight]) => {
      const task = tasks.find(t => t.check === check);
      return { check: check as Check, taskId: task?.id, state: task?.state, weight,
        score: task?.state === 'completed' && Number.isFinite(task.observation?.score) ? task.observation?.score : undefined };
    });
    const score = inputs.every(input => input.score != null) ? inputs.reduce((sum, input) => sum + input.score! * input.weight, 0) : undefined;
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
  const regions = dfd.length ? dfd : sbi;
  return regions.map(region => {
    const sameRegion = (face: typeof region) => face.id === region.id && face.box.every((value, i) => value === region.box[i]);
    return { ...region, dfd: dfd.find(sameRegion)?.score, sbi: sbi.find(sameRegion)?.score };
  });
}

const UNIVERSAL_CHECKS = new Set<Check>(['inspect', 'credentials', 'physical']);
const VISUAL_MODEL_CHECKS = new Set<Check>(['screen', 'swin', 'detectra', 'commfor', 'dima', 'generative', 'tamper', 'mvss', 'faces', 'sbi']);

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
    if (evidenceKind !== 'image' || referenceKind !== 'image') {
      return {
        readiness: 'inapplicable',
        status: 'inapplicable',
        reason: `2D SIFT reference alignment supports still image-to-image pairs (${evidenceKind} vs ${referenceKind || 'unknown'} is not supported here).`,
      };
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
