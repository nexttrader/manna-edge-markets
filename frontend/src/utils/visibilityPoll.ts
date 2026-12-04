import { API_BASE } from '../config';
import { invalidateActiveSetupsCache } from './activeSetupsClient';

const SIGNAL_SSE_EVENT_TYPES = new Set([
  'setup_created',
  'setup_entered',
  'setup_resolved',
  'setup_invalidated',
  'run_complete'
]);

const sseListeners = new Set<() => void>();
let sharedEventSource: EventSource | null = null;
let sseDebounceTimer: number | null = null;

function dispatchSignalWakeup(): void {
  if (sseDebounceTimer !== null) {
    window.clearTimeout(sseDebounceTimer);
  }
  sseDebounceTimer = window.setTimeout(() => {
    sseDebounceTimer = null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    invalidateActiveSetupsCache();
    sseListeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  }, 250);
}

function ensureSharedSseConnected(): void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  if (sharedEventSource || sseListeners.size === 0) return;

  try {
    const es = new EventSource(`${API_BASE}/api/events`);
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data);
        if (parsed?.type && SIGNAL_SSE_EVENT_TYPES.has(parsed.type)) {
          dispatchSignalWakeup();
        }
      } catch {}
    };
    sharedEventSource = es;
  } catch {}
}

function teardownSharedSseIfUnused(): void {
  if (sseListeners.size > 0) return;
  if (sseDebounceTimer !== null) {
    window.clearTimeout(sseDebounceTimer);
    sseDebounceTimer = null;
  }
  if (sharedEventSource) {
    sharedEventSource.close();
    sharedEventSource = null;
  }
}

export interface VisibilityPollOptions {
  immediate?: boolean;
  wakeOnSseEvents?: boolean;
}

/**
 * Runs a polling callback at `intervalMs` only while the browser tab is visible,
 * automatically syncing when the tab becomes visible again and optionally waking
 * immediately on live SSE trade lifecycle events.
 */
export function startVisibilityPoll(
  callback: () => void,
  intervalMs: number,
  options: VisibilityPollOptions = {}
): () => void {
  const { immediate = true, wakeOnSseEvents = false } = options;
  let lastRunAt = 0;

  const run = () => {
    lastRunAt = Date.now();
    callback();
  };

  if (immediate && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
    run();
  }

  const timer = window.setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    run();
  }, intervalMs);

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      const staleThreshold = Math.min(intervalMs, 5_000);
      if (Date.now() - lastRunAt >= staleThreshold) {
        run();
      }
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  if (wakeOnSseEvents) {
    sseListeners.add(run);
    ensureSharedSseConnected();
  }

  return () => {
    window.clearInterval(timer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (wakeOnSseEvents) {
      sseListeners.delete(run);
      teardownSharedSseIfUnused();
    }
  };
}
