import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ComposerDialog } from "../src/components/ComposerDialog";
import { DraftsView } from "../src/components/DraftsView";
import { EditDraftDialog } from "../src/components/EditDraftDialog";
import { TooltipProvider } from "../src/components/ui";
import { BatchCommitBuilder } from "../src/features/composer/BatchCommitBuilder";
import {
  assembleCommitMessage,
  createMessageDraftFromRaw,
  emptyMessageDraft,
  switchMessageMode,
  validateCommitMessage,
} from "../src/features/composer/commitMessage";
import {
  buildAutoGroups,
  builderReducer,
  createInitialBuilderState,
  directoryGroupKey,
  extensionGroupKey,
  validateBuilderState,
} from "../src/features/composer/grouping";
import type { QueueItemFile, Template } from "../src/lib/ipc";
import { makeQueueItem } from "./helpers/fixtures";

const sampleFiles: QueueItemFile[] = [
  { path: "src/components/A.tsx", original_path: null, change_type: "modified" },
  { path: "src/components/index.ts", original_path: null, change_type: "modified" },
  { path: "src/utils/index.ts", original_path: null, change_type: "untracked" },
  { path: "crates/core/src/diff.rs", original_path: null, change_type: "modified" },
  {
    path: "crates/core/src/old.rs",
    original_path: "crates/core/src/prev.rs",
    change_type: "renamed",
  },
  { path: "README.md", original_path: null, change_type: "modified" },
  { path: "Makefile", original_path: null, change_type: "untracked" },
  { path: ".gitignore", original_path: null, change_type: "modified" },
  { path: "old/dead.txt", original_path: null, change_type: "deleted" },
];

const sampleTemplates: Template[] = [
  { name: "Feature", template: "feat({directory}): update {filename}" },
  { name: "Repo chore", template: "chore({repo}): update {file_count} files on {branch}" },
];

describe("commitMessage utilities", () => {
  it("formats Freeform and Conventional Commits with optional scope and breaking footer", () => {
    const free = createMessageDraftFromRaw(
      "Update explorer ✨\n\nPreserve selection.\nKeep scroll.",
    );
    expect(assembleCommitMessage(free)).toBe(
      "Update explorer ✨\n\nPreserve selection.\nKeep scroll.",
    );

    const conv = {
      ...emptyMessageDraft("conventional"),
      convType: "feat",
      convScope: "explorer",
      convBreaking: true,
      convDescription: "compact folder chains",
      convBody: "Collapses single-child directories.",
      convBreakingFooter: "Legacy flat prop removed.",
    };
    expect(assembleCommitMessage(conv)).toBe(
      "feat(explorer)!: compact folder chains\n\nCollapses single-child directories.\n\nBREAKING CHANGE: Legacy flat prop removed.",
    );
  });

  it("switches modes safely without discarding unparseable freeform text", () => {
    const plain = createMessageDraftFromRaw("Random prose title\n\nDetails");
    const failed = switchMessageMode(plain, "conventional");
    expect(failed.ok).toBe(false);

    const parsed = switchMessageMode(
      createMessageDraftFromRaw("fix(diff): handle CRLF\n\nKeep line endings exact."),
      "conventional",
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.draft.convType).toBe("fix");
      expect(parsed.draft.convScope).toBe("diff");
      expect(parsed.draft.convDescription).toBe("handle CRLF");
      expect(parsed.draft.convBody).toBe("Keep line endings exact.");
    }
  });

  it("flags empty messages, missing files, long titles, and unresolved template vars", () => {
    const emptyRes = validateCommitMessage(emptyMessageDraft("freeform"), "", 0);
    expect(emptyRes.errors.length).toBeGreaterThanOrEqual(2);

    const longTitle = `feat: ${"a".repeat(80)} {bogus}`;
    const longRes = validateCommitMessage(createMessageDraftFromRaw(longTitle), longTitle, 1);
    expect(longRes.errors).toHaveLength(0);
    expect(longRes.warnings.some((w) => w.includes("72"))).toBe(true);
    expect(longRes.warnings.some((w) => w.includes("{bogus}"))).toBe(true);
  });
});

describe("grouping engine", () => {
  it("handles root, dotfiles, extensionless, renamed, and duplicate filenames", () => {
    expect(directoryGroupKey("README.md")).toBe("(root)");
    expect(directoryGroupKey("src/components/A.tsx")).toBe("src");
    expect(extensionGroupKey(".gitignore")).toBe("(dotfiles)");
    expect(extensionGroupKey("Makefile")).toBe("(no extension)");
    expect(extensionGroupKey("src/A.TSX")).toBe(".tsx");

    const onePer = buildAutoGroups(sampleFiles, "one-per-file");
    expect(onePer.groups).toHaveLength(sampleFiles.length);
    const indexTitles = onePer.groups
      .filter((g) => g.files[0].path.endsWith("index.ts"))
      .map((g) => g.message.freeformTitle);
    expect(indexTitles).toContain("chore: update src/components/index.ts");
    expect(indexTitles).toContain("feat: add src/utils/index.ts");

    const readmeTitle = onePer.groups.find((g) => g.files[0].path === "README.md")?.message
      .freeformTitle;
    expect(readmeTitle).toBe("docs: update README.md");
    const renamedTitle = onePer.groups.find((g) => g.files[0].path.endsWith("old.rs"))?.message
      .freeformTitle;
    expect(renamedTitle).toBe("refactor: rename prev.rs to old.rs");

    const byDir = buildAutoGroups(sampleFiles, "directory", {
      lockedPaths: new Set(["README.md"]),
    });
    expect(byDir.groups.flatMap((g) => g.files.map((f) => f.path))).not.toContain("README.md");

    const byExt = buildAutoGroups(sampleFiles, "extension");
    expect(byExt.groups.length).toBeGreaterThanOrEqual(5);

    const byStatus = buildAutoGroups(sampleFiles, "status");
    expect(byStatus.groups.map((g) => g.files[0].change_type).sort()).toEqual([
      "deleted",
      "modified",
      "renamed",
      "untracked",
    ]);
  });

  it("enforces single-membership, safe delete, reorder, and merge in reducer", () => {
    let s = createInitialBuilderState(sampleFiles.slice(0, 3));
    s = builderReducer(s, { type: "create_group", files: [sampleFiles[0]], title: "feat: first" });
    const g1 = s.groups[0].id;
    s = builderReducer(s, { type: "create_group", files: [sampleFiles[1]], title: "fix: second" });
    const g2 = s.groups[1].id;

    // Assigning a file already in g1 into g2 moves it without duplication.
    s = builderReducer(s, { type: "assign_files", groupId: g2, files: [sampleFiles[0]] });
    expect(s.groups[0].files).toHaveLength(0);
    expect(s.groups[1].files.map((f) => f.path)).toEqual([
      sampleFiles[1].path,
      sampleFiles[0].path,
    ]);

    // Reorder preserves messages and files.
    s = builderReducer(s, { type: "reorder_group", fromIndex: 1, toIndex: 0 });
    expect(s.groups[0].id).toBe(g2);
    expect(s.groups[0].message.freeformTitle).toBe("fix: second");

    // Delete returns files to unassigned.
    s = builderReducer(s, { type: "delete_group", groupId: g2 });
    expect(s.groups).toHaveLength(1);
    expect(s.groups[0].id).toBe(g1);

    // Validation catches empty group.
    const val = validateBuilderState(s, { repoName: "demo", branch: "main" });
    expect(val.canSave).toBe(false);
    expect(val.invalidGroupCount).toBe(1);
  });

  it("handles 5, 50, and 200 files quickly without errors", () => {
    for (const count of [5, 50, 200]) {
      const files: QueueItemFile[] = Array.from({ length: count }, (_, i) => ({
        path: `src/pkg-${i % 10}/sub/file-${i}.ts`,
        original_path: null,
        change_type: i % 3 === 0 ? "untracked" : "modified",
      }));
      const start = performance.now();
      const auto = buildAutoGroups(files, "directory");
      let state = createInitialBuilderState(files);
      state = builderReducer(state, {
        type: "apply_auto_groups",
        groups: auto.groups,
        nextSeq: auto.nextSeq,
      });
      const val = validateBuilderState(state, { repoName: "demo", branch: "main" });
      const elapsed = performance.now() - start;
      expect(val.canSave).toBe(true);
      expect(val.assignedCount).toBe(count);
      expect(elapsed).toBeLessThan(1000);
    }
  });
});

describe("Phase 4F UI components", () => {
  it("ComposerDialog disables save on last removed file and guards dirty close", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSave = vi.fn(async () => {});

    render(
      <TooltipProvider>
        <ComposerDialog
          open
          target={{ files: [sampleFiles[0]], existing: null }}
          repoName="gitoutbox"
          branch="next"
          templates={sampleTemplates}
          onClose={onClose}
          onSave={onSave}
        />
      </TooltipProvider>,
    );

    const title = screen.getByLabelText("Commit title");
    await user.type(title, "feat: refine explorer");
    await user.click(
      screen.getByRole("button", { name: `Remove ${sampleFiles[0].path} from draft` }),
    );
    expect(screen.getByText(/Saving is disabled until at least one file/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create draft" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(/Unsaved composition changes/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("BatchCommitBuilder previews auto-grouping, saves transactionally, and preserves state on failure", async () => {
    const user = userEvent.setup();
    let shouldFail = true;
    const onSave = vi.fn(async () => {
      if (shouldFail) throw new Error("Conflict with existing draft");
    });

    render(
      <TooltipProvider>
        <BatchCommitBuilder
          scopeFiles={sampleFiles.slice(0, 4)}
          livePaths={new Set(sampleFiles.slice(0, 4).map((f) => f.path))}
          assignedElsewhere={new Set()}
          repoName="gitoutbox"
          branch="next"
          templates={sampleTemplates}
          onSave={onSave}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Group by directory" }));
    expect(screen.getByText(/Preview: By directory/i)).toBeInTheDocument();
    expect(screen.getByText(/2 proposed drafts/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply grouping" }));

    await user.click(screen.getByRole("button", { name: "Collapse unassigned files panel" }));
    expect(
      screen.getByRole("button", { name: "Expand unassigned files panel" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expand unassigned files panel" }));

    const saveBtn = screen.getByRole("button", { name: /Save 2 drafts/i });
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByText(/composition preserved/i)).toBeInTheDocument();
    });

    // Retry succeeds with exact grouped payload.
    shouldFail = false;
    await user.click(saveBtn);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    const lastPayload = onSave.mock.calls[1][0] as { files: QueueItemFile[] }[];
    expect(lastPayload).toHaveLength(2);
    expect(lastPayload.flatMap((g) => g.files)).toHaveLength(4);
  });

  it("DraftsView opens inspector with live-diff disclaimer and EditDraftDialog guards dirty exit", async () => {
    const user = userEvent.setup();
    const item = makeQueueItem({
      id: 42,
      status: "Draft",
      title: "feat: inspect me",
      commit_message: "feat: inspect me\n\nBody text",
      files: [sampleFiles[0]],
    });
    const onInspectFile = vi.fn();

    render(
      <TooltipProvider>
        <DraftsView
          items={[item]}
          repoPath="C:\\repos\\demo"
          onInspectFile={onInspectFile}
          onSchedule={vi.fn()}
          onReschedule={vi.fn()}
          onEdit={vi.fn()}
          onRemove={vi.fn()}
          onReturnToDraft={vi.fn()}
          onRunNow={vi.fn()}
          onQueueChanged={vi.fn()}
        />
      </TooltipProvider>,
    );

    await user.click(screen.getByText("feat: inspect me"));
    expect(screen.getByText(/not an immutable draft snapshot/i)).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: `Inspect current diff for ${sampleFiles[0].path}` }),
    );
    expect(onInspectFile).toHaveBeenCalledWith(sampleFiles[0].path);

    render(
      <TooltipProvider>
        <EditDraftDialog
          open
          item={item}
          changes={[]}
          assignedPaths={new Set()}
          repoName="demo"
          branch="next"
          templates={sampleTemplates}
          onClose={vi.fn()}
          onSave={vi.fn(async () => {})}
        />
      </TooltipProvider>,
    );
    const branchInput = screen.getByLabelText("Target branch");
    await user.type(branchInput, "-alt");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(/Unsaved composition changes/i)).toBeInTheDocument();
  });

  it("EditDraftDialog requires explicit confirmation for Scheduled membership edits only", async () => {
    const user = userEvent.setup();
    const scheduled = makeQueueItem({
      id: 99,
      status: "Scheduled",
      title: "feat: scheduled",
      commit_message: "feat: scheduled",
      files: [sampleFiles[0]],
    });
    const onSave = vi.fn(async () => {});

    render(
      <TooltipProvider>
        <EditDraftDialog
          open
          item={scheduled}
          changes={[
            {
              path: sampleFiles[1].path,
              filename: "index.ts",
              directory: "src/components",
              original_path: null,
              change_type: "modified",
              staged: false,
            },
          ]}
          assignedPaths={new Set([sampleFiles[0].path])}
          repoName="demo"
          branch="next"
          templates={sampleTemplates}
          onClose={vi.fn()}
          onSave={onSave}
        />
      </TooltipProvider>,
    );

    // Message-only edit preserves existing fingerprints without confirmation checkbox.
    expect(screen.getByText(/preserves existing file fingerprints/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();

    // Adding a file triggers explicit confirmation gate.
    await user.click(screen.getByRole("button", { name: /Add files/i }));
    await user.click(screen.getByRole("button", { name: /src\/components\/index\.ts/i }));
    const confirmBox = screen.getByRole("checkbox", {
      name: /confirm fingerprinting newly added files/i,
    });
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await user.click(confirmBox);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][3]).toBe(true);
  });
});
