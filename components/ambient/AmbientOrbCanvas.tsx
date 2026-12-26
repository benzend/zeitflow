'use client';

import { useEffect, useRef } from 'react';
import { drawAmbientOrb, lerp } from '@/lib/ambient/orb-renderer';
import {
  prefersReducedMotion,
  REDUCED_MOTION_FRAME_TIME,
  shouldStartOrbAnimation,
} from '@/lib/ambient/reduced-motion';
import type { AmbientState, AmbientTheme } from '@/lib/ambient/types';

interface AmbientOrbCanvasProps {
  state: AmbientState;
  theme: AmbientTheme;
  audioLevel?: number;
  keystrokePulse?: number;
}

export default function AmbientOrbCanvas({
  state,
  theme,
  audioLevel = 0,
  keystrokePulse = 0,
}: AmbientOrbCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef(audioLevel);
  const pulseRef = useRef(keystrokePulse);
  const smoothedAudio = useRef(0);
  const pulseBoost = useRef(0);

  useEffect(() => {
    audioRef.current = audioLevel;
  }, [audioLevel]);

  useEffect(() => {
    pulseRef.current = keystrokePulse;
  }, [keystrokePulse]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let frame = 0;
    let running = true;
    const reduced = prefersReducedMotion(window);

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = window.innerWidth;
      const height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const paint = (time: number) => {
      smoothedAudio.current = lerp(smoothedAudio.current, audioRef.current, 0.18);
      if (pulseRef.current > 0) {
        pulseBoost.current = Math.max(pulseBoost.current, pulseRef.current);
      }
      pulseBoost.current *= 0.92;
      drawAmbientOrb(ctx, {
        width: window.innerWidth,
        height: window.innerHeight,
        time,
        state,
        theme,
        audioLevel: smoothedAudio.current,
        pulseBoost: state === 'active' ? pulseBoost.current : 0,
      });
    };

    const renderStatic = () => {
      resize();
      paint(REDUCED_MOTION_FRAME_TIME);
    };

    const loop = (now: number) => {
      if (!running) return;
      paint(now / 1000);
      frame = window.requestAnimationFrame(loop);
    };

    const onResize = () => {
      resize();
      if (!shouldStartOrbAnimation(reduced)) {
        paint(REDUCED_MOTION_FRAME_TIME);
      }
    };

    resize();

    if (!shouldStartOrbAnimation(reduced)) {
      renderStatic();
    } else {
      frame = window.requestAnimationFrame(loop);
    }

    window.addEventListener('resize', onResize);
    return () => {
      running = false;
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    };
  }, [state, theme]);

  return (
    <canvas
      ref={canvasRef}
      className="ambient-orb-canvas"
      aria-hidden="true"
    />
  );
}
