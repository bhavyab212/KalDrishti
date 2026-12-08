import { comparedFaces, techniques } from './analysis-catalog.js';
import type {
  AssessImageInput,
  EvidenceAssessmentOutcome,
  FindingReview,
  FindingReviewDecision,
  ImageAssessment,
  ImageAssessmentFinding,
  ImageFindingStatus,
  Task,
} from './contracts.js';

const LOCALIZATION_CHECKS = ['tamper', 'mvss', 'generative'] as const;

const DECISION_LABELS: Record<FindingReviewDecision, string> = {
  confirm: 'Confirmed',
  reject: 'Rejected',
  inconclusive: 'Inconclusive',
  needs_examination: 'Needs examination',
};

const STATUS_LABELS: Record<ImageFindingStatus, string> = {
  flagged: 'Flagged',
  clear: 'Clear',
  inconclusive: 'Inconclusive',
  unavailable: 'Unavailable',
  info: 'Info',
};

function selectReviewMap(reviews: FindingReview[] | undefined, evidenceId: string): Map<string, FindingReview> {
  const map = new Map<string, FindingReview>();
  for (const review of reviews || []) {
    if (review.evidenceId !== evidenceId) continue;
    const prev = map.get(review.findingId);
    if (!prev || review.at >= prev.at) {
      map.set(review.findingId, review);
    }
  }
  return map;
}

function firstVisualArtifactId(task: Task | undefined): string | undefined {
  if (!task?.observation?.artifacts?.length) return undefined;
  return (
    task.observation.artifacts.find(a => a.kind === 'overlay' || a.kind === 'map')?.id ??
    task.observation.artifacts[0]?.id
  );
}

function taskStatus(task: Task, flagged: boolean): ImageFindingStatus {
  if (task.state === 'completed') return flagged ? 'flagged' : 'clear';
  if (task.state === 'inconclusive') return 'inconclusive';
  return 'unavailable';
}

/** Assess all forensic checks, references, web sources, and C2PA sidecars for an image in a run. */
export function assessImage({ evidence, run, references, sources, sidecars }: AssessImageInput): ImageAssessment {
  const tasks = run.tasks.filter(task => task.evidenceId === evidence.id);
  const reviewsByFinding = selectReviewMap(run.findingReviews, evidence.id);
  const findings: ImageAssessmentFinding[] = [];

  const pushFinding = (finding: Omit<ImageAssessmentFinding, 'review'>) => {
    const review = reviewsByFinding.get(finding.id);
    findings.push({
      id: finding.id,
      scope: finding.scope,
      status: finding.status,
      title: finding.title,
      summary: finding.summary,
      ...(finding.limitation ? { limitation: finding.limitation } : {}),
      ...(finding.taskId ? { taskId: finding.taskId } : {}),
      ...(finding.artifactId ? { artifactId: finding.artifactId } : {}),
      ...(finding.regionId ? { regionId: finding.regionId } : {}),
      ...(finding.referenceId ? { referenceId: finding.referenceId } : {}),
      ...(review ? { review } : {}),
    });
  };

  const synthesis = tasks.find(task => task.check === 'synthesis');
  if (synthesis) {
    const score = synthesis.observation?.score;
    const flagged = synthesis.state === 'completed' && typeof score === 'number' && score >= 0.5;
    pushFinding({
      id: 'synthesis',
      scope: 'synthesis',
      status: taskStatus(synthesis, flagged),
      title: 'Combined synthesis assessment',
      summary:
        synthesis.observation?.summary ||
        synthesis.reason ||
        'Whole-image synthesis screening is pending or unavailable.',
      limitation:
        synthesis.observation?.coverage ||
        'Whole-image screening scores are uncalibrated and do not cover local edits or face manipulation.',
      taskId: synthesis.id,
      artifactId: firstVisualArtifactId(synthesis),
    });
  }

  for (const check of LOCALIZATION_CHECKS) {
    const task = tasks.find(item => item.check === check);
    if (!task || task.state === 'inapplicable') continue;
    const flagged =
      task.state === 'completed' &&
      (task.observation?.metadata?.flagged === true ||
        (typeof task.observation?.score === 'number' && task.observation.score >= 0.5));
    pushFinding({
      id: `localization:${check}`,
      scope: 'localization',
      status: taskStatus(task, flagged),
      title: techniques[check].name,
      summary: task.observation?.summary || task.reason || techniques[check].method,
      limitation:
        task.observation?.coverage ||
        'Localization maps highlight model response, not proof of editing; inspect against the original image.',
      taskId: task.id,
      artifactId: firstVisualArtifactId(task),
    });
  }

  const facesTask = tasks.find(task => task.check === 'faces');
  const sbiTask = tasks.find(task => task.check === 'sbi');
  const faceArtifactId = firstVisualArtifactId(facesTask) || firstVisualArtifactId(sbiTask);
  const faces = comparedFaces(tasks);
  if (faces.length > 0) {
    for (const face of faces) {
      const dfdFlag = face.dfd != null ? face.dfd >= 0.5 : undefined;
      const sbiFlag = face.sbi != null ? face.sbi >= 0.5 : undefined;
      const disagree = dfdFlag !== undefined && sbiFlag !== undefined && dfdFlag !== sbiFlag;
      const status: ImageFindingStatus = disagree
        ? 'inconclusive'
        : dfdFlag || sbiFlag
          ? 'flagged'
          : dfdFlag === false || sbiFlag === false
            ? 'clear'
            : 'inconclusive';
      pushFinding({
        id: `face:${face.id}`,
        scope: 'face',
        status,
        title: `Face region ${face.id}`,
        summary: `DFD-HR ${face.dfd != null ? face.dfd.toFixed(3) : 'Unavailable'} · SBI ${face.sbi != null ? face.sbi.toFixed(3) : 'Unavailable'}`,
        limitation: 'Face detector proposals are bounded and uncalibrated; scores apply only to the labeled crop.',
        taskId: facesTask?.id || sbiTask?.id,
        artifactId: faceArtifactId,
        regionId: face.id,
      });
    }
  } else if (facesTask || sbiTask) {
    const primary = facesTask || sbiTask!;
    if (primary.state !== 'inapplicable') {
      pushFinding({
        id: 'face:summary',
        scope: 'face',
        status: primary.state === 'completed' ? 'info' : primary.state === 'inconclusive' ? 'inconclusive' : 'unavailable',
        title: 'Face manipulation screening',
        summary: primary.observation?.summary || primary.reason || 'No eligible face crops were scored.',
        limitation: 'Face detector proposals are bounded and can miss small or oblique faces.',
        taskId: primary.id,
        artifactId: faceArtifactId,
      });
    }
  }

  const sceneTask = tasks.find(task => task.check === 'scene');
  if (sceneTask && sceneTask.state !== 'inapplicable') {
    const sceneMeta = sceneTask.observation?.metadata;
    const captionConflict = sceneTask.state === 'completed' && sceneMeta?.captionFit === 'conflict';
    const sceneLead = sceneTask.state === 'completed' && (sceneMeta?.anomaly === true || captionConflict);
    const released = Boolean(run.sceneReleased);
    const status: ImageFindingStatus =
      sceneTask.state === 'completed'
        ? sceneLead
          ? released
            ? 'flagged'
            : 'inconclusive'
          : 'clear'
        : sceneTask.state === 'inconclusive'
          ? 'inconclusive'
          : 'unavailable';
    pushFinding({
      id: 'scene:review',
      scope: 'scene',
      status,
      title: captionConflict ? 'Caption needs review' : sceneLead ? 'Scene needs review' : 'Local scene review',
      summary: sceneTask.observation?.summary || sceneTask.reason || 'Scene review has not been recorded.',
      limitation: released
        ? 'Advisory scene observation; corroborate with pixel and provenance checks.'
        : 'Preliminary scene observation requires validation before release as a primary flag.',
      taskId: sceneTask.id,
    });
  }

  const credTask = tasks.find(task => task.check === 'credentials');
  if (credTask && credTask.state !== 'inapplicable') {
    const meta = credTask.observation?.metadata;
    const c2paState = typeof meta?.state === 'string' ? meta.state : undefined;
    const binding = typeof meta?.assetBindingStatus === 'string' ? meta.assetBindingStatus : undefined;
    const sig = typeof meta?.signatureStatus === 'string' ? meta.signatureStatus : undefined;
    const genSummary = typeof meta?.generatorSummary === 'string' ? meta.generatorSummary : undefined;
    const credFlagged =
      meta?.flagged === true ||
      binding === 'mismatch' ||
      sig === 'invalid' ||
      c2paState === 'invalid' ||
      Boolean(
        genSummary &&
          /ai|synthetic|generated|firefly|midjourney|dall|imagen|gpt|stable diffusion|flux/i.test(genSummary),
      );
    const status: ImageFindingStatus =
      credTask.state === 'completed'
        ? credFlagged
          ? 'flagged'
          : c2paState === 'trusted'
            ? 'clear'
            : c2paState === 'no_manifest'
              ? 'info'
              : 'inconclusive'
        : credTask.state === 'inconclusive'
          ? 'inconclusive'
          : 'unavailable';
    const metaLimits = Array.isArray(meta?.limitations)
      ? meta.limitations.filter((item): item is string => typeof item === 'string').join(' ')
      : '';
    pushFinding({
      id: 'provenance:embedded',
      scope: 'provenance',
      status,
      title: 'Embedded Content Credentials',
      summary: credTask.observation?.summary || credTask.reason || 'No Content Credentials result recorded.',
      limitation:
        metaLimits ||
        'Offline trust policy; remote manifests and online revocation require a sidecar or online check.',
      taskId: credTask.id,
    });
  }

  for (const sidecar of sidecars || []) {
    const res = sidecar.result;
    const flagged =
      res.assetBindingStatus === 'mismatch' || res.signatureStatus === 'invalid' || res.state === 'invalid';
    const status: ImageFindingStatus = flagged
      ? 'flagged'
      : res.state === 'trusted'
        ? 'clear'
        : res.manifestPresent
          ? 'inconclusive'
          : 'unavailable';
    pushFinding({
      id: `provenance:sidecar:${sidecar.id}`,
      scope: 'provenance',
      status,
      title: 'C2PA sidecar validation',
      summary: res.summary,
      limitation:
        res.limitations?.join(' ') || 'Offline trust policy; online certificate revocation was not checked.',
    });
  }

  const compareTasks = tasks.filter(task => task.check === 'compare' && task.state !== 'inapplicable');
  for (const compareTask of compareTasks) {
    const ref = references?.find(item => item.id === compareTask.referenceId);
    const flagged = compareTask.state === 'completed' && compareTask.observation?.metadata?.flagged === true;
    const status: ImageFindingStatus =
      compareTask.state === 'completed'
        ? flagged
          ? 'flagged'
          : 'info'
        : compareTask.state === 'inconclusive'
          ? 'inconclusive'
          : 'unavailable';
    pushFinding({
      id: `comparison:${compareTask.referenceId || compareTask.id}`,
      scope: 'comparison',
      status,
      title: ref?.name ? `Reference comparison · ${ref.name}` : 'Reference comparison',
      summary: compareTask.observation?.summary || compareTask.reason || 'Reference alignment comparison pending.',
      limitation:
        compareTask.observation?.coverage ||
        'Measures differences within registered overlap; benign recompression or cropping can produce differences.',
      taskId: compareTask.id,
      referenceId: compareTask.referenceId,
      artifactId: firstVisualArtifactId(compareTask),
    });
  }
  if (compareTasks.length === 0 && references?.length) {
    const eligibleRefs = references.filter(item => item.id !== evidence.id);
    if (eligibleRefs.length > 0) {
      pushFinding({
        id: 'comparison:available',
        scope: 'comparison',
        status: 'info',
        title: 'Reference available for comparison',
        summary: `${eligibleRefs.length} compatible reference item(s) available in case${eligibleRefs[0].name ? ` (${eligibleRefs[0].name})` : ''}.`,
        limitation: 'Reference comparison has not been executed in this run.',
        referenceId: eligibleRefs[0].id,
      });
    }
  }

  if (sources?.length) {
    const candidates = sources.flatMap(search => search.candidates || []);
    const linked = candidates.filter(candidate => Boolean(candidate.referenceId || candidate.comparisonTaskId));
    const firstLinked = linked[0];
    pushFinding({
      id: 'source:corroboration',
      scope: 'source',
      status: linked.length > 0 ? 'clear' : candidates.length > 0 ? 'info' : 'inconclusive',
      title: 'Source and web corroboration',
      summary:
        candidates.length > 0
          ? `${candidates.length} candidate source(s) across ${sources.length} search record(s); ${linked.length} linked to a case reference.`
          : `${sources.length} source search(es) returned no candidates.`,
      limitation: 'Candidate web sources require examiner review and do not prove authenticity automatically.',
      ...(firstLinked?.referenceId ? { referenceId: firstLinked.referenceId } : {}),
      ...(firstLinked?.comparisonTaskId ? { taskId: firstLinked.comparisonTaskId } : {}),
    });
  }

  const inspectTask = tasks.find(task => task.check === 'inspect');
  if (inspectTask) {
    pushFinding({
      id: 'integrity:inspect',
      scope: 'integrity',
      status: inspectTask.state === 'completed' ? 'clear' : inspectTask.state === 'failed' ? 'flagged' : 'unavailable',
      title: 'File integrity and media inspection',
      summary: inspectTask.observation?.summary || inspectTask.reason || 'File integrity inspection pending.',
      limitation: 'Verifies preserved bytes and media container headers after intake.',
      taskId: inspectTask.id,
    });
  }

  const physicalTask = tasks.find(task => task.check === 'physical');
  if (physicalTask && physicalTask.state !== 'inapplicable') {
    pushFinding({
      id: 'physical:diagnostics',
      scope: 'physical',
      status:
        physicalTask.state === 'completed'
          ? 'info'
          : physicalTask.state === 'inconclusive'
            ? 'inconclusive'
            : 'unavailable',
      title: 'Physical & continuity diagnostics',
      summary: physicalTask.observation?.summary || physicalTask.reason || 'Physical measurements describe pixel structure.',
      limitation: 'Descriptive pixel measurements are not standalone tamper verdicts.',
      taskId: physicalTask.id,
      artifactId: firstVisualArtifactId(physicalTask),
    });
  }

  if (run.state === 'running') {
    const active = tasks.filter(task => task.state === 'running');
    return {
      title: 'Analyzing image',
      summary: active.length
        ? `Running ${active.map(task => techniques[task.check].name).join(' · ')}.`
        : 'Preparing next checks.',
      outcome: 'running',
      findings,
    };
  }

  const flaggedFindings = findings.filter(finding => finding.status === 'flagged');
  const hasInconclusive = findings.some(finding => finding.status === 'inconclusive');
  const synthesisMissing = !synthesis || !['completed', 'inconclusive'].includes(synthesis.state);

  let outcome: EvidenceAssessmentOutcome;
  let title: string;
  let summary: string;

  if (flaggedFindings.length > 0) {
    outcome = 'flagged';
    title = 'Review suggested';
    const synthesisFlagged =
      synthesis?.state === 'completed' &&
      typeof synthesis.observation?.score === 'number' &&
      synthesis.observation.score >= 0.5;
    summary = synthesisFlagged && synthesis.observation?.summary
      ? synthesis.observation.summary
      : `Flagged for examiner review: ${flaggedFindings.map(finding => finding.title).join(', ')}.`;
  } else if (hasInconclusive || synthesisMissing) {
    outcome = 'inconclusive';
    title = 'Inconclusive';
    summary =
      synthesis?.observation?.summary ||
      synthesis?.reason ||
      'Completed checks were inconclusive or incomplete.';
  } else {
    outcome = 'clear';
    title = 'No signal flagged by completed checks';
    summary =
      synthesis?.observation?.summary ||
      'Completed checks did not flag manipulation signals at screening cutoffs.';
  }

  return { title, summary, outcome, findings };
}

/** Return a copy of an image assessment with examiner reviews removed for summary exports. */
export function redactImageAssessment(assessment: ImageAssessment): ImageAssessment {
  return {
    title: assessment.title,
    summary: assessment.summary,
    outcome: assessment.outcome,
    findings: assessment.findings.map(({ review: _review, ...rest }) => rest),
  };
}

/** Render a structured HTML block for an image assessment and its findings. */
export function imageAssessmentHtml(
  assessment: ImageAssessment,
  escape: (value: string) => string,
  options?: { includeReviews?: boolean },
): string {
  const includeReviews = options?.includeReviews === true;
  const rows = assessment.findings
    .map(finding => {
      const refs = [
        finding.taskId ? `task ${finding.taskId}` : '',
        finding.regionId ? `region ${finding.regionId}` : '',
        finding.referenceId ? `reference ${finding.referenceId}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const reviewBlock =
        includeReviews && finding.review
          ? `<p class="scope"><strong>Examiner review (${escape(DECISION_LABELS[finding.review.decision])})</strong> · ${escape(finding.review.rationale)}${finding.review.reviewer ? ` · ${escape(finding.review.reviewer)}` : ''} · ${escape(finding.review.at)}</p>`
          : '';
      return (
        `<li><strong>${escape(STATUS_LABELS[finding.status])} · ${escape(finding.scope)} · ${escape(finding.title)}</strong>` +
        `<br>${escape(finding.summary)}` +
        (finding.limitation ? `<br><span class="scope">Limitation · ${escape(finding.limitation)}</span>` : '') +
        (refs ? `<br><span class="scope">${escape(refs)}</span>` : '') +
        reviewBlock +
        '</li>'
      );
    })
    .join('');

  return (
    `<div class="assessment-summary">` +
    `<h4>Assessment · ${escape(assessment.title)} (${escape(assessment.outcome)})</h4>` +
    `<p>${escape(assessment.summary)}</p>` +
    (rows ? `<ul>${rows}</ul>` : '') +
    `</div>`
  );
}
