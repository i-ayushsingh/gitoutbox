import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChangesView } from "../src/components/ChangesView";
import { TooltipProvider } from "../src/components/ui";
import { makeChange } from "./helpers/fixtures";

describe("ChangesView", () => {
  it("supports filtering by change type and returning via the All tab", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onToggleAllVisible = vi.fn();

    render(
      <TooltipProvider>
        <ChangesView
          repoName="demo"
          status={{
            path: "C:\\repos\\demo",
            current_branch: "main",
            operation_in_progress: null,
            changes: [
              makeChange({ path: "src/mod.ts", change_type: "modified" }),
              makeChange({ path: "src/new.ts", change_type: "untracked" }),
            ],
          }}
          loading={false}
          error={null}
          selected={new Set()}
          assignedFiles={new Map()}
          onToggle={onToggle}
          onToggleAllVisible={onToggleAllVisible}
          onSelectAssignedDraft={vi.fn()}
          onRefresh={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText(/mod\.ts/)).toBeInTheDocument();
    expect(screen.getByText(/new\.ts/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Filter by change type" }));
    await user.click(screen.getByRole("menuitem", { name: /Untracked/i }));
    expect(screen.queryByText(/mod\.ts/)).not.toBeInTheDocument();
    expect(screen.getByText(/new\.ts/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^All/ }));
    expect(screen.getByText(/mod\.ts/)).toBeInTheDocument();
    expect(screen.getByText(/new\.ts/)).toBeInTheDocument();
  });
});
