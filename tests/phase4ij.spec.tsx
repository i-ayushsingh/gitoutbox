import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityView } from "../src/components/ActivityView";
import { ErrorBoundary } from "../src/components/ErrorBoundary";
import { CommandPalette } from "../src/components/layout/CommandPalette";
import { DeliveryInspector } from "../src/components/layout/DeliveryInspector";
import {
  isItemInToday,
  isItemNeedsAttention,
  isItemUpcoming,
} from "../src/components/layout/OutboxView";
import { OnboardingFlow } from "../src/components/OnboardingFlow";
import { ScheduleComposer } from "../src/components/ScheduleComposer";
import { SettingsView } from "../src/components/SettingsView";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";
import {
  computeDefaultScheduleAnchor,
  formatShortTime,
  formatStatusLabel,
  getDefaultMultiDayStartDate,
} from "../src/features/scheduling/scheduleUtils";
import type { ActivityEvent, QueueItem, Repository } from "../src/lib/ipc";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const sampleRepo: Repository = {
  id: 1,
  name: "gitoutbox-demo",
  path: "C:\\dev\\gitoutbox-demo",
  added_at: 1700000000,
};

function makeDraft(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: 101,
    repository_id: 1,
    title: "feat(ui): polish settings search",
    commit_message: "feat(ui): polish settings search\n\nImproves discovery across categories.",
    target_branch: "main",
    status: "Draft",
    scheduled_time: null,
    execution_mode: "commit_only",
    last_error: null,
    commit_hash: null,
    files: [
      { path: "src/components/SettingsView.tsx", original_path: null, change_type: "modified" },
    ],
    created_at: 1700000000,
    updated_at: 1700000000,
    ...overrides,
  };
}

function TestBomb({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("Failed https://user:secret123@example.com/repo.git");
  return <div>Recovered workspace</div>;
}

describe("Phase 4I–4J regression suite", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      switch (cmd) {
        case "get_execution_mode":
          return "commit_only";
        case "get_missed_schedule_policy":
          return "ask";
        case "get_scheduler_paused":
          return false;
        case "list_repositories":
          return [sampleRepo];
        case "list_all_scheduled_items":
          return [];
        case "list_activity_events":
          return [];
        case "get_app_preferences":
          return {
            autostart: false,
            start_minimized: false,
            close_to_tray: true,
            minimize_to_tray: false,
            notify_commit: true,
            notify_push: true,
            notify_failure: true,
            notify_missed: true,
            notify_update: true,
          };
        case "git_check":
          return {
            installed: true,
            version: "git version 2.47.0.windows.1",
            git_path: "C:\\Program Files\\Git\\cmd\\git.exe",
            user_name: null,
            user_email: null,
            default_branch: "main",
          };
        case "compute_schedule": {
          const input = (args?.input ?? {}) as { item_count?: number; exact_times?: number[] };
          const count = input.item_count ?? 1;
          const base = Math.floor(Date.now() / 1000) + 3600;
          return Array.from({ length: count }, (_, i) => ({
            item_index: i,
            scheduled_time: input.exact_times?.[i] ?? base + i * 600,
          }));
        }
        default:
          return null;
      }
    });
  });

  it("opens single-draft ScheduleComposer cleanly without crashing on first render", async () => {
    const draft = makeDraft();
    const onOpenSettings = vi.fn();
    const { rerender } = render(
      <AppearanceProvider>
        <ScheduleComposer
          open={false}
          drafts={[]}
          onClose={() => {}}
          onConfirm={async () => {}}
          onOpenSettings={onOpenSettings}
        />
      </AppearanceProvider>,
    );

    rerender(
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

    expect(await screen.findByRole("heading", { name: "Schedule draft" })).toBeInTheDocument();
    expect(screen.getAllByText(draft.title).length).toBeGreaterThan(0);
    expect(screen.getByText(/Inherited from app default/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Change in Settings/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("shows actionable local error when ScheduleComposer opens with no drafts", () => {
    const onClose = vi.fn();
    render(
      <AppearanceProvider>
        <ScheduleComposer open drafts={[]} onClose={onClose} onConfirm={async () => {}} />
      </AppearanceProvider>,
    );

    expect(screen.getByText("No draft selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Return to drafts/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("defaults Multi-day start date forward when today's window has ended and handles rollover", () => {
    const evening = new Date(2026, 11, 31, 23, 30, 0);
    expect(getDefaultMultiDayStartDate(evening)).toBe("2027-01-01");

    const anchor = computeDefaultScheduleAnchor(evening);
    expect(anchor.defaultDate).toBe("2027-01-01");
    expect(anchor.multiDayStart).toBe("2027-01-01");

    const leapMorning = new Date(2028, 1, 28, 10, 0, 0);
    expect(getDefaultMultiDayStartDate(leapMorning)).toBe("2028-02-28");

    const leapEvening = new Date(2028, 1, 28, 19, 0, 0);
    expect(getDefaultMultiDayStartDate(leapEvening)).toBe("2028-02-29");
  });

  it("keeps Outbox today/upcoming/attention selectors consistent across midnight", () => {
    const now = new Date(2026, 11, 31, 23, 55, 0);
    const beforeMidnight = Math.floor(new Date(2026, 11, 31, 23, 59, 0).getTime() / 1000);
    const afterMidnight = Math.floor(new Date(2027, 0, 1, 0, 5, 0).getTime() / 1000);

    const todayItem = makeDraft({ id: 1, status: "Scheduled", scheduled_time: beforeMidnight });
    const nextDayItem = makeDraft({ id: 2, status: "Scheduled", scheduled_time: afterMidnight });
    const failedItem = makeDraft({ id: 3, status: "Failed", scheduled_time: beforeMidnight });

    expect(isItemInToday(todayItem, now)).toBe(true);
    expect(isItemUpcoming(todayItem, now)).toBe(false);
    expect(isItemInToday(nextDayItem, now)).toBe(false);
    expect(isItemUpcoming(nextDayItem, now)).toBe(true);
    expect(isItemNeedsAttention(failedItem)).toBe(true);
    expect(formatStatusLabel("PushPending")).toBe("Push pending");
  });

  it("shows honest unknown remote outcome on PushPending recovery in DeliveryInspector", () => {
    const pushPending = makeDraft({
      status: "PushPending",
      commit_hash: "abcdef1234567890",
      last_error: "Network timeout while pushing to origin",
      scheduled_time: Math.floor(Date.now() / 1000) - 120,
    });

    render(
      <AppearanceProvider>
        <DeliveryInspector
          item={pushPending}
          repo={sampleRepo}
          onClose={() => {}}
          onOpenRepo={() => {}}
        />
      </AppearanceProvider>,
    );

    expect(screen.getByText("Push pending")).toBeInTheDocument();
    expect(screen.getByText(/Unknown — verify remote or retry push/i)).toBeInTheDocument();
    expect(screen.queryByText(/push-only retry safe/i)).not.toBeInTheDocument();
  });

  it("filters ActivityView events by date range preset", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const events: ActivityEvent[] = [
      {
        id: 1,
        ts: nowSec - 60,
        level: "info",
        event_type: "completed",
        message: "Recent commit today",
        repository_id: 1,
        item_id: 1,
        commit_hash: "11111111",
        commit_message: "feat: recent today",
        metadata: null,
      },
      {
        id: 2,
        ts: nowSec - 15 * 86400,
        level: "info",
        event_type: "completed",
        message: "Older commit two weeks ago",
        repository_id: 1,
        item_id: 2,
        commit_hash: "22222222",
        commit_message: "chore: older event",
        metadata: null,
      },
    ];
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_activity_events") return events;
      if (cmd === "list_repositories") return [sampleRepo];
      return [];
    });

    render(
      <AppearanceProvider>
        <ActivityView repositories={[sampleRepo]} />
      </AppearanceProvider>,
    );

    expect(await screen.findByText("feat: recent today")).toBeInTheDocument();
    expect(screen.getByText("chore: older event")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by date range"), { target: { value: "today" } });
    expect(screen.getByText("feat: recent today")).toBeInTheDocument();
    expect(screen.queryByText("chore: older event")).not.toBeInTheDocument();
  });

  it("formats timestamps according to timeFormat preference", () => {
    const sampleEpoch = Math.floor(new Date(2026, 5, 15, 14, 30, 0).getTime() / 1000);
    const t24 = formatShortTime(sampleEpoch, "24h");
    const t12 = formatShortTime(sampleEpoch, "12h");
    expect(t24).toContain("14:30");
    expect(t12).toMatch(/2:30/i);
  });

  it("supports searchable SettingsView, appearance-only reset, and read-only Safety invariants", async () => {
    localStorage.setItem("gitoutbox.theme", "light");
    localStorage.setItem("gitoutbox.time_format", "24h");
    localStorage.setItem("gitoutbox.onboarded", "1");

    render(
      <AppearanceProvider>
        <SettingsView repositories={[sampleRepo]} />
      </AppearanceProvider>,
    );

    fireEvent.change(screen.getByLabelText("Search settings"), { target: { value: "appearance" } });
    const appBtn = screen.getByRole("button", { name: "Appearance" });
    await act(async () => {
      fireEvent.click(appBtn);
    });
    expect(await screen.findByRole("button", { name: /Restore defaults/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Restore defaults/i }));
    await waitFor(() => {
      expect(localStorage.getItem("gitoutbox.theme")).toBe("graphite");
      expect(localStorage.getItem("gitoutbox.time_format")).toBe("system");
      expect(localStorage.getItem("gitoutbox.onboarded")).toBe("1");
    });

    fireEvent.change(screen.getByLabelText("Search settings"), { target: { value: "safety" } });
    fireEvent.click(screen.getByRole("button", { name: "Safety" }));
    expect(await screen.findByText(/cannot be turned off/i)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("walks through optional 3-step OnboardingFlow without blocking on missing global identity", async () => {
    const onComplete = vi.fn();
    render(
      <AppearanceProvider>
        <OnboardingFlow onComplete={onComplete} />
      </AppearanceProvider>,
    );

    expect(screen.getByText("Welcome to GitOutbox")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));

    expect(await screen.findByText("Environment check")).toBeInTheDocument();
    expect(await screen.findByText("Not set globally")).toBeInTheDocument();
    const contBtn = screen.getByRole("button", { name: /Continue/i });
    expect(contBtn).not.toBeDisabled();
    fireEvent.click(contBtn);

    expect(await screen.findByText("Add your first repository")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Enter workspace/i }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("filters and executes commands inside CommandPalette", async () => {
    const onSelectView = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <AppearanceProvider>
        <CommandPalette
          open
          onOpenChange={onOpenChange}
          repositories={[sampleRepo]}
          schedulerPaused={false}
          onSelectView={onSelectView}
          onSelectRepo={() => {}}
          onAddRepo={() => {}}
          onToggleScheduler={() => {}}
          onRefreshAll={() => {}}
          onReplayOnboarding={() => {}}
        />
      </AppearanceProvider>,
    );

    const search = screen.getByLabelText("Search commands");
    fireEvent.change(search, { target: { value: "templates" } });
    const option = await screen.findByRole("option", { name: /Go to Templates/i });
    fireEvent.click(option);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSelectView).toHaveBeenCalledWith("templates");
  });

  it("isolates crashes with sanitized scoped ErrorBoundary and supports recovery", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onReset = vi.fn();
    const { rerender } = render(
      <ErrorBoundary scope="Test view" variant="workspace" onReset={onReset}>
        <TestBomb shouldThrow />
      </ErrorBoundary>,
    );

    expect(screen.getByText(/Test view encountered an error/i)).toBeInTheDocument();
    expect(screen.queryByText(/secret123/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/\[REDACTED\]/).length).toBeGreaterThan(0);

    rerender(
      <ErrorBoundary scope="Test view" variant="workspace" onReset={onReset}>
        <TestBomb shouldThrow={false} />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Try again/i }));
    expect(screen.getByText("Recovered workspace")).toBeInTheDocument();
    spy.mockRestore();
  });
});
