import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  FolderPlus,
  GitBranch,
  GripVertical,
  Layers,
  Loader2,
  Merge,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  Input,
} from "../../components/ui";
import type { ChangeType, QueueItemFile, Template } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import { assembleCommitMessage, getCommitSubject } from "./commitMessage";
import { CommitMessageEditor, DirtyConfirmDialog } from "./CommitMessageEditor";
import {
  buildAutoGroups,
  builderReducer,
  createInitialBuilderState,
  getUnassignedFiles,
  GROUPING_STRATEGIES,
  type GroupingStrategy,
  type ProposedGroup,
  validateBuilderState,
} from "./grouping";

type DragPayload =
  { kind: "files"; paths: string[] } | { kind: "group"; fromIndex: number; groupId: string };

const STATUS_BADGE: Record<ChangeType, { short: string; cls: string }> = {
  modified: { short: "M", cls: "text-[var(--color-warning)]" },
  untracked: { short: "U", cls: "text-[var(--color-success)]" },
  deleted: { short: "D", cls: "text-[var(--color-error)]" },
  renamed: { short: "R", cls: "text-[var(--color-info)]" },
};

export interface BatchSaveGroup {
  title: string;
  commit_message: string;
  files: QueueItemFile[];
}

export function BatchCommitBuilder({
  scopeFiles,
  livePaths,
  assignedElsewhere,
  repoName,
  branch,
  templates,
  onSave,
  onClose,
  onInspectFile,
  onNavigateToTemplates,
  onDirtyChange,
}: {
  scopeFiles: QueueItemFile[];
  livePaths: Set<string>;
  assignedElsewhere: Set<string>;
  repoName: string;
  branch: string | null;
  templates: Template[];
  onSave: (groups: BatchSaveGroup[]) => Promise<void>;
  onClose: () => void;
  onInspectFile?: (path: string) => void;
  onNavigateToTemplates?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [state, dispatch] = useReducer(builderReducer, scopeFiles, createInitialBuilderState);
  const [fileSearch, setFileSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ChangeType | "all">("all");
  const [narrowPane, setNarrowPane] = useState<"files" | "groups" | "inspector">("groups");
  const [isNarrow, setIsNarrow] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const [autoPreview, setAutoPreview] = useState<{
    strategy: GroupingStrategy;
    groups: ProposedGroup[];
    nextSeq: number;
  } | null>(null);
  const [expandedPreviewIds, setExpandedPreviewIds] = useState<Set<string>>(new Set());
  const [unassignedCollapsed, setUnassignedCollapsed] = useState(false);
  const [touchedGroupIds, setTouchedGroupIds] = useState<Set<string>>(new Set());
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [confirmReplaceAuto, setConfirmReplaceAuto] = useState(false);
  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const savingRef = useRef(false);

  const announce = useCallback((msg: string) => {
    setAnnouncement(msg);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setIsNarrow(w < 960);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    onDirtyChange?.(state.dirty);
    return () => onDirtyChange?.(false);
  }, [state.dirty, onDirtyChange]);

  // Cancel any active drag cleanly on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (dragPayload) {
          setDragPayload(null);
          setDropTarget(null);
          announce("Drag canceled.");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dragPayload, announce]);

  const unassignedFiles = useMemo(() => getUnassignedFiles(state), [state]);

  const visibleUnassigned = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    return unassignedFiles.filter((f) => {
      if (statusFilter !== "all" && f.change_type !== statusFilter) return false;
      if (!q) return true;
      return (
        f.path.toLowerCase().includes(q) || (f.original_path?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [unassignedFiles, fileSearch, statusFilter]);

  const validation = useMemo(
    () =>
      validateBuilderState(state, {
        repoName,
        branch,
        livePaths,
        assignedElsewhere,
      }),
    [state, repoName, branch, livePaths, assignedElsewhere],
  );

  const selectedGroup = useMemo(
    () => state.groups.find((g) => g.id === state.selectedGroupId) ?? null,
    [state.groups, state.selectedGroupId],
  );

  const selectedUnassignedFiles = useMemo(
    () => unassignedFiles.filter((f) => state.selectedUnassigned.has(f.path)),
    [unassignedFiles, state.selectedUnassigned],
  );

  const allVisibleChecked =
    visibleUnassigned.length > 0 &&
    visibleUnassigned.every((f) => state.selectedUnassigned.has(f.path));

  const requestClose = () => {
    if (savingRef.current) return;
    if (state.dirty) {
      setConfirmExit(true);
      return;
    }
    onClose();
  };

  const handleSave = async () => {
    setSaveAttempted(true);
    if (!validation.canSave || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const payload: BatchSaveGroup[] = state.groups.map((g) => {
        const result = validation.groupResults.get(g.id);
        const finalMsg = (result?.expandedMessage ?? assembleCommitMessage(g.message)).trim();
        return {
          title: finalMsg.split("\n")[0] || getCommitSubject(g.message),
          commit_message: finalMsg,
          files: g.files,
        };
      });
      await onSave(payload);
      dispatch({ type: "mark_clean" });
      setConfirmExit(false);
    } catch (e) {
      setSaveError(String(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const previewAutoStrategy = (strategy: GroupingStrategy) => {
    if (strategy === "manual") {
      setAutoPreview(null);
      return;
    }
    const { groups, nextSeq } = buildAutoGroups(state.scopeFiles, strategy, {
      lockedPaths: assignedElsewhere,
      repoName,
      branch: branch ?? "main",
      startSeq: state.nextGroupSeq,
    });
    setExpandedPreviewIds(new Set());
    setAutoPreview({ strategy, groups, nextSeq });
  };

  const commitAutoPreview = () => {
    if (!autoPreview) return;
    dispatch({
      type: "apply_auto_groups",
      groups: autoPreview.groups,
      nextSeq: autoPreview.nextSeq,
    });
    announce(
      `Applied ${autoPreview.strategy} grouping: created ${autoPreview.groups.length} proposed commit groups.`,
    );
    setAutoPreview(null);
    setConfirmReplaceAuto(false);
    if (isNarrow) setNarrowPane("groups");
  };

  const handleApplyAutoClick = () => {
    if (!autoPreview) return;
    if (state.groups.length > 0) {
      setConfirmReplaceAuto(true);
      return;
    }
    commitAutoPreview();
  };

  const lookupFiles = (paths: string[]): QueueItemFile[] => {
    const map = new Map(state.scopeFiles.map((f) => [f.path, f]));
    return paths.map((p) => map.get(p)).filter((f): f is QueueItemFile => !!f);
  };

  const startFileDrag = (e: DragEvent, paths: string[]) => {
    setDragPayload({ kind: "files", paths });
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify({ kind: "files", paths }));
  };

  const startGroupDrag = (e: DragEvent, fromIndex: number, groupId: string) => {
    setDragPayload({ kind: "group", fromIndex, groupId });
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify({ kind: "group", fromIndex, groupId }));
  };

  const clearDrag = () => {
    setDragPayload(null);
    setDropTarget(null);
  };

  const handleDropOnGroup = (e: DragEvent, targetGroup: ProposedGroup, targetIndex: number) => {
    e.preventDefault();
    if (!dragPayload) return;
    if (dragPayload.kind === "files") {
      const files = lookupFiles(dragPayload.paths);
      if (files.length > 0) {
        dispatch({ type: "assign_files", groupId: targetGroup.id, files });
        announce(
          `Moved ${files.length} file${files.length === 1 ? "" : "s"} to commit group ${targetIndex + 1}.`,
        );
      }
    } else if (dragPayload.kind === "group" && dragPayload.fromIndex !== targetIndex) {
      dispatch({ type: "reorder_group", fromIndex: dragPayload.fromIndex, toIndex: targetIndex });
      announce(`Reordered commit group to position ${targetIndex + 1}.`);
    }
    clearDrag();
  };

  const handleDropOnUnassigned = (e: DragEvent) => {
    e.preventDefault();
    if (dragPayload?.kind !== "files") return;
    dispatch({ type: "unassign_files", paths: dragPayload.paths });
    announce(
      `Returned ${dragPayload.paths.length} file${dragPayload.paths.length === 1 ? "" : "s"} to unassigned.`,
    );
    clearDrag();
  };

  const unassignedPane =
    unassignedCollapsed && !isNarrow ? (
      <section
        aria-label="Unassigned files (collapsed)"
        onDragOver={(e) => {
          if (dragPayload?.kind === "files") {
            e.preventDefault();
            setDropTarget("unassigned");
          }
        }}
        onDragLeave={() => setDropTarget((t) => (t === "unassigned" ? null : t))}
        onDrop={handleDropOnUnassigned}
        className={cn(
          "flex h-full w-12 shrink-0 flex-col items-center gap-2 overflow-hidden rounded-[var(--radius-panel)] border bg-[var(--color-panel)] py-3 transition-colors",
          dropTarget === "unassigned"
            ? "border-[var(--color-accent)] bg-[color-mix(in_srgb,var(--color-accent)_12%,var(--color-panel))] ring-1 ring-[var(--color-accent)]"
            : "border-[var(--color-border-subtle)]",
        )}
      >
        <IconButton
          label="Expand unassigned files panel"
          size="icon-sm"
          onClick={() => setUnassignedCollapsed(false)}
        >
          <PanelLeftOpen className="size-4" aria-hidden="true" />
        </IconButton>
        <Badge variant="neutral" className="tabular-nums">
          {unassignedFiles.length}
        </Badge>
        <span
          className="mt-2 select-none text-[11px] font-medium tracking-wider text-[var(--color-tertiary)]"
          style={{ writingMode: "vertical-rl" }}
        >
          {dropTarget === "unassigned" ? "Drop to unassign" : "Unassigned"}
        </span>
      </section>
    ) : (
      <section
        aria-label="Unassigned files"
        onDragOver={(e) => {
          if (dragPayload?.kind === "files") {
            e.preventDefault();
            setDropTarget("unassigned");
          }
        }}
        onDragLeave={() => setDropTarget((t) => (t === "unassigned" ? null : t))}
        onDrop={handleDropOnUnassigned}
        className={cn(
          "flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--radius-panel)] border bg-[var(--color-panel)] transition-colors",
          dropTarget === "unassigned"
            ? "border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]"
            : "border-[var(--color-border-subtle)]",
        )}
      >
        <div className="shrink-0 space-y-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[13px] font-semibold text-[var(--color-text)]">Unassigned</h3>
              <Badge variant="neutral" className="tabular-nums">
                {unassignedFiles.length}
              </Badge>
            </div>
            <div className="flex items-center gap-1">
              {selectedUnassignedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => dispatch({ type: "clear_unassigned_selection" })}
                  className="cursor-pointer text-[11px] text-[var(--color-secondary)] hover:text-[var(--color-text)] hover:underline"
                >
                  Clear ({selectedUnassignedFiles.length})
                </button>
              )}
              {!isNarrow && (
                <IconButton
                  label="Collapse unassigned files panel"
                  size="icon-sm"
                  className="size-6"
                  onClick={() => setUnassignedCollapsed(true)}
                >
                  <PanelLeftClose className="size-3.5" aria-hidden="true" />
                </IconButton>
              )}
            </div>
          </div>

          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-tertiary)]"
              aria-hidden="true"
            />
            <Input
              value={fileSearch}
              onChange={(e) => setFileSearch(e.target.value)}
              placeholder="Filter unassigned files…"
              aria-label="Filter unassigned files"
              className="h-8 pl-8 text-[12px]"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <select
              value={statusFilter}
              aria-label="Filter unassigned files by status"
              onChange={(e) => setStatusFilter(e.target.value as ChangeType | "all")}
              className="h-7 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-panel)] px-2 text-[11px] text-[var(--color-text)] outline-none"
            >
              <option value="all">All statuses</option>
              <option value="modified">Modified</option>
              <option value="untracked">Untracked</option>
              <option value="deleted">Deleted</option>
              <option value="renamed">Renamed</option>
            </select>

            <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--color-secondary)]">
              <Checkbox
                id="builder-select-visible"
                checked={allVisibleChecked}
                onCheckedChange={() => {
                  if (allVisibleChecked) {
                    dispatch({ type: "clear_unassigned_selection" });
                  } else {
                    dispatch({
                      type: "set_unassigned_selection",
                      paths: visibleUnassigned.map((f) => f.path),
                    });
                  }
                }}
                aria-label="Select visible unassigned files"
              />
              <label htmlFor="builder-select-visible" className="cursor-pointer">
                Select visible
              </label>
            </div>
          </div>

          {selectedUnassignedFiles.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Button
                variant="primary"
                size="sm"
                className="h-7 text-[11px]"
                onClick={() => {
                  dispatch({ type: "create_group", files: selectedUnassignedFiles });
                  announce(`Created new group with ${selectedUnassignedFiles.length} files.`);
                  if (isNarrow) setNarrowPane("inspector");
                }}
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
                New group ({selectedUnassignedFiles.length})
              </Button>
              {selectedGroup && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-[11px]"
                  onClick={() => {
                    dispatch({
                      type: "assign_files",
                      groupId: selectedGroup.id,
                      files: selectedUnassignedFiles,
                    });
                    announce(`Added ${selectedUnassignedFiles.length} files to selected group.`);
                  }}
                >
                  Add to active group
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {visibleUnassigned.length === 0 ? (
            <div className="p-4 text-center text-[12px] text-[var(--color-tertiary)]">
              {unassignedFiles.length === 0
                ? "Every file in this scope is assigned to a proposed commit group."
                : "No unassigned files match your filter."}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--color-border-subtle)]">
              {visibleUnassigned.map((f) => {
                const slash = f.path.lastIndexOf("/");
                const dir = slash >= 0 ? f.path.slice(0, slash) : "";
                const name = slash >= 0 ? f.path.slice(slash + 1) : f.path;
                const checked = state.selectedUnassigned.has(f.path);
                const badge = STATUS_BADGE[f.change_type];
                return (
                  <li
                    key={f.path}
                    className={cn(
                      "group flex items-center gap-2 px-2.5 py-2 hover:bg-[var(--color-hover)]",
                      checked && "bg-[color-mix(in_srgb,var(--color-accent)_10%,transparent)]",
                    )}
                  >
                    <button
                      type="button"
                      draggable
                      aria-label={`Drag ${f.path} to a commit group`}
                      onDragStart={(e) => {
                        const dragPaths =
                          checked && state.selectedUnassigned.size > 1
                            ? [...state.selectedUnassigned]
                            : [f.path];
                        startFileDrag(e, dragPaths);
                      }}
                      onDragEnd={clearDrag}
                      className="shrink-0 cursor-grab rounded p-0.5 text-[var(--color-tertiary)] opacity-60 hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
                    >
                      <GripVertical className="size-3.5" aria-hidden="true" />
                    </button>
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() =>
                        dispatch({ type: "toggle_unassigned_select", path: f.path })
                      }
                      aria-label={`Select ${f.path}`}
                    />
                    <span
                      className={cn(
                        "w-3 shrink-0 text-center font-[family-name:var(--font-mono)] text-[11px] font-semibold",
                        badge.cls,
                      )}
                      title={f.change_type}
                    >
                      {badge.short}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]">
                        {name}
                      </div>
                      {dir && (
                        <div className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          {dir}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {onInspectFile && (
                        <IconButton
                          label={`Inspect ${f.path}`}
                          size="icon-sm"
                          className="size-6 opacity-60 hover:opacity-100"
                          onClick={() => onInspectFile(f.path)}
                        >
                          <Eye className="size-3" aria-hidden="true" />
                        </IconButton>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            label={`Move ${f.path}`}
                            size="icon-sm"
                            className="size-6 opacity-60 hover:opacity-100"
                          >
                            <MoreHorizontal className="size-3" aria-hidden="true" />
                          </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          <DropdownMenuLabel>Move to commit group</DropdownMenuLabel>
                          <DropdownMenuItem
                            onSelect={() => {
                              dispatch({ type: "create_group", files: [f] });
                              announce(`Moved ${f.path} into a new group.`);
                            }}
                          >
                            <Plus className="size-3.5" aria-hidden="true" />
                            New group
                          </DropdownMenuItem>
                          {state.groups.length > 0 && <DropdownMenuSeparator />}
                          {state.groups.map((g, idx) => (
                            <DropdownMenuItem
                              key={g.id}
                              onSelect={() => {
                                dispatch({ type: "assign_files", groupId: g.id, files: [f] });
                                announce(`Moved ${f.path} to group ${idx + 1}.`);
                              }}
                            >
                              <span className="truncate">
                                #{idx + 1} {getCommitSubject(g.message) || "Untitled group"}
                              </span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {assignedElsewhere.size > 0 && (
          <div className="shrink-0 border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 text-[11px] text-[var(--color-tertiary)]">
            {assignedElsewhere.size} other file{assignedElsewhere.size === 1 ? " is" : "s are"}{" "}
            locked in existing drafts and excluded from this builder.
          </div>
        )}
      </section>
    );

  const groupsPane = (
    <section
      aria-label="Proposed commit groups"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]"
    >
      {/* Toolbar: New group + Auto-grouping */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold text-[var(--color-text)]">Commit groups</h3>
          <Badge variant="neutral" className="tabular-nums">
            {state.groups.length}
          </Badge>
          <span className="hidden text-[11px] text-[var(--color-tertiary)] sm:inline">
            Composition order (not guaranteed execution order)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-[12px]">
                <Sparkles className="size-3.5" aria-hidden="true" />
                Auto-group
                <ChevronDown className="size-3" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuLabel>Deterministic grouping</DropdownMenuLabel>
              {GROUPING_STRATEGIES.filter((s) => s.id !== "manual").map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  onSelect={() => previewAutoStrategy(s.id)}
                  className="flex flex-col items-start gap-0.5 py-2"
                >
                  <span className="text-[12px] font-medium text-[var(--color-text)]">
                    {s.label}
                  </span>
                  <span className="text-[11px] text-[var(--color-secondary)]">{s.rule}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            variant="primary"
            size="sm"
            className="h-7 gap-1 px-2.5 text-[12px]"
            onClick={() => {
              dispatch({ type: "create_group" });
              announce("Created empty commit group.");
              if (isNarrow) setNarrowPane("inspector");
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            New group
          </Button>
        </div>
      </div>

      {/* Reviewable Auto-grouping preview panel */}
      {autoPreview && (
        <section
          aria-label="Automatic grouping preview"
          className="shrink-0 border-b border-[color-mix(in_srgb,var(--color-info)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-info)_8%,var(--color-surface))] px-3 py-2.5 text-[12px]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--color-text)]">
                  Preview: {GROUPING_STRATEGIES.find((s) => s.id === autoPreview.strategy)?.label}
                </span>
                <Badge variant="info" className="tabular-nums">
                  {autoPreview.groups.length} proposed draft
                  {autoPreview.groups.length === 1 ? "" : "s"}
                </Badge>
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--color-secondary)]">
                {state.groups.length > 0
                  ? `Applying will replace ${state.groups.length} existing manual group${state.groups.length === 1 ? "" : "s"} (${validation.assignedCount} assigned file${validation.assignedCount === 1 ? "" : "s"}).`
                  : "Review each proposed group and its files before applying."}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                className="h-7"
                onClick={() => setAutoPreview(null)}
              >
                Cancel
              </Button>
              <Button variant="primary" size="sm" className="h-7" onClick={handleApplyAutoClick}>
                Apply grouping
              </Button>
            </div>
          </div>

          <ul className="mt-2 max-h-44 divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]">
            {autoPreview.groups.map((pg) => {
              const isOpen = expandedPreviewIds.has(pg.id);
              const title = getCommitSubject(pg.message) || "Untitled group";
              return (
                <li key={pg.id} className="text-[11px]">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedPreviewIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(pg.id)) next.delete(pg.id);
                        else next.add(pg.id);
                        return next;
                      })
                    }
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--color-hover)]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {isOpen ? (
                        <ChevronDown
                          className="size-3 shrink-0 text-[var(--color-tertiary)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <ChevronRight
                          className="size-3 shrink-0 text-[var(--color-tertiary)]"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate font-medium text-[var(--color-text)]">{title}</span>
                    </span>
                    <Badge variant="neutral" className="shrink-0 tabular-nums">
                      {pg.files.length} {pg.files.length === 1 ? "file" : "files"}
                    </Badge>
                  </button>
                  {isOpen && (
                    <ul className="space-y-0.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-6 py-1.5 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-secondary)]">
                      {pg.files.map((pf) => (
                        <li key={pf.path} className="truncate">
                          {pf.path}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Groups list */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {state.groups.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <EmptyState
              icon={Layers}
              title="No commit groups yet"
              hint="Create a group manually, drag unassigned files here, or preview an automatic grouping strategy."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => previewAutoStrategy("directory")}
                  >
                    Group by directory
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => dispatch({ type: "create_group" })}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    New empty group
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          state.groups.map((g, idx) => {
            const gVal = validation.groupResults.get(g.id);
            const isSelected = g.id === state.selectedGroupId;
            const subject = getCommitSubject(g.message);
            const hasErrors = (gVal?.errors.length ?? 0) > 0;
            const showErrors =
              hasErrors && (saveAttempted || touchedGroupIds.has(g.id) || g.files.length > 0);
            const hasWarnings = !showErrors && (gVal?.warnings.length ?? 0) > 0;

            return (
              <article
                key={g.id}
                aria-label={`Commit group ${idx + 1}: ${subject || "Untitled commit group"}`}
                onDragOver={(e) => {
                  if (dragPayload) {
                    e.preventDefault();
                    setDropTarget(g.id);
                  }
                }}
                onDragLeave={() => setDropTarget((t) => (t === g.id ? null : t))}
                onDrop={(e) => handleDropOnGroup(e, g, idx)}
                className={cn(
                  "overflow-hidden rounded-[10px] border bg-[var(--color-surface)] transition-colors",
                  dropTarget === g.id
                    ? "border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]"
                    : isSelected
                      ? "border-[color-mix(in_srgb,var(--color-accent)_55%,var(--color-border))] shadow-[var(--surface-highlight)]"
                      : showErrors
                        ? "border-[color-mix(in_srgb,var(--color-error)_45%,var(--color-border))]"
                        : "border-[var(--color-border-subtle)]",
                )}
              >
                {/* Group header */}
                <div className="flex items-center gap-2 px-3 py-2">
                  <button
                    type="button"
                    draggable
                    aria-label={`Drag commit group ${idx + 1} to reorder`}
                    onDragStart={(e) => startGroupDrag(e, idx, g.id)}
                    onDragEnd={clearDrag}
                    className="shrink-0 cursor-grab rounded p-0.5 text-[var(--color-tertiary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] active:cursor-grabbing"
                  >
                    <GripVertical className="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={g.collapsed ? "Expand group" : "Collapse group"}
                    aria-expanded={!g.collapsed}
                    onClick={() => dispatch({ type: "toggle_group_collapsed", groupId: g.id })}
                    className="cursor-pointer rounded p-0.5 text-[var(--color-tertiary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
                  >
                    {g.collapsed ? (
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      dispatch({ type: "select_group", groupId: g.id });
                      if (isNarrow) setNarrowPane("inspector");
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                  >
                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--color-tertiary)] tabular-nums">
                      #{idx + 1}
                    </span>
                    <span
                      className={cn(
                        "truncate text-[13px] font-medium",
                        subject
                          ? "text-[var(--color-text)]"
                          : "italic text-[var(--color-tertiary)]",
                      )}
                    >
                      {subject || "Untitled commit group"}
                    </span>
                  </button>
                  <Badge
                    variant={showErrors ? "error" : hasWarnings ? "warning" : "neutral"}
                    className="shrink-0 tabular-nums"
                  >
                    {g.files.length} {g.files.length === 1 ? "file" : "files"}
                  </Badge>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconButton
                      label={`Move group ${idx + 1} up`}
                      size="icon-sm"
                      className="size-6"
                      disabled={idx === 0}
                      onClick={() => {
                        dispatch({ type: "reorder_group", fromIndex: idx, toIndex: idx - 1 });
                        announce(`Moved group ${idx + 1} up.`);
                      }}
                    >
                      <ArrowUp className="size-3" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={`Move group ${idx + 1} down`}
                      size="icon-sm"
                      className="size-6"
                      disabled={idx === state.groups.length - 1}
                      onClick={() => {
                        dispatch({ type: "reorder_group", fromIndex: idx, toIndex: idx + 1 });
                        announce(`Moved group ${idx + 1} down.`);
                      }}
                    >
                      <ArrowDown className="size-3" aria-hidden="true" />
                    </IconButton>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton
                          label={`Actions for group ${idx + 1}`}
                          size="icon-sm"
                          className="size-6"
                        >
                          <MoreHorizontal className="size-3.5" aria-hidden="true" />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        {state.groups.length > 1 && (
                          <>
                            <DropdownMenuLabel>Merge into…</DropdownMenuLabel>
                            {state.groups
                              .filter((other) => other.id !== g.id)
                              .map((other) => {
                                const oIdx = state.groups.findIndex((x) => x.id === other.id);
                                return (
                                  <DropdownMenuItem
                                    key={other.id}
                                    onSelect={() => {
                                      dispatch({
                                        type: "merge_groups",
                                        sourceGroupId: g.id,
                                        targetGroupId: other.id,
                                      });
                                      announce(`Merged group ${idx + 1} into group ${oIdx + 1}.`);
                                    }}
                                  >
                                    <Merge className="size-3.5" aria-hidden="true" />
                                    <span className="truncate">
                                      #{oIdx + 1} {getCommitSubject(other.message) || "Untitled"}
                                    </span>
                                  </DropdownMenuItem>
                                );
                              })}
                            <DropdownMenuSeparator />
                          </>
                        )}
                        <DropdownMenuItem
                          className="text-[var(--color-error)] focus:text-[var(--color-error)]"
                          onSelect={() => {
                            dispatch({ type: "delete_group", groupId: g.id });
                            announce(
                              `Removed group ${idx + 1} and returned its files to unassigned.`,
                            );
                          }}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          Delete group (keep files)
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                {/* Inline validation errors (calm guidance until interacted or save attempted) */}
                {showErrors ? (
                  <div className="border-t border-[color-mix(in_srgb,var(--color-error)_22%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_7%,var(--color-surface))] px-3 py-1.5 text-[11px] text-[var(--color-error)]">
                    {gVal?.errors[0]}
                  </div>
                ) : hasErrors ? (
                  <div className="border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-1.5 text-[11px] text-[var(--color-tertiary)]">
                    Add files and a commit message to finish this draft.
                  </div>
                ) : null}

                {/* Expanded file preview */}
                {!g.collapsed && (
                  <div className="border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)]">
                    {g.files.length === 0 ? (
                      <p className="px-3 py-2 text-[11px] italic text-[var(--color-tertiary)]">
                        Drop files here or use "Move to" from Unassigned.
                      </p>
                    ) : (
                      <ul className="divide-y divide-[var(--color-border-subtle)]">
                        {g.files.map((f) => {
                          const badge = STATUS_BADGE[f.change_type];
                          return (
                            <li
                              key={f.path}
                              className="flex items-center gap-2 px-3 py-1.5 text-[12px] hover:bg-[var(--color-hover)]"
                            >
                              <button
                                type="button"
                                draggable
                                aria-label={`Drag ${f.path} to another group or unassigned`}
                                onDragStart={(e) => {
                                  e.stopPropagation();
                                  startFileDrag(e, [f.path]);
                                }}
                                onDragEnd={clearDrag}
                                className="shrink-0 cursor-grab rounded p-0.5 text-[var(--color-tertiary)] opacity-60 hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
                              >
                                <GripVertical className="size-3" aria-hidden="true" />
                              </button>
                              <span
                                className={cn(
                                  "w-3 shrink-0 text-center font-[family-name:var(--font-mono)] text-[10px] font-semibold",
                                  badge.cls,
                                )}
                              >
                                {badge.short}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text)]">
                                {f.path}
                              </span>
                              <IconButton
                                label={`Return ${f.path} to unassigned`}
                                size="icon-sm"
                                className="size-5 opacity-60 hover:text-[var(--color-error)] hover:opacity-100"
                                onClick={() => {
                                  dispatch({ type: "unassign_files", paths: [f.path] });
                                  announce(`Returned ${f.path} to unassigned.`);
                                }}
                              >
                                <X className="size-3" aria-hidden="true" />
                              </IconButton>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </section>
  );

  const inspectorPane = (
    <section
      aria-label="Selected commit group inspector"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--radius-inspector)] border border-[var(--color-border)] bg-[var(--color-inspector)]"
    >
      {selectedGroup ? (
        <>
          <div className="shrink-0 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[var(--color-text)]">
                Group #{state.groups.findIndex((g) => g.id === selectedGroup.id) + 1}
              </h3>
              <Badge variant="neutral" className="tabular-nums">
                {selectedGroup.files.length} {selectedGroup.files.length === 1 ? "file" : "files"}
              </Badge>
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
            <CommitMessageEditor
              value={selectedGroup.message}
              onChange={(nextMsg) => {
                setTouchedGroupIds((prev) => {
                  const next = new Set(prev);
                  next.add(selectedGroup.id);
                  return next;
                });
                dispatch({
                  type: "update_group_message",
                  groupId: selectedGroup.id,
                  message: nextMsg,
                });
              }}
              files={selectedGroup.files}
              repoName={repoName}
              branch={branch ?? "main"}
              templates={templates}
              onNavigateToTemplates={onNavigateToTemplates}
              compact
            />

            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-[var(--color-secondary)]">
                Assigned files ({selectedGroup.files.length})
              </span>
              {selectedGroup.files.length === 0 ? (
                <p className="rounded-[8px] border border-dashed border-[var(--color-border)] px-3 py-3 text-[12px] text-[var(--color-tertiary)]">
                  No files assigned yet. Select files from Unassigned or drag them onto this group.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--color-border-subtle)] overflow-hidden rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)]">
                  {selectedGroup.files.map((f) => (
                    <li
                      key={f.path}
                      className="flex items-center justify-between gap-2 px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text)]">
                          {f.path}
                        </div>
                        {f.original_path && (
                          <div className="flex items-center gap-1 truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                            <span>{f.original_path}</span>
                            <ArrowRight className="size-2.5 shrink-0" aria-hidden="true" />
                            <span>{f.path}</span>
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {onInspectFile && (
                          <IconButton
                            label={`Inspect ${f.path}`}
                            size="icon-sm"
                            className="size-6"
                            onClick={() => onInspectFile(f.path)}
                          >
                            <Eye className="size-3" aria-hidden="true" />
                          </IconButton>
                        )}
                        <IconButton
                          label={`Unassign ${f.path}`}
                          size="icon-sm"
                          className="size-6 hover:text-[var(--color-error)]"
                          onClick={() => {
                            dispatch({ type: "unassign_files", paths: [f.path] });
                            announce(`Returned ${f.path} to unassigned.`);
                          }}
                        >
                          <X className="size-3" aria-hidden="true" />
                        </IconButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="flex h-full items-center justify-center p-4">
          <EmptyState
            icon={Layers}
            title="Select a commit group"
            hint="Choose or create a proposed group to edit its message, mode, template, and files."
          />
        </div>
      )}
    </section>
  );

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col gap-3">
      {/* Live region for drag/keyboard announcements */}
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>

      {/* Builder Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Layers className="size-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
          <h2 className="truncate text-[16px] font-semibold text-[var(--color-text)]">
            Visual Commit Builder
          </h2>
          <Badge variant="neutral" className="font-[family-name:var(--font-mono)] text-[11px]">
            <GitBranch className="mr-1 size-3" aria-hidden="true" />
            {branch ?? "detached"}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          {isNarrow && (
            <div
              role="tablist"
              aria-label="Builder pane"
              className="inline-flex rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-0.5"
            >
              {(
                [
                  { id: "files", label: `Files (${unassignedFiles.length})` },
                  { id: "groups", label: `Groups (${state.groups.length})` },
                  { id: "inspector", label: "Inspector" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={narrowPane === p.id}
                  onClick={() => setNarrowPane(p.id)}
                  className={cn(
                    "cursor-pointer rounded-[6px] px-2.5 py-1 text-[11px] font-medium",
                    narrowPane === p.id
                      ? "bg-[var(--color-control)] text-[var(--color-text)]"
                      : "text-[var(--color-secondary)]",
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
          <Button variant="ghost" size="sm" onClick={requestClose} disabled={saving}>
            Back to Changes
          </Button>
        </div>
      </div>

      {/* Adaptive Three-region Workspace (hides empty inspector & supports collapsed Unassigned) */}
      <div className="min-h-0 flex-1">
        {isNarrow ? (
          narrowPane === "files" ? (
            unassignedPane
          ) : narrowPane === "inspector" ? (
            inspectorPane
          ) : (
            groupsPane
          )
        ) : (
          <div
            className={cn(
              "grid h-full min-h-0 gap-3",
              unassignedCollapsed && !selectedGroup
                ? "grid-cols-[48px_minmax(0,1fr)]"
                : unassignedCollapsed && selectedGroup
                  ? "grid-cols-[48px_minmax(320px,1fr)_minmax(320px,400px)]"
                  : !selectedGroup
                    ? "grid-cols-[minmax(260px,320px)_minmax(0,1fr)]"
                    : "grid-cols-[minmax(250px,300px)_minmax(300px,1fr)_minmax(300px,380px)]",
            )}
          >
            {unassignedPane}
            {groupsPane}
            {selectedGroup && inspectorPane}
          </div>
        )}
      </div>

      {saveError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3.5 py-2 text-[12px] text-[var(--color-error)]"
        >
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Failed to save draft batch (composition preserved): {saveError}</span>
        </div>
      )}

      {/* Persistent Review & Transactional Save Footer */}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--color-secondary)]">
          <span className="tabular-nums">
            <strong className="text-[var(--color-text)]">{validation.totalFiles}</strong> eligible
          </span>
          <span className="tabular-nums">
            <strong className="text-[var(--color-text)]">{validation.assignedCount}</strong>{" "}
            assigned
          </span>
          <span className="tabular-nums">
            <strong className="text-[var(--color-text)]">{validation.unassignedCount}</strong>{" "}
            unassigned
          </span>
          <span className="tabular-nums">
            <strong className="text-[var(--color-text)]">{validation.groupCount}</strong> draft
            {validation.groupCount === 1 ? "" : "s"}
          </span>
          {validation.invalidGroupCount > 0 && (
            <span className="font-medium text-[var(--color-error)] tabular-nums">
              {validation.invalidGroupCount} invalid
            </span>
          )}
          {validation.unassignedCount > 0 && (
            <span className="hidden text-[11px] text-[var(--color-tertiary)] lg:inline">
              Unassigned files stay unchanged in your working tree.
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!validation.canSave && !saving && (
            <span className="hidden text-[11px] text-[var(--color-tertiary)] sm:inline">
              {validation.groupCount === 0
                ? "Create at least one group to save"
                : !branch?.trim()
                  ? "Select a valid branch first"
                  : validation.invalidGroupCount > 0
                    ? `Fix ${validation.invalidGroupCount} incomplete group${validation.invalidGroupCount === 1 ? "" : "s"} to save`
                    : "Resolve conflicts to save"}
            </span>
          )}
          <Button variant="ghost" size="sm" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            disabled={!validation.canSave || saving}
          >
            {saving ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              `Save ${validation.groupCount} draft${validation.groupCount === 1 ? "" : "s"}`
            )}
          </Button>
        </div>
      </footer>

      {/* Auto-grouping Replace Confirmation */}
      <AlertDialog
        open={confirmReplaceAuto}
        onOpenChange={(next) => !next && setConfirmReplaceAuto(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace current commit groups?</AlertDialogTitle>
            <AlertDialogDescription>
              Applying this automatic grouping will replace your {state.groups.length} existing
              proposed group{state.groups.length === 1 ? "" : "s"} and their messages with{" "}
              {autoPreview?.groups.length ?? 0} newly generated group
              {autoPreview?.groups.length === 1 ? "" : "s"}. Working-tree files are not changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep current groups</AlertDialogCancel>
            <AlertDialogAction onClick={commitAutoPreview}>Replace groups</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dirty Exit Protection */}
      <DirtyConfirmDialog
        open={confirmExit}
        title="Leave unfinished commit builder?"
        description="You have unsaved commit groups or message edits. Save them as drafts before leaving or discard them."
        canSave={validation.canSave}
        saveLabel={`Save ${validation.groupCount} draft${validation.groupCount === 1 ? "" : "s"}`}
        onContinue={() => setConfirmExit(false)}
        onDiscard={() => {
          setConfirmExit(false);
          onClose();
        }}
        onSave={() => {
          setConfirmExit(false);
          void handleSave();
        }}
      />
    </div>
  );
}
