import { vi } from "vitest";

export type InvokeHandler = (cmd: string, args?: Record<string, unknown>) => unknown;

/**
 * Create a lightweight deterministic mock for `@tauri-apps/api/core` `invoke`.
 */
export function createInvokeMock(handler: InvokeHandler) {
  return vi.fn(async (cmd: string, args?: Record<string, unknown>) => handler(cmd, args));
}

/**
 * Create a lightweight mock for `@tauri-apps/api/event` `listen` + emitter helper.
 */
export function createEventMock() {
  const listeners = new Map<string, Array<(event: { payload: unknown }) => void>>();

  const listen = vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
    const list = listeners.get(name) ?? [];
    list.push(cb);
    listeners.set(name, list);
    return () => {
      const current = listeners.get(name) ?? [];
      listeners.set(
        name,
        current.filter((fn) => fn !== cb),
      );
    };
  });

  const emit = (name: string, payload: unknown) => {
    for (const cb of listeners.get(name) ?? []) {
      cb({ payload });
    }
  };

  return { listen, emit, listeners };
}
