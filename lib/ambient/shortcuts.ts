export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function isButtonTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'BUTTON') return true;
  return target.closest('button') !== null;
}

export function isPrintableKeyEvent(event: KeyboardEvent): boolean {
  return (
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

export function shouldToggleMute(event: KeyboardEvent): boolean {
  if (event.key !== ' ' && event.code !== 'Space') return false;
  if (isEditableTarget(event.target) || isButtonTarget(event.target)) return false;
  return true;
}

export function shouldWakeFromPrintableKey(
  event: KeyboardEvent,
  state: string
): boolean {
  if (!isPrintableKeyEvent(event)) return false;
  if (isEditableTarget(event.target)) return false;
  if (state === 'active' && isEditableTarget(event.target)) return false;
  return state !== 'active' || !isEditableTarget(event.target);
}
