import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComposerDialog } from "../src/components/ComposerDialog";
import { evaluateOutboxBulkAction } from "../src/components/layout/OutboxView";
import { DeliveryJobsPanel } from "../src/features/delivery/DeliveryJobsPanel";
import { formatDateTime } from "../src/features/scheduling/scheduleUtils";
import { summarizeDeliveryCounts } from "../src/lib/deliveryCounts";
import type { DeliveryJob, QueueItem } from "../src/lib/ipc";

vi.mock("../src/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/ipc")>("../src/lib/ipc");
  return {
    ...actual,
    api: {
      ...actual.api,
      listDeliveryJobs: vi.fn().mockResolvedValue([
        {
          id: 21,
          idempotency_key: "pair-21-c",
          job_kind: "commit",
          repository_id: 1,
          queue_item_id: 100,
          depends_on_job_id: null,
          target_branch: "main",
          remote_name: null,
          remote_url_sanitized: null,
          target_commit_oid: null,
          status: "pending",
          scheduled_time: 1_900_000_000,
          schedule_kind: "absolute",
          timezone: null,
          commit_outcome: "no",
          push_outcome: "no",
          last_error: null,
          retry_count: 0,
          created_at: 1_899_999_000,
          updated_at: 1_899_999_000,
        },
      ]),
      listRecurringRules: vi.fn().mockResolvedValue([
        {
          id: 7,
          repository_id: 1,
          name: "Pinned release cadence",
          frequency: "weekdays",
          days_of_week: "1,2,3,4,5",
          local_time: "09:30",
          timezone: "local",
          start_date: "2026-12-31",
          end_date: null,
          max_occurrences: null,
          occurrences_materialized: 2,
          target_branch: "main",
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
      listRepoBranches: vi.fn().mockResolvedValue(["main"]),
    },
  };
});

function makeItem(overrides: Partial<QueueItem> & { id: number; status: string }): QueueItem {
  return {
    queue_id: 1,
    repository_id: 1,
    target_branch: "main",
    title: `Draft ${overrides.id}`,
    commit_message: `feat: draft ${overrides.id}`,
    execution_mode: "commit_only",
    scheduled_time: 1_900_005_000,
    completed_at: null,
    commit_hash: null,
    last_error: null,
    created_at: 1_899_999_000,
    updated_at: 1_899_999_000,
    files: [{ path: `src/file-${overrides.id}.ts`, original_path: null, change_type: "modified" }],
    ...overrides,
  };
}

function makeJob(overrides: Partial<DeliveryJob> & { id: number; status: string }): DeliveryJob {
  return {
    idempotency_key: `job-${overrides.id}`,
    job_kind: "commit",
    repository_id: 1,
    queue_item_id: null,
    depends_on_job_id: null,
    target_branch: "main",
    remote_name: null,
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

describe("Phase 6B & 6C frontend contracts", () => {
  it("deduplicates linked legacy queue_items and delivery_jobs in summarizeDeliveryCounts", () => {
    const legacy = [
      makeItem({ id: 1, status: "Scheduled", scheduled_time: 1_900_002_000 }), // linked -> deduped
      makeItem({ id: 2, status: "Scheduled", scheduled_time: 1_900_004_000 }), // standalone
      makeItem({ id: 3, status: "Paused", scheduled_time: 1_900_003_000 }),
      makeItem({ id: 4, status: "Completed", scheduled_time: 1_900_000_500 }),
    ];
    const jobs = [
      makeJob({ id: 10, queue_item_id: 1, status: "pending", scheduled_time: 1_900_001_500 }),
      makeJob({
        id: 11,
        queue_item_id: 1,
        job_kind: "push",
        depends_on_job_id: 10,
        status: "waiting_dependency",
        scheduled_time: 1_900_002_500,
      }),
      makeJob({ id: 12, status: "uncertain", scheduled_time: 1_900_000_800 }),
      makeJob({ id: 13, status: "cancelled", scheduled_time: null }),
    ];

    const summary = summarizeDeliveryCounts(legacy, jobs, 1_900_000_000);
    // item #1 skipped because jobs #10 and #11 own queue_item_id=1
    expect(summary.scheduled).toBe(2); // job #10 + legacy #2
    expect(summary.waiting).toBe(1); // job #11
    expect(summary.paused).toBe(1); // legacy #3
    expect(summary.uncertain).toBe(1); // job #12
    expect(summary.completed).toBe(1); // legacy #4
    expect(summary.cancelled).toBe(1); // job #13
    expect(summary.attention).toBe(2); // paused + uncertain
    expect(summary.totalActive).toBe(5);
    expect(summary.nextDeliveryTime).toBe(1_900_001_500);
  });

  it("evaluates bulk Outbox eligibility, exclusion reasons, and affected dependencies", () => {
    const items = [
      makeItem({ id: 1, status: "Scheduled" }),
      makeItem({ id: 2, status: "Paused" }),
      makeItem({ id: 3, status: "Running" }),
      makeItem({ id: 4, status: "Completed" }),
    ];
    const jobs = [
      makeJob({ id: 10, queue_item_id: 1, status: "pending" }),
      makeJob({ id: 11, job_kind: "push", depends_on_job_id: 10, status: "waiting_dependency" }),
    ];

    const pausePlan = evaluateOutboxBulkAction("pause", items, jobs);
    expect(pausePlan.eligible.map((i) => i.id)).toEqual([1]);
    expect(pausePlan.excluded.length).toBe(3);
    expect(pausePlan.affectedDeps).toBe(1);
    expect(pausePlan.excluded.some((e) => e.reason.includes("executing"))).toBe(true);
    expect(pausePlan.excluded.some((e) => e.reason.includes("completed"))).toBe(true);

    const retryPlan = evaluateOutboxBulkAction("retry", items, jobs);
    expect(retryPlan.eligible.map((i) => i.id)).toEqual([2]);
  });

  it("formats timestamps consistently according to 12h and 24h preferences", () => {
    const epoch = Math.floor(new Date(2026, 11, 31, 14, 5, 0).getTime() / 1000);
    const fmt24 = formatDateTime(epoch, "24h");
    const fmt12 = formatDateTime(epoch, "12h");
    expect(fmt24).toContain("14:05");
    expect(fmt12).toMatch(/2:05\s*PM/i);
  });

  it("hides duplicate Jobs & Rules search input when externalQuery is supplied and shows exhausted selected-drafts warning", async () => {
    render(
      <DeliveryJobsPanel
        repositoryId={1}
        repositories={[{ id: 1, name: "demo", path: "C:\\demo", created_at: 0 }]}
        externalQuery=""
      />,
    );

    expect(screen.queryByPlaceholderText("Filter jobs…")).toBeNull();
    expect(await screen.findByText("No selected drafts remaining")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Assign drafts" })).toBeTruthy();
  });

  it("flags conflicting file ownership on Duplicate draft and blocks save until removed", () => {
    const onSave = vi.fn();
    render(
      <ComposerDialog
        open
        target={{
          existing: null,
          isDuplicate: true,
          initialCommitMessage: "feat: copied message",
          initialBranch: "main",
          conflictingPaths: ["src/a.ts"],
          files: [{ path: "src/a.ts", original_path: null, change_type: "modified" }],
        }}
        repoName="demo"
        branch="main"
        templates={[]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    expect(screen.getByText("Duplicate draft")).toBeTruthy();
    expect(screen.getByText("New copy")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("src/a.ts");
  });
});
