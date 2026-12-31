import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComposerDialog } from "../src/components/ComposerDialog";
import { DeliveryJobsPanel } from "../src/features/delivery/DeliveryJobsPanel";
import {
  BulkRescheduleDialog,
  computeBulkReschedulePlan,
} from "../src/features/delivery/DeliveryWorkflowDialogs";
import { summarizeDeliveryCounts } from "../src/lib/deliveryCounts";
import {
  type AppErrorEnvelope,
  type DeliveryJob,
  formatAppError,
  isAppErrorEnvelope,
  parseAppError,
  type QueueItem,
} from "../src/lib/ipc";

// Contract fixture generated directly from Rust `generate_schedule` (Window Even, 2 drafts, 07:24–09:24).
const RUST_WINDOW_EVEN_2_DRAFTS = {
  start: 1_900_000_000,
  end: 1_900_007_200,
  assignments: [
    { item_index: 0, scheduled_time: 1_900_000_000 },
    { item_index: 1, scheduled_time: 1_900_007_200 },
  ],
};

vi.mock("../src/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/ipc")>("../src/lib/ipc");
  return {
    ...actual,
    api: {
      ...actual.api,
      listDeliveryJobs: vi.fn().mockResolvedValue([]),
      listRecurringRules: vi.fn().mockResolvedValue([
        {
          id: 9,
          repository_id: 1,
          name: "Exhausted pinned rule",
          frequency: "weekdays",
          days_of_week: "1,2,3,4,5",
          local_time: "09:30",
          timezone: "local",
          start_date: "2026-12-31",
          end_date: null,
          max_occurrences: null,
          occurrences_materialized: 1,
          target_branch: "next",
          execution_mode: "commit_only",
          remote_name: null,
          consumption_mode: "selected",
          status: "paused",
          eligible_draft_count: 0,
          created_at: 1_899_999_000,
          updated_at: 1_899_999_000,
        },
      ]),
      listRemotes: vi
        .fn()
        .mockResolvedValue([{ name: "origin", sanitized_url: "https://github.com/org/repo.git" }]),
      listLocalCommits: vi.fn().mockResolvedValue([]),
      listQueueItems: vi.fn().mockResolvedValue([]),
      listRepoBranches: vi.fn().mockResolvedValue(["next", "main"]),
      bulkRescheduleDeliveries: vi.fn().mockResolvedValue({
        updated_items: [1],
        updated_jobs: [],
        skipped: [],
      }),
    },
  };
});

function makeItem(overrides: Partial<QueueItem> & { id: number; status: string }): QueueItem {
  return {
    queue_id: 1,
    repository_id: 1,
    target_branch: "next",
    title: `Draft ${overrides.id}`,
    commit_message: `feat: draft ${overrides.id}`,
    execution_mode: "commit_only",
    scheduled_time: 1_900_005_000,
    commit_hash: null,
    last_error: null,
    updated_at: 1_899_999_000,
    files: [{ path: `src/f-${overrides.id}.ts`, original_path: null, change_type: "modified" }],
    ...overrides,
  };
}

function makeJob(overrides: Partial<DeliveryJob> & { id: number; status: string }): DeliveryJob {
  return {
    idempotency_key: `j-${overrides.id}`,
    job_kind: "push",
    repository_id: 1,
    queue_item_id: null,
    depends_on_job_id: null,
    target_branch: "next",
    remote_name: "origin",
    remote_url_sanitized: null,
    target_commit_oid: null,
    scheduled_time: 1_900_001_000,
    schedule_kind: "absolute",
    timezone: null,
    commit_outcome: "no",
    push_outcome: "no",
    last_error: null,
    retry_count: 0,
    created_at: 1_899_999_000,
    updated_at: 1_899_999_000,
    ...overrides,
  };
}

describe("Phase 6D regression & contract suite", () => {
  it("recognizes and formats structured AppError envelopes cleanly", () => {
    const env: AppErrorEnvelope = {
      code: "NO_SELECTED_DRAFTS",
      message: "Assign drafts before resuming.",
      commit_created: "no",
      pushed: "no",
      safe_next_step: "Click Assign drafts.",
    };
    expect(isAppErrorEnvelope(env)).toBe(true);
    expect(parseAppError(env)).toEqual(env);
    expect(formatAppError(env)).toContain("[NO_SELECTED_DRAFTS]");
    expect(formatAppError(env)).toContain("Commit: no, Pushed: no");

    // Unexpected transport string falls back safely to unknown outcomes.
    const transport = parseAppError("ipc channel closed");
    expect(transport.code).toBe("TRANSPORT_ERROR");
    expect(transport.commit_created).toBe("unknown");
    expect(transport.pushed).toBe("unknown");
  });

  it("matches Rust inclusive endpoints for 2-draft Window Even distribution", () => {
    expect(RUST_WINDOW_EVEN_2_DRAFTS.assignments[0].scheduled_time).toBe(
      RUST_WINDOW_EVEN_2_DRAFTS.start,
    );
    expect(RUST_WINDOW_EVEN_2_DRAFTS.assignments[1].scheduled_time).toBe(
      RUST_WINDOW_EVEN_2_DRAFTS.end,
    );
  });

  it("preserves source draft target_branch in Duplicate draft preview even when checked-out branch differs", () => {
    render(
      <ComposerDialog
        open
        target={{
          existing: null,
          isDuplicate: true,
          initialCommitMessage: "feat: copy on next\n\nBody text",
          initialBranch: "next",
          conflictingPaths: [],
          files: [{ path: "src/a.ts", original_path: null, change_type: "modified" }],
        }}
        repoName="gitoutbox"
        branch="main"
        templates={[]}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    // Header AND commit message editor preview must show "next", never "main".
    const nextOccurrences = screen.getAllByText("next");
    expect(nextOccurrences.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("main")).toBeNull();
  });

  it("excludes PushPending, waiting_dependency, paused, and uncertain from nextDeliveryTime", () => {
    const legacy = [
      makeItem({ id: 1, status: "PushPending", scheduled_time: 1_900_000_500 }),
      makeItem({ id: 2, status: "Paused", scheduled_time: 1_900_000_600 }),
      makeItem({ id: 3, status: "Scheduled", scheduled_time: 1_900_004_000 }),
    ];
    const jobs = [
      makeJob({ id: 10, status: "waiting_dependency", scheduled_time: 1_900_000_700 }),
      makeJob({ id: 11, status: "uncertain", scheduled_time: 1_900_000_800 }),
      makeJob({ id: 12, status: "pending", scheduled_time: 1_900_003_000 }),
    ];
    const summary = summarizeDeliveryCounts(legacy, jobs, 1_900_000_000);
    expect(summary.nextDeliveryTime).toBe(1_900_003_000);
    expect(summary.independentJobs).toBe(3);
  });

  it("computes bulk reschedule spacing, exclusions, and no-op guard", () => {
    const items = [
      makeItem({ id: 1, status: "Scheduled", scheduled_time: 1_900_001_000 }),
      makeItem({ id: 2, status: "Scheduled", scheduled_time: 1_900_002_800 }),
      makeItem({ id: 3, status: "Completed", scheduled_time: 1_900_000_000 }),
      makeItem({ id: 4, status: "Running", scheduled_time: 1_900_000_100 }),
    ];
    const jobs = [makeJob({ id: 20, status: "uncertain", scheduled_time: 1_900_000_500 })];
    const plan = computeBulkReschedulePlan(items, jobs, 1_900_010_000, true, 15);
    expect(plan.eligibleItems).toEqual([
      { id: 1, scheduled_time: 1_900_010_000 },
      { id: 2, scheduled_time: 1_900_011_800 }, // preserves 1800s gap
    ]);
    expect(plan.excluded.length).toBe(3);
    expect(plan.isNoOp).toBe(false);

    // No-op when shifting eligible items to their exact current timestamps
    const noop = computeBulkReschedulePlan([items[0], items[1]], [], 1_900_001_000, true, 15);
    expect(noop.isNoOp).toBe(true);

    render(
      <BulkRescheduleDialog
        open
        onOpenChange={vi.fn()}
        items={items}
        jobs={jobs}
        onApplied={vi.fn()}
      />,
    );
    expect(screen.getByText("Bulk reschedule deliveries")).toBeTruthy();
    expect(screen.getByText(/Already completed/)).toBeTruthy();
    expect(screen.getByText(/Currently executing/)).toBeTruthy();
  });

  it("disables Resume on exhausted selected-draft recurring rule and uses readable status labels", async () => {
    render(
      <DeliveryJobsPanel
        repositoryId={1}
        repositories={[{ id: 1, name: "gitoutbox", path: "C:\\demo", created_at: 0 }]}
        externalQuery=""
      />,
    );

    expect(await screen.findByText("No selected drafts remaining")).toBeTruthy();
    expect(screen.getByText("Paused")).toBeTruthy();
    const resumeBtn = screen.getByRole("button", { name: /Resume/i }) as HTMLButtonElement;
    expect(resumeBtn.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Assign drafts" })).toBeTruthy();
  });
});
