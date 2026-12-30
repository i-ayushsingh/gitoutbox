import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DraftsView } from "../src/components/DraftsView";
import { ScheduleComposer } from "../src/components/ScheduleComposer";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";
import {
  formatShortTime,
  isAttentionStatus,
  isPushPendingStatus,
  toEpochSeconds,
  validateSchedulePreviewResponse,
} from "../src/features/scheduling/scheduleUtils";
import type { QueueItem } from "../src/lib/ipc";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

/**
 * Contract-faithful mirror of crates/gitoutbox-core/src/scheduler.rs
 * used exclusively inside tests to verify frontend request/response parity.
 */
function mirrorRustSchedule(input: {
  mode: string;
  distribution: string;
  item_count: number;
  exact_times: number[];
  window_start: number;
  window_end: number;
  interval_start: number;
  interval_seconds: number;
  days: {
    day_start: number;
    window_start_offset: number;
    window_end_offset: number;
    item_count: number;
  }[];
  min_gap_seconds: number;
  seed: number | null;
}): { item_index: number; scheduled_time: number }[] {
  const n = input.item_count;
  if (n === 0) throw new Error("No items to schedule");
  if (input.mode === "exact") {
    return input.exact_times.map((t, i) => ({ item_index: i, scheduled_time: t }));
  }
  if (input.mode === "interval") {
    return Array.from({ length: n }, (_, i) => ({
      item_index: i,
      scheduled_time: input.interval_start + i * input.interval_seconds,
    }));
  }
  const spreadEven = (start: number, end: number, count: number) => {
    if (count === 1) return [start];
    const step = Math.floor((end - start) / (count - 1));
    return Array.from({ length: count }, (_, i) => (i === count - 1 ? end : start + i * step));
  };
  const spreadVar = (start: number, end: number, count: number, minGap: number, seed: number) => {
    if (count === 1) return [start];
    const free = end - start - minGap * (count - 1);
    if (free <= 0) throw new Error("Window too small");
    let st = seed >>> 0 || 1;
    const rand = () => {
      st = (st * 1664525 + 1013904223) >>> 0;
      return st / 4294967296 + 0.01;
    };
    const w = Array.from({ length: count + 1 }, rand);
    const total = w.reduce((a, b) => a + b, 0);
    const slots = w.map((x) => Math.round((x / total) * free));
    const ts: number[] = [];
    let cur = start + slots[0];
    for (let i = 0; i < count; i++) {
      ts.push(Math.min(end, cur));
      if (i < count - 1) cur += minGap + slots[i + 1];
    }
    return ts;
  };
  if (input.mode === "window") {
    const ts =
      input.distribution === "even"
        ? spreadEven(input.window_start, input.window_end, n)
        : spreadVar(
            input.window_start,
            input.window_end,
            n,
            Math.max(60, input.min_gap_seconds),
            input.seed ?? 42,
          );
    return ts.map((t, i) => ({ item_index: i, scheduled_time: t }));
  }
  if (input.mode === "multiday") {
    const out: { item_index: number; scheduled_time: number }[] = [];
    let idx = 0;
    input.days.forEach((d, dayIdx) => {
      if (d.item_count === 0) return;
      const s = d.day_start + d.window_start_offset;
      const e = d.day_start + d.window_end_offset;
      const ts =
        input.distribution === "even"
          ? spreadEven(s, e, d.item_count)
          : spreadVar(
              s,
              e,
              d.item_count,
              Math.max(60, input.min_gap_seconds),
              (input.seed ?? 42) + dayIdx,
            );
      for (const t of ts) {
        out.push({ item_index: idx++, scheduled_time: t });
      }
    });
    return out;
  }
  throw new Error(`Invalid mode: ${input.mode}`);
}

function makeDraft(id: number, title: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    repository_id: 1,
    title,
    commit_message: title,
    target_branch: "next",
    status: "Draft",
    scheduled_time: null,
    execution_mode: "commit_only",
    last_error: null,
    commit_hash: null,
    files: [{ path: `src/file-${id}.ts`, original_path: null, change_type: "modified" }],
    created_at: 1700000000,
    updated_at: 1700000000,
    ...overrides,
  };
}

describe("Phase 4J.1 — scheduling correctness & status consistency", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_execution_mode") return "commit_only";
      if (cmd === "compute_schedule") {
        return mirrorRustSchedule(args?.input as Parameters<typeof mirrorRustSchedule>[0]);
      }
      return null;
    });
  });

  it("rejects invalid/inconsistent backend preview responses before confirmation", () => {
    const start = toEpochSeconds("2026-12-31", "09:00") ?? 0;
    const end = toEpochSeconds("2026-12-31", "17:00") ?? 0;
    const day0 = toEpochSeconds("2026-12-31", "00:00") ?? 0;
    const day1 = toEpochSeconds("2027-01-01", "00:00") ?? 0;

    // Wrong count
    expect(() =>
      validateSchedulePreviewResponse({
        mode: "window",
        itemCount: 3,
        orderedIds: [1, 2, 3],
        response: [{ item_index: 0, scheduled_time: start }],
        windowStart: start,
        windowEnd: end,
      }),
    ).toThrow(/expected 3/i);

    // Out-of-window timestamp
    expect(() =>
      validateSchedulePreviewResponse({
        mode: "window",
        itemCount: 1,
        orderedIds: [1],
        response: [{ item_index: 0, scheduled_time: start - 60 }],
        windowStart: start,
        windowEnd: end,
      }),
    ).toThrow(/outside the configured window/i);

    // Multi-day allocation mismatch (all 3 crammed onto day 0!)
    expect(() =>
      validateSchedulePreviewResponse({
        mode: "multiday",
        itemCount: 3,
        orderedIds: [1, 2, 3],
        response: [
          { item_index: 0, scheduled_time: start },
          { item_index: 1, scheduled_time: start + 1200 },
          { item_index: 2, scheduled_time: start + 2400 },
        ],
        days: [
          { day_start: day0, window_start_offset: 32400, window_end_offset: 61200, item_count: 1 },
          { day_start: day1, window_start_offset: 32400, window_end_offset: 61200, item_count: 2 },
        ],
      }),
    ).toThrow(/allocation mismatch/i);

    // Duplicate item_index
    expect(() =>
      validateSchedulePreviewResponse({
        mode: "exact",
        itemCount: 2,
        orderedIds: [1, 2],
        response: [
          { item_index: 0, scheduled_time: start },
          { item_index: 0, scheduled_time: start + 60 },
        ],
      }),
    ).toThrow(/duplicate/i);
  });

  it("blocks confirmation on invalid multi-day mock response and prevents stale race overwrites", async () => {
    const drafts = [makeDraft(1, "one"), makeDraft(2, "two"), makeDraft(3, "three")];
    let resolveSlow: ((v: { item_index: number; scheduled_time: number }[]) => void) | null = null;

    mockInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_execution_mode") return Promise.resolve("commit_only");
      if (cmd === "compute_schedule") {
        const inp = args?.input as Parameters<typeof mirrorRustSchedule>[0];
        if (inp.mode === "window") {
          return new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return Promise.resolve(mirrorRustSchedule(inp));
      }
      return Promise.resolve(null);
    });

    render(
      <AppearanceProvider>
        <ScheduleComposer open drafts={drafts} onClose={() => {}} onConfirm={async () => {}} />
      </AppearanceProvider>,
    );

    // Switch rapidly from Window (pending slow response) to Multi-day (fast response)
    fireEvent.click(screen.getByRole("button", { name: "Multi-day" }));

    await waitFor(() => {
      expect(screen.getByText(/across 3 days/i)).toBeInTheDocument();
    });

    const multidayBtn = screen.getByRole("button", { name: "Schedule 3 drafts" });
    expect(multidayBtn).not.toBeDisabled();

    // Now resolve the stale slow Window response — preview must NOT revert to 1 day!
    resolveSlow?.([
      { item_index: 0, scheduled_time: toEpochSeconds("2026-12-31", "01:49") ?? 0 },
      { item_index: 1, scheduled_time: toEpochSeconds("2026-12-31", "02:09") ?? 0 },
      { item_index: 2, scheduled_time: toEpochSeconds("2026-12-31", "02:29") ?? 0 },
    ]);

    await waitFor(() => {
      expect(screen.getByText(/across 3 days/i)).toBeInTheDocument();
    });
  });

  it("blocks Schedule button when backend returns invalid multi-day times", async () => {
    const drafts = [makeDraft(1, "one"), makeDraft(2, "two"), makeDraft(3, "three")];
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_execution_mode") return "commit_only";
      if (cmd === "compute_schedule") {
        const inp = args?.input as Parameters<typeof mirrorRustSchedule>[0];
        if (inp.mode === "multiday") {
          const badBase = toEpochSeconds("2026-12-31", "01:49") ?? 0;
          return [
            { item_index: 0, scheduled_time: badBase },
            { item_index: 1, scheduled_time: badBase + 1200 },
            { item_index: 2, scheduled_time: badBase + 2400 },
          ];
        }
        return mirrorRustSchedule(inp);
      }
      return null;
    });

    render(
      <AppearanceProvider>
        <ScheduleComposer open drafts={drafts} onClose={() => {}} onConfirm={async () => {}} />
      </AppearanceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Multi-day" }));

    expect(
      await screen.findByText(/outside the configured multi-day windows/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Schedule 3 drafts" })).toBeDisabled();
  });

  it("guards dirty composition when clicking Change in Settings", async () => {
    const draft = makeDraft(1, "feat: guard settings nav");
    const onOpenSettings = vi.fn();
    render(
      <AppearanceProvider>
        <ScheduleComposer
          open
          drafts={[draft]}
          onClose={() => {}}
          onConfirm={async () => {}}
          onOpenSettings={onOpenSettings}
        />
      </AppearanceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Interval" }));
    fireEvent.click(screen.getByRole("button", { name: /Change in Settings/i }));

    expect(onOpenSettings).not.toHaveBeenCalled();
    expect(await screen.findByText(/unsaved schedule changes/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Discard/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("prevents duplicate submissions on double-click of Confirm", async () => {
    const draft = makeDraft(1, "feat: single submit");
    let calls = 0;
    let release!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          calls += 1;
          release = resolve;
        }),
    );

    render(
      <AppearanceProvider>
        <ScheduleComposer open drafts={[draft]} onClose={() => {}} onConfirm={onConfirm} />
      </AppearanceProvider>,
    );

    const btn = await screen.findByRole("button", { name: "Schedule draft" });
    await waitFor(() => expect(btn).not.toBeDisabled());
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(calls).toBe(1);
    release();
  });

  it("keeps Interval across midnight and 12h/24h formatting consistent", () => {
    const start = toEpochSeconds("2026-12-31", "23:45") ?? 0;
    const res = mirrorRustSchedule({
      mode: "interval",
      distribution: "even",
      item_count: 3,
      exact_times: [],
      window_start: 0,
      window_end: 0,
      interval_start: start,
      interval_seconds: 1200,
      days: [],
      min_gap_seconds: 60,
      seed: null,
    });
    expect(formatShortTime(res[0].scheduled_time, "24h")).toContain("23:45");
    expect(formatShortTime(res[1].scheduled_time, "24h")).toContain("00:05");
    expect(formatShortTime(res[2].scheduled_time, "24h")).toContain("00:25");
    expect(formatShortTime(res[1].scheduled_time, "12h")).toMatch(/12:05/i);
  });

  it("classifies PushPending as Push retry pending (not Needs review / Attention)", () => {
    expect(isAttentionStatus("Paused")).toBe(true);
    expect(isAttentionStatus("Failed")).toBe(true);
    expect(isAttentionStatus("PushPending")).toBe(false);
    expect(isPushPendingStatus("PushPending")).toBe(true);

    const pushPendingItem = makeDraft(99, "chore: retry push", {
      status: "PushPending",
      last_error: "Network timeout while pushing to origin",
      commit_hash: "abcdef12",
      scheduled_time: Math.floor(Date.now() / 1000) + 600,
    });

    render(
      <AppearanceProvider>
        <DraftsView
          items={[pushPendingItem]}
          repoPath="C:\\dev\\repo"
          onQueueChanged={() => {}}
          onEdit={() => {}}
          onRemove={() => {}}
          onSchedule={() => {}}
          onReschedule={() => {}}
          onReturnToDraft={() => {}}
          onRunNow={() => {}}
        />
      </AppearanceProvider>,
    );

    expect(screen.getByText("Push retry pending")).toBeInTheDocument();
    expect(screen.queryByText("Needs review")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Attention/i })).toHaveTextContent("0");
    expect(screen.getByRole("tab", { name: /Executing/i })).toHaveTextContent("1");
  });
});
