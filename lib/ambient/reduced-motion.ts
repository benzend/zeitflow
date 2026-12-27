export const REDUCED_MOTION_FRAME_TIME = 4.2;

export function prefersReducedMotion(
  media: Pick<Window, 'matchMedia'> | null | undefined = typeof window === 'undefined'
    ? null
    : window
): boolean {
  if (!media || typeof media.matchMedia !== 'function') return false;
  return media.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function shouldStartOrbAnimation(reducedMotion: boolean): boolean {
  return !reducedMotion;
}
