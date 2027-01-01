import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileText,
  GitBranch,
  Inbox,
  List,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppearance } from "../../design-system/themes/themeEngine";
import { BulkRescheduleDialog } from "../../features/delivery/DeliveryWorkflowDialogs";
import {
  formatDeliveryModeLabel,
  formatShortTime,
  formatStatusLabel,
  isAttentionStatus,
} from "../../features/scheduling/scheduleUtils";
import { summarizeDeliveryCounts } from "../../lib/deliveryCounts";
import {
  api,
  type DeliveryJob,
  formatAppError,
  type QueueItem,
  type Repository,
} from "../../lib/ipc";
import { cn } from "../../lib/utils";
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
  Dialog,
  DialogContent,
  DialogTitle,
  EmptyState,
  ErrorState,
  LoadingState,
  SearchInput,
  StatusIndicator,
  type StatusTone,
} from "../ui";
import { DeliveryInspector } from "./DeliveryInspector";
import { WorkflowIllustration } from "./WorkflowIllustration";

const OutboxCalendarView = lazy(() =>
  import("../../features/outbox/OutboxCalendarAndList").then((m) => ({
    default: m.OutboxCalendarView,
  })),
);
const OutboxListView = lazy(() =>
  import("../../features/outbox/OutboxCalendarAndList").then((m) => ({
    default: m.OutboxListView,
  })),
);

const DeliveryJobsPanel = lazy(() =>
  import("../../features/delivery/DeliveryJobsPanel").then((m) => ({
    default: m.DeliveryJobsPanel,
  })),
);

type OutboxViewMode = "timeline" | "calendar" | "list" | "jobs";
const OUTBOX_VIEW_KEY = "gitoutbox.outbox_view";

export type OutboxFilter = "all" | "today" | "upcoming" | "attention";

const ACTIVE_OUTBOX_STATUSES = new Set([
  "Scheduled",
  "Paused",
  "Failed",
  "Running",
  "PushPending",
  "Validating",
  "Staging",
  "Committing",
  "Pushing",
]);

const FILTER_OPTIONS: { id: OutboxFilter; label: string }[] = [
  { id: "all", label: "All active" },
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "attention", label: "Needs attention" },
];

export function getOutboxDayBounds(now: Date = new Date()): { start: number; end: number } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return {
    start: Math.floor(start.getTime() / 1000),
    end: Math.floor(end.getTime() / 1000),
  };
}

export function isItemInToday(item: QueueItem, now: Date = new Date()): boolean {
  if (!ACTIVE_OUTBOX_STATUSES.has(item.status) || item.scheduled_time == null) return false;
  const { start, end } = getOutboxDayBounds(now);
  return item.scheduled_time >= start && item.scheduled_time < end;
}

export function isItemUpcoming(item: QueueItem, now: Date = new Date()): boolean {
  if (item.status !== "Scheduled" || item.scheduled_time == null) return false;
  const { end } = getOutboxDayBounds(now);
  return item.scheduled_time >= end;
}

export function isItemNeedsAttention(item: QueueItem): boolean {
  return isAttentionStatus(item.status);
}

function getDayGroupLabel(scheduledTime: number | null): { title: string; subtitle: string } {
  if (!scheduledTime) return { title: "Pending", subtitle: "Unscheduled" };
  const date = new Date(scheduledTime * 1000);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTomorrow = startToday + 86_400_000;
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const shortDate = date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  if (startTarget === startToday) return { title: "Today", subtitle: shortDate };
  if (startTarget === startTomorrow) return { title: "Tomorrow", subtitle: shortDate };
  return {
    title: date.toLocaleDateString([], { month: "short", day: "numeric" }),
    subtitle: date.toLocaleDateString([], { weekday: "long" }),
  };
}

function getStatusMeta(status: string): {
  tone: StatusTone;
  label: string;
  icon: typeof Clock;
  nodeClass: string;
} {
  switch (status) {
    case "Paused":
      return {
        tone: "warning",
        label: "Paused",
        icon: AlertTriangle,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_14%,var(--color-elevated))] text-[var(--color-warning)]",
      };
    case "Failed":
      return {
        tone: "error",
        label: "Failed",
        icon: XCircle,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-error)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_14%,var(--color-elevated))] text-[var(--color-error)]",
      };
    case "Validating":
    case "Staging":
    case "Committing":
    case "Pushing":
      return {
        tone: "processing",
        label: status,
        icon: Upload,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-processing)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-processing)_14%,var(--color-elevated))] text-[var(--color-processing)]",
      };
    case "Completed":
    case "Delivered":
      return {
        tone: "success",
        label: status,
        icon: CheckCircle2,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-success)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,var(--color-elevated))] text-[var(--color-success)]",
      };
    default:
      return {
        tone: "info",
        label: formatStatusLabel(status),
        icon: Clock,
        nodeClass:
          "border-[var(--color-border)] bg-[var(--color-elevated)] text-[var(--color-info)]",
      };
  }
}

type OutboxBulkAction = "pause" | "resume" | "cancel" | "retry";

export function evaluateOutboxBulkAction(
  action: OutboxBulkAction,
  selected: QueueItem[],
  deliveryJobs: DeliveryJob[],
): {
  eligible: QueueItem[];
  excluded: { item: QueueItem; reason: string }[];
  affectedDeps: number;
} {
  const eligible: QueueItem[] = [];
  const excluded: { item: QueueItem; reason: string }[] = [];
  let affectedDeps = 0;

  const jobsByItemId = new Map<number, DeliveryJob[]>();
  for (const j of deliveryJobs) {
    if (j.queue_item_id != null) {
      const list = jobsByItemId.get(j.queue_item_id) ?? [];
      list.push(j);
      jobsByItemId.set(j.queue_item_id, list);
    }
  }

  for (const item of selected) {
    const linkedJobs = jobsByItemId.get(item.id) ?? [];
    const activeChildren = linkedJobs.filter((j) =>
      deliveryJobs.some((d) => d.depends_on_job_id === j.id && d.status !== "cancelled"),
    ).length;

    const isRunning =
      item.status === "Running" ||
      item.status === "Validating" ||
      item.status === "Staging" ||
      item.status === "Committing" ||
      item.status === "Pushing";
    const isCompleted = item.status === "Completed" || item.status === "Delivered";

    if (isRunning) {
      excluded.push({ item, reason: "Currently executing" });
      continue;
    }
    if (isCompleted) {
      excluded.push({ item, reason: "Already completed" });
      continue;
    }

    if (action === "pause") {
      if (item.status === "Scheduled") {
        eligible.push(item);
        affectedDeps += activeChildren;
      } else {
        excluded.push({
          item,
          reason: `Status is ${formatStatusLabel(item.status)} (only Scheduled can be paused)`,
        });
      }
    } else if (action === "resume" || action === "retry") {
      if (item.status === "Paused" || item.status === "Failed") {
        eligible.push(item);
        affectedDeps += activeChildren;
      } else {
        excluded.push({
          item,
          reason: `Status is ${formatStatusLabel(item.status)} (only Paused or Failed can be ${action === "resume" ? "resumed" : "retried"})`,
        });
      }
    } else if (action === "cancel") {
      if (item.status === "Scheduled" || item.status === "Paused" || item.status === "Failed") {
        eligible.push(item);
        affectedDeps += activeChildren;
      } else {
        excluded.push({
          item,
          reason: `Cannot return ${formatStatusLabel(item.status)} item to draft`,
        });
      }
    }
  }

  return { eligible, excluded, affectedDeps };
}

export function OutboxView({
  allItems,
  todayItems,
  deliveryJobs = [],
  repositories,
  filter,
  loading = false,
  error = null,
  onFilterChange,
  onAddRepo,
  onOpenRepo,
  onRefresh,
  initialSelectedId = null,
}: {
  allItems: QueueItem[];
  todayItems: QueueItem[];
  deliveryJobs?: DeliveryJob[];
  repositories: Repository[];
  filter: OutboxFilter;
  loading?: boolean;
  error?: string | null;
  onFilterChange: (f: OutboxFilter) => void;
  onAddRepo: () => void;
  onOpenRepo: (repoId: number) => void;
  onRefresh: () => void;
  initialSelectedId?: number | null;
}) {
  const { timeFormat } = useAppearance();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);
  const [bulkIds, setBulkIds] = useState<Set<number>>(new Set());
  const [pendingBulkAction, setPendingBulkAction] = useState<OutboxBulkAction | null>(null);
  const [bulkRescheduleOpen, setBulkRescheduleOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<OutboxViewMode>(() => {
    try {
      const saved = localStorage.getItem(OUTBOX_VIEW_KEY);
      if (saved === "timeline" || saved === "calendar" || saved === "list" || saved === "jobs")
        return saved;
    } catch {}
    return "timeline";
  });
  const handleViewModeChange = (next: OutboxViewMode) => {
    setViewMode(next);
    try {
      localStorage.setItem(OUTBOX_VIEW_KEY, next);
    } catch {}
  };
  const contentContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1120);
  const [localJobs, setLocalJobs] = useState<DeliveryJob[]>([]);
  const handleJobsChanged = useCallback((jobs: DeliveryJob[]) => {
    setLocalJobs(jobs);
  }, []);
  const effectiveJobs = localJobs.length > 0 ? localJobs : deliveryJobs;
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const repoMap = useMemo(() => new Map(repositories.map((r) => [r.id, r])), [repositories]);

  // Adapt inspector mode to actual available workspace width (responds to sidebar resize & scaling).
  useEffect(() => {
    const el = contentContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      setContainerWidth(typeof window !== "undefined" ? window.innerWidth - 240 : 1120);
      return;
    }
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isWideInspector = containerWidth >= 960;
  const isCompactTimeline = containerWidth < 1160 && isWideInspector;

  // Close inspector on Escape when docked inline (Radix handles overlay Escape).
  useEffect(() => {
    if (selectedId == null || !isWideInspector) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        setSelectedId(null);
        lastTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId, isWideInspector]);

  const activeItems = useMemo(
    () => allItems.filter((i) => ACTIVE_OUTBOX_STATUSES.has(i.status)),
    [allItems],
  );

  const activeTodayItems = useMemo(
    () => todayItems.filter((i) => ACTIVE_OUTBOX_STATUSES.has(i.status)),
    [todayItems],
  );

  const unifiedCounts = useMemo(
    () => summarizeDeliveryCounts(activeItems, effectiveJobs),
    [activeItems, effectiveJobs],
  );

  const counts = useMemo(() => {
    const upcoming = activeItems.filter((i) => isItemUpcoming(i)).length;
    return {
      all: unifiedCounts.totalActive,
      scheduled: unifiedCounts.scheduled,
      today: activeTodayItems.length,
      upcoming,
      attention: unifiedCounts.attention,
      nextTime: unifiedCounts.nextDeliveryTime,
    };
  }, [activeItems, activeTodayItems, unifiedCounts]);

  const filteredItems = useMemo(() => {
    let source: QueueItem[];
    switch (filter) {
      case "today":
        source = activeTodayItems;
        break;
      case "upcoming":
        source = activeItems.filter((i) => isItemUpcoming(i));
        break;
      case "attention":
        source = activeItems.filter(isItemNeedsAttention);
        break;
      default:
        source = activeItems;
        break;
    }

    const q = query.trim().toLowerCase();
    const list = q
      ? source.filter((item) => {
          const repoName = repoMap.get(item.repository_id)?.name ?? "";
          return (
            item.commit_message.toLowerCase().includes(q) ||
            item.title.toLowerCase().includes(q) ||
            item.target_branch.toLowerCase().includes(q) ||
            repoName.toLowerCase().includes(q)
          );
        })
      : source;

    return [...list].sort((a, b) => (a.scheduled_time ?? 0) - (b.scheduled_time ?? 0));
  }, [activeItems, activeTodayItems, filter, query, repoMap]);

  const selectedItem = useMemo(
    () =>
      selectedId != null
        ? (activeItems.find((i) => i.id === selectedId) ??
          activeTodayItems.find((i) => i.id === selectedId) ??
          null)
        : null,
    [activeItems, activeTodayItems, selectedId],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, { title: string; subtitle: string; items: QueueItem[] }>();
    for (const item of filteredItems) {
      const { title, subtitle } = getDayGroupLabel(item.scheduled_time);
      const key = `${title}|${subtitle}`;
      const existing = map.get(key);
      if (existing) existing.items.push(item);
      else map.set(key, { title, subtitle, items: [item] });
    }
    return [...map.values()];
  }, [filteredItems]);

  const bulkSelectedItems = useMemo(
    () => activeItems.filter((i) => bulkIds.has(i.id)),
    [activeItems, bulkIds],
  );

  const bulkPlan = useMemo(
    () =>
      pendingBulkAction
        ? evaluateOutboxBulkAction(pendingBulkAction, bulkSelectedItems, effectiveJobs)
        : null,
    [pendingBulkAction, bulkSelectedItems, effectiveJobs],
  );

  const toggleBulkId = (id: number) => {
    setBulkIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const executeBulkAction = async () => {
    if (!pendingBulkAction || !bulkPlan || bulkPlan.eligible.length === 0) {
      setPendingBulkAction(null);
      return;
    }
    setBulkBusy(true);
    setBulkMessage(null);
    try {
      const ids = bulkPlan.eligible.map((i) => i.id);
      if (pendingBulkAction === "cancel" || pendingBulkAction === "pause") {
        await api.unscheduleItems(ids);
        setBulkMessage(
          `${pendingBulkAction === "cancel" ? "Returned" : "Paused"} ${ids.length} item${ids.length === 1 ? "" : "s"} to draft.`,
        );
      } else {
        const byRepo = new Map<string, number[]>();
        for (const item of bulkPlan.eligible) {
          const path = repoMap.get(item.repository_id)?.path;
          if (!path) continue;
          const list = byRepo.get(path) ?? [];
          list.push(item.id);
          byRepo.set(path, list);
        }
        for (const [repoPath, repoItemIds] of byRepo) {
          await api.retryPausedItems(repoItemIds, repoPath);
        }
        setBulkMessage(`Queued ${ids.length} item${ids.length === 1 ? "" : "s"} for retry.`);
      }
      setBulkIds(new Set());
      onRefresh();
    } catch (e) {
      setBulkMessage(`Bulk action failed: ${formatAppError(e)}`);
    } finally {
      setBulkBusy(false);
      setPendingBulkAction(null);
    }
  };

  const independentJobs = useMemo(
    () =>
      effectiveJobs.filter(
        (j) =>
          j.queue_item_id == null &&
          ["pending", "waiting_dependency", "running", "paused", "uncertain", "failed"].includes(
            j.status,
          ),
      ),
    [effectiveJobs],
  );

  const summaryParts: string[] = [];
  if (unifiedCounts.scheduled > 0) summaryParts.push(`${unifiedCounts.scheduled} scheduled`);
  if (unifiedCounts.waiting > 0) summaryParts.push(`${unifiedCounts.waiting} waiting`);
  if (unifiedCounts.running > 0) summaryParts.push(`${unifiedCounts.running} running`);
  if (unifiedCounts.attention > 0) {
    summaryParts.push(
      `${unifiedCounts.attention} ${unifiedCounts.attention === 1 ? "needs" : "need"} attention`,
    );
  }
  if (unifiedCounts.nextDeliveryTime != null) {
    summaryParts.push(
      `Next delivery at ${formatShortTime(unifiedCounts.nextDeliveryTime, timeFormat)}`,
    );
  }
  const summaryText =
    unifiedCounts.totalActive === 0 ? "No active deliveries queued" : summaryParts.join(" · ");

  const handleCloseInspector = () => {
    setSelectedId(null);
    lastTriggerRef.current?.focus();
  };

  if (repositories.length === 0) {
    return (
      <div className="h-full bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
        <div className="panel-surface flex h-full flex-col items-center justify-center p-8 text-center">
          <WorkflowIllustration className="mb-5" />
          <h2 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
            Your local commit outbox is ready
          </h2>
          <p className="mt-2 max-w-[420px] text-[14px] leading-[22px] text-[var(--color-secondary)]">
            Add a local Git repository to review changes, organize draft commits, and schedule
            reliable delivery.
          </p>
          <Button variant="primary" onClick={onAddRepo} className="mt-5">
            <Plus aria-hidden="true" />
            Add Repository
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
      {/* Deliberate Workspace Heading */}
      <header className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-[26px] leading-[34px] font-semibold tracking-[-0.025em] text-[var(--color-text)]">
              Outbox
            </h1>
          </div>
          <p className="mt-0.5 text-[13px] leading-[19px] text-[var(--color-secondary)] tabular-nums">
            {summaryText}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <SearchInput
            data-search-input="true"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            placeholder="Filter outbox…"
            aria-label="Filter outbox items"
            wrapperClassName="w-48 sm:w-64"
            className="h-9 bg-[var(--color-surface)] border-[var(--color-border)] text-[13px]"
          />
          <Button
            variant="default"
            onClick={onRefresh}
            aria-label="Refresh outbox"
            className="h-9 px-3"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </header>

      {/* Main Contained Panel + Floating Contextual Inspector */}
      <div ref={contentContainerRef} className="flex min-h-0 flex-1 gap-4 overflow-hidden">
        <section
          aria-label="Delivery queue"
          className="panel-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {/* Inset Segmented Filter Bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-4 py-3">
            <div
              role="tablist"
              aria-label="Outbox views"
              className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-1"
            >
              {FILTER_OPTIONS.map((opt) => {
                const active = filter === opt.id;
                const count = counts[opt.id];
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onFilterChange(opt.id)}
                    className={cn(
                      "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium transition-[background-color,color,box-shadow,transform] duration-[var(--motion-tab)] active:scale-[0.985] whitespace-nowrap cursor-pointer",
                      active
                        ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                        : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                    )}
                  >
                    <span>{opt.label}</span>
                    {count > 0 && (
                      <span
                        className={cn(
                          "rounded-[5px] px-1.5 py-0 text-[11px] leading-4 tabular-nums",
                          opt.id === "attention"
                            ? "bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] text-[var(--color-warning)]"
                            : active
                              ? "bg-[color-mix(in_srgb,var(--color-brand)_22%,transparent)] text-[var(--color-accent)]"
                              : "bg-[var(--color-elevated)] text-[var(--color-secondary)]",
                        )}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <div className="hidden md:flex items-center gap-1.5 text-[12px] text-[var(--color-secondary)] tabular-nums">
                <Inbox className="size-3.5 text-[var(--color-tertiary)]" aria-hidden="true" />
                <span>
                  {viewMode === "jobs"
                    ? `${unifiedCounts.totalActive} active global`
                    : `${filteredItems.length} of ${activeItems.length} deliveries${independentJobs.length > 0 ? ` · ${independentJobs.length} independent job${independentJobs.length === 1 ? "" : "s"}` : ""}`}
                </span>
              </div>

              <fieldset className="inline-flex items-center rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-0.5">
                <legend className="sr-only">Delivery view mode</legend>
                {(
                  [
                    { id: "timeline", label: "Timeline", icon: Clock },
                    { id: "calendar", label: "Calendar", icon: Calendar },
                    { id: "list", label: "List", icon: List },
                    { id: "jobs", label: "Jobs & Rules", icon: CalendarClock },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={viewMode === id}
                    onClick={() => handleViewModeChange(id)}
                    className={cn(
                      "inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium transition-[background-color,color,box-shadow,transform] duration-[var(--motion-tab)] active:scale-[0.98]",
                      viewMode === id
                        ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                        : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>

          {/* Delivery Body: Timeline / Calendar / List / Jobs & Rules */}
          {bulkMessage && (
            <div
              role="status"
              className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-4 py-2 text-[12px] text-[var(--color-secondary)]"
            >
              <span>{bulkMessage}</span>
              <button
                type="button"
                onClick={() => setBulkMessage(null)}
                className="cursor-pointer text-[11px] hover:text-[var(--color-text)]"
              >
                Dismiss
              </button>
            </div>
          )}

          {viewMode === "timeline" && bulkSelectedItems.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-accent)_10%,var(--color-surface))] px-4 py-2">
              <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--color-text)]">
                <span className="tabular-nums">{bulkSelectedItems.length} selected</span>
                <button
                  type="button"
                  onClick={() => setBulkIds(new Set())}
                  className="cursor-pointer text-[11px] font-normal text-[var(--color-secondary)] hover:underline"
                >
                  Clear
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7"
                  onClick={() => setBulkRescheduleOpen(true)}
                >
                  <CalendarClock className="size-3" /> Reschedule
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7"
                  onClick={() => setPendingBulkAction("pause")}
                >
                  <Pause className="size-3" /> Pause
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7"
                  onClick={() => setPendingBulkAction("resume")}
                >
                  <Play className="size-3" /> Resume
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7"
                  onClick={() => setPendingBulkAction("retry")}
                >
                  <RotateCcw className="size-3" /> Retry
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-7"
                  onClick={() => setPendingBulkAction("cancel")}
                >
                  <Trash2 className="size-3" /> Cancel to draft
                </Button>
              </div>
            </div>
          )}

          {viewMode === "jobs" && repositories.length > 0 ? (
            <div key="outbox-jobs" className="min-h-0 flex-1 overflow-y-auto p-4 animate-tabEnter">
              <Suspense fallback={<LoadingState label="Loading delivery jobs…" rows={6} />}>
                <DeliveryJobsPanel
                  repositoryId={repositories[0].id}
                  repositories={repositories}
                  externalQuery={query}
                  onJobsChanged={handleJobsChanged}
                />
              </Suspense>
            </div>
          ) : viewMode === "calendar" && !error && !(loading && allItems.length === 0) ? (
            <div key="outbox-calendar" className="min-h-0 flex-1 overflow-hidden animate-tabEnter">
              <Suspense fallback={<LoadingState label="Loading calendar…" rows={6} />}>
                <OutboxCalendarView
                  items={filteredItems}
                  reposById={repoMap}
                  selectedId={selectedId}
                  onSelect={(id) => setSelectedId(id)}
                />
              </Suspense>
            </div>
          ) : viewMode === "list" &&
            !error &&
            !(loading && allItems.length === 0) &&
            filteredItems.length > 0 ? (
            <div key="outbox-list" className="min-h-0 flex-1 overflow-hidden animate-tabEnter">
              <Suspense fallback={<LoadingState label="Loading list…" rows={6} />}>
                <OutboxListView
                  items={filteredItems}
                  reposById={repoMap}
                  selectedId={selectedId}
                  onSelect={(id) => setSelectedId(id)}
                />
              </Suspense>
            </div>
          ) : (
            <div
              key={`outbox-timeline-${filter}`}
              className="min-h-0 flex-1 overflow-y-auto px-4 py-3 animate-tabEnter"
            >
              {error ? (
                <ErrorState title="Could not load Outbox" message={error} onRetry={onRefresh} />
              ) : loading && allItems.length === 0 ? (
                <LoadingState label="Loading scheduled deliveries…" rows={6} />
              ) : grouped.length === 0 ? (
                query.trim() ? (
                  <EmptyState
                    icon={CalendarClock}
                    title="No matching deliveries"
                    hint="Try a different search term or clear your filter."
                    action={
                      <Button variant="default" size="sm" onClick={() => setQuery("")}>
                        Clear filter
                      </Button>
                    }
                  />
                ) : filter === "attention" ? (
                  <EmptyState
                    icon={CheckCircle2}
                    title="All clear"
                    hint="No scheduled commits are paused or failing right now."
                  />
                ) : (
                  <EmptyState
                    icon={CalendarClock}
                    title={
                      filter === "today"
                        ? "Nothing scheduled today"
                        : filter === "upcoming"
                          ? "No upcoming deliveries"
                          : "Your outbox is empty"
                    }
                    hint="Select a repository from the sidebar, review changes, create draft commits, and schedule them."
                  />
                )
              ) : (
                <div className="flex flex-col gap-5 pb-3">
                  {grouped.map((group) => (
                    <div
                      key={`${group.title}-${group.subtitle}`}
                      className={cn(
                        "grid grid-cols-1 gap-2",
                        !isCompactTimeline && "sm:grid-cols-[112px_minmax(0,1fr)] sm:gap-5",
                      )}
                    >
                      {/* Date header: left rail on wide widths, stacked header when compact/inspector open */}
                      <div
                        className={cn(
                          "flex items-baseline gap-2 px-1",
                          !isCompactTimeline && "sm:block sm:pt-2.5 sm:text-right",
                        )}
                      >
                        <div className="text-[14px] leading-5 font-semibold text-[var(--color-text)]">
                          {group.title}
                        </div>
                        <div className="text-[12px] leading-4 text-[var(--color-tertiary)]">
                          {group.subtitle}
                        </div>
                      </div>

                      {/* Vertical Timeline Spine + Rows */}
                      <ul className="relative flex flex-col gap-1.5 before:pointer-events-none before:absolute before:bottom-5 before:left-[19px] before:top-5 before:w-px before:bg-[var(--color-border-subtle)]">
                        {group.items.map((item) => {
                          const repo = repoMap.get(item.repository_id);
                          const meta = getStatusMeta(item.status);
                          const Icon = meta.icon;
                          const isSelected = selectedId === item.id;
                          const subject =
                            item.commit_message?.split("\n")[0] || item.title || "Untitled commit";
                          const timeStr = item.scheduled_time
                            ? formatShortTime(item.scheduled_time, timeFormat)
                            : "—";

                          return (
                            <li key={item.id} className="relative flex items-center gap-2">
                              <div className="relative z-10 pl-0.5">
                                <Checkbox
                                  checked={bulkIds.has(item.id)}
                                  onCheckedChange={() => toggleBulkId(item.id)}
                                  aria-label={`Select delivery ${subject}`}
                                />
                              </div>
                              <button
                                type="button"
                                aria-pressed={isSelected}
                                onClick={(e) => {
                                  lastTriggerRef.current = e.currentTarget;
                                  setSelectedId((prev) => (prev === item.id ? null : item.id));
                                }}
                                onDoubleClick={() => onOpenRepo(item.repository_id)}
                                className={cn(
                                  "group relative flex min-h-[var(--size-outbox-row)] min-w-0 flex-1 items-center gap-3.5 rounded-[10px] border px-2.5 py-[var(--row-pad-y)] text-left transition-[background-color,border-color,box-shadow] duration-[var(--duration-120)] cursor-pointer",
                                  isSelected
                                    ? "border-[var(--active-nav-border)] bg-[var(--color-selected)] shadow-[var(--surface-highlight)]"
                                    : "border-transparent hover:border-[var(--color-border-subtle)] hover:bg-[var(--color-elevated)]",
                                )}
                              >
                                {/* Timeline Icon Node */}
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "relative z-10 inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] border transition-transform duration-[var(--duration-120)]",
                                    meta.nodeClass,
                                  )}
                                >
                                  <Icon className="size-4" strokeWidth={1.75} />
                                </span>

                                {/* Commit Subject & Repo Metadata */}
                                <div className="min-w-0 flex-1">
                                  <div
                                    title={subject}
                                    className="truncate text-[14px] leading-5 font-medium text-[var(--color-text)]"
                                  >
                                    {subject}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] leading-4 text-[var(--color-secondary)]">
                                    {repo && (
                                      <span
                                        title={repo.path}
                                        className="truncate max-w-[180px] font-medium text-[var(--color-secondary)]"
                                      >
                                        {repo.name}
                                      </span>
                                    )}
                                    <span
                                      title={item.target_branch}
                                      className="inline-flex max-w-[160px] items-center gap-1 rounded-[5px] bg-[var(--color-workspace)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]"
                                    >
                                      <GitBranch className="size-2.5 shrink-0" aria-hidden="true" />
                                      <span className="truncate">{item.target_branch}</span>
                                    </span>
                                    <span className="inline-flex items-center gap-1 tabular-nums text-[var(--color-tertiary)]">
                                      <FileText className="size-3" aria-hidden="true" />
                                      {item.files.length}{" "}
                                      {item.files.length === 1 ? "file" : "files"}
                                    </span>
                                  </div>
                                </div>

                                {/* Right-aligned Time, Mode & Status */}
                                <div className="flex shrink-0 items-center gap-3 pl-2">
                                  {!isCompactTimeline && (
                                    <span className="hidden lg:inline-flex items-center">
                                      <Badge variant="default">
                                        {formatDeliveryModeLabel(item.execution_mode)}
                                      </Badge>
                                    </span>
                                  )}
                                  <span className="inline-flex w-[76px] justify-end whitespace-nowrap font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-secondary)] tabular-nums">
                                    {timeStr}
                                  </span>
                                  <div className="hidden sm:flex w-[88px] justify-end">
                                    <StatusIndicator tone={meta.tone} label={meta.label} />
                                  </div>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Contextual Floating Inspector (desktop ≥ 1100px, only rendered when item selected) */}
        {selectedItem && isWideInspector && (
          <DeliveryInspector
            item={selectedItem}
            repo={repoMap.get(selectedItem.repository_id) ?? null}
            onClose={handleCloseInspector}
            onOpenRepo={onOpenRepo}
            className="w-[348px] xl:w-[372px] shrink-0"
          />
        )}
      </div>

      {/* Narrow-viewport Inspector Overlay (< 1100px) */}
      <Dialog
        open={selectedItem != null && !isWideInspector}
        onOpenChange={(openState) => {
          if (!openState) handleCloseInspector();
        }}
      >
        <DialogContent
          showClose={false}
          slide="right"
          className="left-auto right-0 top-0 h-screen max-h-screen w-[min(400px,92vw)] translate-x-0 translate-y-0 rounded-none rounded-l-[var(--radius-inspector)] border-l border-[var(--color-border)] bg-transparent p-0 shadow-none"
        >
          <DialogTitle className="sr-only">Delivery details</DialogTitle>
          {selectedItem && (
            <DeliveryInspector
              item={selectedItem}
              repo={repoMap.get(selectedItem.repository_id) ?? null}
              onClose={handleCloseInspector}
              onOpenRepo={(id) => {
                setSelectedId(null);
                onOpenRepo(id);
              }}
              className="rounded-none rounded-l-[var(--radius-inspector)] border-0"
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Bulk Outbox Action Confirmation Dialog (Phase 6C) */}
      <AlertDialog
        open={pendingBulkAction != null}
        onOpenChange={(o) => !o && setPendingBulkAction(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="capitalize">
              {pendingBulkAction === "cancel"
                ? "Return selected deliveries to draft?"
                : `${pendingBulkAction} selected deliveries?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2.5 text-[12px]">
                <p>
                  Selected <strong>{bulkSelectedItems.length}</strong> · Eligible{" "}
                  <strong>{bulkPlan?.eligible.length ?? 0}</strong> · Excluded{" "}
                  <strong>{bulkPlan?.excluded.length ?? 0}</strong>
                  {(bulkPlan?.affectedDeps ?? 0) > 0
                    ? ` · ${bulkPlan?.affectedDeps} dependent job${bulkPlan?.affectedDeps === 1 ? "" : "s"} affected`
                    : ""}
                </p>
                {bulkPlan && bulkPlan.excluded.length > 0 && (
                  <ul className="max-h-40 space-y-1.5 overflow-y-auto rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-2.5 text-[11px] text-[var(--color-secondary)]">
                    {bulkPlan.excluded.map(({ item, reason }) => (
                      <li key={item.id} className="break-words whitespace-normal leading-snug">
                        <strong className="text-[var(--color-text)]">{item.title}:</strong> {reason}
                      </li>
                    ))}
                  </ul>
                )}
                {pendingBulkAction === "cancel" && (
                  <p className="text-[11px] text-[var(--color-tertiary)]">
                    Drafts and local files are preserved. Completed commits are never undone.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={bulkBusy || !bulkPlan || bulkPlan.eligible.length === 0}
              variant={pendingBulkAction === "cancel" ? "destructive" : undefined}
              onClick={(e) => {
                e.preventDefault();
                void executeBulkAction();
              }}
            >
              {bulkBusy ? "Applying…" : `Apply to ${bulkPlan?.eligible.length ?? 0} eligible`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <BulkRescheduleDialog
        open={bulkRescheduleOpen}
        onOpenChange={setBulkRescheduleOpen}
        items={bulkSelectedItems}
        jobs={[]}
        onApplied={(msg) => {
          setBulkMessage(msg);
          setBulkIds(new Set());
          onRefresh();
        }}
      />
    </div>
  );
}
