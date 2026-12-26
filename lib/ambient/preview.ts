export function firstQueryValue(
  value: string | string[] | undefined
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function readPreviewFlag(
  queryPreview: string | string[] | undefined,
  search: string | null | undefined = typeof window === 'undefined'
    ? null
    : window.location.search
): boolean {
  if (firstQueryValue(queryPreview) === '1') return true;
  if (!search) return false;
  const params = new URLSearchParams(
    search.startsWith('?') ? search.slice(1) : search
  );
  return params.get('preview') === '1';
}

export function shouldRedirectAmbientToSignIn(options: {
  routerReady: boolean;
  sessionStatus: 'loading' | 'authenticated' | 'unauthenticated';
  hasSession: boolean;
  preview: boolean;
}): boolean {
  if (!options.routerReady) return false;
  if (options.sessionStatus === 'loading') return false;
  return !options.hasSession && !options.preview;
}
