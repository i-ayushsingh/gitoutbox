import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DeliveryInspector } from "../src/components/layout/DeliveryInspector";
import { ScheduleComposer } from "../src/components/ScheduleComposer";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";
import { AttemptHistorySection } from "../src/features/delivery/AttemptHistorySection";
import type { ExecutionAttempt, QueueItem } from "../src/lib/ipc";

const mockGetExecutionAttempts = vi.fn();

vi.mock("../src/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/ipc")>("../src/lib/ipc");
  return {
    ...actual,
    api: {
      ...actual.api,
      getExecutionAttempts: (...args: unknown[]) => mockGetExecutionAttempts(...args),
      listRemotes: vi
        .fn()
        .mockResolvedValue([
          { name: "origin", sanitized_url: "https://github.com/example/repo.git" },
        ]),
      getExecutionMode: vi.fn().mockResolvedValue("commit_only"),
      computeSchedule: vi
        .fn()
        .mockImplementation(
          async (req: {
            mode: string;
            item_count: number;
            window_start: number;
            window_end: number;
            interval_start: number;
            interval_seconds: number;
            exact_times: number[];
          }) => {
            if (req.mode === "window" && req.item_count === 2) {
              return [
                { item_index: 0, scheduled_time: req.window_start },
                { item_index: 1, scheduled_time: req.window_end },
              ];
            }
            const base =
              req.mode === "interval"
                ? req.interval_start
                : req.mode === "window"
                  ? req.window_start
                  : (req.exact_times[0] ?? 1_900_000_020);
            return Array.from({ length: req.item_count }, (_, idx) => ({
              item_index: idx,
              scheduled_time: base + idx * 7200,
            }));
          },
        ),
    },
  };
});

describe("Phase 8B defect regressions (QA8-01..04)", () => {
  it("QA8-01 & QA8-04: shows Manual (unverified) for manual resolution and hides raw identifier", async () => {
    const manualAttempt: ExecutionAttempt = {
      id: 101,
      idempotency_key: "m-101",
      queue_item_id: 5,
      delivery_job_id: null,
      repository_id: 1,
      target_branch: "next",
      snapshot_id: null,
      snapshot_revision: 1,
      expected_parent_head: null,
      expected_commit_tree: null,
      pre_commit_head: null,
      post_commit_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      phase: "completed",
      commit_outcome: "yes",
      push_outcome: "manual_override",
      resolution_source: "manual_override",
      error_code: "PUSH_TIMEOUT",
      sanitized_error: "Push timed out. | Manually resolved without confirmed remote match.",
      recovery_hint: "Manually resolved without remote verification.",
      created_at: 1_800_000_000,
      updated_at: 1_800_000_060,
    };
    mockGetExecutionAttempts.mockResolvedValue([manualAttempt]);

    render(<AttemptHistorySection itemId={5} />);
    await waitFor(() => expect(screen.getByText("Pushed: Manual (unverified)")).toBeTruthy());
    expect(screen.queryByText("Pushed: yes")).toBeNull();
    expect(screen.getByTestId("attempt-manual-override-101")).toBeTruthy();
  });

  it("QA8-04: manual resolution dialog avoids exposing internal manual_override string", async () => {
    mockGetExecutionAttempts.mockResolvedValue([
      {
        id: 102,
        idempotency_key: "m-102",
        queue_item_id: 5,
        delivery_job_id: null,
        repository_id: 1,
        target_branch: "next",
        snapshot_id: null,
        snapshot_revision: 1,
        expected_parent_head: null,
        expected_commit_tree: null,
        pre_commit_head: null,
        post_commit_head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        phase: "uncertain",
        commit_outcome: "yes",
        push_outcome: "unknown",
        resolution_source: null,
        error_code: "PUSH_TIMEOUT",
        sanitized_error: "Timed out",
        recovery_hint: null,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_060,
      },
    ]);

    render(<AttemptHistorySection itemId={5} />);
    await waitFor(() => expect(screen.getByText("Manual resolution…")).toBeTruthy());
    fireEvent.click(screen.getByText("Manual resolution…"));
    expect(screen.queryByText(/manual_override/)).toBeNull();
    expect(screen.getByRole("button", { name: "Save manual resolution" })).toBeTruthy();
  });

  it("QA8-02: DeliveryInspector derives push outcome from matching attempt instead of blindly saying Not pushed", async () => {
    mockGetExecutionAttempts.mockResolvedValue([
      {
        id: 201,
        idempotency_key: "att-match",
        queue_item_id: 21,
        delivery_job_id: null,
        repository_id: 1,
        target_branch: "next",
        snapshot_id: null,
        snapshot_revision: 1,
        expected_parent_head: null,
        expected_commit_tree: null,
        pre_commit_head: null,
        post_commit_head: "8f3c21ab90de1234567890abcdef1234567890ab",
        phase: "completed",
        commit_outcome: "yes",
        push_outcome: "manual_override",
        resolution_source: "manual_override",
        error_code: null,
        sanitized_error: null,
        recovery_hint: null,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_060,
      },
    ]);

    const item: QueueItem = {
      id: 21,
      queue_id: 1,
      repository_id: 1,
      title: "Paused with prior manual override",
      commit_message: "Paused with prior manual override",
      target_branch: "next",
      status: "Paused",
      scheduled_time: 1_800_000_000,
      execution_mode: "commit_and_push",
      last_error: "Paused for review",
      commit_hash: "8f3c21ab90de1234567890abcdef1234567890ab",
      files: [],
      created_at: 1_800_000_000,
      updated_at: 1_800_000_060,
    };

    render(
      <AppearanceProvider>
        <DeliveryInspector item={item} repo={null} onClose={() => {}} onOpenRepo={() => {}} />
      </AppearanceProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText("Manually resolved (remote unverified)")).toBeTruthy(),
    );
    expect(screen.queryByText("Not pushed")).toBeNull();
  });

  it("QA8-03: ScheduleComposer summary includes final push delay and operation count", async () => {
    const drafts: QueueItem[] = [
      {
        id: 1,
        queue_id: 1,
        repository_id: 1,
        title: "Commit #1",
        commit_message: "Commit #1",
        target_branch: "next",
        status: "Draft",
        scheduled_time: null,
        execution_mode: "commit_only",
        last_error: null,
        commit_hash: null,
        files: [],
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
      },
      {
        id: 2,
        queue_id: 1,
        repository_id: 1,
        title: "Commit #2",
        commit_message: "Commit #2",
        target_branch: "next",
        status: "Draft",
        scheduled_time: null,
        execution_mode: "commit_only",
        last_error: null,
        commit_hash: null,
        files: [],
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
      },
    ];

    render(
      <AppearanceProvider>
        <ScheduleComposer
          open={true}
          repositoryId={1}
          drafts={drafts}
          onClose={() => {}}
          onConfirm={async () => {}}
        />
      </AppearanceProvider>,
    );

    fireEvent.change(screen.getByLabelText("Delivery operation"), {
      target: { value: "batch_push_at_end" },
    });

    await waitFor(() => {
      expect(screen.getAllByText(/2 commits \+ 1 push/i).length).toBe(2);
    });
    // Default window is 2h + default 30m push delay => 2h 30m span!
    expect(screen.getAllByText(/2h 30m/i).length).toBeGreaterThanOrEqual(1);
  });
});
