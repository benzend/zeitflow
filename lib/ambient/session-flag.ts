export const AMBIENT_SESSION_KEY = 'zeitflow-ambient-active';
export const AMBIENT_SESSION_EVENT = 'zeitflow-ambient';

export function setAmbientSessionActive(active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (active) {
      window.sessionStorage.setItem(AMBIENT_SESSION_KEY, '1');
    } else {
      window.sessionStorage.removeItem(AMBIENT_SESSION_KEY);
    }
    window.dispatchEvent(new Event(AMBIENT_SESSION_EVENT));
  } catch {
    // Ignore storage access failures in private browsing.
  }
}

export function readAmbientSessionActive(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(AMBIENT_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}
