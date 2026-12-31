import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DeliveryJobsPanel } from "../src/features/delivery/DeliveryJobsPanel";
import { activeEventSubscriptionCount, subscribeEvent } from "../src/lib/events";
import { parseAppError } from "../src/lib/ipc";

vi.mock("../src/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/ipc")>("../src/lib/ipc");
  return {
    ...actual,
    api: {
      ...actual.api,
      listDeliveryJobs: vi.fn().mockResolvedValue([
        {
          id: 11,
          idempotency_key: "pair-1-commit",
          job_kind: "commit",
          repository_id: 1,
          queue_item_id: 7,
          depends_on_job_id: null,
          target_branch: "main",
          remote_name: null,
          remote_url_sanitized: null,
          target_commit_oid: "abc1234567",
          status: "completed",
          scheduled_time: 1_800_000_000,
          schedule_kind: "absolute",
          timezone: null,
          commit_outcome: "yes",
          push_outcome: "no",
          last_error: null,
          retry_count: 0,
          created_at: 1_799_999_000,
          updated_at: 1_800_000_000,
        },
        {
          id: 12,
          idempotency_key: "pair-1-push",
          job_kind: "push",
          repository_id: 1,
          queue_item_id: 7,
          depends_on_job_id: 11,
          target_branch: "main",
          remote_name: "origin",
          remote_url_sanitized: "https://github.com/org/repo.git",
          target_commit_oid: "abc1234567",
          status: "uncertain",
          scheduled_time: 1_800_003_600,
          schedule_kind: "absolute",
          timezone: null,
          commit_outcome: "yes",
          push_outcome: "unknown",
          last_error: "Push timed out after 60s; remote outcome is unknown.",
          retry_count: 1,
          created_at: 1_799_999_000,
          updated_at: 1_800_003_660,
        },
      ]),
      listRemotes: vi
        .fn()
        .mockResolvedValue([{ name: "origin", sanitized_url: "https://github.com/org/repo.git" }]),
      listLocalCommits: vi.fn().mockResolvedValue([
        {
          oid: "abc1234567",
          short_oid: "abc1234",
          subject: "feat: demo",
          committed_at: 1_800_000_000,
        },
      ]),
      listRecurringRules: vi.fn().mockResolvedValue([]),
    },
  };
});

describe("Phase 5E–5I frontend contracts", () => {
  it("parses both structured AppError objects and legacy error strings", () => {
    const structured = parseAppError({
      code: "SNAPSHOT_CORRUPTED",
      message: "Hash mismatch",
      commit_created: "no",
      pushed: "no",
      safe_next_step: "Revise snapshot.",
    });
    expect(structured.code).toBe("SNAPSHOT_CORRUPTED");
    expect(structured.commit_created).toBe("no");

    const transportFallback = parseAppError("unexpected transport failure");
    expect(transportFallback.code).toBe("TRANSPORT_ERROR");
    expect(transportFallback.commit_created).toBe("unknown");
    expect(transportFallback.pushed).toBe("unknown");
  });

  it("tracks and cleans up typed event subscriptions without leaks", () => {
    const base = activeEventSubscriptionCount();
    const unsub1 = subscribeEvent("queue:changed", () => {});
    const unsub2 = subscribeEvent("job:updated", () => {});
    expect(activeEventSubscriptionCount()).toBe(base + 2);
    unsub1();
    unsub1(); // idempotent
    expect(activeEventSubscriptionCount()).toBe(base + 1);
    unsub2();
    expect(activeEventSubscriptionCount()).toBe(base);
  });

  it("renders independent delivery jobs with uncertain push recovery actions", async () => {
    render(<DeliveryJobsPanel repositoryId={1} />);
    expect(await screen.findByText(/commit job #11/i)).toBeTruthy();
    expect(await screen.findByText(/push job #12/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /check remote/i })).toBeTruthy();
    // Phase 5J safety invariant: Check remote must run before offering normal Retry push on an uncertain push.
    expect(screen.queryByRole("button", { name: /retry push/i })).toBeNull();
  });
});
