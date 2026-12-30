import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "../src/components/SettingsView";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";
import { SnapshotPanel } from "../src/features/snapshots/SnapshotPanel";
import type { SnapshotComparison, SnapshotStatus } from "../src/lib/ipc";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const sampleSnapshot = {
  id: 7,
  queue_item_id: 42,
  repository_id: 1,
  revision: 1,
  target_branch: "next",
  base_head: "abcdef1234567890",
  file_count: 2,
  total_bytes: 2048,
  status: "captured",
  created_at: 1700000000,
};

describe("Phase 5D — SnapshotPanel & storage management UI", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInvoke.mockReset();
  });

  it("shows legacy No snapshot state and allows explicit Capture snapshot", async () => {
    let captured = false;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_snapshot_status") {
        const res: SnapshotStatus = captured
          ? { state: "captured", message: null, snapshot: sampleSnapshot, files: [] }
          : {
              state: "no_snapshot",
              message: "Legacy draft without an immutable snapshot.",
              snapshot: null,
              files: [],
            };
        return res;
      }
      if (cmd === "create_draft_snapshot") {
        captured = true;
        return sampleSnapshot;
      }
      return null;
    });

    render(<SnapshotPanel itemId={42} canCapture />);
    expect(await screen.findByText("No snapshot")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Capture snapshot/i }));
    expect(await screen.findByText("Snapshot captured")).toBeInTheDocument();
    expect(screen.getByText(/rev 1/i)).toBeInTheDocument();
    expect(screen.getByText(/HEAD abcdef1/i)).toBeInTheDocument();
  });

  it("shows working-tree drift, comparison dialog, and explicit revision confirmation", async () => {
    const cmp: SnapshotComparison = {
      state: "working_tree_changed",
      snapshot: sampleSnapshot,
      files: [
        {
          path: "src/app.ts",
          original_path: null,
          change_type: "modified",
          file_mode: "100644",
          snapshot_sha256: "aaa",
          current_sha256: "bbb",
          state: "modified",
          byte_size: 1024,
        },
        {
          path: "README.md",
          original_path: null,
          change_type: "modified",
          file_mode: "100644",
          snapshot_sha256: "ccc",
          current_sha256: "ccc",
          state: "matches",
          byte_size: 1024,
        },
      ],
    };

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_snapshot_status") {
        return {
          state: "working_tree_changed",
          message: "Working tree changed since this snapshot was captured.",
          snapshot: sampleSnapshot,
          files: [],
        };
      }
      if (cmd === "compare_snapshot_to_worktree") return cmp;
      if (cmd === "revise_draft_snapshot") return { ...sampleSnapshot, id: 8, revision: 2 };
      return null;
    });

    render(<SnapshotPanel itemId={42} canCapture />);
    expect(await screen.findByText("Working tree changed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Compare changes/i }));
    expect(await screen.findByText("Snapshot vs. working tree")).toBeInTheDocument();
    expect(screen.getByText("Changed on disk")).toBeInTheDocument();
    expect(screen.getByText("Matches")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: /Revise snapshot/i }));
    expect(await screen.findByText(/Revise immutable snapshot\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create revision 2/i }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("revise_draft_snapshot", { item_id: 42 });
    });
  });

  it("surfaces snapshot storage usage and triggers manual GC in Settings", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_snapshot_storage_usage") {
        return {
          total_bytes: 2 * 1024 * 1024,
          unique_blob_count: 10,
          referenced_blob_count: 7,
          orphan_blob_count: 3,
          orphan_bytes: 512 * 1024,
          warn_limit_bytes: 500 * 1024 * 1024,
          hard_limit_bytes: 1024 * 1024 * 1024,
          max_file_bytes: 50 * 1024 * 1024,
          warning_reached: false,
          limit_reached: false,
        };
      }
      if (cmd === "gc_snapshots") {
        return {
          deleted_blobs: 3,
          freed_bytes: 512 * 1024,
          removed_temp_files: 1,
          storage: {
            total_bytes: 1.5 * 1024 * 1024,
            unique_blob_count: 7,
            referenced_blob_count: 7,
            orphan_blob_count: 0,
            orphan_bytes: 0,
            warn_limit_bytes: 500 * 1024 * 1024,
            hard_limit_bytes: 1024 * 1024 * 1024,
            max_file_bytes: 50 * 1024 * 1024,
            warning_reached: false,
            limit_reached: false,
          },
        };
      }
      if (cmd === "list_repositories") return [];
      if (cmd === "list_all_scheduled_items") return [];
      if (cmd === "list_activity_events") return [];
      if (cmd === "get_execution_mode") return "commit_only";
      if (cmd === "get_missed_schedule_policy") return "ask";
      if (cmd === "get_scheduler_paused") return false;
      if (cmd === "get_app_preferences") {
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
      }
      return null;
    });

    render(
      <AppearanceProvider>
        <SettingsView initialTab="storage" repositories={[]} />
      </AppearanceProvider>,
    );

    expect(await screen.findByText(/2\.00 MB \/ 1 GB/i)).toBeInTheDocument();
    expect(screen.getByText(/10 unique · 7 referenced · 3 unreferenced/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Clean unused/i }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("gc_snapshots");
      expect(screen.getByText(/1\.50 MB \/ 1 GB/i)).toBeInTheDocument();
    });
  });
});
