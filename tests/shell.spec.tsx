import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueItem, makeRepo } from "./helpers/fixtures";

const {
  listRepositoriesMock,
  listAllScheduledItemsMock,
  listTemplatesMock,
  listQueueItemsMock,
  listAssignedFilesMock,
  inspectRepositoryMock,
  getSchedulerPausedMock,
  setSchedulerPausedMock,
  listActivityEventsMock,
} = vi.hoisted(() => ({
  listRepositoriesMock: vi.fn(),
  listAllScheduledItemsMock: vi.fn(),
  listTemplatesMock: vi.fn(),
  listQueueItemsMock: vi.fn(),
  listAssignedFilesMock: vi.fn(),
  inspectRepositoryMock: vi.fn(),
  getSchedulerPausedMock: vi.fn(),
  setSchedulerPausedMock: vi.fn(),
  listActivityEventsMock: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
}));

vi.mock("../src/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/ipc")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      listRepositories: listRepositoriesMock,
      listAllScheduledItems: listAllScheduledItemsMock,
      listTemplates: listTemplatesMock,
      listQueueItems: listQueueItemsMock,
      listAssignedFiles: listAssignedFilesMock,
      inspectRepository: inspectRepositoryMock,
      getSchedulerPaused: getSchedulerPausedMock,
      setSchedulerPaused: setSchedulerPausedMock,
      listActivityEvents: listActivityEventsMock,
      getExecutionMode: vi.fn(async () => "commit_only"),
      getMissedSchedulePolicy: vi.fn(async () => "run_immediately"),
      getAppPreferences: vi.fn(async () => ({
        autostart: false,
        start_minimized: false,
        close_to_tray: true,
        minimize_to_tray: false,
        notify_commit: true,
        notify_push: true,
        notify_failure: true,
        notify_missed: true,
        notify_update: true,
      })),
    },
  };
});

import App from "../src/app/App";
import { TooltipProvider } from "../src/components/ui";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";

function renderApp() {
  return render(
    <AppearanceProvider>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </AppearanceProvider>,
  );
}

describe("App shell (Phase 4D)", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("gitoutbox.onboarded", "1");
    Object.defineProperty(window, "innerWidth", { writable: true, value: 1280 });
    // Give the separator a realistic off-origin rect in jsdom so pointer clicks
    // on search inputs at (0,0) aren't intercepted by react-resizable-panels'
    // hit-target proximity check.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute("role") === "separator") {
        return {
          x: 232,
          y: 0,
          left: 232,
          top: 0,
          right: 234,
          bottom: 800,
          width: 2,
          height: 800,
          toJSON: () => ({}),
        } as DOMRect;
      }
      if (this.tagName === "INPUT") {
        return {
          x: 320,
          y: 12,
          left: 320,
          top: 12,
          right: 520,
          bottom: 40,
          width: 200,
          height: 28,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 1280,
        bottom: 800,
        width: 1280,
        height: 800,
        toJSON: () => ({}),
      } as DOMRect;
    });
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("prefers-color-scheme"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const repoA = makeRepo({ id: 1, name: "gitoutbox", path: "C:\\repos\\gitoutbox" });
    const repoB = makeRepo({ id: 2, name: "notes-app", path: "C:\\repos\\notes-app" });
    const nowSec = Math.floor(Date.now() / 1000);

    listRepositoriesMock.mockResolvedValue([repoA, repoB]);
    listTemplatesMock.mockResolvedValue([
      { name: "Default", template: "chore: update {filename}" },
    ]);
    listAllScheduledItemsMock.mockResolvedValue([
      makeQueueItem({
        id: 1,
        repository_id: 1,
        status: "Scheduled",
        scheduled_time: nowSec + 3600,
        commit_message: "feat: shell header",
      }),
      makeQueueItem({
        id: 2,
        repository_id: 2,
        status: "Paused",
        scheduled_time: nowSec - 600,
        commit_message: "fix: paused task",
      }),
    ]);
    listQueueItemsMock.mockResolvedValue([]);
    listAssignedFilesMock.mockResolvedValue([]);
    inspectRepositoryMock.mockResolvedValue({
      path: "C:\\repos\\gitoutbox",
      current_branch: "next",
      operation_in_progress: null,
      changes: [],
    });
    getSchedulerPausedMock.mockResolvedValue(false);
    setSchedulerPausedMock.mockImplementation(async (p: boolean) => p);
    listActivityEventsMock.mockResolvedValue([]);
  });

  it("renders unified Outbox, filters, repos, and status bar", async () => {
    const user = userEvent.setup();
    renderApp();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Outbox" })).toBeInTheDocument();
    });
    expect(screen.getByText("feat: shell header")).toBeInTheDocument();
    expect(screen.getByText("fix: paused task")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause scheduler" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "1 needs attention" }).length).toBeGreaterThan(0);

    // Clicking a delivery opens the contextual Delivery Inspector without navigating away
    await user.click(screen.getByRole("button", { name: /fix: paused task/i }));
    await waitFor(() => {
      expect(screen.getByRole("complementary", { name: "Delivery details" })).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Open repository" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("complementary", { name: "Delivery details" }),
      ).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("tab", { name: /Needs attention/i }));
    expect(screen.queryByText("feat: shell header")).not.toBeInTheDocument();
    expect(screen.getByText("fix: paused task")).toBeInTheDocument();

    // Status bar scheduler toggle
    await user.click(screen.getByRole("button", { name: "Pause scheduler" }));
    await waitFor(() => {
      expect(setSchedulerPausedMock).toHaveBeenCalledWith(true);
      expect(screen.getByRole("button", { name: "Resume scheduler" })).toBeInTheDocument();
    });
  });

  it("supports sidebar collapse persistence, repo search, and repo selection", async () => {
    const user = userEvent.setup();
    renderApp();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "gitoutbox" })).toBeInTheDocument();
    });

    const repoSearch = screen.getByRole("searchbox", { name: "Find repository" });
    await user.type(repoSearch, "notes");
    expect(repoSearch).toHaveValue("notes");
    expect(screen.queryByRole("button", { name: "gitoutbox" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "notes-app" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "notes-app" }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "notes-app" })).toBeInTheDocument();
    });

    // Toggle sidebar via keyboard shortcut Ctrl+B
    await user.keyboard("{Control>}b{/Control}");
    await waitFor(() => {
      expect(localStorage.getItem("gitoutbox.sidebar_collapsed")).toBe("1");
      expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();
    });
  });

  it("handles navigation shortcuts Ctrl+2, Ctrl+3, Ctrl+,, and Ctrl+1 while respecting inputs", async () => {
    const user = userEvent.setup();
    renderApp();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Outbox" })).toBeInTheDocument();
    });

    // Inside search box, Ctrl+2 should NOT navigate away
    const search = screen.getByRole("searchbox", { name: "Filter outbox items" });
    await user.click(search);
    expect(search).toHaveFocus();
    await user.keyboard("{Control>}2{/Control}");
    expect(screen.getByRole("heading", { name: "Outbox" })).toBeInTheDocument();

    // Blur input then navigate
    search.blur();
    await user.keyboard("{Control>}3{/Control}");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Templates" })).toBeInTheDocument();
    });

    await user.keyboard("{Control>},{/Control}");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "General" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Appearance" }));
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^OLED\b/i }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("oled");

    await user.keyboard("{Control>}1{/Control}");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Outbox" })).toBeInTheDocument();
    });
  });
});
