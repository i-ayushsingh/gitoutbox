import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { makeQueueItem, makeRepo } from "./helpers/fixtures";

const { computeScheduleMock, getExecutionModeMock } = vi.hoisted(() => ({
  computeScheduleMock: vi.fn(
    async (input: { item_count: number; window_start?: number; exact_times?: number[] }) => {
      const base = input.exact_times?.[0] ?? input.window_start ?? 1_900_000_000;
      return Array.from({ length: input.item_count }, (_, i) => ({
        item_index: i,
        scheduled_time: base + i * 300,
      }));
    },
  ),
  getExecutionModeMock: vi.fn(async () => "push_at_end"),
}));

vi.mock("../src/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/ipc")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      computeSchedule: computeScheduleMock,
      getExecutionMode: getExecutionModeMock,
      listRepositories: vi.fn(async () => [makeRepo()]),
      listActivityEvents: vi.fn(async () => [
        {
          id: 1,
          ts: 1_750_000_000,
          level: "error",
          repository_id: 1,
          queue_item_id: 10,
          event_type: "push_failed",
          message: "Failed pushing https://user:secret_tok@github.com/org/repo.git",
          metadata: "Authorization: Bearer super_secret_token",
          commit_message: "feat: add scheduler",
          commit_hash: "abcdef1234567890",
        },
      ]),
    },
  };
});

import { ActivityView } from "../src/components/ActivityView";
import { DeliveryInspector } from "../src/components/layout/DeliveryInspector";
import { ScheduleComposer } from "../src/components/ScheduleComposer";
import { TemplatesView } from "../src/components/TemplatesView";
import { TooltipProvider } from "../src/components/ui";
import { OutboxCalendarView, OutboxListView } from "../src/features/outbox/OutboxCalendarAndList";
import {
  buildMonthGrid,
  buildWeekDays,
  formatLocalDateKey,
  parseLocalDateTime,
  seededOrder,
  toEpochSeconds,
} from "../src/features/scheduling/scheduleUtils";

describe("scheduleUtils", () => {
  it("validates local dates strictly, including leap days and Feb 30 rejection", () => {
    expect(parseLocalDateTime("2028-02-29", "09:30")).not.toBeNull();
    expect(parseLocalDateTime("2027-02-29", "09:30")).toBeNull();
    expect(parseLocalDateTime("2026-02-30", "12:00")).toBeNull();
    expect(toEpochSeconds("2026-05-10", "14:15")).toBeTypeOf("number");
  });

  it("builds 42-cell month grids, 7-day weeks, and deterministic seeded shuffles", () => {
    const month = buildMonthGrid(2026, 11, new Date(2026, 11, 15));
    expect(month).toHaveLength(42);
    expect(month.some((c) => c.isToday && c.dayNum === 15)).toBe(true);

    const week = buildWeekDays(new Date(2026, 11, 30), new Date(2026, 11, 30));
    expect(week).toHaveLength(7);
    expect(week.some((d) => d.key === formatLocalDateKey(new Date(2026, 11, 30)))).toBe(true);

    expect(seededOrder(10, 42)).toEqual(seededOrder(10, 42));
  });
});

describe("ScheduleComposer", () => {
  it("shows multi-draft planner, reorders drafts, and persists exact reviewed preview", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn(async () => {});
    const drafts = [
      makeQueueItem({ id: 1, title: "feat: first" }),
      makeQueueItem({ id: 2, title: "fix: second" }),
    ];

    render(
      <TooltipProvider>
        <ScheduleComposer open drafts={drafts} onClose={vi.fn()} onConfirm={onConfirm} />
      </TooltipProvider>,
    );

    await waitFor(() => expect(computeScheduleMock).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "Move draft 2 up" }));
    await waitFor(() =>
      expect(screen.getByText(/Delivery mode: Push at end/i)).toBeInTheDocument(),
    );

    const saveBtn = screen.getByRole("button", { name: "Schedule 2 drafts" });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    await user.click(saveBtn);

    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    const submitted = onConfirm.mock.calls[0][0] as { item_id: number }[];
    expect(submitted.map((x) => x.item_id)).toEqual([2, 1]);
  });
});

describe("Outbox Calendar, List, and Recovery Inspector", () => {
  it("renders Calendar and sortable List without mutating items", async () => {
    const user = userEvent.setup();
    const nowSec = Math.floor(Date.now() / 1000);
    const items = [
      makeQueueItem({ id: 10, title: "Beta task", scheduled_time: nowSec + 3600 }),
      makeQueueItem({ id: 11, title: "Alpha task", scheduled_time: nowSec + 7200 }),
    ];
    const reposById = new Map([[1, makeRepo()]]);
    const onSelect = vi.fn();

    const { rerender } = render(
      <OutboxCalendarView
        items={items}
        reposById={reposById}
        selectedId={null}
        onSelect={onSelect}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Beta task/i }));
    expect(onSelect).toHaveBeenCalledWith(10);

    await user.click(screen.getByRole("button", { name: "week" }));
    expect(screen.getByText("Alpha task")).toBeInTheDocument();

    rerender(
      <OutboxListView items={items} reposById={reposById} selectedId={null} onSelect={onSelect} />,
    );
    expect(screen.getByText(/does not change scheduled execution order/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Commit message/i }));
    expect(screen.getByText("Alpha task")).toBeInTheDocument();
  });

  it("shows PushPending recovery guidance preventing duplicate commits", () => {
    const item = makeQueueItem({
      id: 7,
      status: "PushPending",
      commit_hash: "1234567890abcdef",
      last_error: "Network timeout pushing branch",
    });

    render(
      <DeliveryInspector item={item} repo={makeRepo()} onClose={vi.fn()} onOpenRepo={vi.fn()} />,
    );
    expect(screen.getByText("Push pending recovery")).toBeInTheDocument();
    expect(screen.getByText(/Yes \(12345678\)/)).toBeInTheDocument();
    expect(screen.getByText(/Unknown — verify remote or retry push/i)).toBeInTheDocument();
  });
});

describe("ActivityView and TemplatesView (Phase 4H)", () => {
  it("redacts credentials and auth headers in Activity inspector diagnostics", async () => {
    const user = userEvent.setup();
    render(<ActivityView repositories={[makeRepo()]} />);

    await waitFor(() => expect(screen.getByText("Execution failed")).toBeInTheDocument());
    await user.click(screen.getByText("Execution failed"));
    expect(screen.getAllByText(/\[REDACTED\]/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/secret_tok/)).not.toBeInTheDocument();
    expect(screen.queryByText(/super_secret_token/)).not.toBeInTheDocument();
  });

  it("inserts template variables, previews samples, and loads starter templates", async () => {
    const user = userEvent.setup();
    render(
      <TemplatesView
        templates={[{ name: "Basic", template: "chore: update {filename}" }]}
        onRefresh={vi.fn()}
        onCreate={vi.fn(async () => {})}
        onUpdate={vi.fn(async () => {})}
        onDuplicate={vi.fn(async () => {})}
        onDelete={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByText("chore: update DraftsView.tsx")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Sample preview context"), "multi");
    expect(screen.getByText(/placeholder labels/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Starter templates" }));
    expect(screen.getByText("Multi-file maintenance")).toBeInTheDocument();
  });
});
