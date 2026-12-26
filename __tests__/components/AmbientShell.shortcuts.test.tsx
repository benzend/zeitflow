import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AmbientShell from '@/components/ambient/AmbientShell';

jest.mock('next/link', () => {
  return function MockLink({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
  }) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  };
});

function mockCanvas() {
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
}

describe('Ambient shell keyboard wake and mute', () => {
  beforeEach(() => {
    mockCanvas();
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
    jest.restoreAllMocks();
  });

  it('wakes into the composer from a printable key without dropping the character', async () => {
    const user = userEvent.setup();
    render(
      <AmbientShell
        theme="dark"
        preview={false}
        forcedState={null}
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    await user.keyboard('h');

    const composer = await screen.findByPlaceholderText(
      'Ask ZeitFlow to run, review, or explain a workflow'
    );
    expect(composer).toHaveValue('h');
    expect(composer).toHaveFocus();
  });

  it('returns to idle on Esc when the composer is empty', async () => {
    const user = userEvent.setup();
    render(
      <AmbientShell
        theme="dark"
        preview={false}
        forcedState="active"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    const composer = await screen.findByPlaceholderText(
      'Ask ZeitFlow to run, review, or explain a workflow'
    );
    composer.focus();
    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(
        screen.queryByPlaceholderText('Ask ZeitFlow to run, review, or explain a workflow')
      ).not.toBeInTheDocument();
    });
    expect(screen.getByText('Run the latest workflow')).toBeInTheDocument();
  });

  it('lets preview controls leave the listening state', async () => {
    const { rerender } = render(
      <AmbientShell
        theme="dark"
        preview
        forcedState="listening"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    expect(screen.getByText(/Capturing/)).toBeInTheDocument();

    rerender(
      <AmbientShell
        theme="dark"
        preview
        forcedState="thinking"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    expect(await screen.findByText(/Running/)).toBeInTheDocument();
  });

  it('toggles mute with Space when focus is outside an input', async () => {
    const user = userEvent.setup();
    render(
      <AmbientShell
        theme="dark"
        preview={false}
        forcedState={null}
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    expect(screen.getByText(/Listening/)).toBeInTheDocument();
    await user.keyboard(' ');
    expect(screen.getByText(/Muted/)).toBeInTheDocument();
  });
});
