import { render } from '@testing-library/react';
import AmbientOrbCanvas from '@/components/ambient/AmbientOrbCanvas';

function mockCanvas() {
  const context = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'createRadialGradient') {
          return () => ({ addColorStop: jest.fn() });
        }
        if (property === 'canvas') return {};
        return jest.fn();
      },
    }
  );

  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
}

describe('AmbientOrbCanvas reduced motion', () => {
  const originalMatchMedia = window.matchMedia;
  const originalRaf = window.requestAnimationFrame;

  beforeEach(() => {
    mockCanvas();
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRaf;
    jest.restoreAllMocks();
  });

  it('renders a single static frame and skips animation when motion is reduced', () => {
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }));
    const raf = jest.fn();
    window.requestAnimationFrame = raf;

    render(<AmbientOrbCanvas state="idle" theme="dark" />);

    expect(raf).not.toHaveBeenCalled();
  });

  it('starts the animation loop when motion is allowed', () => {
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }));
    const raf = jest.fn().mockReturnValue(1);
    window.requestAnimationFrame = raf;

    render(<AmbientOrbCanvas state="listening" theme="light" audioLevel={0.4} />);

    expect(raf).toHaveBeenCalled();
  });
});
