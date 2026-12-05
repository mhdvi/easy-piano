/*
  Keeps the screen on while the app is open, so it does not dim in the middle of a song.
  Uses the Screen Wake Lock API (Chrome/Edge/Samsung on Android, Safari on iOS 16.4+).
  The browser drops the lock whenever the app is hidden, so it is asked for again when the
  app comes back, and on a tap in case the browser wants one first.
*/

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', cb: () => void): void;
}

let sentinel: WakeLockSentinelLike | null = null;
let wanted = false;
let pending = false;

async function acquire() {
  const api = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!api || !wanted || pending || document.visibilityState !== 'visible') return;
  if (sentinel && !sentinel.released) return;
  pending = true;
  try {
    sentinel = await api.request('screen');
    sentinel.addEventListener('release', () => {
      sentinel = null;
    });
  } catch {
    // not allowed right now (e.g. battery saver); try again on the next tap or return
  } finally {
    pending = false;
  }
}

const onVisible = () => void acquire();

export function keepScreenOn(on: boolean) {
  if (on === wanted) return;
  wanted = on;
  if (on) {
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pointerdown', onVisible);
    void acquire();
  } else {
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pointerdown', onVisible);
    void sentinel?.release().catch(() => undefined);
    sentinel = null;
  }
}
