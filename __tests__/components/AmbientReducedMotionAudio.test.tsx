import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import AmbientShell from '@/components/ambient/AmbientShell';

jest.mock('next/link', () => {
  return function MockLink({
    href,
    children,
  }: {
    href: string;
    children: ReactNode;
  }) {
    return <a href={href}>{children}</a>;
  };
});

describe('Ambient listening reduced motion', () => {
  const originalRaf = window.requestAnimationFrame;

  beforeEach(() => {
    const context = new Proxy(
      {},
      {
        get: (_target, property) => {
          if (property === 'createRadialGradient') {
            return () => ({ addColorStop: jest.fn() });
          }
          return jest.fn();
        },
      }
    );
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }));
    Object.defineProperty(window.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockRejectedValue(new Error('no mic')),
      },
    });
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    jest.restoreAllMocks();
  });

  it('does not start an audio-level animation loop when motion is reduced', async () => {
    const raf = jest.fn();
    window.requestAnimationFrame = raf;

    render(
      <AmbientShell
        theme="dark"
        preview
        forcedState="listening"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    await Promise.resolve();
    expect(raf).not.toHaveBeenCalled();
  });
});
