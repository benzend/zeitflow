import {
  isPrintableKeyEvent,
  shouldToggleMute,
  shouldWakeFromPrintableKey,
} from '@/lib/ambient/shortcuts';

function keyEvent(
  key: string,
  extras: Partial<KeyboardEvent> & { target?: EventTarget | null } = {}
): KeyboardEvent {
  return {
    key,
    code: key === ' ' ? 'Space' : `Key${key.toUpperCase()}`,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: extras.target ?? document.body,
    ...extras,
  } as KeyboardEvent;
}

describe('ambient keyboard shortcuts', () => {
  it('treats unmodified single-character keys as printable wake keys', () => {
    expect(isPrintableKeyEvent(keyEvent('a'))).toBe(true);
    expect(isPrintableKeyEvent(keyEvent('a', { ctrlKey: true }))).toBe(false);
    expect(isPrintableKeyEvent(keyEvent('Enter'))).toBe(false);
  });

  it('wakes from idle on a printable key outside an input', () => {
    expect(shouldWakeFromPrintableKey(keyEvent('z'), 'idle')).toBe(true);
  });

  it('does not treat composer typing as a wake event', () => {
    const input = document.createElement('textarea');
    expect(
      shouldWakeFromPrintableKey(keyEvent('z', { target: input }), 'active')
    ).toBe(false);
  });

  it('toggles mute on Space when focus is not in an input, textarea, or button', () => {
    expect(shouldToggleMute(keyEvent(' '))).toBe(true);

    const input = document.createElement('input');
    expect(shouldToggleMute(keyEvent(' ', { target: input }))).toBe(false);

    const textarea = document.createElement('textarea');
    expect(shouldToggleMute(keyEvent(' ', { target: textarea }))).toBe(false);

    const button = document.createElement('button');
    expect(shouldToggleMute(keyEvent(' ', { target: button }))).toBe(false);
  });
});
