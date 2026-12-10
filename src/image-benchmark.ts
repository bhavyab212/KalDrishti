import quickRecipe from './image-benchmark-quick.json';
import forensicRecipe from './image-benchmark-forensic.json';
import type { Check, Observation, ScreeningBlend, Task } from './contracts.js';

const benchmarkModels: Record<string, { check: Check; label: string; file: string; digest: string }> = {
  smaug_1crop: { check: 'screen', label: 'Smaug center crop', file: 'model.safetensors', digest: 'c5ae3fac7470126f25d2dca2386d8728f7c828fae53e8ac9eb006937821ea006' },
  smaug_3crop: { check: 'screen', label: 'Smaug three-crop mean logit', file: 'model.safetensors', digest: 'c5ae3fac7470126f25d2dca2386d8728f7c828fae53e8ac9eb006937821ea006' },
  detectra_v1: { check: 'detectra', label: 'Detectra 384 px center crop', file: 'model.safetensors', digest: '6ba0d02023ec9272f60c2ab61a53dae8dba815c38f809b11b86bf3aa15acdfab' },
  commfor_384: { check: 'commfor', label: 'Community Forensics 384 px center crop', file: 'model.safetensors', digest: 'b89f36275f3bf5e2b040eee36597a8f19db051bff9a473a9cf7b2466284fb387' },
  openfake_swinv2: { check: 'openfake', label: 'OpenFake SwinV2', file: 'model.safetensors', digest: '69e90d17644cfd2599af271900168562cec8f102411b0dfa58e1451694ff7f8a' },
  spai: { check: 'spai', label: 'SPAI spectral patch attention', file: 'spai.pth', digest: '24159f27d7c8c2cd0cb6c4019189eb89ad0874a0d9d15f8dc9afd39ca9648a55' },
};

const classicalFeatures: Record<string, string> = {
  bac_h: 'JPEG block-boundary ratio',
  cfa_energy: 'Color-plane periodicity',
  ela_max: 'Maximum JPEG-90 recompression residual',
  ela_mean: 'Mean JPEG-90 recompression residual',
  glcm_energy: 'Texture co-occurrence energy',
  glcm_homo: 'Texture co-occurrence homogeneity',
  hf_energy_ratio: 'High-frequency energy fraction',
  kurtosis: 'Noise residual kurtosis',
  noise_cv: 'Noise variation across 16 px blocks',
  noise_var_est: 'Estimated noise variance',
};

export const imageBenchmarkChecks = (mode: 'quick' | 'case'): Check[] => mode === 'quick'
  ? ['screen', 'detectra', 'commfor']
  : ['screen', 'detectra', 'commfor', 'openfake', 'spai', 'physical'];

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function recipeInput(key: string, tasks: Task[]): ScreeningBlend['inputs'][number] {
  const model = benchmarkModels[key];
  const check = model?.check || 'physical';
  const task = tasks.find(candidate => candidate.check === check);
  const meta = task?.observation?.metadata;
  let score: number | undefined;
  if (task?.state === 'completed') {
    if (model) {
      const digest = record(meta?.modelFiles)?.[model.file];
      if (typeof digest === 'string' && digest === model.digest) {
        score = finiteNumber(record(meta?.benchmarkScores)?.[key]);
        if (score != null && (score < 0 || score > 1)) score = undefined;
      }
    } else if (meta?.measurementVersion === 'benchmark-native-v1') {
      score = finiteNumber(record(meta.physicalMeasurements)?.[key]);
    }
  }
  return { check, taskId: task?.id, state: task?.state, feature: model?.label || classicalFeatures[key], score };
}

const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));

function evaluate(recipe: typeof forensicRecipe, tasks: Task[], label: string) {
  const inputs = recipe.features.map(key => recipeInput(key, tasks));
  const values = inputs.map(input => input.score);
  const blend: ScreeningBlend = { id: recipe.id, label, cutoff: recipe.cutoff, inputs };
  if (values.some(value => value == null)) return { blend };
  const features = values as number[];
  const logit = features.reduce((sum, value, i) =>
    sum + ((value - recipe.mean[i]) / recipe.scale[i]) * recipe.coefficients[i], recipe.intercept);
  let raw = sigmoid(logit);
  if (recipe.forest.length) {
    const votes = recipe.forest.map(tree => {
      let node = tree[0];
      while (node[0] >= 0) {
        const [feature, threshold, left, right] = node;
        // scikit-learn converts tree inputs to float32 before comparing thresholds.
        node = tree[Math.fround(features[feature]) <= threshold ? left : right];
      }
      return node[4];
    });
    raw = (raw + votes.reduce((sum, v) => sum + v, 0) / votes.length) / 2;
  }
  blend.score = sigmoid(recipe.plattCoefficient * raw + recipe.plattIntercept);
  return { blend, raw };
}

export function runImageBenchmark(tasks: Task[], mode: 'quick' | 'case'): Observation & { state: 'completed' | 'inconclusive' } {
  const forensic = mode === 'case'
    ? evaluate(forensicRecipe, tasks, 'Forensic models + pixel measurements') : undefined;
  const quick = evaluate(quickRecipe, tasks, 'Quick three-model recipe');
  const selected = forensic?.blend.score != null ? forensic : quick;
  const chosen = selected.blend;
  const fallback = !!forensic && selected === quick;
  const usable = chosen.score != null;
  const flagged = usable && chosen.score! >= (chosen.cutoff ?? 0.5);
  const missing = (forensic || quick).blend.inputs.filter(input => input.score == null)
    .map(input => input.feature).join(', ');
  const conclusion = !usable ? 'Whole-image generation screening is inconclusive. Required benchmark inputs were unavailable.'
    : flagged ? 'The calibrated whole-image ensemble exceeded its cutoff for AI generation.'
      : 'The whole-image screening recipe did not flag a generation signal at its tested cutoff.';
  const summary = fallback && usable
    ? 'Based on the Quick ensemble. Some Forensic inputs were unavailable. ' + conclusion
    : conclusion;
  const detail = (fallback ? 'The full Forensic recipe could not run. The Quick recipe is shown with reduced coverage. ' : '') +
    (missing ? 'Missing benchmark inputs: ' + missing + '. ' : '') +
    (usable ? (selected === forensic
      ? 'Standardized model scores and pixel measurements feed a logistic classifier and a random forest, followed by the saved calibration.'
      : 'Three standardized model scores feed a logistic classifier, followed by the saved calibration.') : '');
  return {
    state: usable && (!fallback || flagged) ? 'completed' : 'inconclusive', summary, detail,
    score: chosen.score, semantics: 'Benchmark-calibrated screening score on a 0–1 scale',
    coverage: 'Whole-image synthesis screening. Face manipulation, local edits, reference differences, and provenance have separate findings.',
    blends: forensic ? [forensic.blend, quick.blend] : [quick.blend],
    metadata: {
      policy: 'image-benchmark-replay-v1', recipeId: chosen.id, cutoff: chosen.cutoff, flagged,
      rawRecipeScore: selected.raw, fallback, calibrationSha256: quickRecipe.calibrationSha256,
      calibrationSampleCount: quickRecipe.nFit,
    },
  };
}
