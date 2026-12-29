import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { makeQueueItem } from "./helpers/fixtures";

const { removeQueueItemMock } = vi.hoisted(() => ({
  removeQueueItemMock: vi.fn(async () => {}),
}));

vi.mock("../src/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/ipc")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      removeQueueItem: removeQueueItemMock,
    },
  };
});

import { DraftsView } from "../src/components/DraftsView";

describe("DraftsView", () => {
  it("groups unscheduled drafts under Pending Schedule and guards bulk actions", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    removeQueueItemMock.mockClear();

    render(
      <DraftsView
        items={[
          makeQueueItem({
            id: 1,
            status: "Draft",
            scheduled_time: null,
            commit_message: "feat: unscheduled",
          }),
        ]}
        repoPath="C:\\repos\\demo"
        onSchedule={vi.fn()}
        onReschedule={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
        onReturnToDraft={vi.fn()}
        onRunNow={vi.fn()}
        onQueueChanged={vi.fn()}
      />,
    );

    expect(screen.getByText(/Pending Schedule/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByRole("button", { name: /Run Now/i })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /Delete Selected/i }));
    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(removeQueueItemMock).not.toHaveBeenCalled();

    confirmSpy.mockRestore();
  });
});
