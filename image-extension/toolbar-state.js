export function analysisIndicator(result) {
  if (!result) return 'disconnected';
  if (['pending', 'running', 'queued'].includes(result.state)) return 'working';
  if (result.ok === false || result.state === 'failed') return 'failed';
  const assessments = result.assessments || [];
  const synthesis = assessment => assessment.findings?.find(finding => finding.title === 'Combined synthesis assessment')?.status;
  if (['complete', 'partial'].includes(result.state)) {
    if (assessments.some(item => item.outcome === 'flagged' && synthesis(item) === 'flagged')) return 'ai';
    if (assessments.length && assessments.every(item => item.outcome === 'clear' && synthesis(item) === 'clear')) return 'clear';
  }
  return 'review';
}
