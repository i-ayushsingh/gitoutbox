import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileMinus2,
  FilePlus2,
  FileSymlink,
  Filter as FilterIcon,
  Folder,
  FolderOpen,
  GitBranch,
  List,
  Lock,
  Network,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AssignedFile, Change, ChangeType, RepoStatus } from "../lib/ipc";
import { cn } from "../lib/utils";
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
  SearchInput,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./ui";

const TYPE_META: Record<
  ChangeType,
  { code: string; icon: typeof FilePlus2; label: string; colorClass: string }
> = {
  untracked: {
    code: "U",
    icon: FilePlus2,
    label: "Untracked",
    colorClass: "text-[var(--color-untracked)]",
  },
  modified: {
    code: "M",
    icon: FileCode2,
    label: "Modified",
    colorClass: "text-[var(--color-warning)]",
  },
  deleted: {
    code: "D",
    icon: FileMinus2,
    label: "Deleted",
    colorClass: "text-[var(--color-error)]",
  },
  renamed: {
    code: "R",
    icon: FileSymlink,
    label: "Renamed",
    colorClass: "text-[var(--color-info)]",
  },
};

type Filter = "all" | ChangeType;
type ExplorerView = "flat" | "tree";

interface TreeNode {
  name: string;
  path: string;
  dirs: Map<string, TreeNode>;
  files: Change[];
}

function buildTree(changes: Change[]): TreeNode {
  const root: TreeNode = { name: "", path: "", dirs: new Map(), files: [] };
  for (const c of changes) {
    const parts = c.path.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      const nextPath = node.path ? `${node.path}/${seg}` : seg;
      let child = node.dirs.get(seg);
      if (!child) {
        child = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        node.dirs.set(seg, child);
      }
      node = child;
    }
    node.files.push(c);
  }
  return root;
}

function collapseSingleChildDirs(node: TreeNode): TreeNode {
  const nextDirs = new Map<string, TreeNode>();
  for (const [key, rawChild] of node.dirs.entries()) {
    let cur = collapseSingleChildDirs(rawChild);
    while (cur.files.length === 0 && cur.dirs.size === 1) {
      const onlyChild = [...cur.dirs.values()][0];
      cur = {
        name: `${cur.name}/${onlyChild.name}`,
        path: onlyChild.path,
        dirs: onlyChild.dirs,
        files: onlyChild.files,
      };
    }
    nextDirs.set(key, cur);
  }
  return { ...node, dirs: nextDirs };
}

function collectFiles(node: TreeNode): Change[] {
  const out: Change[] = [...node.files];
  for (const dir of node.dirs.values()) {
    out.push(...collectFiles(dir));
  }
  return out;
}

function collectDirPaths(node: TreeNode): string[] {
  const out: string[] = [];
  for (const dir of node.dirs.values()) {
    out.push(dir.path);
    out.push(...collectDirPaths(dir));
  }
  return out;
}

export function ChangesView({
  repoName,
  status,
  loading,
  error,
  onRefresh,
  selected,
  onToggle,
  onToggleAllVisible,
  assignedFiles,
  onSelectAssignedDraft,
  hideRepoIdentity = false,
  inspectedPath = null,
  onInspectFile,
  onCreateDraft,
  onBatchDraft,
  onClearSelection,
}: {
  repoName: string;
  status: RepoStatus | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  selected: Set<string>;
  onToggle: (path: string) => void;
  onToggleAllVisible: (paths: string[]) => void;
  assignedFiles: Map<string, AssignedFile>;
  onSelectAssignedDraft: (itemId: number) => void;
  hideRepoIdentity?: boolean;
  inspectedPath?: string | null;
  onInspectFile?: (path: string) => void;
  onCreateDraft?: () => void;
  onBatchDraft?: () => void;
  onClearSelection?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [explorerMode, setExplorerMode] = useState<ExplorerView>("tree");
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [explorerWidth, setExplorerWidth] = useState<number>(320);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setExplorerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const compactFilters = explorerWidth < 400;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const allChanges = status?.changes ?? [];

  const counts = useMemo(() => {
    const map: Record<Filter, number> = {
      all: allChanges.length,
      untracked: 0,
      modified: 0,
      deleted: 0,
      renamed: 0,
    };
    for (const c of allChanges) map[c.change_type] += 1;
    return map;
  }, [allChanges]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allChanges.filter(
      (c) =>
        (filter === "all" || c.change_type === filter) &&
        (q === "" ||
          c.path.toLowerCase().includes(q) ||
          (c.original_path?.toLowerCase().includes(q) ?? false)),
    );
  }, [allChanges, query, filter]);

  const tree = useMemo(() => collapseSingleChildDirs(buildTree(visible)), [visible]);

  // Auto-expand newly appearing directories when status/filter changes.
  useEffect(() => {
    const dirs = collectDirPaths(tree);
    if (dirs.length === 0) return;
    setExpandedDirs((prev) => {
      if (prev.size > 0) return prev;
      return new Set(dirs);
    });
  }, [tree]);

  const selectableVisible = useMemo(
    () => visible.filter((c) => !assignedFiles.has(c.path)),
    [visible, assignedFiles],
  );

  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((c) => selected.has(c.path));

  const handleToggleAllVisible = () => {
    onToggleAllVisible(selectableVisible.map((c) => c.path));
  };

  const handleToggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleDirSelection = (files: Change[]) => {
    const eligible = files.filter((f) => !assignedFiles.has(f.path)).map((f) => f.path);
    if (eligible.length === 0) return;
    onToggleAllVisible(eligible);
  };

  const handleCopyPath = (path: string) => {
    navigator.clipboard?.writeText(path).catch(() => {});
    setCopiedPath(path);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedPath(null), 1500);
  };

  const handleFileListKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const container = listRef.current;
    if (!container) return;
    const focusables = [
      ...container.querySelectorAll<HTMLButtonElement>('[data-file-row-trigger="true"]'),
    ];
    if (focusables.length === 0) return;
    const idx = focusables.indexOf(document.activeElement as HTMLButtonElement);
    if (idx === -1) return;
    e.preventDefault();
    const nextIdx =
      e.key === "ArrowDown"
        ? (idx + 1) % focusables.length
        : (idx - 1 + focusables.length) % focusables.length;
    focusables[nextIdx]?.focus();
  };

  const renderFileRow = (change: Change, depth = 0, showDirectory = true) => {
    const meta = TYPE_META[change.change_type];
    const Icon = meta.icon;
    const assigned = assignedFiles.get(change.path);
    const isAssigned = Boolean(assigned);
    const isSelected = selected.has(change.path);
    const isInspected = inspectedPath === change.path;

    return (
      <div
        key={change.path}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        className={cn(
          "group flex min-h-[var(--size-file-row)] items-center gap-2 border-l-2 pr-2 py-1 text-[13px] transition-colors duration-[var(--duration-100)]",
          isInspected
            ? "border-l-[var(--color-brand)] bg-[var(--color-selected)]"
            : isSelected
              ? "border-l-[color-mix(in_srgb,var(--color-brand)_50%,transparent)] bg-[color-mix(in_srgb,var(--color-brand)_7%,transparent)]"
              : "border-l-transparent hover:bg-[var(--color-hover)]",
        )}
      >
        <Checkbox
          checked={isSelected}
          disabled={isAssigned}
          aria-label={
            isAssigned
              ? `${change.path} is already assigned to a draft`
              : `Select ${change.path} for draft`
          }
          onCheckedChange={() => {
            if (!isAssigned) onToggle(change.path);
          }}
        />

        <button
          type="button"
          data-file-row-trigger="true"
          onKeyDown={handleFileListKeyDown}
          onClick={() => {
            if (onInspectFile) {
              onInspectFile(change.path);
            } else if (isAssigned && assigned) {
              onSelectAssignedDraft(assigned.item_id);
            } else {
              onToggle(change.path);
            }
          }}
          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none cursor-pointer"
        >
          <Icon className={cn("size-3.5 shrink-0", meta.colorClass)} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span
                title={change.path}
                className={cn(
                  "truncate font-[family-name:var(--font-mono)] text-[12.5px]",
                  isInspected || isSelected
                    ? "font-medium text-[var(--color-text)]"
                    : "text-[var(--color-text)]",
                  isAssigned && "opacity-75",
                )}
              >
                {change.filename}
              </span>
              {change.staged && (
                <span className="shrink-0 rounded-[4px] bg-[color-mix(in_srgb,var(--color-info)_14%,transparent)] px-1 py-0 text-[10px] leading-4 font-medium text-[var(--color-info)]">
                  staged
                </span>
              )}
            </div>
            {(showDirectory && change.directory) || change.original_path ? (
              <div className="flex items-center gap-1 truncate font-[family-name:var(--font-mono)] text-[11px] leading-3.5 text-[var(--color-tertiary)]">
                {change.original_path ? (
                  <>
                    <span className="truncate" title={change.original_path}>
                      {change.original_path}
                    </span>
                    <ArrowRight className="size-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{change.path}</span>
                  </>
                ) : (
                  <span className="truncate" title={change.directory}>
                    {change.directory}
                  </span>
                )}
              </div>
            ) : null}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {isAssigned && assigned ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`Open assigned draft for ${change.filename}`}
                  onClick={() => onSelectAssignedDraft(assigned.item_id)}
                  className="inline-flex size-5 items-center justify-center rounded-[4px] text-[var(--color-warning)] hover:bg-[var(--color-active)] cursor-pointer"
                >
                  <Lock className="size-3" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">
                Assigned to draft: {assigned.commit_message.split("\n")[0]}
              </TooltipContent>
            </Tooltip>
          ) : (
            <button
              type="button"
              aria-label={`Copy path ${change.path}`}
              onClick={() => handleCopyPath(change.path)}
              className="inline-flex size-5 items-center justify-center rounded-[4px] text-[var(--color-tertiary)] opacity-0 transition-opacity hover:bg-[var(--color-active)] hover:text-[var(--color-text)] focus-visible:opacity-100 group-hover:opacity-100 cursor-pointer"
            >
              {copiedPath === change.path ? (
                <Check className="size-3 text-[var(--color-success)]" aria-hidden="true" />
              ) : (
                <Copy className="size-3" aria-hidden="true" />
              )}
            </button>
          )}
          <span
            title={meta.label}
            className={cn(
              "inline-flex w-4 justify-center font-[family-name:var(--font-mono)] text-[11px] font-semibold",
              meta.colorClass,
            )}
          >
            <span aria-hidden="true">{meta.code}</span>
            <span className="sr-only">{meta.label}</span>
          </span>
        </div>
      </div>
    );
  };

  const renderTree = (node: TreeNode, depth: number): React.ReactNode => {
    const sortedDirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    const sortedFiles = [...node.files].sort((a, b) => a.filename.localeCompare(b.filename));

    return (
      <>
        {sortedDirs.map((dir) => {
          const isOpen = expandedDirs.has(dir.path);
          const dirFiles = collectFiles(dir);
          const eligible = dirFiles.filter((f) => !assignedFiles.has(f.path));
          const selectedCount = eligible.filter((f) => selected.has(f.path)).length;
          const checkedState: boolean | "indeterminate" =
            eligible.length === 0 || selectedCount === 0
              ? false
              : selectedCount === eligible.length
                ? true
                : "indeterminate";

          return (
            <div key={dir.path}>
              <div
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                className="flex min-h-[var(--size-file-row)] items-center gap-1.5 pr-2 py-0.5 text-[12.5px] hover:bg-[var(--color-hover)]"
              >
                <Checkbox
                  checked={checkedState}
                  disabled={eligible.length === 0}
                  aria-label={`Select all eligible files in ${dir.path}`}
                  onCheckedChange={() => handleDirSelection(dirFiles)}
                />
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => handleToggleDir(dir.path)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[var(--color-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  {isOpen ? (
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  {isOpen ? (
                    <FolderOpen
                      className="size-3.5 shrink-0 text-[var(--color-tertiary)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Folder
                      className="size-3.5 shrink-0 text-[var(--color-tertiary)]"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate font-[family-name:var(--font-mono)] text-[12px] font-medium">
                    {dir.name}
                  </span>
                  <span className="ml-auto text-[11px] text-[var(--color-tertiary)] tabular-nums">
                    {dirFiles.length}
                  </span>
                </button>
              </div>
              {isOpen && <div>{renderTree(dir, depth + 1)}</div>}
            </div>
          );
        })}
        {sortedFiles.map((file) => renderFileRow(file, depth, false))}
      </>
    );
  };

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col bg-[var(--color-surface)]">
      {/* Compact Explorer Header */}
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-3 py-2">
        {!hideRepoIdentity && (
          <div className="flex min-w-0 items-center gap-1.5 mr-auto">
            <span className="truncate text-[13px] font-semibold text-[var(--color-text)]">
              {repoName}
            </span>
            {status?.current_branch && (
              <span className="inline-flex items-center gap-1 rounded-[var(--radius-badge)] border border-[var(--color-border)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                <GitBranch className="size-3" aria-hidden="true" />
                {status.current_branch}
              </span>
            )}
          </div>
        )}
        <SearchInput
          data-search-input="true"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="Filter files…"
          aria-label="Filter changed files"
          wrapperClassName="min-w-0 flex-1"
          className="h-8 bg-[var(--color-workspace)] text-[12.5px]"
        />
        <fieldset
          aria-label="Explorer layout"
          className="m-0 inline-flex shrink-0 items-center rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-0.5"
        >
          <IconButton
            label="Tree view"
            size="icon-sm"
            aria-pressed={explorerMode === "tree"}
            className={
              explorerMode === "tree"
                ? "size-6 bg-[var(--color-control)] text-[var(--color-text)]"
                : "size-6"
            }
            onClick={() => setExplorerMode("tree")}
          >
            <Network aria-hidden="true" className="size-3.5" />
          </IconButton>
          <IconButton
            label="Flat list view"
            size="icon-sm"
            aria-pressed={explorerMode === "flat"}
            className={
              explorerMode === "flat"
                ? "size-6 bg-[var(--color-control)] text-[var(--color-text)]"
                : "size-6"
            }
            onClick={() => setExplorerMode("flat")}
          >
            <List aria-hidden="true" className="size-3.5" />
          </IconButton>
        </fieldset>
        <IconButton label="Refresh status" size="icon-sm" onClick={onRefresh}>
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
        </IconButton>
      </div>

      {/* Operation-in-progress safety warning */}
      {status?.operation_in_progress && (
        <div
          role="alert"
          className="flex shrink-0 items-start gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-3 py-2 text-[12px] text-[var(--color-warning)]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            A <strong>{status.operation_in_progress}</strong> is in progress. Scheduling is paused
            until resolved.
          </span>
        </div>
      )}

      {/* Adaptive Single-Row Status Filter Bar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--color-border-subtle)] px-2.5 py-1.5 text-[12px]">
        <button
          type="button"
          onClick={() => setFilter("all")}
          className={cn(
            "inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 font-medium transition-colors cursor-pointer whitespace-nowrap",
            filter === "all"
              ? "bg-[var(--color-control)] text-[var(--color-text)]"
              : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
          )}
        >
          All
          <span className="text-[11px] text-[var(--color-tertiary)] tabular-nums">
            {counts.all}
          </span>
        </button>

        {compactFilters ? (
          <>
            {filter !== "all" && (
              <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] bg-[var(--color-selected)] px-2 text-[11.5px] font-medium text-[var(--color-text)] whitespace-nowrap">
                {TYPE_META[filter].label}
                <span className="text-[10.5px] text-[var(--color-accent)] tabular-nums">
                  {counts[filter]}
                </span>
              </span>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Filter by change type"
                  className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-2 text-[11.5px] font-medium text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] cursor-pointer whitespace-nowrap"
                >
                  <FilterIcon className="size-3" aria-hidden="true" />
                  <span>{filter === "all" ? "Filter" : "Change filter"}</span>
                  <ChevronDown className="size-3" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setFilter("all")}>
                  <span className="flex-1">All</span>
                  <span className="text-[11px] text-[var(--color-tertiary)] tabular-nums">
                    {counts.all}
                  </span>
                </DropdownMenuItem>
                {(Object.keys(TYPE_META) as ChangeType[]).map((t) => (
                  <DropdownMenuItem key={t} onSelect={() => setFilter(t)}>
                    <span className={cn("flex-1", filter === t && "font-semibold")}>
                      {TYPE_META[t].label}
                    </span>
                    <span className="text-[11px] text-[var(--color-tertiary)] tabular-nums">
                      {counts[t]}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          (Object.keys(TYPE_META) as ChangeType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilter(t)}
              className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 font-medium transition-colors cursor-pointer whitespace-nowrap",
                filter === t
                  ? "bg-[var(--color-control)] text-[var(--color-text)]"
                  : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
              )}
            >
              {TYPE_META[t].label}
              {counts[t] > 0 && (
                <span className="text-[11px] text-[var(--color-tertiary)] tabular-nums">
                  {counts[t]}
                </span>
              )}
            </button>
          ))
        )}
      </div>

      {/* Bulk visibility helper row */}
      {visible.length > 0 && (
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-1 text-[11px] text-[var(--color-secondary)]">
          <button
            type="button"
            disabled={selectableVisible.length === 0}
            onClick={handleToggleAllVisible}
            className="font-medium text-[var(--color-secondary)] hover:text-[var(--color-text)] disabled:opacity-40 cursor-pointer"
          >
            {allVisibleSelected ? "Clear visible" : "Select visible"}
          </button>
          <span className="tabular-nums">
            {selected.size > 0
              ? `${selected.size} selected`
              : `${visible.length} ${visible.length === 1 ? "file" : "files"}`}
          </span>
        </div>
      )}

      {/* Scrollable Explorer Body */}
      <section
        aria-label="Changed files"
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto py-1"
      >
        {loading && allChanges.length === 0 ? (
          <LoadingState label="Inspecting repository changes…" rows={6} />
        ) : error ? (
          <ErrorState title="Could not inspect repository" message={error} onRetry={onRefresh} />
        ) : allChanges.length === 0 ? (
          <EmptyState
            icon={FileCode2}
            title="Working tree clean"
            hint="No uncommitted changes were detected in this repository."
          />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={FileCode2}
            title="No matching files"
            hint="Adjust your search or status filter to see changed files."
            action={
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                Clear filters
              </Button>
            }
          />
        ) : explorerMode === "tree" ? (
          renderTree(tree, 0)
        ) : (
          visible.map((c) => renderFileRow(c, 0, true))
        )}
      </section>

      {/* Compact Contextual Selection Action Bar */}
      {selected.size > 0 && (onCreateDraft || onBatchDraft) && (
        <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--color-border)] bg-[var(--color-sidebar-secondary)] px-3 py-2.5">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-semibold text-[var(--color-text)] tabular-nums">
              {selected.size} {selected.size === 1 ? "file" : "files"} selected
            </span>
            {onClearSelection && (
              <button
                type="button"
                onClick={onClearSelection}
                className="text-[var(--color-secondary)] hover:text-[var(--color-text)] underline cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {onCreateDraft && (
              <Button variant="primary" size="sm" onClick={onCreateDraft} className="flex-1">
                <Plus aria-hidden="true" />
                Create draft
              </Button>
            )}
            {onBatchDraft && (
              <Button variant="default" size="sm" onClick={onBatchDraft} className="flex-1">
                Batch ({selected.size})
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
