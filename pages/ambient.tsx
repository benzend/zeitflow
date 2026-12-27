import { useEffect, useMemo, useState } from 'react';

import Head from 'next/head';
import { useRouter } from 'next/router';
import { useSession } from 'next-auth/react';
import { Geist, Geist_Mono } from 'next/font/google';
import AmbientShell from '@/components/ambient/AmbientShell';
import { parseForcedState } from '@/lib/ambient/state-machine';
import {
  firstQueryValue,
  readPreviewFlag,
  shouldRedirectAmbientToSignIn,
} from '@/lib/ambient/preview';
import { isAmbientTheme } from '@/lib/ambient/types';
import type { AmbientState, AmbientTheme } from '@/lib/ambient/types';

const geistSans = Geist({
  subsets: ['latin'],
  variable: '--font-geist-sans',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
});

export default function AmbientPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const preview = readPreviewFlag(router.query.preview);
  const queryTheme = firstQueryValue(router.query.theme);
  const queryState = parseForcedState(router.query.state);

  const [themeOverride, setThemeOverride] = useState<AmbientTheme | null>(null);
  const [previewState, setPreviewState] = useState<AmbientState | null>(null);
  const theme: AmbientTheme = themeOverride
    ?? (isAmbientTheme(queryTheme) ? queryTheme : 'dark');
  const forcedState = previewState ?? queryState;

  useEffect(() => {
    if (
      shouldRedirectAmbientToSignIn({
        routerReady: router.isReady,
        sessionStatus: status,
        hasSession: Boolean(session),
        preview,
      })
    ) {
      router.push('/auth/signin');
    }
  }, [session, status, router, preview]);

  const fontClass = useMemo(
    () =>
      `${geistSans.variable} ${geistMono.variable} ${geistSans.className}`,
    []
  );

  if (
    !router.isReady ||
    status === 'loading' ||
    (!session && !preview)
  ) {
    return (
      <div className={fontClass} style={{ minHeight: '100dvh', background: '#0b0c0c' }} />
    );
  }

  return (
    <>
      <Head>
        <title>Ambient - ZeitFlow</title>
        <meta name="description" content="Voice-first ZeitFlow ambient workspace" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="/favicon.ico" />
      </Head>
      <div className={fontClass}>
        <AmbientShell
          theme={theme}
          preview={preview}
          forcedState={forcedState}
          onThemeChange={(nextTheme) => {
            setThemeOverride(nextTheme);
            void router.replace(
              {
                pathname: '/ambient',
                query: { ...router.query, theme: nextTheme },
              },
              undefined,
              { shallow: true }
            );
          }}
          onForcedStateChange={(nextState) => {
            setPreviewState(nextState);
            void router.replace(
              {
                pathname: '/ambient',
                query: { ...router.query, state: nextState, preview: preview ? '1' : undefined },
              },
              undefined,
              { shallow: true }
            );
          }}
        />
      </div>
    </>
  );
}
