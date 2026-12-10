export type MatrixTone = 'blue' | 'amber' | 'violet' | 'white';

/**
 * 3x3 pulsing pixel-matrix indicator modeled on terminal telemetry loaders.
 */
export function MatrixPulse({
  size = 15,
  tone = 'blue',
  className = '',
}: {
  size?: number;
  tone?: MatrixTone;
  className?: string;
}) {
  return (
    <span
      className={`kd-matrix-pulse tone-${tone}${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <i /><i /><i />
      <i /><i /><i />
      <i /><i /><i />
    </span>
  );
}

/**
 * Scroll a scrollable container so `child` sits cleanly centered vertically,
 * without scrolling outer page or window containers.
 */
export function centerElementInContainer(
  container: HTMLElement | null,
  child: HTMLElement | null,
) {
  if (!container || !child) return;
  const cRect = container.getBoundingClientRect();
  const eRect = child.getBoundingClientRect();
  if (!cRect.height || !eRect.height) return;
  const offsetTop = eRect.top - cRect.top + container.scrollTop;
  const targetTop = Math.max(0, offsetTop - (container.clientHeight - eRect.height) / 2);
  const reduceMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  container.scrollTo({
    top: targetTop,
    behavior: reduceMotion ? 'auto' : 'smooth',
  });
}
