'use client';

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { DEMO_RUNS, reviewRun } from '@/lib/ambient/demo-runs';
import {
  isVoiceSessionActive,
  INITIAL_AMBIENT_MACHINE,
  reduceAmbient,
  statusPillLabel,
  statusPillTone,
} from '@/lib/ambient/state-machine';
import {
  isEditableTarget,
  isPrintableKeyEvent,
  shouldToggleMute,
} from '@/lib/ambient/shortcuts';
import { prefersReducedMotion } from '@/lib/ambient/reduced-motion';
import { setAmbientSessionActive } from '@/lib/ambient/session-flag';
import type {
  AmbientMessage,
  AmbientRun,
  AmbientState,
} from '@/lib/ambient/types';

interface UseAmbientSessionOptions {
  forcedState?: AmbientState | null;
  composerRef: RefObject<HTMLTextAreaElement | null>;
}

function createId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useAmbientSession({
  forcedState = null,
  composerRef,
}: UseAmbientSessionOptions) {
  const [machine, dispatch] = useReducer(reduceAmbient, INITIAL_AMBIENT_MACHINE);
  const [messages, setMessages] = useState<AmbientMessage[]>([]);
  const [runs, setRuns] = useState<AmbientRun[]>(DEMO_RUNS);
  const [audioLevel, setAudioLevel] = useState(0);
  const [keystrokePulse, setKeystrokePulse] = useState(0);
  const [inspectingTrace, setInspectingTrace] = useState(false);
  const timers = useRef<number[]>([]);
  const speakingTimer = useRef<number | null>(null);
  const previewLocked = Boolean(forcedState);

  const clearTimers = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
    if (speakingTimer.current) {
      window.clearTimeout(speakingTimer.current);
      speakingTimer.current = null;
    }
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timers.current.push(id);
    return id;
  }, []);

  const appendAssistant = useCallback((text: string, run?: AmbientRun) => {
    setMessages((prev) => [
      ...prev,
      { id: createId('asst'), role: 'assistant', text, run },
    ]);
  }, []);

  const beginThinking = useCallback(
    (userText: string, options?: { review?: boolean; stayActive?: boolean }) => {
      setMessages((prev) => [
        ...prev,
        { id: createId('user'), role: 'user', text: userText },
      ]);
      dispatch({ type: 'forceState', state: 'thinking' });

      schedule(() => {
        if (options?.review || /review/i.test(userText)) {
          dispatch({ type: 'pausedForReview' });
          appendAssistant('Invoice approval is paused for review.', reviewRun());
          return;
        }

        dispatch({ type: 'responseStream' });
        const reply = `Working through “${userText}”. I queued the matching ZeitFlow run and will keep you posted.`;
        appendAssistant(reply, DEMO_RUNS[1]);

        schedule(() => {
          if (options?.stayActive) {
            dispatch({ type: 'forceState', state: 'active' });
          } else {
            dispatch({ type: 'playbackEnd' });
          }
        }, 2200);
      }, 1100);
    },
    [appendAssistant, schedule]
  );

  useEffect(() => {
    if (forcedState) {
      dispatch({ type: 'forceState', state: forcedState });
    }
  }, [forcedState]);

  useEffect(() => {
    setAmbientSessionActive(isVoiceSessionActive(machine));
    return () => setAmbientSessionActive(false);
  }, [machine]);

  useEffect(() => {
    if (previewLocked || machine.state !== 'speaking') return;
    speakingTimer.current = window.setTimeout(() => {
      dispatch({ type: 'postSpeakingTimeout' });
    }, 30000);
    return () => {
      if (speakingTimer.current) window.clearTimeout(speakingTimer.current);
    };
  }, [machine.state, previewLocked]);

  useEffect(() => {
    if (machine.state !== 'listening') {
      return;
    }

    let raf = 0;
    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let cancelled = false;
    const started = Date.now();
    const localTimers: number[] = [];
    const reducedMotion = prefersReducedMotion(window);

    const tickFake = () => {
      if (cancelled) return;
      const t = (Date.now() - started) / 180;
      setAudioLevel(0.35 + Math.abs(Math.sin(t)) * 0.5);
      if (!reducedMotion) {
        raf = window.requestAnimationFrame(tickFake);
      }
    };

    const startMic = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        audioContext = new AudioContext();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const loop = () => {
          if (cancelled) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          setAudioLevel(Math.min(1, Math.sqrt(sum / data.length) * 3));
          if (!reducedMotion) {
            raf = window.requestAnimationFrame(loop);
          }
        };
        loop();
      } catch {
        if (!reducedMotion) {
          tickFake();
        }
      }
    };

    void startMic();

    if (!previewLocked) {
      const partials = ['Run the', 'Run the onboarding', 'Run the onboarding workflow'];
      partials.forEach((text, index) => {
        localTimers.push(
          window.setTimeout(() => dispatch({ type: 'setPartial', value: text }), 280 * (index + 1))
        );
      });
      localTimers.push(
        window.setTimeout(() => {
          dispatch({ type: 'utteranceEnd' });
          beginThinking('Run the onboarding workflow');
        }, 1600)
      );
    } else {
      dispatch({ type: 'setPartial', value: 'Run the onboarding workflow' });
      if (!reducedMotion) {
        tickFake();
      }
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      localTimers.forEach((id) => window.clearTimeout(id));
      stream?.getTracks().forEach((track) => track.stop());
      void audioContext?.close();
    };
  }, [beginThinking, machine.state, previewLocked]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldToggleMute(event)) {
        event.preventDefault();
        dispatch({ type: 'toggleMute' });
        return;
      }

      if (event.key === 'Escape') {
        if (machine.state === 'active') {
          event.preventDefault();
          dispatch({ type: 'escape' });
          if (machine.composer.length > 0) {
            composerRef.current?.blur();
          }
        }
        return;
      }

      if (!isPrintableKeyEvent(event) || isEditableTarget(event.target)) {
        return;
      }

      if (machine.state !== 'active') {
        event.preventDefault();
        dispatch({ type: 'printableKey', key: event.key });
        setKeystrokePulse(0.14);
        return;
      }

      event.preventDefault();
      dispatch({ type: 'setComposer', value: machine.composer + event.key });
      setKeystrokePulse(0.14);
      composerRef.current?.focus();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [composerRef, machine.composer, machine.state]);

  useEffect(() => {
    if (machine.state !== 'active') return;
    const node = composerRef.current;
    if (!node) return;
    node.focus();
    const length = node.value.length;
    node.setSelectionRange(length, length);
  }, [composerRef, machine.state, machine.pendingKeystroke, machine.composer]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const submitComposer = useCallback(() => {
    const text = machine.composer.trim();
    if (!text) return;
    dispatch({ type: 'setComposer', value: '' });
    beginThinking(text, { stayActive: true, review: /review/i.test(text) });
  }, [beginThinking, machine.composer]);

  const completeApprovedRun = useCallback((runId: string) => {
    setRuns((prev) =>
      prev.map((run) =>
        run.id === runId
          ? {
              ...run,
              status: 'completed',
              currentStep: 3,
              totalSteps: 3,
              durationLabel: '3 steps · 2.4s',
              steps: run.steps.map((step) => ({ ...step, status: 'completed' })),
            }
          : run
      )
    );
  }, []);

  const approve = useCallback(
    (runId: string) => {
      const stayActive = machine.state === 'active';
      setRuns((prev) =>
        prev.map((run) =>
          run.id === runId
            ? {
                ...run,
                status: 'running',
                currentStep: 3,
                totalSteps: 3,
                steps: run.steps.map((step, index) => ({
                  ...step,
                  status: index < 2 ? 'completed' : 'running',
                })),
              }
            : run
        )
      );

      if (stayActive) {
        appendAssistant('Approved. The invoice workflow is resuming.');
        schedule(() => completeApprovedRun(runId), 1200);
        return;
      }

      dispatch({ type: 'approve' });
      schedule(() => {
        dispatch({ type: 'forceState', state: 'active' });
        appendAssistant('Approved. The invoice workflow is resuming.');
        schedule(() => completeApprovedRun(runId), 1200);
      }, 900);
    },
    [appendAssistant, completeApprovedRun, machine.state, schedule]
  );

  const reject = useCallback(
    (runId: string) => {
      setRuns((prev) =>
        prev.map((run) =>
          run.id === runId
            ? { ...run, status: 'failed', failedStep: 'Human review' }
            : run
        )
      );
      dispatch({ type: 'reject' });
      schedule(() => {
        dispatch({ type: 'typedReply' });
        appendAssistant('Rejected. The paused run was stopped.');
      }, 900);
    },
    [appendAssistant, schedule]
  );

  const inspectTrace = useCallback((runId: string) => {
    const run = runs.find((item) => item.id === runId) ?? reviewRun();
    setInspectingTrace(true);
    setMessages((prev) => [
      ...prev,
      {
        id: createId('trace'),
        role: 'assistant',
        text: `Trace for ${run.name}`,
        run,
        trace: run.steps,
      },
    ]);
    dispatch({ type: 'inspectTrace' });
  }, [runs]);

  const retry = useCallback(
    (runId: string) => {
      setRuns((prev) =>
        prev.map((run) =>
          run.id === runId ? { ...run, status: 'running', currentStep: 1 } : run
        )
      );
      dispatch({ type: 'forceState', state: 'thinking' });
      schedule(() => {
        dispatch({ type: 'responseStream' });
        appendAssistant('Retrying the failed run.');
        schedule(() => dispatch({ type: 'playbackEnd' }), 1600);
      }, 900);
    },
    [appendAssistant, schedule]
  );

  const pill = useMemo(
    () => ({
      label: statusPillLabel(machine),
      tone: statusPillTone(machine),
    }),
    [machine]
  );

  return {
    machine,
    messages,
    runs,
    audioLevel:
      machine.state === 'listening'
        ? prefersReducedMotion()
          ? Math.max(audioLevel, 0.45)
          : audioLevel
        : 0,
    keystrokePulse,
    inspectingTrace,
    pill,
    dispatch,
    submitComposer,
    approve,
    reject,
    inspectTrace,
    retry,
    startListening: () => dispatch({ type: 'voiceTrigger' }),
    whisper: (text: string) => dispatch({ type: 'whisperChip', text }),
    returnToVoice: () => dispatch({ type: 'returnToVoice' }),
    toggleMute: () => dispatch({ type: 'toggleMute' }),
    bargeIn: () => dispatch({ type: 'bargeIn' }),
  };
}
