import type { AmbientAction, AmbientMachine, AmbientState } from './types';

export const INITIAL_AMBIENT_MACHINE: AmbientMachine = {
  state: 'idle',
  muted: false,
  composer: '',
  partialTranscript: '',
  pendingKeystroke: null,
};

export function statusPillLabel(machine: AmbientMachine): string {
  if (machine.muted && machine.state !== 'review') {
    return 'Muted · Type only';
  }

  switch (machine.state) {
    case 'listening':
      return 'Capturing · Voice';
    case 'thinking':
      return 'Running · MCP';
    case 'speaking':
      return 'Speaking · Audio';
    case 'review':
      return 'Paused · Review';
    case 'idle':
    case 'active':
    default:
      return 'Listening · Mic on';
  }
}

export function statusPillTone(
  machine: AmbientMachine
): 'green' | 'blue' | 'amber' | 'muted' {
  if (machine.muted && machine.state !== 'review') {
    return 'muted';
  }
  if (machine.state === 'thinking') return 'blue';
  if (machine.state === 'review') return 'amber';
  return 'green';
}

export function isVoiceSessionActive(machine: AmbientMachine): boolean {
  if (machine.state === 'review') return true;
  if (machine.muted) return false;
  return (
    machine.state === 'idle' ||
    machine.state === 'listening' ||
    machine.state === 'thinking' ||
    machine.state === 'speaking'
  );
}

function wakeToActive(
  machine: AmbientMachine,
  composer: string,
  pendingKeystroke: string | null
): AmbientMachine {
  return {
    ...machine,
    state: 'active',
    composer,
    pendingKeystroke,
    partialTranscript: '',
  };
}

export function reduceAmbient(
  machine: AmbientMachine,
  action: AmbientAction
): AmbientMachine {
  switch (action.type) {
    case 'voiceTrigger':
      if (machine.muted) return machine;
      if (machine.state === 'idle' || machine.state === 'speaking') {
        return { ...machine, state: 'listening', partialTranscript: '' };
      }
      return machine;

    case 'utteranceEnd':
      if (machine.state !== 'listening') return machine;
      return { ...machine, state: 'thinking' };

    case 'responseStream':
      if (machine.state !== 'thinking') return machine;
      return { ...machine, state: 'speaking' };

    case 'playbackEnd':
      if (machine.state !== 'speaking') return machine;
      return {
        ...machine,
        state: action.needsReview ? 'review' : 'idle',
        partialTranscript: '',
      };

    case 'bargeIn':
      if (machine.state !== 'speaking' || machine.muted) return machine;
      return { ...machine, state: 'listening', partialTranscript: '' };

    case 'printableKey': {
      if (action.key.length !== 1) return machine;
      if (machine.state === 'active') {
        return {
          ...machine,
          composer: machine.composer + action.key,
          pendingKeystroke: action.key,
        };
      }
      const seed =
        machine.state === 'listening'
          ? `${machine.partialTranscript}${action.key}`
          : action.key;
      return wakeToActive(machine, seed, action.key);
    }

    case 'whisperChip':
      return wakeToActive(machine, action.text, null);

    case 'pausedForReview':
      return { ...machine, state: 'review' };

    case 'approve':
    case 'reject':
      if (machine.state !== 'review' && machine.state !== 'active') return machine;
      return { ...machine, state: 'thinking' };

    case 'inspectTrace':
      return wakeToActive(machine, machine.composer, null);

    case 'typedReply':
      if (machine.state !== 'thinking') return machine;
      return { ...machine, state: 'active' };

    case 'escape':
      if (machine.state !== 'active') return machine;
      if (machine.composer.length === 0) {
        return { ...machine, state: 'idle', pendingKeystroke: null };
      }
      return { ...machine, composer: '', pendingKeystroke: null };

    case 'returnToVoice':
    case 'postSpeakingTimeout':
      return {
        ...machine,
        state: 'idle',
        pendingKeystroke: null,
        partialTranscript: '',
      };

    case 'toggleMute':
      return { ...machine, muted: !machine.muted };

    case 'setComposer':
      return { ...machine, composer: action.value };

    case 'setPartial':
      return { ...machine, partialTranscript: action.value };

    case 'consumePendingKeystroke':
      return { ...machine, pendingKeystroke: null };

    case 'forceState':
      return {
        ...machine,
        state: action.state,
        partialTranscript:
          action.state === 'listening'
            ? machine.partialTranscript || 'Run the onboarding workflow'
            : machine.partialTranscript,
      };

    default:
      return machine;
  }
}

export function parseForcedState(value: string | string[] | undefined): AmbientState | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (
    raw === 'idle' ||
    raw === 'listening' ||
    raw === 'thinking' ||
    raw === 'speaking' ||
    raw === 'review' ||
    raw === 'active'
  ) {
    return raw;
  }
  return null;
}
