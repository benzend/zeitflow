import {
  readPreviewFlag,
  shouldRedirectAmbientToSignIn,
} from '@/lib/ambient/preview';

describe('ambient preview auth gating', () => {
  it('treats ?preview=1 as preview even when the router query is still empty', () => {
    expect(readPreviewFlag(undefined, '?preview=1&theme=dark')).toBe(true);
    expect(readPreviewFlag('1', '')).toBe(true);
    expect(readPreviewFlag(undefined, '')).toBe(false);
  });

  it('never redirects /ambient?preview=1 while the router is not ready', () => {
    expect(
      shouldRedirectAmbientToSignIn({
        routerReady: false,
        sessionStatus: 'unauthenticated',
        hasSession: false,
        preview: false,
      })
    ).toBe(false);

    expect(
      shouldRedirectAmbientToSignIn({
        routerReady: true,
        sessionStatus: 'unauthenticated',
        hasSession: false,
        preview: true,
      })
    ).toBe(false);
  });

  it('redirects unauthenticated non-preview visits after the router is ready', () => {
    expect(
      shouldRedirectAmbientToSignIn({
        routerReady: true,
        sessionStatus: 'unauthenticated',
        hasSession: false,
        preview: false,
      })
    ).toBe(true);
  });
});
