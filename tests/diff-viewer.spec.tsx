import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeChange, makeQueueItem, makeRepo } from "./helpers/fixtures";

const { inspectRepositoryMock, inspectFileDiffMock, listAssignedFilesMock } = vi.hoisted(() => ({
  inspectRepositoryMock: vi.fn(),
  inspectFileDiffMock: vi.fn(),
  listAssignedFilesMock: vi.fn(),
}));

vi.mock("../src/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/ipc")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      inspectRepository: inspectRepositoryMock,
      inspectFileDiff: inspectFileDiffMock,
      listAssignedFiles: listAssignedFilesMock,
    },
  };
});

import { ChangesView } from "../src/components/ChangesView";
import { OutboxView } from "../src/components/layout/OutboxView";
import { TooltipProvider } from "../src/components/ui";
import { DiffViewer } from "../src/features/diff-viewer/DiffViewer";
import { detectLanguage, tokenizeLine } from "../src/features/diff-viewer/syntaxHighlight";
import { computeWordDiff } from "../src/features/diff-viewer/wordDiff";
import { RepoView } from "../src/components/RepoView";
import type { FileDiff } from "../src/lib/ipc";

function sampleDiff(overrides: Partial<FileDiff> = {}): FileDiff {
  return {
    status: "ok",
    path: "src/app.ts",
    original_path: null,
    change_type: "modified",
    comparison_source: "worktree_vs_index",
    staged: false,
    additions: 1,
    deletions: 1,
    truncated: false,
    is_empty_file: false,
    line_ending: "lf",
    message: null,
    hunks: [
      {
        header: "@@ -1,2 +1,2 @@",
        old_start: 1,
        old_lines: 2,
        new_start: 1,
        new_lines: 2,
        lines: [
          {
            kind: "remove",
            old_line: 1,
            new_line: null,
            content: "const x = 1;",
            no_newline: false,
          },
          { kind: "add", old_line: null, new_line: 1, content: "const x = 2;", no_newline: false },
          {
            kind: "context",
            old_line: 2,
            new_line: 2,
            content: "export { x };",
            no_newline: false,
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("Phase 4E ChangesView, DiffViewer & Outbox semantics", () => {
  beforeEach(() => {
    inspectRepositoryMock.mockReset();
    inspectFileDiffMock.mockReset();
    listAssignedFilesMock.mockResolvedValue([]);
  });

  it("separates clicking a file to inspect from clicking its checkbox to select", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onInspect = vi.fn();

    render(
      <TooltipProvider>
        <ChangesView
          repoName="demo"
          status={{
            path: "C:\\repos\\demo",
            current_branch: "next",
            operation_in_progress: null,
            changes: [
              makeChange({ path: "src/alpha.ts", change_type: "modified" }),
              makeChange({ path: "src/beta.ts", change_type: "untracked" }),
            ],
          }}
          loading={false}
          error={null}
          selected={new Set(["src/alpha.ts"])}
          assignedFiles={new Map()}
          onToggle={onToggle}
          onToggleAllVisible={vi.fn()}
          onRefresh={vi.fn()}
          onSelectAssignedDraft={vi.fn()}
          onInspectFile={onInspect}
        />
      </TooltipProvider>,
    );

    // Inspecting beta.ts does NOT call onToggle
    await user.click(screen.getByRole("button", { name: "beta.ts" }));
    expect(onInspect).toHaveBeenCalledWith("src/beta.ts");
    expect(onToggle).not.toHaveBeenCalled();

    // Directory checkbox shows partial (indeterminate) state when 1 of 2 files selected
    const dirCheckbox = screen.getByRole("checkbox", {
      name: "Select all eligible files in src",
    });
    expect(dirCheckbox).toHaveAttribute("data-state", "indeterminate");

    // Clicking beta checkbox calls onToggle without calling onInspect again
    await user.click(screen.getByRole("checkbox", { name: "Select src/beta.ts for draft" }));
    expect(onToggle).toHaveBeenCalledWith("src/beta.ts");
    expect(onInspect).toHaveBeenCalledTimes(1);
  });

  it("locks assigned files from selection while still allowing inspection", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onInspect = vi.fn();

    render(
      <TooltipProvider>
        <ChangesView
          repoName="demo"
          status={{
            path: "C:\\repos\\demo",
            current_branch: "next",
            operation_in_progress: null,
            changes: [makeChange({ path: "src/locked.ts", change_type: "modified" })],
          }}
          loading={false}
          error={null}
          selected={new Set()}
          assignedFiles={
            new Map([
              [
                "src/locked.ts",
                { path: "src/locked.ts", item_id: 99, commit_message: "feat: wip" },
              ],
            ])
          }
          onToggle={onToggle}
          onToggleAllVisible={vi.fn()}
          onRefresh={vi.fn()}
          onSelectAssignedDraft={vi.fn()}
          onInspectFile={onInspect}
        />
      </TooltipProvider>,
    );

    const checkbox = screen.getByRole("checkbox", {
      name: /already assigned to a draft/i,
    });
    expect(checkbox).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "locked.ts" }));
    expect(onInspect).toHaveBeenCalledWith("src/locked.ts");
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("supports Unified/Split toggle and binary/oversized/missing fallbacks in DiffViewer", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TooltipProvider>
        <DiffViewer diff={sampleDiff()} loading={false} error={null} selectedPath="src/app.ts" />
      </TooltipProvider>,
    );

    expect(screen.getByLabelText(/Unified diff hunk/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Split diff view" }));
    expect(screen.getByLabelText(/Split diff hunk/i)).toBeInTheDocument();

    rerender(
      <TooltipProvider>
        <DiffViewer
          diff={sampleDiff({ status: "binary", hunks: [], message: "Binary file." })}
          loading={false}
          error={null}
          selectedPath="assets/logo.png"
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Binary file")).toBeInTheDocument();
    // Irrelevant layout/navigation controls must be hidden on binary state
    expect(screen.queryByRole("button", { name: "Split diff view" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wrap long lines" })).not.toBeInTheDocument();

    rerender(
      <TooltipProvider>
        <DiffViewer
          diff={sampleDiff({ status: "oversized", hunks: [], message: "Too large." })}
          loading={false}
          error={null}
          selectedPath="data/huge.json"
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("File exceeds preview limit")).toBeInTheDocument();
  });

  it("collapses single-child directories into compact chains", () => {
    render(
      <TooltipProvider>
        <ChangesView
          repoName="demo"
          status={{
            path: "C:\\repos\\demo",
            current_branch: "next",
            operation_in_progress: null,
            changes: [
              makeChange({ path: "crates/gitoutbox-core/src/diff.rs", change_type: "modified" }),
            ],
          }}
          loading={false}
          error={null}
          selected={new Set()}
          assignedFiles={new Map()}
          onToggle={vi.fn()}
          onToggleAllVisible={vi.fn()}
          onRefresh={vi.fn()}
          onSelectAssignedDraft={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText("crates/gitoutbox-core/src")).toBeInTheDocument();
  });

  it("drops stale diff responses when switching files rapidly", async () => {
    const user = userEvent.setup();
    let resolveFirst: ((d: FileDiff) => void) | null = null;
    let resolveSecond: ((d: FileDiff) => void) | null = null;

    inspectRepositoryMock.mockResolvedValue({
      path: "C:\\repos\\demo",
      current_branch: "next",
      operation_in_progress: null,
      changes: [
        makeChange({ path: "src/first.ts", change_type: "modified" }),
        makeChange({ path: "src/second.ts", change_type: "modified" }),
      ],
    });
    inspectFileDiffMock.mockImplementation((_repoId: number, path: string) => {
      if (path === "src/first.ts") {
        return new Promise<FileDiff>((res) => {
          resolveFirst = res;
        });
      }
      return new Promise<FileDiff>((res) => {
        resolveSecond = res;
      });
    });

    render(
      <TooltipProvider>
        <RepoView
          repo={makeRepo()}
          queueItems={[]}
          selected={new Set()}
          onSelectionChange={vi.fn()}
          onQueueChanged={vi.fn()}
          templates={[]}
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "first.ts" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "first.ts" }));
    await user.click(screen.getByRole("button", { name: "second.ts" }));

    resolveSecond?.(
      sampleDiff({
        path: "src/second.ts",
        hunks: [
          {
            header: "@@ -1,1 +1,1 @@",
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            lines: [
              {
                kind: "add",
                old_line: null,
                new_line: 1,
                content: "SECOND_WIN",
                no_newline: false,
              },
            ],
          },
        ],
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("SECOND_WIN")).toBeInTheDocument();
    });

    // Late stale response for first.ts must be ignored
    resolveFirst?.(
      sampleDiff({
        path: "src/first.ts",
        hunks: [
          {
            header: "@@ -1,1 +1,1 @@",
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            lines: [
              {
                kind: "add",
                old_line: null,
                new_line: 1,
                content: "FIRST_STALE",
                no_newline: false,
              },
            ],
          },
        ],
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("SECOND_WIN")).toBeInTheDocument();
    });
    expect(screen.queryByText("FIRST_STALE")).not.toBeInTheDocument();
  });

  it("keeps tokenizer and wordDiff lossless and bounded on long lines", () => {
    const sample = 'const greeting = "hello world"; // note 42';
    const joined = tokenizeLine(sample, detectLanguage("src/demo.ts"))
      .map((t) => t.text)
      .join("");
    expect(joined).toBe(sample);

    const longLine = "a".repeat(600);
    const fallback = tokenizeLine(longLine, detectLanguage("src/demo.ts"));
    expect(fallback).toEqual([{ text: longLine, type: "plain" }]);

    const wd = computeWordDiff("let a = 1;", "let a = 2;");
    expect(wd.oldSegments.map((s) => s.text).join("")).toBe("let a = 1;");
    expect(wd.newSegments.map((s) => s.text).join("")).toBe("let a = 2;");
    expect(wd.oldSegments.some((s) => s.changed && s.text === "1")).toBe(true);
    expect(wd.newSegments.some((s) => s.changed && s.text === "2")).toBe(true);
  });

  it("excludes Completed items from Outbox All active filter and counts", async () => {
    const now = Math.floor(Date.now() / 1000);
    render(
      <TooltipProvider>
        <OutboxView
          allItems={[
            makeQueueItem({
              id: 1,
              status: "Scheduled",
              scheduled_time: now + 3600,
              commit_message: "feat: active scheduled",
            }),
            makeQueueItem({
              id: 2,
              status: "Completed",
              scheduled_time: now - 300,
              commit_message: "chore: already completed",
            }),
          ]}
          todayItems={[
            makeQueueItem({
              id: 1,
              status: "Scheduled",
              scheduled_time: now + 3600,
              commit_message: "feat: active scheduled",
            }),
            makeQueueItem({
              id: 2,
              status: "Completed",
              scheduled_time: now - 300,
              commit_message: "chore: already completed",
            }),
          ]}
          repositories={[makeRepo()]}
          filter="all"
          onFilterChange={vi.fn()}
          onAddRepo={vi.fn()}
          onOpenRepo={vi.fn()}
          onRefresh={vi.fn()}
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("feat: active scheduled")).toBeInTheDocument();
    });
    expect(screen.queryByText("chore: already completed")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /All active/i })).toHaveTextContent("1");
  });
});
