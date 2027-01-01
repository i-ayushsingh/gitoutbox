import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  Clock,
  Copy,
  Eye,
  FileText,
  GitBranch,
  Layers,
  MoreHorizontal,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppearance } from "../design-system/themes/themeEngine";
import {
  formatDateTime,
  formatStatusLabel,
  isAttentionStatus,
  isPushPendingStatus,
  type TimeFormatPref,
} from "../features/scheduling/scheduleUtils";
import { SnapshotPanel } from "../features/snapshots/SnapshotPanel";
import { api, type QueueItem, type SnapshotState } from "../lib/ipc";
import { cn } from "../lib/utils";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  LoadingState,
} from "./ui";

type StatusTab =
  "all" | "pending" | "scheduled" | "executing" | "completed" | "failed" | "skipped" | "archived";

function getItemStatusGroup(status: string): StatusTab {
  switch (status) {
    case "Draft":
      return "pending";
    case "Scheduled":
      return "scheduled";
    case "Validating":
    case "Staging":
    case "Committing":
    case "Pushing":
    case "PushPending":
    case "Running":
    case "Executing":
      return "executing";
    case "Completed":
      return "completed";
    case "Failed":
    case "Paused":
      return "failed";
    case "Skipped":
      return "skipped";
    case "Archived":
      return "archived";
    default:
      return "pending";
  }
}

function getDateGroup(epoch: number | null): string {
  if (!epoch) return "Pending Schedule";
  const date = new Date(epoch * 1000);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const endOfWeek = new Date(today);
  endOfWeek.setDate(endOfWeek.getDate() + 7);

  if (date >= today && date < tomorrow) return "Today";
  if (date >= tomorrow && date < new Date(tomorrow.getTime() + 86400000)) return "Tomorrow";
  if (date >= today && date <= endOfWeek) return "This Week";
  if (date < today) return "Earlier";
  return "Upcoming";
}

function statusBadgeVariant(status: string): "neutral" | "info" | "success" | "warning" | "error" {
  switch (status) {
    case "Completed":
      return "success";
    case "Scheduled":
    case "Running":
    case "PushPending":
      return "info";
    case "Paused":
    case "Failed":
      return "error";
    case "Draft":
      return "neutral";
    default:
      return "warning";
  }
}

function formatTimestamp(epoch: number | null, timeFormat: TimeFormatPref = "system"): string {
  if (!epoch) return "Unscheduled";
  return formatDateTime(epoch, timeFormat);
}

function getExcerpt(commitMessage: string): string {
  const lines = commitMessage.replaceAll("\r\n", "\n").split("\n").slice(1);
  const body = lines.join(" ").trim();
  return body;
}

export function DraftsView({
  items,
  repoPath,
  loading = false,
  error = null,
  onRefresh,
  onOpenChanges,
  onOpenBatchBuilder,
  onInspectFile,
  onQueueChanged,
  onEdit,
  onDuplicate,
  onRemove,
  onSchedule,
  onReschedule,
  onReturnToDraft,
  onRunNow,
}: {
  items: QueueItem[];
  repoPath: string;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  onOpenChanges?: () => void;
  onOpenBatchBuilder?: () => void;
  onInspectFile?: (path: string) => void;
  onQueueChanged: () => void;
  onEdit: (item: QueueItem) => void;
  onDuplicate?: (item: QueueItem) => void;
  onRemove: (id: number) => void;
  onSchedule: (drafts: QueueItem[]) => void;
  onReschedule: (item: QueueItem) => void;
  onReturnToDraft: (id: number) => void;
  onRunNow: (id: number) => void;
}) {
  const { timeFormat } = useAppearance();
  const [activeTab, setActiveTab] = useState<StatusTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [inspectedId, setInspectedId] = useState<number | null>(null);
  const [copiedExport, setCopiedExport] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    { mode: "single"; item: QueueItem } | { mode: "bulk"; items: QueueItem[] } | null
  >(null);
  const [deleting, setDeleting] = useState(false);
  const [isWide, setIsWide] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setIsWide(w >= 920);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reconcile selection & inspected item when items list changes (e.g. repo switch or delete).
  useEffect(() => {
    const validIds = new Set(items.map((i) => i.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setInspectedId((prev) => (prev && validIds.has(prev) ? prev : null));
  }, [items]);

  const counts = useMemo(() => {
    const map: Record<StatusTab, number> = {
      all: items.length,
      pending: 0,
      scheduled: 0,
      executing: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      archived: 0,
    };
    for (const item of items) {
      map[getItemStatusGroup(item.status)] += 1;
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (activeTab !== "all" && getItemStatusGroup(item.status) !== activeTab) return false;
      if (!q) return true;
      return (
        item.commit_message.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.target_branch.toLowerCase().includes(q) ||
        (item.commit_hash?.toLowerCase().includes(q) ?? false) ||
        item.files.some((f) => f.path.toLowerCase().includes(q))
      );
    });
  }, [items, activeTab, searchQuery]);

  const groupedItems = useMemo(() => {
    const map = new Map<string, QueueItem[]>();
    for (const item of filteredItems) {
      const group = getDateGroup(item.scheduled_time);
      const list = map.get(group) ?? [];
      list.push(item);
      map.set(group, list);
    }
    return map;
  }, [filteredItems]);

  const inspectedItem = useMemo(
    () => (inspectedId == null ? null : (items.find((i) => i.id === inspectedId) ?? null)),
    [items, inspectedId],
  );

  const selectedItems = useMemo(
    () => items.filter((i) => selectedIds.has(i.id)),
    [items, selectedIds],
  );

  const allVisibleSelected =
    filteredItems.length > 0 && filteredItems.every((i) => selectedIds.has(i.id));

  const allSelectedAreDrafts =
    selectedItems.length > 0 && selectedItems.every((i) => i.status === "Draft");

  const executableSelectedItems = useMemo(
    () =>
      selectedItems.filter(
        (i) => i.status === "Scheduled" || i.status === "Paused" || i.status === "PushPending",
      ),
    [selectedItems],
  );

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(filteredItems.map((i) => i.id)));
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setActionError(null);
    try {
      if (deleteTarget.mode === "single") {
        onRemove(deleteTarget.item.id);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(deleteTarget.item.id);
          return next;
        });
        if (inspectedId === deleteTarget.item.id) setInspectedId(null);
      } else {
        await Promise.all(deleteTarget.items.map((i) => api.removeQueueItem(i.id)));
        setSelectedIds(new Set());
        if (inspectedId && deleteTarget.items.some((i) => i.id === inspectedId)) {
          setInspectedId(null);
        }
        onQueueChanged();
      }
      setDeleteTarget(null);
    } catch (e) {
      setActionError(`Failed to delete draft: ${String(e)}`);
    } finally {
      setDeleting(false);
    }
  };

  const handleBulkRunNow = async () => {
    if (executableSelectedItems.length === 0) return;
    setActionError(null);
    const errors: string[] = [];
    for (const item of executableSelectedItems) {
      try {
        await api.executeItem(item.id, repoPath);
      } catch (e) {
        errors.push(`#${item.id}: ${String(e)}`);
      }
    }
    setSelectedIds(new Set());
    onQueueChanged();
    if (errors.length > 0) setActionError(`Some items failed to run: ${errors.join("; ")}`);
  };

  const handleBulkExport = () => {
    void navigator.clipboard.writeText(JSON.stringify(selectedItems, null, 2));
    setCopiedExport(true);
    setTimeout(() => setCopiedExport(false), 1200);
  };

  const visibleTabs: { id: StatusTab; label: string; count: number }[] = [
    { id: "all", label: "All", count: counts.all },
    { id: "pending", label: "Drafts", count: counts.pending },
    { id: "scheduled", label: "Scheduled", count: counts.scheduled },
    { id: "executing", label: "Executing", count: counts.executing },
    { id: "failed", label: "Attention", count: counts.failed },
    { id: "completed", label: "Completed", count: counts.completed },
    { id: "skipped", label: "Skipped", count: counts.skipped },
  ];

  const inspectorNode = inspectedItem ? (
    <DraftInspector
      item={inspectedItem}
      overlay={!isWide}
      onClose={() => setInspectedId(null)}
      onEdit={() => onEdit(inspectedItem)}
      onDuplicate={onDuplicate ? () => onDuplicate(inspectedItem) : undefined}
      onDelete={() => setDeleteTarget({ mode: "single", item: inspectedItem })}
      onSchedule={() => onSchedule([inspectedItem])}
      onReschedule={() => onReschedule(inspectedItem)}
      onReturnToDraft={() => onReturnToDraft(inspectedItem.id)}
      onRunNow={() => onRunNow(inspectedItem.id)}
      onInspectFile={onInspectFile}
    />
  ) : null;

  if (loading && items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]">
        <LoadingState label="Loading drafts…" rows={6} />
      </div>
    );
  }

  if (error && items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]">
        <ErrorState title="Unable to load drafts" message={error} onRetry={onRefresh} />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] px-6">
        <EmptyState
          icon={Layers}
          title="No drafts yet"
          hint="Select changed files in Changes to compose a single commit draft or organize multiple commits in the visual builder."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onOpenChanges && (
                <Button variant="primary" size="sm" onClick={onOpenChanges}>
                  Browse changes
                </Button>
              )}
              {onOpenBatchBuilder && (
                <Button variant="outline" size="sm" onClick={onOpenBatchBuilder}>
                  Open commit builder
                </Button>
              )}
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 gap-3">
      {/* Contained Drafts Workspace Panel */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] shadow-[var(--shadow-panel)]">
        {/* Header Bar */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--color-text)]">
              Drafts &amp; Queue
            </h2>
            <Badge variant="neutral" className="tabular-nums">
              {items.length}
            </Badge>
            {counts.failed > 0 && (
              <Badge variant="error" className="tabular-nums">
                {counts.failed === 1 ? "1 needs attention" : `${counts.failed} need attention`}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-tertiary)]"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search message or path…"
                aria-label="Search drafts"
                className="h-8 pl-8 text-[12px]"
              />
            </div>
            {onOpenBatchBuilder && (
              <Button variant="outline" size="sm" className="h-8" onClick={onOpenBatchBuilder}>
                <Layers className="size-3.5" aria-hidden="true" />
                Commit builder
              </Button>
            )}
            {counts.pending > 0 && (
              <Button
                variant="primary"
                size="sm"
                className="h-8"
                onClick={() => onSchedule(items.filter((i) => i.status === "Draft"))}
              >
                <CalendarClock className="size-3.5" aria-hidden="true" />
                Schedule drafts
              </Button>
            )}
            {onRefresh && (
              <IconButton label="Refresh drafts" size="icon-sm" onClick={onRefresh}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
              </IconButton>
            )}
          </div>
        </header>

        {/* Status Filter Strip */}
        <div
          role="tablist"
          aria-label="Draft status filter"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-3 py-1.5"
        >
          {visibleTabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(t.id)}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[12px] font-medium transition-colors",
                  active
                    ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                    : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]",
                )}
              >
                <span>{t.label}</span>
                <span className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)] tabular-nums">
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Inline Bulk Selection Bar */}
        {selectedItems.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-accent)_10%,var(--color-surface))] px-4 py-2">
            <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--color-text)]">
              <span className="tabular-nums">{selectedItems.length} selected</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="cursor-pointer text-[11px] font-normal text-[var(--color-secondary)] hover:text-[var(--color-text)] hover:underline"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {allSelectedAreDrafts && (
                <Button
                  variant="primary"
                  size="sm"
                  className="h-7"
                  onClick={() => onSchedule(selectedItems)}
                >
                  <CalendarClock className="size-3.5" aria-hidden="true" />
                  Schedule selected
                </Button>
              )}
              {executableSelectedItems.length > 0 && (
                <Button variant="outline" size="sm" className="h-7" onClick={handleBulkRunNow}>
                  <Play className="size-3.5" aria-hidden="true" />
                  Run now
                </Button>
              )}
              <Button variant="outline" size="sm" className="h-7" onClick={handleBulkExport}>
                {copiedExport ? (
                  <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                {copiedExport ? "Copied" : "Export JSON"}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="h-7"
                onClick={() => setDeleteTarget({ mode: "bulk", items: selectedItems })}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Delete
              </Button>
            </div>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--color-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-4 py-2 text-[12px] text-[var(--color-error)]"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </div>
            <IconButton label="Dismiss error" size="icon-sm" onClick={() => setActionError(null)}>
              <X className="size-3.5" aria-hidden="true" />
            </IconButton>
          </div>
        )}

        {/* Select-all subheader */}
        {filteredItems.length > 0 && (
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-4 py-1.5 text-[11px] text-[var(--color-secondary)]">
            <div className="inline-flex items-center gap-2">
              <Checkbox
                id="drafts-select-visible"
                checked={allVisibleSelected}
                onCheckedChange={toggleSelectAllVisible}
                aria-label="Select all visible drafts"
              />
              <label htmlFor="drafts-select-visible" className="cursor-pointer">
                Select visible ({filteredItems.length})
              </label>
            </div>
            <span className="text-[var(--color-tertiary)]">Click a row to inspect</span>
          </div>
        )}

        {/* Draft Rows List */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {filteredItems.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6">
              <EmptyState
                icon={Search}
                title="No matching drafts"
                hint="Try clearing your search query or switching status tabs."
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchQuery("");
                      setActiveTab("all");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            </div>
          ) : (
            [...groupedItems.entries()].map(([groupName, groupItems]) => (
              <section key={groupName} aria-label={groupName}>
                <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-4 py-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
                  <span>{groupName}</span>
                  <span className="font-[family-name:var(--font-mono)] tabular-nums">
                    {groupItems.length}
                  </span>
                </div>
                <ul className="divide-y divide-[var(--color-border-subtle)]">
                  {groupItems.map((item) => {
                    const isChecked = selectedIds.has(item.id);
                    const isInspected = inspectedId === item.id;
                    const excerpt = getExcerpt(item.commit_message);
                    const canEdit = item.status === "Draft" || item.status === "Scheduled";
                    const canRun =
                      item.status === "Scheduled" ||
                      item.status === "Paused" ||
                      item.status === "PushPending";

                    return (
                      <li
                        key={item.id}
                        className={cn(
                          "group flex items-start gap-3 px-4 py-2.5 transition-colors",
                          isInspected
                            ? "bg-[var(--color-selected)]"
                            : "hover:bg-[var(--color-hover)]",
                        )}
                      >
                        <div className="pt-0.5">
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleSelect(item.id)}
                            aria-label={`Select draft ${item.title}`}
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => setInspectedId(item.id)}
                          className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13px] font-medium text-[var(--color-text)]">
                              {item.title}
                            </span>
                            <Badge variant={statusBadgeVariant(item.status)} className="shrink-0">
                              {formatStatusLabel(item.status)}
                            </Badge>
                          </div>
                          {excerpt && (
                            <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--color-secondary)]">
                              {excerpt}
                            </p>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
                            <span className="inline-flex items-center gap-1">
                              <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                              {item.target_branch}
                            </span>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <FileText className="size-3 shrink-0" aria-hidden="true" />
                              {item.files.length} {item.files.length === 1 ? "file" : "files"}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="size-3 shrink-0" aria-hidden="true" />
                              {formatTimestamp(item.scheduled_time ?? item.updated_at, timeFormat)}
                            </span>
                            {item.last_error && isAttentionStatus(item.status) && (
                              <span className="inline-flex items-center gap-1 font-sans text-[var(--color-error)]">
                                <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                                Needs review
                              </span>
                            )}
                            {item.last_error && isPushPendingStatus(item.status) && (
                              <span className="inline-flex items-center gap-1 font-sans text-[var(--color-warning)]">
                                <Clock className="size-3 shrink-0" aria-hidden="true" />
                                Push retry pending
                              </span>
                            )}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1 pt-0.5 opacity-80 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                          {canEdit && (
                            <IconButton
                              label={`Edit ${item.title}`}
                              size="icon-sm"
                              onClick={() => onEdit(item)}
                            >
                              <Pencil className="size-3.5" aria-hidden="true" />
                            </IconButton>
                          )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <IconButton label={`Actions for ${item.title}`} size="icon-sm">
                                <MoreHorizontal className="size-3.5" aria-hidden="true" />
                              </IconButton>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                              <DropdownMenuItem onSelect={() => setInspectedId(item.id)}>
                                <Eye className="size-3.5" aria-hidden="true" />
                                Inspect draft
                              </DropdownMenuItem>
                              {canEdit && (
                                <DropdownMenuItem onSelect={() => onEdit(item)}>
                                  <Pencil className="size-3.5" aria-hidden="true" />
                                  Edit draft
                                </DropdownMenuItem>
                              )}
                              {onDuplicate && (
                                <DropdownMenuItem onSelect={() => onDuplicate(item)}>
                                  <Copy className="size-3.5" aria-hidden="true" />
                                  Duplicate draft
                                </DropdownMenuItem>
                              )}
                              {item.status === "Draft" && (
                                <DropdownMenuItem onSelect={() => onSchedule([item])}>
                                  <CalendarClock className="size-3.5" aria-hidden="true" />
                                  Schedule delivery
                                </DropdownMenuItem>
                              )}
                              {item.status === "Scheduled" && (
                                <DropdownMenuItem onSelect={() => onReschedule(item)}>
                                  <CalendarClock className="size-3.5" aria-hidden="true" />
                                  Reschedule
                                </DropdownMenuItem>
                              )}
                              {canRun && (
                                <DropdownMenuItem onSelect={() => onRunNow(item.id)}>
                                  <Play className="size-3.5" aria-hidden="true" />
                                  Run now
                                </DropdownMenuItem>
                              )}
                              {(item.status === "Scheduled" || item.status === "Paused") && (
                                <DropdownMenuItem onSelect={() => onReturnToDraft(item.id)}>
                                  <RotateCcw className="size-3.5" aria-hidden="true" />
                                  Return to draft
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                className="text-[var(--color-error)] focus:text-[var(--color-error)]"
                                onSelect={() => setDeleteTarget({ mode: "single", item })}
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                Delete
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>

      {/* Contextual Right-Side Inspector (only rendered when a draft is selected) */}
      {inspectorNode}

      {/* Accessible Delete Confirmation */}
      <AlertDialog
        open={deleteTarget != null}
        onOpenChange={(next) => !next && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget?.mode === "bulk"
                ? `Delete ${deleteTarget.items.length} selected items?`
                : "Delete draft commit?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.mode === "single" ? (
                <>
                  This removes{" "}
                  <strong className="text-[var(--color-text)]">{deleteTarget.item.title}</strong> (
                  {deleteTarget.item.files.length}{" "}
                  {deleteTarget.item.files.length === 1 ? "file" : "files"}) from GitOutbox. Your
                  working-tree files will <strong>not</strong> be deleted or modified.
                </>
              ) : deleteTarget?.mode === "bulk" ? (
                <>
                  This removes {deleteTarget.items.length} queued items (
                  {deleteTarget.items.reduce((sum, i) => sum + i.files.length, 0)} file assignments)
                  from GitOutbox. Your working-tree files will <strong>not</strong> be deleted or
                  modified.
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[var(--color-error)] text-white hover:opacity-90"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function DraftInspector({
  item,
  overlay,
  onClose,
  onEdit,
  onDuplicate,
  onDelete,
  onSchedule,
  onReschedule,
  onReturnToDraft,
  onRunNow,
  onInspectFile,
}: {
  item: QueueItem;
  overlay: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDuplicate?: () => void;
  onDelete: () => void;
  onSchedule: () => void;
  onReschedule: () => void;
  onReturnToDraft: () => void;
  onRunNow: () => void;
  onInspectFile?: (path: string) => void;
}) {
  const { timeFormat } = useAppearance();
  const [snapEntry, setSnapEntry] = useState<{ itemId: number; state: SnapshotState }>({
    itemId: item.id,
    state: "no_snapshot",
  });
  const snapshotState = snapEntry.itemId === item.id ? snapEntry.state : "no_snapshot";
  const snapshotBlocked =
    snapshotState === "corrupted" ||
    snapshotState === "unavailable" ||
    snapshotState === "unsupported";
  const snapshotBlockReason =
    snapshotState === "corrupted"
      ? "Snapshot integrity check failed. Revise snapshot explicitly to unblock scheduling and execution."
      : snapshotState === "unavailable"
        ? "One or more snapshot blobs are missing. Revise snapshot explicitly to unblock scheduling and execution."
        : snapshotState === "unsupported"
          ? "Snapshot contains unsupported content. Review draft files before scheduling."
          : null;
  const canEdit = item.status === "Draft" || item.status === "Scheduled";
  const canRun =
    item.status === "Scheduled" || item.status === "Paused" || item.status === "PushPending";
  const body = (
    <aside
      aria-label={`Draft inspector for ${item.title}`}
      className={cn(
        "flex h-full min-h-0 flex-col bg-[var(--color-inspector)] text-[var(--color-text)]",
        overlay
          ? "w-full max-w-[400px] border-l border-[var(--color-border)] shadow-[var(--shadow-inspector)]"
          : "w-[360px] shrink-0 rounded-[var(--radius-inspector)] border border-[var(--color-border)] shadow-[var(--shadow-panel)]",
      )}
    >
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--color-border-subtle)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Badge variant={statusBadgeVariant(item.status)}>
              {formatStatusLabel(item.status)}
            </Badge>
            <span className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
              #{item.id}
            </span>
          </div>
          <h3 className="mt-1.5 break-words text-[15px] font-semibold leading-snug text-[var(--color-text)]">
            {item.title}
          </h3>
        </div>
        <IconButton label="Close inspector" size="icon-sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
        {item.last_error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{item.last_error}</span>
          </div>
        )}

        {/* Full Commit Message */}
        <div>
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
            Commit message
          </span>
          <pre className="whitespace-pre-wrap break-words rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2.5 font-[family-name:var(--font-mono)] text-[12px] leading-relaxed text-[var(--color-text)]">
            {item.commit_message}
          </pre>
        </div>

        {/* Metadata */}
        <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-y-2 text-[12px]">
          <dt className="text-[var(--color-tertiary)]">Branch</dt>
          <dd className="truncate font-[family-name:var(--font-mono)] text-[var(--color-text)]">
            {item.target_branch}
          </dd>
          <dt className="text-[var(--color-tertiary)]">Schedule</dt>
          <dd className="text-[var(--color-text)]">
            {formatTimestamp(item.scheduled_time, timeFormat)}
          </dd>
          <dt className="text-[var(--color-tertiary)]">Updated</dt>
          <dd className="text-[var(--color-text)]">
            {formatTimestamp(item.updated_at, timeFormat)}
          </dd>
          {item.commit_hash && (
            <>
              <dt className="text-[var(--color-tertiary)]">Commit</dt>
              <dd className="truncate font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                {item.commit_hash}
              </dd>
            </>
          )}
        </dl>

        {/* Immutable Snapshot Status & Actions (Phase 5D) */}
        <SnapshotPanel
          itemId={item.id}
          canCapture={canEdit}
          onStatusChange={(state) =>
            setSnapEntry((prev) =>
              prev.itemId === item.id && prev.state === state ? prev : { itemId: item.id, state },
            )
          }
        />

        {snapshotBlockReason && (
          <p
            role="alert"
            className="rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_8%,transparent)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--color-error)]"
          >
            {snapshotBlockReason}
          </p>
        )}

        {/* Included Files */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
              Included files ({item.files.length})
            </span>
          </div>
          <ul className="divide-y divide-[var(--color-border-subtle)] overflow-hidden rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)]">
            {item.files.map((f) => (
              <li
                key={f.path}
                className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-[var(--color-hover)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]">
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
                <span className="shrink-0 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                  {f.change_type}
                </span>
                {onInspectFile && (
                  <IconButton
                    label={`Inspect current diff for ${f.path}`}
                    size="icon-sm"
                    className="size-6"
                    onClick={() => onInspectFile(f.path)}
                  >
                    <Eye className="size-3.5" aria-hidden="true" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
          {onInspectFile && (
            <p className="mt-1.5 text-[11px] text-[var(--color-tertiary)]">
              Diff previews show current repository content, not an immutable draft snapshot.
            </p>
          )}
        </div>
      </div>

      {/* Actions Footer */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-3">
        <div className="flex items-center gap-1.5">
          {canEdit && (
            <Button variant="outline" size="sm" onClick={onEdit}>
              <Pencil className="size-3.5" aria-hidden="true" />
              Edit
            </Button>
          )}
          {onDuplicate && (
            <IconButton label="Duplicate draft" size="icon-sm" onClick={onDuplicate}>
              <Copy className="size-3.5" aria-hidden="true" />
            </IconButton>
          )}
          <IconButton
            label="Delete draft"
            size="icon-sm"
            className="text-[var(--color-tertiary)] hover:text-[var(--color-error)]"
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>

        <div className="flex items-center gap-1.5">
          {(item.status === "Scheduled" || item.status === "Paused") && (
            <Button variant="ghost" size="sm" onClick={onReturnToDraft}>
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Draft
            </Button>
          )}
          {item.status === "Draft" && (
            <Button
              variant="primary"
              size="sm"
              disabled={snapshotBlocked}
              title={snapshotBlockReason ?? undefined}
              onClick={onSchedule}
            >
              <CalendarClock className="size-3.5" aria-hidden="true" />
              Schedule
            </Button>
          )}
          {item.status === "Scheduled" && (
            <Button variant="outline" size="sm" onClick={onReschedule}>
              Reschedule
            </Button>
          )}
          {canRun && (
            <Button
              variant="primary"
              size="sm"
              disabled={snapshotBlocked}
              title={snapshotBlockReason ?? undefined}
              onClick={onRunNow}
            >
              <Play className="size-3.5" aria-hidden="true" />
              Run
            </Button>
          )}
        </div>
      </div>
    </aside>
  );

  if (overlay) {
    return (
      <div className="fixed inset-0 z-40 flex justify-end bg-black/45 animate-overlayFade">
        <button
          type="button"
          aria-label="Close inspector backdrop"
          className="h-full flex-1 cursor-default border-0 bg-transparent"
          onClick={onClose}
        />
        <div className="flex h-full animate-drawerRightEnter">{body}</div>
      </div>
    );
  }
  return body;
}
