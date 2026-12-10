import { synthesisFlagged, techniques } from './analysis-catalog.js';
import type { Check, ImageFocus, ImageRoute, Task } from './contracts.js';

export const imageFocusOptions: Record<ImageFocus, string> = {
  automatic: 'Automatic', synthesis: 'Whole-image generation', edits: 'Local edits',
  face: 'Face manipulation', source: 'Source or caption',
};

export function selectImageChecks(mode: 'quick' | 'case', focus: ImageFocus, hasReference: boolean,
  tasks: Task[], eligible: (check: Check) => boolean, released: ReadonlySet<Check>): ImageRoute['choices'] {
  const scene = tasks.find(task => task.check === 'scene')?.observation?.metadata;
  const inspect = tasks.find(task => task.check === 'inspect')?.observation?.metadata;
  const suggestions = Array.isArray(scene?.suggestions) ? scene.suggestions : [];
  const face = typeof inspect?.eligibleFaces === 'number' && inspect.eligibleFaces > 0;
  const reasons = new Map<Check, string>();
  if (focus === 'edits') reasons.set('tamper', 'Examiner selected local edits.');
  if (focus === 'face' && face) reasons.set('faces', 'Examiner selected face manipulation and YuNet found an eligible crop.');
  if (hasReference) reasons.set('compare', 'Examiner supplied a compatible reference.');
  if (mode === 'case' || (released.has('tamper') && suggestions.includes('tamper'))) {
    if (!reasons.has('tamper')) reasons.set('tamper', mode === 'case' ? 'Forensic baseline for local tampering.' : 'Scene review identified a potential local edit.');
  }
  if (mode === 'case') {
    reasons.set('mvss', 'Forensic edge and noise cross-check for local tampering.');
    reasons.set('generative', 'Forensic baseline for generative edit localization.');
  }
  if (suggestions.includes('generative') && (mode === 'case' || released.has('generative') || focus === 'edits')) {
    reasons.set('generative', 'Scene review suggested a generative edit.');
  }
  if (face && (mode === 'case' || released.has('faces'))) {
    if (!reasons.has('faces')) reasons.set('faces', 'YuNet found an eligible face crop.');
  }
  if (face && mode === 'case') {
    reasons.set('gend', 'Run the benchmarked GenD model on the eligible face proposals.');
    reasons.set('sbi', 'Score the same eligible face crops as DFD-HR.');
  }
  const chosen = new Set([...reasons.keys()].filter(eligible).slice(0, mode === 'quick' ? 1 : undefined));
  const choices: ImageRoute['choices'] = [];
  for (const check of ['tamper', 'mvss', 'generative', 'faces', 'gend', 'sbi', 'compare'] as const) {
    choices.push({ check, selected: chosen.has(check), reason: chosen.has(check) ? reasons.get(check)!
      : reasons.has(check) ? (eligible(check) ? 'Available in a focused Forensic run.' : 'Required input or checkpoint unavailable.')
      : (check === 'faces' || check === 'gend' || check === 'sbi') && !face ? 'No eligible face crop was recorded.'
      : suggestions.includes(check) ? 'Suggested by scene review. Automatic use awaits validation.'
      : 'No applicable input or trigger for this check.' });
  }
  return choices;
}

export function imageFinding(tasks: Task[], sceneReleased = false) {
  const synthesis = tasks.find(task => task.check === 'synthesis');
  const scene = tasks.find(task => task.check === 'scene');
  const sceneData = scene?.observation?.metadata;
  const captionConflict = scene?.state === 'completed' && sceneData?.captionFit === 'conflict';
  const sceneLead = scene?.state === 'completed' && (sceneData?.anomaly === true || captionConflict);
  const sceneTitle = captionConflict ? 'Caption needs review' : 'Scene needs review';
  const synthesisFlag = synthesisFlagged(synthesis);
  const specialistFlag = tasks.some(task => ['tamper', 'mvss', 'generative', 'faces', 'gend', 'sbi'].includes(task.check) &&
    task.state === 'completed' && task.observation?.metadata?.flagged === true);
  const followUps = tasks.filter(task => ['tamper', 'mvss', 'generative', 'faces', 'gend', 'sbi', 'compare'].includes(task.check) &&
    task.state === 'completed' && task.observation);
  const review = synthesisFlag || specialistFlag || (sceneLead && sceneReleased);
  const title = review ? 'Review suggested' : synthesis?.state === 'completed'
    ? 'No signal flagged by completed checks' : 'Inconclusive';
  return { title, tone: review ? 'amber' : synthesis?.state === 'completed' ? 'slate' : 'amber',
    summary: synthesis?.observation?.summary || synthesis?.reason || 'Whole-image synthesis screening is pending or unavailable.',
    followUps, sceneLead, sceneReleased, sceneTitle, scene, sceneSummary: scene?.observation?.summary || scene?.reason || 'Scene review has not been recorded.' };
}

const measurementLabels = {
  noise_var_est: 'Estimated local noise variance', kurtosis: 'Residual kurtosis', noise_cv: 'Residual variance across 16 px blocks',
  hf_energy_ratio: 'High-frequency energy fraction', ela_mean: 'Mean Q90 recompression difference',
  ela_max: 'Maximum Q90 recompression difference', bac_h: 'JPEG block-boundary ratio',
  glcm_homo: 'Texture co-occurrence homogeneity', glcm_energy: 'Texture co-occurrence energy', cfa_energy: 'Color-plane periodicity',
};

export function imageMeasurements(tasks: Task[]) {
  const observation = tasks.find(task => task.check === 'physical')?.observation;
  const measurements = observation?.metadata?.physicalMeasurements;
  const values = typeof measurements === 'object' && measurements !== null ? measurements as Record<string, unknown> : {};
  const rows = Object.entries(measurementLabels).flatMap(([key, label]) => {
    const value = values[key];
    return typeof value === 'number' && Number.isFinite(value) ? [{ label, value: value.toPrecision(5) }] : [];
  });
  const geometry = observation?.metadata?.measurementSize || observation?.metadata?.evaluatedSize;
  const grid = Array.isArray(geometry) ? geometry.join(' × ') + ' px' : '';
  return { rows, grid, status: observation?.metadata?.physicalMeasurementStatus };
}

export function imageBlendDetails(tasks: Task[]) {
  return (tasks.find(task => task.check === 'synthesis')?.observation?.blends || []).map(blend => ({
    id: blend.id, label: blend.label,
    value: blend.score == null ? 'Unavailable' : blend.score.toFixed(3) +
      (blend.cutoff == null ? '' : ' · cutoff ' + blend.cutoff.toFixed(3)),
    inputs: blend.inputs.map(input => (input.feature || techniques[input.check].name) +
      (input.weight == null ? '' : ' · ' + (input.weight * 100).toFixed(1) + '% weight') +
      ' · ' + (input.score?.toPrecision(4) || (input.state === 'completed' ? 'no benchmark-matched score' : input.state) || 'no score')),
  }));
}

export function imageFindingsHtml(tasks: Task[], route: ImageRoute | undefined, released: boolean | undefined,
  escape: (value: string) => string, includeAssessment = true) {
  const finding = imageFinding(tasks, released);
  const scene = '<p><strong>' + (finding.sceneLead ? finding.sceneTitle : 'Scene review') + '</strong> · ' + escape(finding.sceneSummary) + '</p>';
  const alternatives = finding.scene?.observation?.metadata?.alternatives;
  const sceneDetails = Array.isArray(alternatives) && alternatives.length
    ? '<p>Possible explanations · ' + escape(alternatives.filter(item => typeof item === 'string').join(' · ')) + '</p>' : '';
  const choices = route ? '<h4>Routing choices</h4><ul>' + route.choices.map(choice =>
    '<li>' + escape(techniques[choice.check].name + ' · ' + (choice.selected ? 'Selected' : 'Skipped') + ' · ' + choice.reason) + '</li>').join('') + '</ul>' : '';
  const followUps = finding.followUps.length ? '<ul>' + finding.followUps.map(task =>
    '<li><strong>' + escape(techniques[task.check].scope) + '</strong> · ' + escape(task.observation!.summary) + '</li>').join('') + '</ul>' : '';
  const measurements = imageMeasurements(tasks);
  const numbers = measurements.rows.length ? '<h4>Physical image measurements</h4><p>Working grid ' + escape(measurements.grid) +
    '. Measurements describe pixel structure.</p><ul>' + measurements.rows.map(row =>
      '<li>' + escape(row.label + ' · ' + row.value) + '</li>').join('') + '</ul>' : '';
  const blends = imageBlendDetails(tasks).map(blend => '<h4>' + escape(blend.id + ' · ' + blend.label + ' · ' + blend.value) +
    '</h4><ul>' + blend.inputs.map(input => '<li>' + escape(input) + '</li>').join('') + '</ul>').join('');
  const details = (finding.scene && !(finding.sceneLead && released) ? scene + sceneDetails : '') + choices + blends + numbers;
  const summary = includeAssessment ? '<p class="summary"><strong>' + escape(finding.title) + '</strong><br>' + escape(finding.summary) + '</p>' +
    (finding.sceneLead && released ? scene + sceneDetails : finding.scene?.state === 'unavailable' ? '<p>Scene review unavailable</p>' : '') +
    followUps : '';
  return summary + (details ? '<details><summary>Analysis methods and coverage</summary>' + details + '</details>' : '');
}
