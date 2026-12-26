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

describe('Ambient approve and inspect flows', () => {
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

  it('keeps review approval visible in active and completes the run', async () => {
    const user = userEvent.setup();
    render(
      <AmbientShell
        theme="dark"
        preview
        forcedState="review"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    await user.click(screen.getAllByRole('button', { name: 'Approve & resume' })[0]);

    expect(
      await screen.findByText('Approved. The invoice workflow is resuming.', {}, { timeout: 2000 })
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Ask ZeitFlow to run, review, or explain a workflow')).toBeInTheDocument();
    expect(screen.getByText('Invoice approval')).toBeInTheDocument();
    expect(screen.getByText('Step 3/3')).toBeInTheDocument();

    await waitFor(
      () => {
        expect(screen.getByText('3 steps · 2.4s')).toBeInTheDocument();
      },
      { timeout: 2500 }
    );
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Run the latest workflow')).not.toBeInTheDocument();
  });

  it('keeps inline active approval in the thread and completes the run', async () => {
    const user = userEvent.setup();
    render(
      <AmbientShell
        theme="dark"
        preview
        forcedState="active"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Approve & resume' }));

    expect(
      screen.getByText('Approved. The invoice workflow is resuming.')
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Ask ZeitFlow to run, review, or explain a workflow')).toBeInTheDocument();
    expect(screen.getByText('Step 3/3')).toBeInTheDocument();

    await waitFor(
      () => {
        expect(screen.getByText('3 steps · 2.4s')).toBeInTheDocument();
      },
      { timeout: 2500 }
    );
    expect(screen.getByPlaceholderText('Ask ZeitFlow to run, review, or explain a workflow')).toBeInTheDocument();
  });

  it('shows a single cleaned-up inspect trace', async () => {
    const user = userEvent.setup();
    render(
      <AmbientShell
        theme="dark"
        preview
        forcedState="review"
        onThemeChange={() => undefined}
        onForcedStateChange={() => undefined}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Inspect trace' }));

    expect(await screen.findByText('Trace for Invoice approval')).toBeInTheDocument();
    expect(screen.getAllByText(/Human review · Needs review/)).toHaveLength(1);
    expect(screen.queryByText(/paused_for_review/)).not.toBeInTheDocument();
  });
});
