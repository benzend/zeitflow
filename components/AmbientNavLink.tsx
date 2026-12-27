'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/Button';
import {
  AMBIENT_SESSION_EVENT,
  readAmbientSessionActive,
} from '@/lib/ambient/session-flag';

interface AmbientNavLinkProps {
  className?: string;
}

export default function AmbientNavLink({ className }: AmbientNavLinkProps) {
  const [active, setActive] = useState(false);

  useEffect(() => {
    const sync = () => setActive(readAmbientSessionActive());
    sync();
    window.addEventListener(AMBIENT_SESSION_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AMBIENT_SESSION_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return (
    <Button
      href="/ambient"
      variant="tertiary"
      className={className ?? '!bg-transparent !p-0 underline hover:text-primary-light'}
    >
      Ambient
      {active ? (
        <span
          aria-hidden="true"
          style={{
            display: 'inline-block',
            width: 7,
            height: 7,
            marginLeft: 6,
            borderRadius: '50%',
            background: '#a3e635',
            verticalAlign: 'middle',
          }}
        />
      ) : null}
    </Button>
  );
}
