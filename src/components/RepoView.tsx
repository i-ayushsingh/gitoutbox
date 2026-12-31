import {
  AlertTriangle,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Layers,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import type { BatchSaveGroup } from "../features/composer/BatchCommitBuilder";
import { DirtyConfirmDialog } from "../features/composer/CommitMessageEditor";
import {
  type AssignedFile,
  api,
  type Change,
  type DiffCompareSource,
  type FileDiff,
  type QueueItem,
  type QueueItemFile,
  type RemoteInfo,
  type RepoStatus,
  type Repository,
  type Template,
} from "../lib/ipc";
import { ChangesView } from "./ChangesView";
import { ComposerDialog, type ComposerTarget } from "./ComposerDialog";
import { DraftsView } from "./DraftsView";
import { EditDraftDialog } from "./EditDraftDialog";
import { ErrorBoundary } from "./ErrorBoundary";
import { IconButton, LoadingState, ResizableGroup, ResizableHandle, ResizablePanel } from "./ui";

const ScheduleComposer = lazy(() =>
  import("./ScheduleComposer").then((m) => ({ default: m.ScheduleComposer })),
);

const DiffViewer = lazy(() =>
  import("../features/diff-viewer/DiffViewer").then((m) => ({ default: m.DiffViewer })),
);
const BatchCommitBuilder = lazy(() =>
  import("../features/composer/BatchCommitBuilder").then((m) => ({
    default: m.BatchCommitBuilder,
  })),
);

const EXPLORER_WIDTH_KEY = "gitoutbox.explorer_width";
const EXPLORER_DEFAULT_PX = 320;
const EXPLORER_MIN_PX = 232;
const EXPLORER_MAX_PX = 460;

type Tab = "changes" | "drafts";
type NarrowPane = "files" | "diff";

function readStoredExplorerWidth(): number {
  try {
    const n = Number(localStorage.getItem(EXPLORER_WIDTH_KEY));
    if (Number.isFinite(n) && n >= EXPLORER_MIN_PX && n <= EXPLORER_MAX_PX) {
      return Math.round(n);
    }
  } catch {}
  return EXPLORER_DEFAULT_PX;
}

export function RepoView({
  repo,
  queueItems,
  selected,
  onSelectionChange,
  onBranchChange,
  onQueueChanged,
  templates,
  onOpenSettings,
}: {
  repo: Repository;
  queueItems: QueueItem[];
  selected: Set<string>;
  onSelectionChange: (fn: (prev: Set<string>) => Set<string>) => void;
  onBranchChange?: (branch: string | null) => void;
  onQueueChanged: () => void;
  templates: Template[];
  onOpenSettings?: () => void;
}) {
  const [tab, setTab] = useState<Tab>("changes");
  const [narrowPane, setNarrowPane] = useState<NarrowPane>("files");
  const [composer, setComposer] = useState<ComposerTarget | null>(null);
  const [builderFiles, setBuilderFiles] = useState<QueueItemFile[] | null>(null);
  const [editDraft, setEditDraft] = useState<QueueItem | null>(null);
  const [scheduleComposer, setScheduleComposer] = useState<QueueItem[] | null>(null);
  const [composerDirty, setComposerDirty] = useState(false);
  const [builderDirty, setBuilderDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<Tab | null>(null);
  const [diffDrawerOpen, setDiffDrawerOpen] = useState(false);

  const [status, setStatus] = useState<RepoStatus | null>(null);
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [assignedFiles, setAssignedFiles] = useState<Map<string, AssignedFile>>(new Map());

  // Read-only diff preview state (guarded by monotonic request ID to drop stale responses)
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [compareSource, setCompareSource] = useState<DiffCompareSource | undefined>(undefined);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const diffReqRef = useRef(0);

  // Responsive container width measurement for explorer + diff layout
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const explorerPanelRef = useRef<PanelImperativeHandle | null>(null);
  const [explorerWidth, setExplorerWidth] = useState<number>(() => readStoredExplorerWidth());
  const [isNarrowWorkspace, setIsNarrowWorkspace] = useState<boolean>(false);

  useEffect(() => {
    const el = workspaceRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setIsNarrowWorkspace(w < 780);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const loadStatus = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .inspectRepository(repo.path)
      .then((s) => {
        setStatus(s);
        setLoading(false);
        const livePaths = new Set(s.changes.map((c) => c.path));
        // Reconcile draft selection after refresh: drop paths no longer present.
        onSelectionChange((prev) => {
          let changed = false;
          const next = new Set<string>();
          for (const p of prev) {
            if (livePaths.has(p)) next.add(p);
            else changed = true;
          }
          return changed ? next : prev;
        });
        setInspectedPath((prev) => (prev && livePaths.has(prev) ? prev : null));
      })
      .catch((e) => {
        setError(String(e));
        setStatus(null);
        setLoading(false);
      });
  }, [repo.path, onSelectionChange]);

  const loadAssignedFiles = useCallback(() => {
    api
      .listAssignedFiles(repo.id)
      .then((files) => {
        const map = new Map<string, AssignedFile>();
        for (const f of files) map.set(f.path, f);
        setAssignedFiles(map);
      })
      .catch(() => setAssignedFiles(new Map()));
  }, [repo.id]);

  useEffect(loadStatus, [loadStatus]);
  useEffect(loadAssignedFiles, [loadAssignedFiles]);
  useEffect(() => {
    void api
      .listRemotes(repo.id)
      .then(setRemotes)
      .catch(() => setRemotes([]));
  }, [repo.id]);

  // Reset diff preview and transient composition overlays cleanly when switching repositories.
  useEffect(() => {
    diffReqRef.current += 1;
    setInspectedPath(null);
    setCompareSource(undefined);
    setDiff(null);
    setDiffError(null);
    setDiffLoading(false);
    setComposer(null);
    setBuilderFiles(null);
    setDiffDrawerOpen(false);
    setComposerDirty(false);
    setBuilderDirty(false);
  }, []);

  const loadDiff = useCallback(
    (path: string, src?: DiffCompareSource) => {
      const reqId = ++diffReqRef.current;
      setDiffLoading(true);
      setDiffError(null);
      api
        .inspectFileDiff(repo.id, path, src)
        .then((res) => {
          if (diffReqRef.current !== reqId) return;
          setDiff(res);
          setDiffLoading(false);
        })
        .catch((e) => {
          if (diffReqRef.current !== reqId) return;
          setDiffError(String(e));
          setDiff(null);
          setDiffLoading(false);
        });
    },
    [repo.id],
  );

  useEffect(() => {
    if (!inspectedPath) {
      diffReqRef.current += 1;
      setDiff(null);
      setDiffError(null);
      setDiffLoading(false);
      return;
    }
    loadDiff(inspectedPath, compareSource);
  }, [inspectedPath, compareSource, loadDiff]);

  const autoSwitchedForPausedRef = useRef(false);
  useEffect(() => {
    if (autoSwitchedForPausedRef.current) return;
    const hasPaused = queueItems.some((i) => i.status === "Paused");
    if (hasPaused) {
      autoSwitchedForPausedRef.current = true;
      setTab("drafts");
    }
  }, [queueItems]);

  const branch = status?.current_branch ?? null;
  const changes = status?.changes ?? [];

  useEffect(() => {
    onBranchChange?.(branch);
  }, [branch, onBranchChange]);

  const toggle = (path: string) =>
    onSelectionChange((prev) => {
      if (assignedFiles.has(path)) return prev;
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const toggleAllVisible = (paths: string[]) =>
    onSelectionChange((prev) => {
      const available = paths.filter((p) => !assignedFiles.has(p));
      const allOn = available.length > 0 && available.every((p) => prev.has(p));
      const next = new Set(prev);
      if (allOn) {
        for (const p of available) next.delete(p);
      } else {
        for (const p of available) next.add(p);
      }
      return next;
    });

  const draftFiles = (paths: string[]): QueueItemFile[] =>
    paths
      .map((p) => changes.find((c) => c.path === p))
      .filter((c): c is Change => !!c)
      .map((c) => ({
        path: c.path,
        original_path: c.original_path,
        change_type: c.change_type,
      }));

  const handleComposeOneDraft = () => {
    const available = [...selected].filter((p) => !assignedFiles.has(p));
    if (available.length === 0) return;
    setComposer({ files: draftFiles(available), existing: null });
  };

  const handleBatchOnePerFile = () => {
    const available = [...selected].filter((p) => !assignedFiles.has(p));
    if (available.length === 0) return;
    setBuilderFiles(draftFiles(available));
  };

  const handleOpenBuilderFromDrafts = () => {
    const unassigned = changes.filter((c) => !assignedFiles.has(c.path));
    if (unassigned.length === 0) {
      setTab("changes");
      return;
    }
    setBuilderFiles(
      unassigned.map((c) => ({
        path: c.path,
        original_path: c.original_path,
        change_type: c.change_type,
      })),
    );
  };

  const handleDuplicateDraft = (item: QueueItem) => {
    const conflicts = item.files.filter((f) => assignedFiles.has(f.path)).map((f) => f.path);
    setComposer({
      existing: null,
      files: item.files.map((f) => ({ ...f })),
      initialCommitMessage: item.commit_message,
      initialBranch: item.target_branch,
      conflictingPaths: conflicts,
      isDuplicate: true,
    });
  };

  const saveSingle = async (id: number | null, commitMessage: string, files: QueueItemFile[]) => {
    if (id == null) {
      await api.createQueueItem({
        repository_id: repo.id,
        target_branch: composer?.initialBranch || branch || "main",
        files,
        title: commitMessage.split("\n")[0],
        commit_message: commitMessage,
      });
    } else {
      await api.updateQueueItem(id, commitMessage.split("\n")[0], commitMessage);
    }
    onQueueChanged();
    loadStatus();
    loadAssignedFiles();
    onSelectionChange(() => new Set());
  };

  const handleBuilderSave = async (groups: BatchSaveGroup[]) => {
    await api.batchCreateQueueItems(repo.id, branch ?? "main", groups);
    onQueueChanged();
    loadStatus();
    loadAssignedFiles();
    onSelectionChange(() => new Set());
    setBuilderFiles(null);
    setBuilderDirty(false);
    setTab("drafts");
  };

  const livePathSet = useMemo(() => new Set(changes.map((c) => c.path)), [changes]);
  const assignedPathSet = useMemo(() => new Set(assignedFiles.keys()), [assignedFiles]);

  const requestTabChange = (nextTab: Tab) => {
    if (nextTab === tab && !builderFiles) return;
    if ((composer && composerDirty) || (builderFiles && builderDirty)) {
      setPendingTab(nextTab);
      return;
    }
    setBuilderFiles(null);
    setTab(nextTab);
  };

  const handleEditSave = async (
    commitMessage: string,
    targetBranch: string,
    files: QueueItemFile[],
    confirmRefingerprint?: boolean,
  ) => {
    if (!editDraft) return;
    await api.updateQueueItemFull(
      editDraft.id,
      commitMessage,
      targetBranch,
      files,
      confirmRefingerprint,
    );
    onQueueChanged();
    loadStatus();
    loadAssignedFiles();
    setEditDraft(null);
  };

  const handleSelectAssignedDraft = (itemId: number) => {
    const item = queueItems.find((i) => i.id === itemId);
    if (item) {
      setEditDraft(item);
      setTab("drafts");
    }
  };

  const handleScheduleConfirm = async (
    assignments: { item_id: number; scheduled_time: number }[],
  ) => {
    const draftIds = new Set(
      (scheduleComposer ?? []).filter((d) => d.status === "Draft").map((d) => d.id),
    );
    const toSchedule = assignments.filter((a) => draftIds.has(a.item_id));
    const toReschedule = assignments.filter((a) => !draftIds.has(a.item_id));

    if (toSchedule.length > 0) {
      await api.scheduleItems(repo.id, toSchedule, repo.path);
    }
    for (const a of toReschedule) {
      await api.rescheduleItem(a.item_id, a.scheduled_time);
    }
    onQueueChanged();
    loadStatus();
    loadAssignedFiles();
    setScheduleComposer(null);
  };

  const handleInspectFile = (path: string) => {
    setCompareSource(undefined);
    setInspectedPath(path);
    if (isNarrowWorkspace && tab === "changes" && !builderFiles) setNarrowPane("diff");
  };

  const handleInspectFileInDrawer = (path: string) => {
    setCompareSource(undefined);
    setInspectedPath(path);
    setDiffDrawerOpen(true);
  };

  const explorerNode = (
    <ChangesView
      repoName={repo.name}
      status={status}
      loading={loading}
      error={error}
      onRefresh={() => {
        loadStatus();
        loadAssignedFiles();
        if (inspectedPath) loadDiff(inspectedPath, compareSource);
      }}
      selected={selected}
      onToggle={toggle}
      onToggleAllVisible={toggleAllVisible}
      assignedFiles={assignedFiles}
      onSelectAssignedDraft={handleSelectAssignedDraft}
      hideRepoIdentity
      inspectedPath={inspectedPath}
      onInspectFile={handleInspectFile}
      onCreateDraft={handleComposeOneDraft}
      onBatchDraft={handleBatchOnePerFile}
      onClearSelection={() => onSelectionChange(() => new Set())}
    />
  );

  const diffNode = (
    <Suspense fallback={<LoadingState label="Loading diff viewer…" rows={8} />}>
      <DiffViewer
        diff={diff}
        loading={diffLoading}
        error={diffError}
        selectedPath={inspectedPath}
        compareSource={compareSource}
        onCompareSourceChange={setCompareSource}
        onRetry={() => {
          loadStatus();
          if (inspectedPath) loadDiff(inspectedPath, compareSource);
        }}
      />
    </Suspense>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
      {/* Unified Repository Header */}
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-[24px] leading-8 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
            {repo.name}
          </h1>
          {branch && (
            <span className="inline-flex max-w-[200px] shrink-0 items-center gap-1.5 rounded-[var(--radius-badge)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-secondary)]">
              <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{branch}</span>
            </span>
          )}
          {remotes.length > 0 && (
            <span
              title={`${remotes[0].name}: ${remotes[0].sanitized_url}`}
              className="hidden sm:inline-flex max-w-[260px] shrink-0 items-center gap-1.5 rounded-[var(--radius-badge)] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]"
            >
              <Globe className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {remotes[0].name}
                {remotes[0].sanitized_url ? ` · ${remotes[0].sanitized_url}` : ""}
              </span>
            </span>
          )}
          {status?.operation_in_progress && (
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-badge)] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-warning)]">
              <AlertTriangle className="size-3" aria-hidden="true" />
              {status.operation_in_progress}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {tab === "changes" && isNarrowWorkspace && (
            <div
              role="tablist"
              aria-label="Workspace pane"
              className="inline-flex items-center rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={narrowPane === "files"}
                onClick={() => setNarrowPane("files")}
                className={`inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium cursor-pointer ${
                  narrowPane === "files"
                    ? "bg-[var(--color-control)] text-[var(--color-text)]"
                    : "text-[var(--color-secondary)]"
                }`}
              >
                Files
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={narrowPane === "diff"}
                onClick={() => setNarrowPane("diff")}
                className={`inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium cursor-pointer ${
                  narrowPane === "diff"
                    ? "bg-[var(--color-control)] text-[var(--color-text)]"
                    : "text-[var(--color-secondary)]"
                }`}
              >
                <FileCode2 className="size-3.5" aria-hidden="true" />
                Diff
              </button>
            </div>
          )}

          <TabBar
            tab={builderFiles ? "changes" : tab}
            setTab={requestTabChange}
            draftCount={queueItems.length}
          />
        </div>
      </div>

      {/* Main Contained Repository Surface */}
      {builderFiles ? (
        <div ref={workspaceRef} className="min-h-0 flex-1 overflow-hidden">
          <Suspense fallback={<LoadingState label="Loading commit builder…" rows={8} />}>
            <BatchCommitBuilder
              scopeFiles={builderFiles}
              livePaths={livePathSet}
              assignedElsewhere={assignedPathSet}
              repoName={repo.name}
              branch={branch}
              templates={templates}
              onSave={handleBuilderSave}
              onClose={() => {
                setBuilderFiles(null);
                setBuilderDirty(false);
              }}
              onInspectFile={handleInspectFileInDrawer}
              onDirtyChange={setBuilderDirty}
            />
          </Suspense>
        </div>
      ) : (
        <div ref={workspaceRef} className="flex min-h-0 flex-1 gap-3 overflow-hidden">
          <div className="panel-surface flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {tab === "changes" ? (
              isNarrowWorkspace ? (
                <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
                  {narrowPane === "files" ? explorerNode : diffNode}
                </div>
              ) : (
                <ResizableGroup
                  orientation="horizontal"
                  className="h-full w-full"
                  resizeTargetMinimumSize={{ coarse: 12, fine: 6 }}
                  onLayoutChanged={(layout) => {
                    const size = layout.explorer;
                    if (
                      typeof size === "number" &&
                      size >= EXPLORER_MIN_PX &&
                      size <= EXPLORER_MAX_PX
                    ) {
                      setExplorerWidth(Math.round(size));
                      try {
                        localStorage.setItem(EXPLORER_WIDTH_KEY, String(Math.round(size)));
                      } catch {}
                    }
                  }}
                >
                  <ResizablePanel
                    id="explorer"
                    panelRef={explorerPanelRef}
                    defaultSize={explorerWidth}
                    minSize={EXPLORER_MIN_PX}
                    maxSize={EXPLORER_MAX_PX}
                    groupResizeBehavior="preserve-pixel-size"
                    className="min-h-0 overflow-hidden"
                  >
                    {explorerNode}
                  </ResizablePanel>

                  <ResizableHandle
                    aria-label="Resize file explorer"
                    onDoubleClick={() => {
                      setExplorerWidth(EXPLORER_DEFAULT_PX);
                      explorerPanelRef.current?.resize(EXPLORER_DEFAULT_PX);
                      try {
                        localStorage.setItem(EXPLORER_WIDTH_KEY, String(EXPLORER_DEFAULT_PX));
                      } catch {}
                    }}
                  />

                  <ResizablePanel id="diff" minSize={280} className="min-h-0 overflow-hidden">
                    {diffNode}
                  </ResizablePanel>
                </ResizableGroup>
              )
            ) : (
              <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
                <DraftsView
                  items={queueItems}
                  repoPath={repo.path}
                  loading={loading}
                  error={error}
                  onRefresh={() => {
                    onQueueChanged();
                    loadStatus();
                    loadAssignedFiles();
                  }}
                  onOpenChanges={() => setTab("changes")}
                  onOpenBatchBuilder={handleOpenBuilderFromDrafts}
                  onInspectFile={handleInspectFileInDrawer}
                  onQueueChanged={onQueueChanged}
                  onEdit={(item) => setEditDraft(item)}
                  onDuplicate={handleDuplicateDraft}
                  onRemove={async (id) => {
                    await api.removeQueueItem(id);
                    onQueueChanged();
                    loadStatus();
                    loadAssignedFiles();
                  }}
                  onSchedule={(drafts) => setScheduleComposer(drafts)}
                  onReschedule={(item) => setScheduleComposer([item])}
                  onReturnToDraft={async (id) => {
                    await api.unscheduleItems([id]);
                    onQueueChanged();
                    loadStatus();
                    loadAssignedFiles();
                  }}
                  onRunNow={async (id) => {
                    try {
                      await api.executeItem(id, repo.path);
                    } catch {
                      // Error is surfaced via activity log and item state.
                    }
                    onQueueChanged();
                    loadStatus();
                    loadAssignedFiles();
                  }}
                />
              </div>
            )}
          </div>

          {/* Contextual Right-Side Individual Commit Composer Panel (inline on wide, overlay on narrow) */}
          {composer != null && tab === "changes" && !isNarrowWorkspace && (
            <div className="w-[376px] shrink-0 overflow-hidden">
              <ComposerDialog
                open
                target={composer}
                repoName={repo.name}
                branch={branch ?? "main"}
                templates={templates}
                onClose={() => {
                  setComposer(null);
                  setComposerDirty(false);
                }}
                onSave={saveSingle}
                onInspectFile={handleInspectFile}
                onDirtyChange={setComposerDirty}
              />
            </div>
          )}
        </div>
      )}

      {/* Overlay Individual Composer for narrow workspaces */}
      {composer != null && (isNarrowWorkspace || tab !== "changes") && (
        <ComposerDialog
          open
          overlay
          target={composer}
          repoName={repo.name}
          branch={branch ?? "main"}
          templates={templates}
          onClose={() => {
            setComposer(null);
            setComposerDirty(false);
          }}
          onSave={saveSingle}
          onInspectFile={handleInspectFileInDrawer}
          onDirtyChange={setComposerDirty}
        />
      )}

      {/* Slide-over read-only Diff Inspection Drawer (preserves builder & draft state) */}
      {diffDrawerOpen && inspectedPath && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50">
          <button
            type="button"
            aria-label="Close diff preview backdrop"
            className="h-full flex-1 cursor-default border-0 bg-transparent"
            onClick={() => setDiffDrawerOpen(false)}
          />
          <aside
            aria-label={`Diff preview for ${inspectedPath}`}
            className="flex h-full w-full max-w-[780px] flex-col border-l border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-inspector)]"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-2">
              <span className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-secondary)]">
                Live preview · {inspectedPath}
              </span>
              <IconButton
                label="Close diff preview"
                size="icon-sm"
                onClick={() => setDiffDrawerOpen(false)}
              >
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">{diffNode}</div>
          </aside>
        </div>
      )}

      <EditDraftDialog
        open={editDraft != null}
        item={editDraft}
        changes={changes}
        assignedPaths={(() => {
          const own = new Set(editDraft?.files.map((f) => f.path) ?? []);
          const others = new Map([...assignedFiles].filter(([p]) => !own.has(p)));
          return new Set(others.keys());
        })()}
        repoName={repo.name}
        branch={branch ?? "main"}
        templates={templates}
        onClose={() => setEditDraft(null)}
        onSave={handleEditSave}
        onInspectFile={handleInspectFileInDrawer}
      />

      {scheduleComposer != null && scheduleComposer.length > 0 && (
        <ErrorBoundary
          scope="Schedule composer"
          variant="workspace"
          resetLabel="Close scheduler"
          onReset={() => setScheduleComposer(null)}
        >
          <Suspense fallback={null}>
            <ScheduleComposer
              open
              drafts={scheduleComposer}
              repositoryId={repo.id}
              onClose={() => setScheduleComposer(null)}
              onConfirm={handleScheduleConfirm}
              onOpenSettings={onOpenSettings}
              onDeliveryWorkflowDone={() => {
                setScheduleComposer(null);
                onQueueChanged();
                loadStatus();
                loadAssignedFiles();
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      <DirtyConfirmDialog
        open={pendingTab != null}
        title="Leave unfinished composition?"
        description="You have unsaved changes in your composer or commit builder. Discard them to switch views, or continue editing."
        onContinue={() => setPendingTab(null)}
        onDiscard={() => {
          const next = pendingTab;
          setPendingTab(null);
          setComposer(null);
          setBuilderFiles(null);
          setComposerDirty(false);
          setBuilderDirty(false);
          if (next) setTab(next);
        }}
      />
    </div>
  );
}

function TabBar({
  tab,
  setTab,
  draftCount,
}: {
  tab: Tab;
  setTab: (t: Tab) => void;
  draftCount: number;
}) {
  const tabs: { id: Tab; label: string; icon: typeof Layers }[] = [
    { id: "changes", label: "Changes", icon: GitCommitHorizontal },
    {
      id: "drafts",
      label: `Drafts & Queue${draftCount ? ` (${draftCount})` : ""}`,
      icon: Layers,
    },
  ];
  return (
    <div
      role="tablist"
      aria-label="Repository views"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-1 select-none"
    >
      {tabs.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => setTab(id)}
          className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-[var(--duration-120)] cursor-pointer ${
            tab === id
              ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
              : "text-[var(--color-secondary)] hover:text-[var(--color-text)]"
          }`}
        >
          <Icon
            className={`size-3.5 ${tab === id ? "text-[var(--color-accent)]" : ""}`}
            aria-hidden="true"
          />
          {label}
        </button>
      ))}
    </div>
  );
}
