import {
  INITIAL_AMBIENT_MACHINE,
  reduceAmbient,
  statusPillLabel,
} from '@/lib/ambient/state-machine';
import type { AmbientMachine } from '@/lib/ambient/types';

function machine(overrides: Partial<AmbientMachine> = {}): AmbientMachine {
  return { ...INITIAL_AMBIENT_MACHINE, ...overrides };
}

describe('ambient state machine', () => {
  it('starts idle and enters listening on a voice trigger', () => {
    const next = reduceAmbient(INITIAL_AMBIENT_MACHINE, { type: 'voiceTrigger' });
    expect(next.state).toBe('listening');
    expect(statusPillLabel(next)).toBe('Capturing · Voice');
  });

  it('moves listening → thinking → speaking → idle', () => {
    let current = reduceAmbient(INITIAL_AMBIENT_MACHINE, { type: 'voiceTrigger' });
    current = reduceAmbient(current, { type: 'utteranceEnd' });
    expect(current.state).toBe('thinking');
    expect(statusPillLabel(current)).toBe('Running · MCP');

    current = reduceAmbient(current, { type: 'responseStream' });
    expect(current.state).toBe('speaking');
    expect(statusPillLabel(current)).toBe('Speaking · Audio');

    current = reduceAmbient(current, { type: 'playbackEnd' });
    expect(current.state).toBe('idle');
    expect(statusPillLabel(current)).toBe('Listening · Mic on');
  });

  it('opens the review gate from paused_for_review and resumes through thinking', () => {
    let current = reduceAmbient(machine({ state: 'thinking' }), { type: 'pausedForReview' });
    expect(current.state).toBe('review');
    expect(statusPillLabel(current)).toBe('Paused · Review');

    current = reduceAmbient(current, { type: 'approve' });
    expect(current.state).toBe('thinking');

    current = reduceAmbient(machine({ state: 'review' }), { type: 'reject' });
    expect(current.state).toBe('thinking');
  });

  it('wakes into active from a printable key and seeds the composer', () => {
    const fromIdle = reduceAmbient(INITIAL_AMBIENT_MACHINE, {
      type: 'printableKey',
      key: 'r',
    });
    expect(fromIdle.state).toBe('active');
    expect(fromIdle.composer).toBe('r');

    const fromListening = reduceAmbient(
      machine({ state: 'listening', partialTranscript: 'Run the' }),
      { type: 'printableKey', key: ' ' }
    );
    expect(fromListening.state).toBe('active');
    expect(fromListening.composer).toBe('Run the ');
  });

  it('returns to idle on Esc when the composer is empty and clears text otherwise', () => {
    const cleared = reduceAmbient(
      machine({ state: 'active', composer: 'hello' }),
      { type: 'escape' }
    );
    expect(cleared.state).toBe('active');
    expect(cleared.composer).toBe('');

    const idle = reduceAmbient(machine({ state: 'active', composer: '' }), {
      type: 'escape',
    });
    expect(idle.state).toBe('idle');
  });

  it('toggles mute and reports the type-only pill', () => {
    const muted = reduceAmbient(INITIAL_AMBIENT_MACHINE, { type: 'toggleMute' });
    expect(muted.muted).toBe(true);
    expect(statusPillLabel(muted)).toBe('Muted · Type only');
  });

  it('returns to voice from active and times out after speaking', () => {
    expect(
      reduceAmbient(machine({ state: 'active' }), { type: 'returnToVoice' }).state
    ).toBe('idle');
    expect(
      reduceAmbient(machine({ state: 'speaking' }), { type: 'postSpeakingTimeout' }).state
    ).toBe('idle');
  });

  it('lets a whisper chip and inspect-trace action enter active', () => {
    const whispered = reduceAmbient(INITIAL_AMBIENT_MACHINE, {
      type: 'whisperChip',
      text: 'What needs my review?',
    });
    expect(whispered.state).toBe('active');
    expect(whispered.composer).toBe('What needs my review?');

    const traced = reduceAmbient(machine({ state: 'review' }), { type: 'inspectTrace' });
    expect(traced.state).toBe('active');
  });
});
