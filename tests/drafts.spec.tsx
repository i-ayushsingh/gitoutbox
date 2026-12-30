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
  it("groups unscheduled drafts under Pending Schedule and confirms bulk delete safely", async () => {
    const user = userEvent.setup();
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

    await user.click(screen.getByRole("checkbox", { name: "Select all visible drafts" }));
    expect(screen.queryByRole("button", { name: /Run now/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Delete$/i }));
    expect(screen.getByText(/Delete 1 selected items\?/i)).toBeInTheDocument();
    expect(screen.getByText(/working-tree files will/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removeQueueItemMock).not.toHaveBeenCalled();
  });
});
