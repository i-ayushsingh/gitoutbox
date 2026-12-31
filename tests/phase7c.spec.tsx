import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ScheduleComposer } from "../src/components/ScheduleComposer";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";
import { AttemptHistorySection } from "../src/features/delivery/AttemptHistorySection";
import {
  BulkRescheduleDialog,
  computeBulkReschedulePlan,
} from "../src/features/delivery/DeliveryWorkflowDialogs";
import type { DeliveryJob, ExecutionAttempt, QueueItem } from "../src/lib/ipc";

const mockResolveUncertainAttempt = vi.fn().mockResolvedValue(undefined);
const mockCheckRemoteForItem = vi.fn();
const mockGetExecutionAttempts = vi.fn();

vi.mock("../src/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/ipc")>("../src/lib/ipc");
  return {
    ...actual,
    api: {
      ...actual.api,
      getExecutionAttempts: (...args: unknown[]) => mockGetExecutionAttempts(...args),
      resolveUncertainAttempt: (...args: unknown[]) => mockResolveUncertainAttempt(...args),
      checkRemoteForItem: (...args: unknown[]) => mockCheckRemoteForItem(...args),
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
            interval_start: number;
            interval_seconds: number;
            exact_times: number[];
          }) => {
            const base =
              req.mode === "interval"
                ? req.interval_start
                : req.mode === "window"
                  ? req.window_start
                  : (req.exact_times[0] ?? 1_900_000_020);
            const step = req.mode === "interval" ? Math.max(60, req.interval_seconds || 600) : 600;
            return Array.from({ length: req.item_count }, (_, idx) => ({
              item_index: idx,
              scheduled_time: base + idx * step,
            }));
          },
        ),
    },
  };
});

describe("Phase 7C recovery, bulk reschedule & push preview", () => {
  it("requires explicit warning acknowledgement and typed reason for manual push override", async () => {
    const attempt: ExecutionAttempt = {
      id: 77,
      idempotency_key: "k-77",
      queue_item_id: 10,
      delivery_job_id: null,
      repository_id: 1,
      target_branch: "next",
      snapshot_id: null,
      snapshot_revision: null,
      expected_parent_head: null,
      expected_commit_tree: null,
      pre_commit_head: "1111111111111111111111111111111111111111",
      post_commit_head: "2222222222222222222222222222222222222222",
      phase: "uncertain",
      commit_outcome: "yes",
      push_outcome: "unknown",
      error_code: "PUSH_TIMEOUT",
      sanitized_error: "Push timed out after 60s.",
      recovery_hint: "Check remote first.",
      created_at: 1_800_000_000,
      updated_at: 1_800_000_060,
    };
    mockGetExecutionAttempts.mockResolvedValue([attempt]);
    mockCheckRemoteForItem.mockResolvedValue({
      status: "unconfirmed",
      exact_match: false,
      remote_tip_oid: "3333333333333333333333333333333333333333",
      detail: "Remote branch tip differs; inconclusive.",
    });

    render(<AttemptHistorySection itemId={10} />);

    await waitFor(() => expect(screen.getByText("Check remote")).toBeTruthy());
    fireEvent.click(screen.getByText("Check remote"));
    await waitFor(() =>
      expect(screen.getByText(/Remote verification was inconclusive/i)).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("Manual resolution…"));
    const submitBtn = screen.getByRole("button", { name: "Save manual resolution" });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Manual resolution reason"), {
      target: { value: "Verified commit present on remote via web UI" },
    });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox"));
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(mockResolveUncertainAttempt).toHaveBeenCalledWith(
        77,
        "confirm_pushed",
        "2222222222222222222222222222222222222222",
        true,
        "Verified commit present on remote via web UI",
      );
    });
  });

  it("distinguishes manually resolved attempts from remotely verified attempts", async () => {
    mockGetExecutionAttempts.mockResolvedValue([
      {
        id: 88,
        idempotency_key: "k-88",
        queue_item_id: 10,
        delivery_job_id: null,
        repository_id: 1,
        target_branch: "next",
        snapshot_id: null,
        snapshot_revision: null,
        expected_parent_head: null,
        expected_commit_tree: null,
        pre_commit_head: null,
        post_commit_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        phase: "completed",
        commit_outcome: "yes",
        push_outcome: "yes",
        error_code: "PUSH_TIMEOUT",
        sanitized_error:
          "Push timed out. | Resolution (manual_override): Manually marked pushed. Reason: checked mirror",
        recovery_hint: "manual_override",
        created_at: 1_800_000_000,
        updated_at: 1_800_000_060,
      },
      {
        id: 89,
        idempotency_key: "k-89",
        queue_item_id: 10,
        delivery_job_id: null,
        repository_id: 1,
        target_branch: "next",
        snapshot_id: null,
        snapshot_revision: null,
        expected_parent_head: null,
        expected_commit_tree: null,
        pre_commit_head: null,
        post_commit_head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        phase: "completed",
        commit_outcome: "yes",
        push_outcome: "yes",
        error_code: null,
        sanitized_error: "Resolution (remote_verified): confirmed",
        recovery_hint: "remote_verified",
        created_at: 1_800_000_100,
        updated_at: 1_800_000_160,
      },
    ]);

    render(<AttemptHistorySection itemId={10} />);
    await waitFor(() => expect(screen.getByTestId("attempt-manual-override-88")).toBeTruthy());
    expect(screen.getByTestId("attempt-remote-verified-89")).toBeTruthy();
  });

  it("excludes unchanged rows in bulk reschedule and avoids raw internal status strings", () => {
    const t0 = 1_900_000_020; // exact minute start (:00); +20s is same minute bucket!
    const items: QueueItem[] = [
      {
        id: 1,
        queue_id: 1,
        repository_id: 1,
        title: "First",
        commit_message: "First",
        target_branch: "main",
        status: "Scheduled",
        scheduled_time: t0,
        execution_mode: "commit_only",
        last_error: null,
        commit_hash: null,
        files: [],
        created_at: t0 - 100,
        updated_at: t0 - 100,
      },
      {
        id: 2,
        queue_id: 1,
        repository_id: 1,
        title: "Pending push item",
        commit_message: "Pending push item",
        target_branch: "main",
        status: "PushPending",
        scheduled_time: t0 + 300,
        execution_mode: "commit_and_push",
        last_error: null,
        commit_hash: "cccccccccccccccccccccccccccccccccccccccc",
        files: [],
        created_at: t0 - 100,
        updated_at: t0 - 100,
      },
    ];
    const jobs: DeliveryJob[] = [
      {
        id: 5,
        idempotency_key: "j-5",
        job_kind: "push",
        repository_id: 1,
        queue_item_id: null,
        depends_on_job_id: null,
        target_branch: "main",
        remote_name: "origin",
        remote_url_sanitized: null,
        target_commit_oid: null,
        status: "uncertain",
        scheduled_time: t0 + 600,
        schedule_kind: "absolute",
        commit_outcome: "yes",
        push_outcome: "unknown",
        last_error: null,
        created_at: t0,
        updated_at: t0,
      },
    ];

    const plan = computeBulkReschedulePlan(items, jobs, t0 + 20, true, 15);
    expect(plan.isNoOp).toBe(true);
    expect(plan.unchanged.length).toBe(1);
    expect(plan.eligibleItems.length).toBe(0);
    expect(plan.excluded.length).toBe(2);
    expect(plan.excluded.every((e) => !e.reason?.includes("PushPending"))).toBe(true);
    expect(plan.excluded.some((e) => e.reason?.includes("Needs remote check"))).toBe(true);

    render(
      <AppearanceProvider>
        <BulkRescheduleDialog
          open={true}
          onOpenChange={() => {}}
          items={items}
          jobs={jobs}
          onApplied={() => {}}
        />
      </AppearanceProvider>,
    );
    expect(screen.getByRole("button", { name: /Reschedule/i }).hasAttribute("disabled")).toBe(
      false, // default anchor is +60min from now, so different minute from 1_900_000_020
    );
  });

  it("renders explicit final push timestamp, remote, branch, and delay in ScheduleComposer preview", async () => {
    const drafts: QueueItem[] = [
      {
        id: 1,
        queue_id: 1,
        repository_id: 1,
        title: "feat: first commit",
        commit_message: "feat: first commit",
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
        title: "feat: second commit",
        commit_message: "feat: second commit",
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

    const select = screen.getByLabelText("Delivery operation");
    fireEvent.change(select, { target: { value: "batch_push_at_end" } });

    await waitFor(() => {
      expect(screen.getByTestId("schedule-push-preview")).toBeTruthy();
    });
    const pushPreview = screen.getByTestId("schedule-push-preview");
    expect(pushPreview.textContent).toContain("Push to origin/next");
    expect(pushPreview.textContent).toContain("Depends on commit #2");
  });
});
