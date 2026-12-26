import {
  prefersReducedMotion,
  REDUCED_MOTION_FRAME_TIME,
  shouldStartOrbAnimation,
} from '@/lib/ambient/reduced-motion';

describe('ambient prefers-reduced-motion guard', () => {
  it('does not start requestAnimationFrame when reduced motion is requested', () => {
    expect(shouldStartOrbAnimation(true)).toBe(false);
    expect(shouldStartOrbAnimation(false)).toBe(true);
    expect(REDUCED_MOTION_FRAME_TIME).toBe(4.2);
  });

  it('reads the prefers-reduced-motion media query', () => {
    const media = {
      matchMedia: (query: string) =>
        ({
          matches: query === '(prefers-reduced-motion: reduce)',
        }) as MediaQueryList,
    };

    expect(prefersReducedMotion(media)).toBe(true);
    expect(
      prefersReducedMotion({
        matchMedia: () => ({ matches: false }) as MediaQueryList,
      })
    ).toBe(false);
  });
});
