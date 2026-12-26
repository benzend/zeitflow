import { render, waitFor } from '@testing-library/react';
import AmbientPage from '@/pages/ambient';

const push = jest.fn();
const replace = jest.fn();

let routerState: {
  isReady: boolean;
  query: Record<string, string>;
  push: typeof push;
  replace: typeof replace;
} = {
  isReady: false,
  query: {},
  push,
  replace,
};

jest.mock('next/router', () => ({
  useRouter: () => routerState,
}));

jest.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated' }),
}));

jest.mock('next/font/google', () => ({
  Geist: () => ({ variable: 'geist-sans', className: 'geist-sans' }),
  Geist_Mono: () => ({ variable: 'geist-mono', className: 'geist-mono' }),
}));

jest.mock('@/components/ambient/AmbientShell', () => {
  return function MockAmbientShell() {
    return <div>Ambient shell</div>;
  };
});

describe('Ambient page preview auth race', () => {
  beforeEach(() => {
    push.mockReset();
    replace.mockReset();
    routerState = {
      isReady: false,
      query: {},
      push,
      replace,
    };
    window.history.replaceState({}, '', '/ambient?preview=1&theme=dark&state=idle');
  });

  it('does not redirect /ambient?preview=1 while router.isReady starts false', async () => {
    const { rerender, findByText } = render(<AmbientPage />);

    expect(push).not.toHaveBeenCalled();

    routerState = {
      ...routerState,
      isReady: true,
      query: { preview: '1', theme: 'dark', state: 'idle' },
    };
    rerender(<AmbientPage />);

    await waitFor(() => {
      expect(push).not.toHaveBeenCalled();
    });
    expect(await findByText('Ambient shell')).toBeInTheDocument();
  });
});
