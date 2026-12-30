import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { makeActivityEvent, makeRepo } from "./helpers/fixtures";

vi.mock("../src/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/ipc")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      listRepositories: vi.fn(async () => [makeRepo()]),
      listActivityEvents: vi.fn(async () => [
        makeActivityEvent({
          id: 1,
          event_type: "push_deferred",
          message: "Commit created: abc1234; push deferred",
        }),
        makeActivityEvent({
          id: 2,
          event_type: "push_retry",
          message: "Retrying push-only for abc1234",
        }),
        makeActivityEvent({
          id: 3,
          event_type: "completed",
          message: "Completed commit abc1234",
        }),
      ]),
    },
  };
});

import { ActivityView } from "../src/components/ActivityView";

describe("ActivityView", () => {
  it("maps backend event types accurately without mislabeling deferrals or retries", async () => {
    render(<ActivityView />);

    await waitFor(() => {
      expect(screen.getByText("Push deferred")).toBeInTheDocument();
    });
    expect(screen.getByText("Push retried")).toBeInTheDocument();
    expect(screen.getByText("Commit executed")).toBeInTheDocument();
    expect(screen.queryByText("Push completed")).not.toBeInTheDocument();
  });
});
