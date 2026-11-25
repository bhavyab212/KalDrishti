import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Parse structured [Tier N] and [Fxx,...] tags from a test name.
 * Normalizes feature IDs like F01 -> F1.
 */
export function parseE2eTags(name) {
  const text = String(name || '');
  const tierMatch = /\[Tier\s+([1-4])\]/i.exec(text);
  const tier = tierMatch ? Number(tierMatch[1]) : null;
  const features = [];
  const seen = new Set();
  const bracketRegex = /\[([^\]]+)\]/g;
  let m;
  while ((m = bracketRegex.exec(text)) !== null) {
    const parts = m[1].split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length && parts.every(p => /^F0?\d{1,2}$/i.test(p))) {
      for (const part of parts) {
        const num = Number(part.slice(1));
        if (num >= 1 && num <= 25) {
          const normalized = `F${num}`;
          if (!seen.has(normalized)) {
            seen.add(normalized);
            features.push(normalized);
          }
        }
      }
    }
  }
  return { tier, features };
}

function formatError(err) {
  if (!err) return { error: 'Unknown test failure', stack: '' };
  const cause = err.cause && typeof err.cause === 'object' ? err.cause : err;
  const message = cause.message || err.message || String(err);
  const stack = typeof cause.stack === 'string' ? cause.stack : (typeof err.stack === 'string' ? err.stack : '');
  return { error: String(message), stack };
}

/**
 * Custom ESM node:test reporter.
 * Yields human-readable progress lines and writes structured NDJSON events
 * to process.env.KALDRISHTI_E2E_EVENT_LOG (when set).
 */
export default async function* e2eReporter(source) {
  const eventLogPath = process.env.KALDRISHTI_E2E_EVENT_LOG || '';
  let logDirReady = false;

  const writeEvent = (payload) => {
    if (!eventLogPath) return;
    if (!logDirReady) {
      mkdirSync(path.dirname(eventLogPath), { recursive: true });
      logDirReady = true;
    }
    appendFileSync(eventLogPath, JSON.stringify({ at: new Date().toISOString(), ...payload }) + '\n', 'utf8');
  };

  for await (const event of source) {
    const data = event.data || {};
    if (event.type === 'test:pass') {
      if (data.nesting !== 0 || data.details?.type === 'suite') continue;
      const isSkipped = data.skip !== undefined && data.skip !== false;
      const isTodo = data.todo !== undefined && data.todo !== false;
      const status = isSkipped ? 'skipped' : isTodo ? 'todo' : 'passed';
      const durationMs = Number((data.details?.duration_ms ?? 0).toFixed(2));
      const { tier, features } = parseE2eTags(data.name);
      writeEvent({
        event: isSkipped ? 'test:skip' : 'test:pass',
        file: data.file || null,
        name: data.name,
        tier,
        features,
        status,
        durationMs,
        ...(typeof data.skip === 'string' ? { skipReason: data.skip } : {}),
      });
      const marker = isSkipped ? '-' : isTodo ? '~' : '✓';
      yield `  ${marker} ${data.name} (${durationMs}ms)${typeof data.skip === 'string' ? ` [skip: ${data.skip}]` : ''}\n`;
    } else if (event.type === 'test:fail') {
      if (data.nesting !== 0 || data.details?.type === 'suite') continue;
      const durationMs = Number((data.details?.duration_ms ?? 0).toFixed(2));
      const { tier, features } = parseE2eTags(data.name);
      const { error, stack } = formatError(data.details?.error);
      writeEvent({
        event: 'test:fail',
        file: data.file || null,
        name: data.name,
        tier,
        features,
        status: 'failed',
        durationMs,
        error,
        stack,
      });
      yield `  ✗ ${data.name} (${durationMs}ms)\n    ${error}\n`;
    } else if (event.type === 'test:diagnostic') {
      if (data.message) {
        yield `  # ${data.message}\n`;
      }
    } else if (event.type === 'test:summary') {
      const counts = data.counts || {};
      writeEvent({
        event: 'test:summary',
        file: data.file || null,
        counts,
      });
      if (!data.file) {
        yield `\nSummary: total=${counts.tests ?? 0} passed=${counts.passed ?? 0} failed=${counts.failed ?? 0} skipped=${counts.skipped ?? 0} cancelled=${counts.cancelled ?? 0}\n`;
      }
    }
  }
}
