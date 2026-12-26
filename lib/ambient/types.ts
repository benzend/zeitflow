export const AMBIENT_STATES = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'review',
  'active',
] as const;

export type AmbientState = (typeof AMBIENT_STATES)[number];

export type AmbientTheme = 'dark' | 'light';

export type RunStatus =
  | 'queued'
  | 'running'
  | 'paused_for_review'
  | 'completed'
  | 'failed';

export interface AmbientRunStep {
  id: string;
  label: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'paused_for_review';
}

export interface AmbientRun {
  id: string;
  name: string;
  status: RunStatus;
  queuePosition?: number;
  currentStep?: number;
  totalSteps?: number;
  durationLabel?: string;
  failedStep?: string;
  steps: AmbientRunStep[];
}

export interface AmbientMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  run?: AmbientRun;
  trace?: AmbientRunStep[];
}

export interface AmbientMachine {
  state: AmbientState;
  muted: boolean;
  composer: string;
  partialTranscript: string;
  pendingKeystroke: string | null;
}

export type AmbientAction =
  | { type: 'voiceTrigger' }
  | { type: 'utteranceEnd' }
  | { type: 'responseStream' }
  | { type: 'playbackEnd'; needsReview?: boolean }
  | { type: 'bargeIn' }
  | { type: 'printableKey'; key: string }
  | { type: 'whisperChip'; text: string }
  | { type: 'pausedForReview' }
  | { type: 'approve' }
  | { type: 'reject' }
  | { type: 'inspectTrace' }
  | { type: 'typedReply' }
  | { type: 'escape' }
  | { type: 'returnToVoice' }
  | { type: 'postSpeakingTimeout' }
  | { type: 'toggleMute' }
  | { type: 'setComposer'; value: string }
  | { type: 'setPartial'; value: string }
  | { type: 'consumePendingKeystroke' }
  | { type: 'forceState'; state: AmbientState };

export const WHISPER_CHIPS = [
  'Run the latest workflow',
  'What needs my review?',
  'Summarize yesterday\'s runs',
] as const;

export function isAmbientState(value: string | null | undefined): value is AmbientState {
  return AMBIENT_STATES.includes(value as AmbientState);
}

export function isAmbientTheme(value: string | null | undefined): value is AmbientTheme {
  return value === 'dark' || value === 'light';
}
