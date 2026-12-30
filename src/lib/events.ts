/**
 * Shared typed Tauri backend event subscription layer (Phase 5H).
 *
 * - Debounces burst invalidation events cleanly.
 * - Prevents duplicate subscriptions and listener leaks.
 * - Safe no-op in non-Tauri browser/Vitest environments.
 */

export type EventName =
  "repo:status" | "queue:changed" | "job:updated" | "scheduler:state" | "activity:appended";

export interface RepoStatusPayload {
  repository_id: number;
  branch: string | null;
  ts: number;
}

export interface QueueChangedPayload {
  repository_id: number | null;
  item_id: number | null;
  reason: string;
  ts: number;
}

export interface JobUpdatedPayload {
  job_id: number;
  repository_id: number;
  job_kind: string;
  status: string;
  ts: number;
}

export interface SchedulerStatePayload {
  paused: boolean;
  shutting_down: boolean;
  drift_note: string | null;
  ts: number;
}

export interface ActivityAppendedPayload {
  level: string;
  event_type: string;
  repository_id: number | null;
  queue_item_id: number | null;
  message: string;
  ts: number;
}

export interface EventPayloadMap {
  "repo:status": RepoStatusPayload;
  "queue:changed": QueueChangedPayload;
  "job:updated": JobUpdatedPayload;
  "scheduler:state": SchedulerStatePayload;
  "activity:appended": ActivityAppendedPayload;
}

type Unlisten = () => void;

const activeListeners = new Map<string, number>();

export function activeEventSubscriptionCount(): number {
  let total = 0;
  for (const v of activeListeners.values()) total += v;
  return total;
}

/**
 * Subscribe to a typed Tauri event with optional burst debouncing.
 * Always returns a synchronous cleanup function safe for React `useEffect`.
 */
export function subscribeEvent<K extends EventName>(
  event: K,
  handler: (payload: EventPayloadMap[K]) => void,
  debounceMs = 150,
): Unlisten {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unlistenFn: Unlisten | null = null;

  const currentCount = activeListeners.get(event) ?? 0;
  activeListeners.set(event, currentCount + 1);

  const invokeHandler = (payload: EventPayloadMap[K]) => {
    if (disposed) return;
    if (debounceMs <= 0) {
      handler(payload);
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!disposed) handler(payload);
    }, debounceMs);
  };

  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    import("@tauri-apps/api/event")
      .then(({ listen }) => {
        if (disposed) return;
        return listen<EventPayloadMap[K]>(event, (ev) => {
          invokeHandler(ev.payload);
        });
      })
      .then((fn) => {
        if (!fn) return;
        if (disposed) {
          fn();
        } else {
          unlistenFn = fn;
        }
      })
      .catch(() => {
        // Ignore in mocked/headless environments without event plugin bridge.
      });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    }
    const count = activeListeners.get(event) ?? 0;
    if (count <= 1) activeListeners.delete(event);
    else activeListeners.set(event, count - 1);
  };
}
